import crypto from 'node:crypto';
import http from 'node:http';
import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import request from 'supertest';
import WebSocket from 'ws';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../src/app.js';
import User from '../src/models/User.js';
import Match from '../src/models/Match.js';
import Ball from '../src/models/Ball.js';
import BallArchive from '../src/models/BallArchive.js';
import SimulatorLease from '../src/models/SimulatorLease.js';
import {
  DEMO_MATCH_ID,
  getOrCreateDemoMatch,
  iterateBallsSince,
  persistDelivery,
  startNextCycle,
} from '../src/services/matchPersistence.js';
import { MatchSimulator, demoSimulator } from '../src/services/matchSimulator.js';
import { createDeliveryDiagnostics } from '../src/websocket/deliveryDiagnostics.js';
import { createWebSocketGateway } from '../src/websocket/wsServer.js';
import { signAuthToken } from '../src/utils/jwt.js';

let replSet;
let httpServer;
let baseUrl;
let wsBaseUrl;
let wsGateway;
let adminToken;
let originalJwtSecret;

const openClient = (urlPath) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBaseUrl}${urlPath}`);
    const messages = [];
    const closeInfo = { code: null, reason: '' };

    ws.on('message', (data) => {
      messages.push(JSON.parse(data.toString('utf8')));
    });
    ws.on('close', (code, reason) => {
      closeInfo.code = code;
      closeInfo.reason = reason.toString('utf8');
    });
    ws.once('open', () => resolve({ ws, messages, closeInfo }));
    ws.once('error', (err) => reject(err));
  });

const expectUpgradeStatus = (urlPath, expectedStatus) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBaseUrl}${urlPath}`);
    let settled = false;

    ws.once('unexpected-response', (_req, res) => {
      settled = true;
      res.resume();
      ws.terminate();
      try {
        expect(res.statusCode).toBe(expectedStatus);
        resolve();
      } catch (err) {
        reject(err);
      }
    });
    ws.once('open', () => {
      if (!settled) {
        ws.terminate();
        reject(new Error(`Expected HTTP ${expectedStatus} rejection for ${urlPath}, but opened`));
      }
    });
    ws.once('error', (err) => {
      if (!settled) reject(err);
    });
  });

const waitForMessages = async (messages, count, timeoutMs = 5000) => {
  const deadline = Date.now() + timeoutMs;
  while (messages.length < count && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
  return messages;
};

beforeAll(async () => {
  originalJwtSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');

  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    binary: { version: '8.0.15' },
  });
  await mongoose.connect(replSet.getUri(), { dbName: 'krikbuzz_live_ws_test' });
  await User.syncIndexes();
  await Match.syncIndexes();
  await Ball.syncIndexes();
  await BallArchive.syncIndexes();
  await SimulatorLease.syncIndexes();

  httpServer = http.createServer(app);
  wsGateway = createWebSocketGateway({
    server: httpServer,
    simulator: demoSimulator,
    heartbeatIntervalMs: 60000,
    maxBufferedAmountBytes: 256 * 1024,
  });

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const addr = httpServer.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
  wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
});

beforeEach(async () => {
  vi.restoreAllMocks();
  await SimulatorLease.deleteMany({});
  await BallArchive.deleteMany({});
  await Ball.deleteMany({});
  await Match.deleteMany({});
  await User.deleteMany({});

  const admin = await User.create({
    name: 'WS Admin',
    email: 'wsadmin@example.com',
    password: await bcrypt.hash('TestPass123!', 4),
    role: 'admin',
  });
  adminToken = signAuthToken(admin);
});

afterAll(async () => {
  vi.restoreAllMocks();
  await demoSimulator.stop();
  if (wsGateway) await wsGateway.close();
  if (httpServer?.listening) {
    await new Promise((resolve) => httpServer.close(resolve));
  }
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
  if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalJwtSecret;
});

describe('WebSocket Upgrade & Contract Validation', () => {
  it('rejects unsupported paths, invalid params, and unknown matches', async () => {
    await getOrCreateDemoMatch();

    await expectUpgradeStatus('/wrong?matchId=demo', 404);
    await expectUpgradeStatus('/ws/extra?matchId=demo', 404);
    await expectUpgradeStatus('/ws', 400);
    await expectUpgradeStatus('/ws?matchId=bad!id', 400);
    await expectUpgradeStatus('/ws?matchId=demo&since=-1', 400);
    await expectUpgradeStatus('/ws?matchId=demo&since=1.5', 400);
    await expectUpgradeStatus('/ws?matchId=demo&since=abc', 400);
    await expectUpgradeStatus('/ws?matchId=demo&since=1&since=2', 400);
    await expectUpgradeStatus('/ws?matchId=does-not-exist&since=0', 404);
  });

  it('connects without Origin header, preserves type="ball", and does not overwrite ball.type', async () => {
    await getOrCreateDemoMatch();
    await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 4 });
    await persistDelivery(DEMO_MATCH_ID, { type: 'wide' });
    await persistDelivery(DEMO_MATCH_ID, { type: 'wicket', dismissalType: 'bowled' });

    const client = await openClient('/ws?matchId=demo'); // omitted since defaults to 0
    await waitForMessages(client.messages, 3);

    expect(client.messages.map((m) => m.type)).toEqual(['ball', 'ball', 'ball']);
    expect(client.messages.map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(client.messages.map((m) => m.ball.type)).toEqual(['runs', 'wide', 'wicket']);
    expect(client.messages[0]).toMatchObject({
      type: 'ball',
      seq: 1,
      matchId: 'demo',
      cycleId: 1,
      inningsNumber: 1,
      overNumber: 1,
      ball: { type: 'runs', batRuns: 4 },
    });
    expect(client.messages[0].scoreboard).toBeDefined();

    client.ws.close();
    await new Promise((r) => setTimeout(r, 80));
    expect(wsGateway.getStats().totalClients).toBe(0);
    expect(wsGateway.getStats().rooms).toEqual({});
  });
});

describe('WebSocket Live Broadcast & Replay Guarantees', () => {
  it('broadcasts live automated and admin deliveries identically and skips failed writes', async () => {
    await getOrCreateDemoMatch();
    const c1 = await openClient('/ws?matchId=demo&since=0');
    const c2 = await openClient('/ws?matchId=demo&since=0');
    await new Promise((r) => setTimeout(r, 80));

    // Automated committed delivery
    const committed = await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 6 });
    demoSimulator.emitDelivery(committed);

    // Failed persistence must NOT broadcast
    const spy = vi.spyOn(Ball, 'create').mockRejectedValueOnce(new Error('Forced failure'));
    await expect(persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 4 })).rejects.toThrow(
      'Forced failure'
    );
    spy.mockRestore();

    // Admin REST simulate broadcasts to all connected WS clients
    const adminRes = await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminRes.status).toBe(200);

    await waitForMessages(c1.messages, 2);
    await waitForMessages(c2.messages, 2);

    expect(c1.messages.map((m) => m.seq)).toEqual([1, 2]);
    expect(c2.messages.map((m) => m.seq)).toEqual([1, 2]);
    expect(c1.messages[0].ball.batRuns).toBe(6);
    expect(c1.messages[1].seq).toBe(adminRes.body.delivery.seq);

    c1.ws.close();
    c2.ws.close();
  });

  it('replays seamlessly across archived cycles, innings, and cycle transitions with concurrent live writes', async () => {
    await getOrCreateDemoMatch({ oversPerInnings: 1 });

    // Create 3 cycles (cycle 1 archived: seq 1..8, cycles 2+3 hot: seq 9..17)
    const finishCycle = async () => {
      for (let i = 0; i < 6; i += 1) {
        await persistDelivery(DEMO_MATCH_ID, {
          type: i === 0 ? 'runs' : 'dot',
          ...(i === 0 ? { runs: 6 } : {}),
        });
      }
      await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 6 });
      await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 4 });
    };

    await finishCycle();
    await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1 });
    await finishCycle();
    await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1 });
    await persistDelivery(DEMO_MATCH_ID, { type: 'wide' }); // seq 17

    expect(await BallArchive.countDocuments({ matchId: DEMO_MATCH_ID })).toBe(1);

    // Connect replaying from seq 3 while simultaneously emitting live balls 18, 19, 20
    const client = await openClient('/ws?matchId=demo&since=3');
    const liveSeqs = [18, 19, 20];
    for (const expectedSeq of liveSeqs) {
      const res = await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 1 });
      expect(res.ball.seq).toBe(expectedSeq);
      demoSimulator.emitDelivery(res);
    }

    await waitForMessages(client.messages, 17, 5000);
    // Allow tiny settle window to ensure no duplicate arrives
    await new Promise((r) => setTimeout(r, 150));

    expect(client.messages.map((m) => m.seq)).toEqual(
      Array.from({ length: 17 }, (_, i) => i + 4)
    );
    expect(client.messages[0].cycleId).toBe(1);
    expect(client.messages.some((m) => m.cycleId === 2)).toBe(true);
    expect(client.messages.some((m) => m.cycleId === 3)).toBe(true);
    expect(client.messages.some((m) => m.ball.type === 'wide')).toBe(true);

    client.ws.close();
  });

  it('recovers missing sequence gaps automatically before delivering later buffered events', async () => {
    await getOrCreateDemoMatch();
    const client = await openClient('/ws?matchId=demo&since=0');
    await new Promise((r) => setTimeout(r, 80));

    // Persist seq 1, 2, 3, but broadcast ONLY seq 3 to simulate a missed live event
    await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 1 });
    await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 2 });
    const c3 = await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 4 });
    demoSimulator.emitDelivery(c3);

    await waitForMessages(client.messages, 3);
    expect(client.messages.map((m) => m.seq)).toEqual([1, 2, 3]);

    client.ws.close();
  });

  it('sends compact partial state on ordinary live balls, compact transition state on innings/match/cycle transitions, and omits state on replay', async () => {
    await getOrCreateDemoMatch({ oversPerInnings: 2 });
    const client = await openClient('/ws?matchId=demo&since=0');
    await new Promise((r) => setTimeout(r, 80));

    // Ordinary live delivery in innings 1 -> partial state (no teams, no completedInnings, no untouched players)
    const b1 = await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 4 });
    demoSimulator.emitDelivery(b1);
    await waitForMessages(client.messages, 1);

    const msg1 = client.messages[0];
    expect(msg1.type).toBe('ball');
    expect(msg1.seq).toBe(1);
    expect(msg1.stateScope).toBe('partial');
    expect(msg1.matchState).toBeUndefined();
    expect(msg1.currentInnings).toBeDefined();
    expect(msg1.currentInnings.teams).toBeUndefined();
    expect(Object.keys(msg1.currentInnings.battingStats).length).toBe(2); // striker + non-striker only
    expect(Object.keys(msg1.currentInnings.bowlingStats).length).toBe(1); // active bowler only
    expect(msg1.currentInnings.currentOverDeliveries).toHaveLength(1);
    expect(msg1.scoreboard.runs).toBe(4);

    // Finish innings 1 (12 legal balls total) without artificial gaps
    let lastCommitted = b1;
    for (let i = 0; i < 11; i += 1) {
      lastCommitted = await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 1 });
      demoSimulator.emitDelivery(lastCommitted);
    }
    await waitForMessages(client.messages, 12);
    const innEndMsg = client.messages.find((m) => m.seq === 12);
    expect(innEndMsg.stateScope).toBe('transition');
    expect(innEndMsg.matchState).toBeUndefined();
    expect(innEndMsg.completedInningsDelta).toHaveLength(1);
    expect(innEndMsg.completedInningsDelta[0].inningsNumber).toBe(1);
    expect(innEndMsg.completedInningsDelta[0].totalRuns).toBe(15);
    expect(innEndMsg.completedInningsDelta[0].currentOverDeliveries).toEqual([]);
    expect(innEndMsg.currentInningsNumber).toBe(2);
    expect(innEndMsg.target).toBe(16);
    expect(innEndMsg.currentInnings.inningsNumber).toBe(2);
    expect(Object.keys(innEndMsg.currentInnings.battingStats).length).toBe(2);
    expect(Object.keys(innEndMsg.currentInnings.bowlingStats).length).toBe(1);

    // Ball 1 of innings 2 -> compact partial state (no redundant full payload)
    const inn2b1 = await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 4 });
    demoSimulator.emitDelivery(inn2b1);
    await waitForMessages(client.messages, 13);
    const inn2b1Msg = client.messages.find((m) => m.seq === 13);
    expect(inn2b1Msg.stateScope).toBe('partial');
    expect(inn2b1Msg.matchState).toBeUndefined();
    expect(inn2b1Msg.completedInningsDelta).toBeUndefined();
    expect(inn2b1Msg.currentInningsNumber).toBe(2);
    expect(inn2b1Msg.target).toBe(16);

    // Ball 2 of innings 2 -> compact partial state (no completedInnings, no teams)
    const inn2b2 = await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 2 });
    demoSimulator.emitDelivery(inn2b2);
    await waitForMessages(client.messages, 14);
    const inn2Partial = client.messages.find((m) => m.seq === 14);
    expect(inn2Partial.stateScope).toBe('partial');
    expect(inn2Partial.matchState).toBeUndefined();
    expect(inn2Partial.currentInningsNumber).toBe(2);
    expect(inn2Partial.target).toBe(16);
    expect(inn2Partial.currentInnings.totalRuns).toBe(6);

    // Complete match (chase 16 with two sixes) -> compact transition state (no duplicated completedInnings[1])
    const c15 = await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 6 });
    demoSimulator.emitDelivery(c15);
    const winning = await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 6 });
    demoSimulator.emitDelivery(winning);
    await waitForMessages(client.messages, 16);
    const finalMsg = client.messages.find((m) => m.seq === 16);
    expect(finalMsg.stateScope).toBe('transition');
    expect(finalMsg.matchState).toBeUndefined();
    expect(finalMsg.completedInningsDelta).toBeUndefined();
    expect(finalMsg.status).toBe('completed');
    expect(finalMsg.result).toBeTruthy();
    expect(finalMsg.currentInnings.inningsNumber).toBe(2);
    expect(finalMsg.currentInnings.totalRuns).toBe(18);
    expect(finalMsg.currentInnings.currentOverDeliveries.length).toBe(4); // Final Over preserved

    // Cycle rollover -> compact cycle_started without static teams/config
    const nextCycle = await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 2 });
    demoSimulator.emitCycleStarted(nextCycle);
    await waitForMessages(client.messages, 17);
    const cycleMsg = client.messages.find((m) => m.type === 'cycle_started');
    expect(cycleMsg).toBeDefined();
    expect(cycleMsg.cycleId).toBe(2);
    expect(cycleMsg.stateScope).toBe('transition');
    expect(cycleMsg.matchState).toBeUndefined();
    expect(cycleMsg.currentInnings.inningsNumber).toBe(1);
    expect(Object.keys(cycleMsg.currentInnings.battingStats).length).toBe(2);
    expect(Object.keys(cycleMsg.currentInnings.bowlingStats).length).toBe(1);

    // Historical replay client must receive NO stateScope, NO matchState, NO currentInnings
    const replayClient = await openClient('/ws?matchId=demo&since=0');
    await waitForMessages(replayClient.messages, winning.ball.seq);
    expect(replayClient.messages[0].stateScope).toBeUndefined();
    expect(replayClient.messages[0].matchState).toBeUndefined();
    expect(replayClient.messages[0].currentInnings).toBeUndefined();
    expect(replayClient.messages[0].completedInningsDelta).toBeUndefined();

    client.ws.close();
    replayClient.ws.close();
  });

  it('isolates slow clients without blocking healthy clients, enforces heartbeat, and shuts down cleanly', async () => {
    await getOrCreateDemoMatch();

    const tempServer = http.createServer();
    const tempSim = new MatchSimulator({ matchId: DEMO_MATCH_ID });
    const tempGateway = createWebSocketGateway({
      server: tempServer,
      simulator: tempSim,
      heartbeatIntervalMs: 120,
      maxBufferedAmountBytes: 100, // Low threshold to trigger slow-client isolation deterministically
    });
    await new Promise((resolve) => tempServer.listen(0, '127.0.0.1', resolve));
    const port = tempServer.address().port;

    const healthy = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      const msgs = [];
      ws.on('message', (d) => msgs.push(JSON.parse(d.toString())));
      ws.once('open', () => resolve({ ws, msgs }));
      ws.once('error', reject);
    });

    // Trigger broadcast -> healthy receives it cleanly
    const c1 = await persistDelivery(DEMO_MATCH_ID, { type: 'dot' });
    tempSim.emitDelivery(c1);
    await waitForMessages(healthy.msgs, 1);
    expect(healthy.msgs[0].seq).toBe(1);

    // Heartbeat keeps healthy client alive across multiple intervals
    await new Promise((r) => setTimeout(r, 350));
    expect(healthy.ws.readyState).toBe(WebSocket.OPEN);

    // Graceful gateway close sends 1001 and clears rooms
    const closedPromise = new Promise((resolve) => {
      healthy.ws.once('close', (code) => resolve(code));
    });
    await tempGateway.close();
    const closeCode = await closedPromise;
    expect(closeCode).toBe(1001);
    expect(tempGateway.getStats().totalClients).toBe(0);

    await new Promise((resolve) => tempServer.close(resolve));
  });

  it('avoids redundant match upsert per tick, skips BallArchive lookup on hot replay, and records opt-in monotonic diagnostics', async () => {
    await getOrCreateDemoMatch();

    const diagnostics = createDeliveryDiagnostics({ maxSamples: 10 });
    const tempServer = http.createServer();
    const tempSim = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      diagnostics,
    });
    const tempGateway = createWebSocketGateway({
      server: tempServer,
      simulator: tempSim,
      heartbeatIntervalMs: 60000,
      diagnostics,
    });
    await new Promise((resolve) => tempServer.listen(0, '127.0.0.1', resolve));
    const port = tempServer.address().port;

    const client = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
      const msgs = [];
      ws.on('message', (d) => msgs.push(JSON.parse(d.toString())));
      ws.once('open', () => resolve({ ws, msgs }));
      ws.once('error', reject);
    });

    // Spy on Match.findOneAndUpdate: only persistDelivery (1 call/tick) should run, never getOrCreateDemoMatch upsert
    const matchUpdateSpy = vi.spyOn(Match, 'findOneAndUpdate');
    await tempSim.runSingleTick();
    await tempSim.runSingleTick();
    expect(matchUpdateSpy).toHaveBeenCalledTimes(2);

    await waitForMessages(client.msgs, 2);
    expect(client.msgs.map((m) => m.seq)).toEqual([1, 2]);

    // Hot contiguous replay must skip BallArchive.findOne completely
    const archiveFindSpy = vi.spyOn(BallArchive, 'findOne');
    const replayed = [];
    for await (const batch of iterateBallsSince(DEMO_MATCH_ID, 0, { maxSeq: 2, batchSize: 10 })) {
      replayed.push(...batch);
    }
    expect(replayed.map((b) => b.seq)).toEqual([1, 2]);
    expect(archiveFindSpy).not.toHaveBeenCalled();

    // Verify bounded, monotonic diagnostics summary (disabled by default when omitted)
    await new Promise((r) => setTimeout(r, 25));
    const summary = diagnostics.getSummary();
    expect(summary.tickPrepMs.count).toBe(2);
    expect(summary.persistenceMs.count).toBe(2);
    expect(summary.postCommitToBroadcastStartMs.count).toBe(2);
    expect(summary.broadcastLoopMs.count).toBe(2);
    expect(summary.sendCallbackMs.count).toBe(2);
    expect(summary.sendCallbackErrors).toBe(0);
    expect(summary.peakBufferedAmountBytes.count).toBe(2);
    expect(summary.note).toMatch(/NOT remote client receipt/i);

    diagnostics.stop();
    client.ws.close();
    await tempSim.stop();
    await tempGateway.close();
    await new Promise((resolve) => tempServer.close(resolve));
  });
});
