import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../src/app.js';
import User from '../src/models/User.js';
import Match from '../src/models/Match.js';
import Ball from '../src/models/Ball.js';
import BallArchive from '../src/models/BallArchive.js';
import SimulatorLease from '../src/models/SimulatorLease.js';
import { createInitialMatchState, applyDelivery } from '../src/services/cricket/index.js';
import { generateDeliveryOutcome } from '../src/services/deliveryGenerator.js';
import {
  DEMO_MATCH_ID,
  getBallsSince,
  getOrCreateDemoMatch,
  persistDelivery,
  startNextCycle,
} from '../src/services/matchPersistence.js';
import { acquireOrRenewLease, releaseLease } from '../src/services/simulatorLease.js';
import { MatchSimulator } from '../src/services/matchSimulator.js';
import { signAuthToken } from '../src/utils/jwt.js';

let replSet;
let replSetUri;
let originalJwtSecret;
let fanToken;
let adminToken;

const createSeededRng = (seedStart = 12345) => {
  let seed = seedStart;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
};

beforeAll(async () => {
  originalJwtSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');

  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    binary: { version: '8.0.15' },
  });
  replSetUri = replSet.getUri();
  await mongoose.connect(replSetUri, { dbName: 'krikbuzz_live_sim_test' });
  await User.syncIndexes();
  await Match.syncIndexes();
  await Ball.syncIndexes();
  await BallArchive.syncIndexes();
  await SimulatorLease.syncIndexes();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  await SimulatorLease.deleteMany({});
  await BallArchive.deleteMany({});
  await Ball.deleteMany({});
  await Match.deleteMany({});
  await User.deleteMany({});

  const hash = await bcrypt.hash('TestPass123!', 4);
  const fan = await User.create({
    name: 'Test Fan',
    email: 'fan@example.com',
    password: hash,
    role: 'fan',
  });
  const admin = await User.create({
    name: 'Test Admin',
    email: 'admin@example.com',
    password: hash,
    role: 'admin',
  });
  fanToken = signAuthToken(fan);
  adminToken = signAuthToken(admin);
});

afterAll(async () => {
  vi.restoreAllMocks();
  await mongoose.disconnect();
  if (replSet) {
    await replSet.stop();
  }
  if (originalJwtSecret === undefined) {
    delete process.env.JWT_SECRET;
  } else {
    process.env.JWT_SECRET = originalJwtSecret;
  }
});

describe('Delivery Generator', () => {
  it('generates valid outcomes across 500 balls respecting free hits and valid fielders', () => {
    const rng = createSeededRng(777);
    let state = createInitialMatchState();
    const seenTypes = new Set();

    for (let i = 0; i < 500; i += 1) {
      if (state.status === 'completed') {
        state = createInitialMatchState();
      }
      const outcome = generateDeliveryOutcome(state, { rng });
      seenTypes.add(outcome.type);

      if (state.currentInnings.freeHit) {
        expect(outcome.type).not.toBe('wicket');
      }

      if (outcome.type === 'wicket' && outcome.dismissalType === 'caught') {
        const bowlingTeam = state.teams[state.currentInnings.bowlingTeamCode];
        expect(bowlingTeam.players.some((p) => p.id === outcome.fielderId)).toBe(true);
      }

      // Scoring engine must accept every generated outcome
      const next = applyDelivery(state, outcome);
      state = next.state;
    }

    expect(seenTypes.has('dot')).toBe(true);
    expect(seenTypes.has('runs')).toBe(true);
    expect(seenTypes.has('wicket')).toBe(true);
    expect(seenTypes.has('wide')).toBe(true);
    expect(seenTypes.has('no_ball')).toBe(true);
  });

  it('rejects invalid RNG inputs', () => {
    const state = createInitialMatchState();
    expect(() => generateDeliveryOutcome(state, { rng: () => 1 })).toThrow();
    expect(() => generateDeliveryOutcome(state, { rng: () => -0.1 })).toThrow();
    expect(() => generateDeliveryOutcome(state, { rng: 'bad' })).toThrow();
  });
});

describe('Simulator Ownership Lease & Failover', () => {
  it('acquires, renews, rejects competing owner, fails over after expiry, and blocks stale writers', async () => {
    const t0 = new Date('2026-12-22T12:00:00.000Z');
    const a1 = await acquireOrRenewLease({
      leaseKey: 'simulator:demo',
      ownerId: 'node-a',
      durationMs: 5000,
      now: t0,
    });
    expect(a1.acquired).toBe(true);
    expect(a1.lease.fencingToken).toBe(1);

    // Competing owner blocked while lease active
    const bBlocked = await acquireOrRenewLease({
      leaseKey: 'simulator:demo',
      ownerId: 'node-b',
      durationMs: 5000,
      now: new Date(t0.getTime() + 1000),
    });
    expect(bBlocked.acquired).toBe(false);

    // Failover after expiry increments fencingToken
    const bFailover = await acquireOrRenewLease({
      leaseKey: 'simulator:demo',
      ownerId: 'node-b',
      durationMs: 5000,
      now: new Date(t0.getTime() + 6000),
    });
    expect(bFailover.acquired).toBe(true);
    expect(bFailover.lease.fencingToken).toBe(2);

    // Stale owner A must be rejected by transactional fencing guard
    await getOrCreateDemoMatch();
    await expect(
      persistDelivery(
        DEMO_MATCH_ID,
        { type: 'dot' },
        {
          lease: {
            leaseKey: 'simulator:demo',
            ownerId: 'node-a',
            fencingToken: 1,
          },
        }
      )
    ).rejects.toThrow(/lease lost/i);

    // Releasing as stale owner A must NOT delete owner B's lease
    expect(await releaseLease({ leaseKey: 'simulator:demo', ownerId: 'node-a' })).toBe(false);
    expect(await releaseLease({ leaseKey: 'simulator:demo', ownerId: 'node-b' })).toBe(true);
  });
});

describe('Continuous MatchSimulator Lifecycle', () => {
  it('prevents duplicate starts, prevents overlapping ticks, emits post-commit events, and cycles forever', async () => {
    await getOrCreateDemoMatch({ oversPerInnings: 1 });
    const sim = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      intervalMs: 400,
      rng: createSeededRng(42),
      // Force fast match completion with sixes
      weights: { dot: 0, single: 0, double: 0, triple: 0, four: 0, six: 100, wicket: 0, wide: 0, no_ball: 0 },
    });

    const deliveredSeqs = [];
    const cyclesStarted = [];
    sim.onDelivery((evt) => deliveredSeqs.push(evt.ball.seq));
    sim.onCycleStarted((m) => cyclesStarted.push(m.cycleId));

    expect(sim.start()).toBe(true);
    expect(sim.start()).toBe(false); // duplicate start ignored

    // Let it play through cycle 1 (6 + 6 = 12 balls tie with all sixes) into cycle 2
    const deadline = Date.now() + 10000;
    while (deliveredSeqs.length < 14 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }

    await sim.stop();

    expect(deliveredSeqs.length).toBeGreaterThanOrEqual(14);
    expect(deliveredSeqs).toEqual(Array.from({ length: deliveredSeqs.length }, (_, i) => i + 1));
    expect(cyclesStarted).toContain(2);

    // Ensure no timer continues after stop
    const seqAtStop = deliveredSeqs.length;
    await new Promise((r) => setTimeout(r, 600));
    expect(deliveredSeqs.length).toBe(seqAtStop);

    // Lease released cleanly on stop
    expect(await SimulatorLease.countDocuments({ leaseKey: 'simulator:demo' })).toBe(0);
  });

  it('recovers from transient DB error and resumes persisted state after restart', async () => {
    await getOrCreateDemoMatch();
    const sim = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      intervalMs: 2500,
      rng: createSeededRng(99),
    });

    await sim.runSingleTick();
    expect(await Ball.countDocuments({ matchId: DEMO_MATCH_ID })).toBe(1);

    const spy = vi.spyOn(Ball, 'create').mockRejectedValueOnce(new Error('Transient DB error'));
    await expect(sim.runSingleTick()).rejects.toThrow('Transient DB error');
    spy.mockRestore();

    // No lost/skipped sequence after failure
    expect(await Ball.countDocuments({ matchId: DEMO_MATCH_ID })).toBe(1);

    // Simulate restart (stop + disconnect + reconnect + new simulator instance)
    await sim.stop();
    await mongoose.disconnect();
    await mongoose.connect(replSetUri, { dbName: 'krikbuzz_live_sim_test' });

    const sim2 = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      intervalMs: 2500,
      rng: createSeededRng(100),
    });
    const res = await sim2.runSingleTick();
    expect(res.committed.ball.seq).toBe(2);
    await sim2.stop();
  });
});

describe('Match REST APIs & Replay', () => {
  it('serves GET /api/matches and GET /api/matches/demo consistently', async () => {
    await getOrCreateDemoMatch();
    await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 4 });
    await persistDelivery(DEMO_MATCH_ID, { type: 'wide' });

    const listRes = await request(app).get('/api/matches');
    expect(listRes.status).toBe(200);
    expect(listRes.body.matches).toHaveLength(1);
    const summary = listRes.body.matches[0];
    expect(summary).toMatchObject({
      id: 'demo',
      matchId: 'demo',
      format: 'T5',
      status: 'in_progress',
      cycleId: 1,
      lastSeq: 2,
      inningsNumber: 1,
      scoreboard: {
        runs: 5,
        wickets: 0,
        legalBalls: 1,
        totalDeliveries: 2,
        overs: '0.1',
      },
    });
    expect(summary).not.toHaveProperty('_id');

    const snapRes = await request(app).get('/api/matches/demo');
    expect(snapRes.status).toBe(200);
    expect(snapRes.body.match.lastSeq).toBe(2);
    expect(snapRes.body.match.state.currentInnings.remainingLegalBalls).toBe(29);
    expect(snapRes.body.recentBalls.map((b) => b.seq)).toEqual([1, 2]);
    expect(snapRes.body.match).not.toHaveProperty('_id');

    expect(summary.scoreboard.remainingLegalBalls).toBe(29);

    const missingRes = await request(app).get('/api/matches/unknown-id');
    expect(missingRes.status).toBe(404);
  });

  it('serves GET /api/matches/:id/balls across hot and archived storage with strict validation', async () => {
    await getOrCreateDemoMatch({ oversPerInnings: 1 });

    // Create 3 cycles so cycle 1 archives (seqs 1..8) and cycles 2+3 remain hot
    const finishCycle = async () => {
      for (let i = 0; i < 6; i += 1) {
        await persistDelivery(DEMO_MATCH_ID, { type: i === 0 ? 'runs' : 'dot', ...(i === 0 ? { runs: 6 } : {}) });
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

    // Default since omitted -> 0
    const allRes = await request(app).get('/api/matches/demo/balls');
    expect(allRes.status).toBe(200);
    expect(allRes.body.balls.map((b) => b.seq)).toEqual(
      Array.from({ length: 17 }, (_, i) => i + 1)
    );
    expect(allRes.body.balls[0]).not.toHaveProperty('_id');
    expect(allRes.body.balls[16].type).toBe('wide');

    // Intermediate since
    const midRes = await request(app).get('/api/matches/demo/balls?since=7');
    expect(midRes.status).toBe(200);
    expect(midRes.body.balls.map((b) => b.seq)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);

    // Caught up -> exact {"balls":[]}
    const caughtUpRes = await request(app).get('/api/matches/demo/balls?since=17');
    expect(caughtUpRes.status).toBe(200);
    expect(caughtUpRes.text).toBe('{"balls":[]}');

    // Invalid since values -> 400
    for (const bad of ['-1', '1.5', 'abc', '1e2', '', '999999999999999999999']) {
      const badRes = await request(app).get(`/api/matches/demo/balls?since=${encodeURIComponent(bad)}`);
      expect(badRes.status).toBe(400);
    }
    const arraySinceRes = await request(app).get('/api/matches/demo/balls?since=1&since=2');
    expect(arraySinceRes.status).toBe(400);

    // Unknown match -> 404
    const notFoundRes = await request(app).get('/api/matches/nope/balls?since=0');
    expect(notFoundRes.status).toBe(404);
  });

  it('enforces RBAC on POST /api/matches/:id/simulate and serializes concurrent admin + auto writes', async () => {
    await getOrCreateDemoMatch();

    // Unauthenticated -> 401
    const unauth = await request(app).post('/api/matches/demo/simulate');
    expect(unauth.status).toBe(401);

    // Fan -> 403
    const fan = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanToken}`);
    expect(fan.status).toBe(403);

    // Unknown match -> 404
    const missing = await request(app)
      .post('/api/matches/unknown/simulate')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(missing.status).toBe(404);

    // Admin succeeds and ignores arbitrary score/seq tampering
    const adminRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ seq: 999, runs: 100, score: 500 });
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.delivery.seq).toBe(1);
    expect(adminRes.body.match.lastSeq).toBe(1);
    expect(adminRes.body.match.scoreboard.runs).toBeLessThanOrEqual(7);

    // Concurrent admin requests + simulator tick serialize cleanly with no gaps/duplicates
    const sim = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      intervalMs: 2500,
      rng: createSeededRng(2026),
    });

    await Promise.all([
      request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${adminToken}`),
      request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${adminToken}`),
      request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${adminToken}`),
      sim.runSingleTick(),
    ]);
    await sim.stop();

    const balls = await getBallsSince(DEMO_MATCH_ID, 0);
    expect(balls.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5]);
  });
});
