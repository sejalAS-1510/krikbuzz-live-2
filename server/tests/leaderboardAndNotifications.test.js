import crypto from 'node:crypto';
import http from 'node:http';
import mongoose from 'mongoose';
import request from 'supertest';
import WebSocket from 'ws';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import app from '../src/app.js';
import User from '../src/models/User.js';
import Match from '../src/models/Match.js';
import Ball from '../src/models/Ball.js';
import BallArchive from '../src/models/BallArchive.js';
import Prediction from '../src/models/Prediction.js';
import SimulatorLease from '../src/models/SimulatorLease.js';
import { createInitialMatchState } from '../src/services/cricket/index.js';
import {
  DEMO_MATCH_ID,
  getOrCreateDemoMatch,
  persistDelivery,
  startNextCycle,
} from '../src/services/matchPersistence.js';
import { submitPrediction } from '../src/services/predictions/predictionService.js';
import {
  recoverPendingPredictions,
  settleOverPredictions,
  settlePredictionsForDelivery,
} from '../src/services/predictions/predictionSettlement.js';
import { getMatchLeaderboard } from '../src/services/predictions/leaderboardService.js';
import { createWebSocketGateway } from '../src/websocket/wsServer.js';

let replSet;
let httpServer;
let wsGateway;
let wsBaseUrl;
let originalJwtSecret;
let users;

const makeUser = (name, email) =>
  User.create({
    name,
    email,
    password: 'hashed-password-placeholder',
    role: 'fan',
  });

const openWsClient = (urlPath) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBaseUrl}${urlPath}`);
    const messages = [];
    ws.on('message', (data) => messages.push(JSON.parse(data.toString('utf8'))));
    ws.once('open', () => resolve({ ws, messages }));
    ws.once('error', reject);
  });

const waitForType = async (messages, type, timeoutMs = 4000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = messages.find((m) => m.type === type);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 25));
  }
  return null;
};

beforeAll(async () => {
  originalJwtSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');

  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    binary: { version: '8.0.15' },
  });
  await mongoose.connect(replSet.getUri(), { dbName: 'krikbuzz_live_leaderboard_test' });
  await User.syncIndexes();
  await Match.syncIndexes();
  await Ball.syncIndexes();
  await BallArchive.syncIndexes();
  await Prediction.syncIndexes();
  await SimulatorLease.syncIndexes();

  httpServer = http.createServer(app);
  wsGateway = createWebSocketGateway({ server: httpServer, heartbeatIntervalMs: 60000 });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  wsBaseUrl = `ws://127.0.0.1:${httpServer.address().port}`;
});

beforeEach(async () => {
  await SimulatorLease.deleteMany({});
  await Prediction.deleteMany({});
  await BallArchive.deleteMany({});
  await Ball.deleteMany({});
  await Match.deleteMany({});
  await User.deleteMany({});

  await getOrCreateDemoMatch();
  users = {
    aarav: await makeUser('Aarav', 'aarav.lb@example.com'),
    diya: await makeUser('Diya', 'diya.lb@example.com'),
    kabir: await makeUser('Kabir', 'kabir.lb@example.com'),
    zoya: await makeUser('Zoya', 'zoya.lb@example.com'),
  };
});

afterAll(async () => {
  await wsGateway.close();
  await new Promise((resolve) => httpServer.close(resolve));
  process.env.JWT_SECRET = originalJwtSecret;
  await mongoose.disconnect();
  if (replSet) {
    await replSet.stop();
  }
});

describe('Leaderboard REST API & Aggregation', () => {
  it('returns empty leaderboard publicly for a match with no results and 404 for unknown match', async () => {
    const emptyRes = await request(app).get('/api/matches/demo/leaderboard');
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.body.matchId).toBe('demo');
    expect(emptyRes.body.leaderboard).toEqual([]);
    expect(typeof emptyRes.body.version).toBe('number');

    const missingRes = await request(app).get('/api/matches/nonexistent/leaderboard');
    expect(missingRes.status).toBe(404);
  });

  it('aggregates exact/adjacent/miss points, excludes pending/void, hides private fields, and tie-breaks deterministically', async () => {
    const now = new Date();
    // Match isolation: create another match with a settled prediction that must NOT leak into demo
    const otherState = createInitialMatchState({ matchId: 'other-match' });
    await Match.create({
      matchId: 'other-match',
      cycleId: 1,
      lastSeq: 0,
      status: otherState.status,
      state: otherState,
    });
    await Prediction.create({
      matchId: 'other-match',
      cycleId: 1,
      userId: users.zoya._id,
      innings: 1,
      over: 1,
      bucket: '0-5',
      status: 'settled',
      actualRuns: 2,
      actualBucket: '0-5',
      points: 10,
      settledAt: now,
    });

    // Demo predictions:
    // - Aarav: 1 exact (+10) + 1 adjacent (+3) = 13 pts (2 picks, 1 exact)
    // - Diya:  1 exact (+10) + 1 miss (+0)     = 10 pts (2 picks, 1 exact)
    // - Kabir: 1 exact (+10)                   = 10 pts (1 pick, 1 exact) -> beats Diya on fewer picks!
    // - Zoya:  2 adjacent (+3, +3)             = 6 pts (plus 1 pending & 1 void excluded!)
    await Prediction.insertMany([
      { matchId: 'demo', cycleId: 1, userId: users.aarav._id, innings: 1, over: 1, bucket: '0-5', status: 'settled', actualRuns: 3, actualBucket: '0-5', points: 10, settledAt: now },
      { matchId: 'demo', cycleId: 1, userId: users.aarav._id, innings: 1, over: 2, bucket: '0-5', status: 'settled', actualRuns: 7, actualBucket: '6-10', points: 3, settledAt: now },
      { matchId: 'demo', cycleId: 1, userId: users.diya._id, innings: 1, over: 1, bucket: '0-5', status: 'settled', actualRuns: 3, actualBucket: '0-5', points: 10, settledAt: now },
      { matchId: 'demo', cycleId: 1, userId: users.diya._id, innings: 1, over: 2, bucket: '11+', status: 'settled', actualRuns: 3, actualBucket: '0-5', points: 0, settledAt: now },
      { matchId: 'demo', cycleId: 1, userId: users.kabir._id, innings: 1, over: 1, bucket: '0-5', status: 'settled', actualRuns: 3, actualBucket: '0-5', points: 10, settledAt: now },
      { matchId: 'demo', cycleId: 1, userId: users.zoya._id, innings: 1, over: 1, bucket: '6-10', status: 'settled', actualRuns: 3, actualBucket: '0-5', points: 3, settledAt: now },
      { matchId: 'demo', cycleId: 1, userId: users.zoya._id, innings: 1, over: 2, bucket: '6-10', status: 'settled', actualRuns: 12, actualBucket: '11+', points: 3, settledAt: now },
      { matchId: 'demo', cycleId: 1, userId: users.zoya._id, innings: 1, over: 3, bucket: '0-5', status: 'pending' },
      { matchId: 'demo', cycleId: 1, userId: users.zoya._id, innings: 2, over: 5, bucket: '11+', status: 'void', settledAt: now },
    ]);

    const res = await request(app).get('/api/matches/demo/leaderboard');
    expect(res.status).toBe(200);
    expect(res.body.leaderboard).toEqual([
      { rank: 1, userId: users.aarav._id.toString(), name: 'Aarav', totalPoints: 13, predictionCount: 2, correctCount: 1 },
      { rank: 2, userId: users.kabir._id.toString(), name: 'Kabir', totalPoints: 10, predictionCount: 1, correctCount: 1 },
      { rank: 3, userId: users.diya._id.toString(), name: 'Diya', totalPoints: 10, predictionCount: 2, correctCount: 1 },
      { rank: 4, userId: users.zoya._id.toString(), name: 'Zoya', totalPoints: 6, predictionCount: 2, correctCount: 0 },
    ]);

    // Ensure zero private data is exposed
    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain('email');
    expect(raw).not.toContain('password');
    expect(raw).not.toContain('@example.com');
  });

  it('accumulates points across match cycles and never duplicates on repeated settlement', async () => {
    await submitPrediction({ matchId: DEMO_MATCH_ID, userId: users.aarav._id.toString(), input: { innings: 1, over: 1, bucket: '0-5' } });
    for (let i = 0; i < 30; i += 1) await persistDelivery(DEMO_MATCH_ID, { type: 'dot' });
    await settleOverPredictions({ matchId: DEMO_MATCH_ID, cycleId: 1, innings: 1, over: 1, actualRuns: 0 });
    // Re-run settlement -> must NOT double-count
    await settleOverPredictions({ matchId: DEMO_MATCH_ID, cycleId: 1, innings: 1, over: 1, actualRuns: 0 });

    // Finish cycle 1 and roll over to cycle 2
    await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 1 });
    await startNextCycle(DEMO_MATCH_ID, { autoArchive: false });

    await submitPrediction({ matchId: DEMO_MATCH_ID, userId: users.aarav._id.toString(), input: { innings: 1, over: 1, bucket: '6-10' } });
    let last;
    for (let i = 0; i < 6; i += 1) last = await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 1 });
    await settlePredictionsForDelivery(last);

    const lb = await getMatchLeaderboard(DEMO_MATCH_ID);
    expect(lb.leaderboard).toHaveLength(1);
    expect(lb.leaderboard[0]).toMatchObject({
      rank: 1,
      name: 'Aarav',
      totalPoints: 20,
      predictionCount: 2,
      correctCount: 2,
    });
  });
});

describe('Real-Time Settlement & Leaderboard WebSocket Events', () => {
  it('broadcasts predictions_settled and leaderboard_update to multiple clients without private records or ball regressions', async () => {
    const c1 = await openWsClient('/ws?matchId=demo&since=0');
    const c2 = await openWsClient('/ws?matchId=demo&since=0');

    try {
      await submitPrediction({
        matchId: DEMO_MATCH_ID,
        userId: users.aarav._id.toString(),
        input: { innings: 1, over: 1, bucket: '6-10' },
      });

      let lastCommitted;
      for (let i = 0; i < 6; i += 1) {
        lastCommitted = await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 1 });
        wsGateway.broadcastBall(lastCommitted);
      }

      // First verify ball messages stayed intact with type="ball"
      const ballMsg = await waitForType(c1.messages, 'ball');
      expect(ballMsg.seq).toBe(1);

      await settlePredictionsForDelivery(lastCommitted);

      const settled1 = await waitForType(c1.messages, 'predictions_settled');
      const settled2 = await waitForType(c2.messages, 'predictions_settled');
      expect(settled1).toMatchObject({
        type: 'predictions_settled',
        matchId: 'demo',
        cycleId: 1,
        innings: 1,
        over: 1,
      });
      expect(settled2).toMatchObject({
        type: 'predictions_settled',
        matchId: 'demo',
      });
      // Must NOT expose private prediction details
      expect(settled1.bucket).toBeUndefined();
      expect(settled1.userId).toBeUndefined();
      expect(settled1.points).toBeUndefined();

      const lb1 = await waitForType(c1.messages, 'leaderboard_update');
      const lb2 = await waitForType(c2.messages, 'leaderboard_update');
      expect(lb1.leaderboard[0]).toMatchObject({
        rank: 1,
        name: 'Aarav',
        totalPoints: 10,
        predictionCount: 1,
        correctCount: 1,
      });
      expect(lb2.version).toBe(lb1.version);

      // Re-running settlement changes 0 docs -> NO duplicate broadcasts
      const countBefore = c1.messages.length;
      await settlePredictionsForDelivery(lastCommitted);
      await new Promise((r) => setTimeout(r, 100));
      expect(c1.messages.length).toBe(countBefore);
    } finally {
      c1.ws.close();
      c2.ws.close();
    }
  });

  it('broadcasts settlement & leaderboard events after recovery settlement', async () => {
    const client = await openWsClient('/ws?matchId=demo&since=0');

    try {
      await submitPrediction({
        matchId: DEMO_MATCH_ID,
        userId: users.kabir._id.toString(),
        input: { innings: 1, over: 1, bucket: '0-5' },
      });

      // Finish over 1 without immediate settlement (simulating crash)
      for (let i = 0; i < 6; i += 1) {
        await persistDelivery(DEMO_MATCH_ID, { type: 'dot' });
      }

      const recovery = await recoverPendingPredictions(DEMO_MATCH_ID);
      expect(recovery.settledCount).toBe(1);

      const settledMsg = await waitForType(client.messages, 'predictions_settled');
      const lbMsg = await waitForType(client.messages, 'leaderboard_update');
      expect(settledMsg).toMatchObject({ innings: 1, over: 1 });
      expect(lbMsg.leaderboard[0]).toMatchObject({
        rank: 1,
        name: 'Kabir',
        totalPoints: 10,
      });
    } finally {
      client.ws.close();
    }
  });
});
