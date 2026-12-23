import crypto from 'node:crypto';
import http from 'node:http';
import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import request from 'supertest';
import WebSocket from 'ws';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../src/app.js';
import Ball from '../src/models/Ball.js';
import BallArchive from '../src/models/BallArchive.js';
import ChatMessage from '../src/models/ChatMessage.js';
import Match from '../src/models/Match.js';
import Prediction from '../src/models/Prediction.js';
import SimulatorLease from '../src/models/SimulatorLease.js';
import User from '../src/models/User.js';
import {
  DEMO_MATCH_ID,
  getOrCreateDemoMatch,
  persistDelivery,
  startNextCycle,
} from '../src/services/matchPersistence.js';
import { demoSimulator } from '../src/services/matchSimulator.js';
import { chatRateLimiter } from '../src/services/chat/chatRateLimiter.js';
import * as cloudflareClient from '../src/services/ai/cloudflareClient.js';
import { commentaryWorker } from '../src/services/ai/commentaryWorker.js';
import { createWebSocketGateway } from '../src/websocket/wsServer.js';
import { signAuthToken } from '../src/utils/jwt.js';

const DUMMY_SECRET = crypto.randomBytes(32).toString('hex');

const assertNoSecrets = (payload, label) => {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  expect(serialized, `${label} leaked password hash`).not.toMatch(/\$2[aby]\$\d{2}\$/);
  expect(serialized, `${label} leaked JWT secret`).not.toContain(DUMMY_SECRET);
  expect(serialized, `${label} leaked password key`).not.toMatch(/"password"\s*:/i);
};

const openWs = (wsBaseUrl, pathAndQuery) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBaseUrl}${pathAndQuery}`);
    const events = [];
    ws.on('message', (raw) => {
      events.push(JSON.parse(raw.toString('utf8')));
    });
    ws.once('open', () => resolve({ ws, events }));
    ws.once('error', reject);
  });

const waitFor = async (predicate, timeoutMs = 4000) => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe('Task 20 — Mandatory India AI Open Competition Contract Verification', () => {
  let replSet;
  let httpServer;
  let wsGateway;
  let baseUrl;
  let wsBaseUrl;
  let origJwtSecret;

  beforeAll(async () => {
    origJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = DUMMY_SECRET;

    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
      binary: { version: '8.0.15' },
    });
    await mongoose.connect(replSet.getUri(), { dbName: 'krikbuzz_contract_task20' });
    await Promise.all([
      User.syncIndexes(),
      Match.syncIndexes(),
      Ball.syncIndexes(),
      BallArchive.syncIndexes(),
      SimulatorLease.syncIndexes(),
      Prediction.syncIndexes(),
      ChatMessage.syncIndexes(),
    ]);

    httpServer = http.createServer(app);
    wsGateway = createWebSocketGateway({
      server: httpServer,
      simulator: demoSimulator,
      heartbeatIntervalMs: 60000,
    });
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = httpServer.address().port;
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}`;
  }, 60000);

  beforeEach(async () => {
    vi.restoreAllMocks();
    chatRateLimiter.clear?.();
    if (typeof chatRateLimiter.buckets?.clear === 'function') {
      chatRateLimiter.buckets.clear();
    }
    await Promise.all([
      ChatMessage.deleteMany({}),
      Prediction.deleteMany({}),
      SimulatorLease.deleteMany({}),
      BallArchive.deleteMany({}),
      Ball.deleteMany({}),
      Match.deleteMany({}),
      User.deleteMany({}),
    ]);
    await getOrCreateDemoMatch({ oversPerInnings: 2 });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await demoSimulator.stop();
    if (wsGateway) await wsGateway.close();
    if (httpServer?.listening) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    if (replSet) await replSet.stop();
    if (origJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = origJwtSecret;
  }, 60000);

  it('satisfies exact health, auth, RBAC, and simulate contracts without leaking secrets', async () => {
    // 1. GET /api/health -> exact {"status":"ok"}
    const health = await request(baseUrl).get('/api/health');
    expect(health.status).toBe(200);
    expect(Object.keys(health.body)).toEqual(['status']);
    expect(health.body).toEqual({ status: 'ok' });

    // 2. POST /api/auth/signup -> {token, user}; cannot self-assign admin
    const signup = await request(baseUrl).post('/api/auth/signup').send({
      name: 'Contract Fan',
      email: 'contract-fan@example.invalid',
      password: 'Password123!',
      role: 'admin',
    });
    expect(signup.status).toBe(201);
    expect(Object.keys(signup.body).sort()).toEqual(['token', 'user']);
    expect(signup.body.user.role).toBe('fan');
    assertNoSecrets(signup.body, 'signup');

    // 3. POST /api/auth/login -> {token, user}
    const login = await request(baseUrl).post('/api/auth/login').send({
      email: 'contract-fan@example.invalid',
      password: 'Password123!',
    });
    expect(login.status).toBe(200);
    expect(Object.keys(login.body).sort()).toEqual(['token', 'user']);
    expect(typeof login.body.token).toBe('string');
    assertNoSecrets(login.body, 'login');
    const fanToken = login.body.token;

    // 4. GET /api/matches -> includes always-live "demo"
    const matches = await request(baseUrl).get('/api/matches');
    expect(matches.status).toBe(200);
    expect(matches.body.matches.some((m) => m.id === 'demo' && m.matchId === 'demo')).toBe(true);
    assertNoSecrets(matches.body, 'matches');

    // 11. POST /api/matches/:id/simulate -> admin only
    const unauthSim = await request(baseUrl).post('/api/matches/demo/simulate');
    expect(unauthSim.status).toBe(401);

    const fanSim = await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanToken}`);
    expect(fanSim.status).toBe(403);

    const admin = await User.create({
      name: 'Contract Admin',
      email: 'contract-admin@example.invalid',
      password: await bcrypt.hash('AdminPass123!', 4),
      role: 'admin',
    });
    const adminToken = signAuthToken(admin);

    const adminSim = await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminSim.status).toBe(200);
    expect(adminSim.body.delivery.seq).toBe(1);
    assertNoSecrets(adminSim.body, 'simulate');
  });

  it('enforces prediction, leaderboard, chat moderation/rate-limit, ask, replay, and WS contracts in one flow', async () => {
    const aiSpy = vi.spyOn(cloudflareClient, 'runCloudflareAI').mockImplementation(async ({ messages }) => {
      const sys = messages[0]?.content || '';
      const usr = messages[1]?.content || '';
      if (/ALLOW|BLOCK/i.test(sys)) {
        return { text: /idiot|abuse/i.test(usr) ? 'BLOCK' : 'ALLOW', status: 200, durationMs: 5 };
      }
      if (/untrusted_question/i.test(usr)) {
        if (/top scorer/i.test(usr)) {
          return { text: '{"intent":"top_scorer","player":null,"innings":null}', status: 200, durationMs: 5 };
        }
        return { text: '{"intent":"unsupported","player":null,"innings":null}', status: 200, durationMs: 5 };
      }
      return { text: '{"intent":"unsupported","player":null,"innings":null}', status: 200, durationMs: 5 };
    });

    const fan1Signup = await request(baseUrl).post('/api/auth/signup').send({
      name: 'Fan One',
      email: 'fan1-c20@example.invalid',
      password: 'Password123!',
    });
    const fan2Signup = await request(baseUrl).post('/api/auth/signup').send({
      name: 'Fan Two',
      email: 'fan2-c20@example.invalid',
      password: 'Password123!',
    });
    const fan1Token = fan1Signup.body.token;
    const fan2Token = fan2Signup.body.token;

    // Seed an earlier archived cycle (cycle 1 -> cycle 2 -> cycle 3 so cycle 1 archives)
    const playShortCycle = async () => {
      for (let i = 0; i < 12; i += 1) {
        await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 1 });
      }
      for (let i = 0; i < 3; i += 1) {
        await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 6 });
      }
    };
    await playShortCycle();
    await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 2 });
    await playShortCycle();
    await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 2 });
    expect(await BallArchive.countDocuments({ matchId: 'demo' })).toBe(1);

    const beforeDoc = await Match.findOne({ matchId: 'demo' }).lean();
    const boundarySeq = beforeDoc.lastSeq; // fresh cycle 3, 0 balls bowled yet

    // 5. REST replay across archived + hot + cycle boundaries
    const replayRes = await request(baseUrl).get('/api/matches/demo/balls?since=0');
    expect(replayRes.status).toBe(200);
    expect(Object.keys(replayRes.body)).toEqual(['balls']);
    expect(replayRes.body.balls.map((b) => b.seq)).toEqual(
      Array.from({ length: boundarySeq }, (_, i) => i + 1)
    );
    assertNoSecrets(replayRes.body, 'balls');

    // 6. WS client connects with missed history (since = boundarySeq - 5)
    const wsClient = await openWs(wsBaseUrl, `/ws?matchId=demo&since=${boundarySeq - 5}`);
    await waitFor(() => wsClient.events.filter((e) => e.type === 'ball').length >= 5);

    // 7. Predictions: exact "0-5", "6-10", "11+", unauth 401, concurrent duplicate 409
    const unauthPred = await request(baseUrl)
      .post('/api/matches/demo/predictions')
      .send({ innings: 1, over: 1, bucket: '6-10' });
    expect(unauthPred.status).toBe(401);

    const badBucket = await request(baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan1Token}`)
      .send({ innings: 1, over: 1, bucket: '5-9' });
    expect(badBucket.status).toBe(400);

    const [dupA, dupB] = await Promise.all([
      request(baseUrl)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan1Token}`)
        .send({ innings: 1, over: 1, bucket: '6-10' }),
      request(baseUrl)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fan1Token}`)
        .send({ innings: 1, over: 1, bucket: '6-10' }),
    ]);
    expect([dupA.status, dupB.status].sort()).toEqual([201, 409]);

    const fan2Pred = await request(baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan2Token}`)
      .send({ innings: 1, over: 1, bucket: '11+' });
    expect(fan2Pred.status).toBe(201);

    const fan3Signup = await request(baseUrl).post('/api/auth/signup').send({
      name: 'Fan Three',
      email: 'fan3-c20@example.invalid',
      password: 'Password123!',
    });
    const fan3Token = fan3Signup.body.token;

    // First delivery = wide -> locks over 1 immediately even for a fan with no prior pick!
    const w1 = await persistDelivery(DEMO_MATCH_ID, { type: 'wide' });
    demoSimulator.emitDelivery(w1);

    // Interleave a non-ball commentary event and confirm ball sequencing stays untouched
    commentaryWorker.emitCommentary({
      matchId: 'demo',
      cycleId: w1.ball.cycleId,
      seq: w1.ball.seq,
      commentary: 'Wide ball to start the over.',
    });

    const lockedCheck = await request(baseUrl)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan3Token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(lockedCheck.status).toBe(409);

    // Complete over 1: 1 (wide) + 4 + 1 + 1 + 1 + 0 + 0 = 8 runs -> bucket "6-10"
    // Expected: Fan One ("6-10") = 10 pts (exact), Fan Two ("11+") = 3 pts (adjacent)
    const outcomes = [
      { type: 'runs', runs: 4 },
      { type: 'runs', runs: 1 },
      { type: 'runs', runs: 1 },
      { type: 'runs', runs: 1 },
      { type: 'dot' },
      { type: 'dot' },
    ];
    for (const o of outcomes) {
      const committed = await persistDelivery(DEMO_MATCH_ID, o);
      demoSimulator.emitDelivery(committed);
      if (committed.ball.isOverComplete) {
        const { settlePredictionsForDelivery } = await import(
          '../src/services/predictions/predictionSettlement.js'
        );
        await settlePredictionsForDelivery(committed);
      }
    }

    // 8. Leaderboard REST + WS live updates
    const lb = await request(baseUrl).get('/api/matches/demo/leaderboard');
    expect(lb.status).toBe(200);
    expect(lb.body.leaderboard.map((e) => ({ name: e.name, pts: e.totalPoints }))).toEqual([
      { name: 'Fan One', pts: 10 },
      { name: 'Fan Two', pts: 3 },
    ]);
    assertNoSecrets(lb.body, 'leaderboard');

    // 9. Chat: 422 blocked (not persisted/broadcast), 5/10s -> 6th returns 429
    const blockedChat = await request(baseUrl)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fan1Token}`)
      .send({ text: 'you are an idiot' });
    expect(blockedChat.status).toBe(422);
    expect(await ChatMessage.countDocuments({ matchId: 'demo' })).toBe(0);

    // 1st slot was consumed by blockedChat (rate limit runs BEFORE moderation to save AI quota)
    const statuses = [];
    for (let i = 0; i < 5; i += 1) {
      const r = await request(baseUrl)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fan1Token}`)
        .send({ text: `Great cricket shot ${i + 1}!` });
      statuses.push(r.status);
    }
    expect(statuses).toEqual([201, 201, 201, 201, 429]);
    expect(await ChatMessage.countDocuments({ matchId: 'demo' })).toBe(4);

    // 10. Ask the Match -> exact {"answer":"..."} grounded in DB, refuses unsupported
    const askTop = await request(baseUrl)
      .post('/api/matches/demo/ask')
      .send({ question: 'Who is the top scorer?' });
    expect(askTop.status).toBe(200);
    expect(Object.keys(askTop.body)).toEqual(['answer']);
    expect(askTop.body.answer).toContain('Aarav Sharma');
    expect(askTop.body.answer).toContain('6 runs');
    expect(askTop.body.answer).toContain('1 four');
    assertNoSecrets(askTop.body, 'ask-top');

    const askUnsupported = await request(baseUrl)
      .post('/api/matches/demo/ask')
      .send({ question: 'Who will win this match?' });
    expect(askUnsupported.status).toBe(200);
    expect(Object.keys(askUnsupported.body)).toEqual(['answer']);
    expect(askUnsupported.body.answer).toMatch(/can only answer/i);

    // Wait for interleaved WS events and assert strict ball seq integrity
    await waitFor(
      () =>
        wsClient.events.filter((e) => e.type === 'ball').length === 12 &&
        wsClient.events.some((e) => e.type === 'leaderboard_update') &&
        wsClient.events.some((e) => e.type === 'chat_message') &&
        wsClient.events.some((e) => e.type === 'commentary')
    );

    const ballEvents = wsClient.events.filter((e) => e.type === 'ball');
    expect(ballEvents.map((e) => e.seq)).toEqual(
      Array.from({ length: 12 }, (_, i) => boundarySeq - 4 + i)
    );
    expect(wsClient.events.some((e) => e.type === 'predictions_settled')).toBe(true);
    expect(wsClient.events.some((e) => e.type === 'leaderboard_update')).toBe(true);
    expect(wsClient.events.some((e) => e.type === 'chat_message')).toBe(true);
    expect(wsClient.events.some((e) => e.type === 'commentary')).toBe(true);
    // Blocked chat text must never appear on WS
    expect(JSON.stringify(wsClient.events)).not.toContain('you are an idiot');
    assertNoSecrets(wsClient.events, 'ws-events');
    expect(aiSpy).toHaveBeenCalled();

    wsClient.ws.close();
  });
});
