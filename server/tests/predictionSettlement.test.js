import crypto from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../src/app.js';
import User from '../src/models/User.js';
import Match from '../src/models/Match.js';
import Ball from '../src/models/Ball.js';
import BallArchive from '../src/models/BallArchive.js';
import Prediction from '../src/models/Prediction.js';
import SimulatorLease from '../src/models/SimulatorLease.js';
import {
  DEMO_MATCH_ID,
  getOrCreateDemoMatch,
  persistDelivery,
  startNextCycle,
} from '../src/services/matchPersistence.js';
import { MatchSimulator } from '../src/services/matchSimulator.js';
import { submitPrediction } from '../src/services/predictions/predictionService.js';
import {
  recoverPendingPredictions,
  settleOverPredictions,
  settlePredictionsForDelivery,
} from '../src/services/predictions/predictionSettlement.js';
import { signAuthToken } from '../src/utils/jwt.js';

let replSet;
let originalJwtSecret;
let users;
let adminToken;

const makeUser = async (idx, role = 'fan') =>
  User.create({
    name: `Fan ${idx}`,
    email: `fan${idx}.settle@example.com`,
    password: 'hashed-password-placeholder',
    role,
  });

const waitForSimulatorSettlement = async (sim) => {
  if (sim.inFlightSettlement) {
    await sim.inFlightSettlement;
  }
};

beforeAll(async () => {
  originalJwtSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');

  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    binary: { version: '8.0.15' },
  });
  await mongoose.connect(replSet.getUri(), { dbName: 'krikbuzz_live_prediction_settle_test' });
  await User.syncIndexes();
  await Match.syncIndexes();
  await Ball.syncIndexes();
  await BallArchive.syncIndexes();
  await Prediction.syncIndexes();
  await SimulatorLease.syncIndexes();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  await SimulatorLease.deleteMany({});
  await Prediction.deleteMany({});
  await BallArchive.deleteMany({});
  await Ball.deleteMany({});
  await Match.deleteMany({});
  await User.deleteMany({});

  await getOrCreateDemoMatch();
  users = [await makeUser(1), await makeUser(2), await makeUser(3)];
  const admin = await makeUser(99, 'admin');
  adminToken = signAuthToken(admin);
});

afterAll(async () => {
  vi.restoreAllMocks();
  process.env.JWT_SECRET = originalJwtSecret;
  await mongoose.disconnect();
  if (replSet) {
    await replSet.stop();
  }
});

describe('Automatic Prediction Scoring & Settlement', () => {
  it('settles exact (10), adjacent (3), and incorrect (0) predictions across multiple fans including extras', async () => {
    // 3 fans predict over 1 before any delivery
    await submitPrediction({
      matchId: DEMO_MATCH_ID,
      userId: users[0]._id.toString(),
      input: { innings: 1, over: 1, bucket: '6-10' }, // exact (8 runs) -> 10
    });
    await submitPrediction({
      matchId: DEMO_MATCH_ID,
      userId: users[1]._id.toString(),
      input: { innings: 1, over: 1, bucket: '0-5' }, // adjacent -> 3
    });
    await submitPrediction({
      matchId: DEMO_MATCH_ID,
      userId: users[2]._id.toString(),
      input: { innings: 1, over: 1, bucket: '11+' }, // adjacent -> 3
    });

    // Over 1 with extras pushing bucket from 0-5 (5 bat) to 6-10 (8 total): 4, wide(1), no-ball(1+0), 1, 0, 0, 0, 1
    // Wait: make it 4 + wide(1) + no-ball(1) + 0 + 0 + 0 + 0 + 0 = 6 total (5 bat + 2 extras = 6? -> 4+1+1 = 6!)
    const outcomes = [
      { type: 'runs', runs: 4 },
      { type: 'wide' }, // +1 extra
      { type: 'no_ball', batRuns: 0 }, // +1 extra
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' }, // 6th legal ball: total = 6 runs -> bucket '6-10' (without extras it would be '0-5')
    ];

    let lastCommitted = null;
    for (const o of outcomes) {
      lastCommitted = await persistDelivery(DEMO_MATCH_ID, o);
    }
    expect(lastCommitted.ball.isOverComplete).toBe(true);
    expect(lastCommitted.ball.completedOverRuns).toBe(6);

    const settlement = await settlePredictionsForDelivery(lastCommitted);
    expect(settlement.settledCount).toBe(3);

    const docs = await Prediction.find({ matchId: DEMO_MATCH_ID, cycleId: 1, innings: 1, over: 1 })
      .sort({ userId: 1 })
      .lean();
    const byUser = new Map(docs.map((d) => [d.userId.toString(), d]));

    expect(byUser.get(users[0]._id.toString())).toMatchObject({
      status: 'settled',
      actualRuns: 6,
      actualBucket: '6-10',
      points: 10,
    });
    expect(byUser.get(users[1]._id.toString())).toMatchObject({
      status: 'settled',
      actualRuns: 6,
      actualBucket: '6-10',
      points: 3,
    });
    expect(byUser.get(users[2]._id.toString())).toMatchObject({
      status: 'settled',
      actualRuns: 6,
      actualBucket: '6-10',
      points: 3,
    });
    expect(byUser.get(users[0]._id.toString()).settledAt).toBeInstanceOf(Date);
  });

  it('awards 0 points for non-adjacent miss (0-5 vs 11+)', async () => {
    await submitPrediction({
      matchId: DEMO_MATCH_ID,
      userId: users[0]._id.toString(),
      input: { innings: 1, over: 1, bucket: '0-5' },
    });

    // 6 + 6 + 0 + 0 + 0 + 0 = 12 runs ('11+')
    const balls = [
      { type: 'runs', runs: 6 },
      { type: 'runs', runs: 6 },
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' },
    ];
    let committed;
    for (const o of balls) committed = await persistDelivery(DEMO_MATCH_ID, o);
    await settlePredictionsForDelivery(committed);

    const pred = await Prediction.findOne({ userId: users[0]._id }).lean();
    expect(pred).toMatchObject({
      status: 'settled',
      actualRuns: 12,
      actualBucket: '11+',
      points: 0,
    });
  });

  it('settles automatically during continuous MatchSimulator ticks', async () => {
    await submitPrediction({
      matchId: DEMO_MATCH_ID,
      userId: users[0]._id.toString(),
      input: { innings: 1, over: 1, bucket: '0-5' },
    });

    const sim = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      intervalMs: 1000,
      deliveryGenerator: () => ({ type: 'runs', runs: 1 }), // 6 runs in over 1 -> '6-10' (adjacent -> 3 pts)
    });

    for (let i = 0; i < 6; i += 1) {
      await sim.runSingleTick();
    }
    await waitForSimulatorSettlement(sim);
    await sim.stop();

    const pred = await Prediction.findOne({ userId: users[0]._id }).lean();
    expect(pred).toMatchObject({
      status: 'settled',
      actualRuns: 6,
      actualBucket: '6-10',
      points: 3,
    });
  });

  it('settles partial over on early chase and voids predictions for never-started overs', async () => {
    // Score 10 runs in innings 1 over 1, then all-out / dot rest -> target 11
    // Finish innings 1 (29 dots + 1 six + 4)
    for (let i = 0; i < 29; i += 1) {
      await persistDelivery(DEMO_MATCH_ID, { type: 'dot' });
    }
    // Now in innings 1 over 5 (started) -> predict innings 2 over 1!
    await submitPrediction({
      matchId: DEMO_MATCH_ID,
      userId: users[0]._id.toString(),
      input: { innings: 2, over: 1, bucket: '11+' },
    });
    await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 6 }); // completes innings 1, target = 7

    // Seed a pending prediction for innings 2 over 2 (which will never start due to early chase)
    await Prediction.create({
      matchId: DEMO_MATCH_ID,
      cycleId: 1,
      userId: users[1]._id,
      innings: 2,
      over: 2,
      bucket: '6-10',
      status: 'pending',
    });

    // Chase target 7 in 2 balls (6 + 6 = 12 runs, partial over 1 ends match mid-over)
    await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 6 });
    const winning = await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 6 });
    expect(winning.ball.isOverComplete).toBe(false);
    expect(winning.ball.isInningsComplete).toBe(true);
    expect(winning.ball.overRuns).toBe(12);

    const outcome = await settlePredictionsForDelivery(winning);
    expect(outcome.settledCount).toBe(1);
    expect(outcome.voidedCount).toBe(1);

    const settledPred = await Prediction.findOne({ userId: users[0]._id }).lean();
    expect(settledPred).toMatchObject({
      status: 'settled',
      actualRuns: 12,
      actualBucket: '11+',
      points: 10,
    });

    const voidPred = await Prediction.findOne({ userId: users[1]._id }).lean();
    expect(voidPred).toMatchObject({
      status: 'void',
      actualRuns: null,
      actualBucket: null,
      points: 0,
    });
    expect(voidPred.settledAt).toBeInstanceOf(Date);
  });

  it('settles partial over when innings ends all-out mid-over and voids future overs', async () => {
    // 9 wickets down in over 2: 6 dots (over 1), then 3 wickets (over 2.3) + 6 wickets in over 1? No, 6 wickets over 1, 3 wickets over 2.
    await submitPrediction({
      matchId: DEMO_MATCH_ID,
      userId: users[0]._id.toString(),
      input: { innings: 1, over: 1, bucket: '0-5' },
    });
    for (let i = 0; i < 6; i += 1) {
      await persistDelivery(DEMO_MATCH_ID, { type: 'wicket', dismissalType: 'bowled' });
    }
    // Over 2 starts: predict over 2? Already unstarted, so predict over 2 (6-10)
    await submitPrediction({
      matchId: DEMO_MATCH_ID,
      userId: users[1]._id.toString(),
      input: { innings: 1, over: 2, bucket: '0-5' },
    });
    // Over 3 never starts (will be voided)
    await Prediction.create({
      matchId: DEMO_MATCH_ID,
      cycleId: 1,
      userId: users[2]._id,
      innings: 1,
      over: 3,
      bucket: '6-10',
      status: 'pending',
    });

    await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 4 });
    await persistDelivery(DEMO_MATCH_ID, { type: 'wicket', dismissalType: 'bowled' });
    await persistDelivery(DEMO_MATCH_ID, { type: 'wicket', dismissalType: 'bowled' });
    await persistDelivery(DEMO_MATCH_ID, { type: 'wicket', dismissalType: 'bowled' });
    const allOut = await persistDelivery(DEMO_MATCH_ID, { type: 'wicket', dismissalType: 'bowled' });
    expect(allOut.ball.isInningsComplete).toBe(true);
    expect(allOut.ball.isOverComplete).toBe(false);
    expect(allOut.ball.overRuns).toBe(4);

    await settlePredictionsForDelivery(allOut);

    const p2 = await Prediction.findOne({ userId: users[1]._id }).lean();
    expect(p2).toMatchObject({ status: 'settled', actualRuns: 4, actualBucket: '0-5', points: 10 });
    const p3 = await Prediction.findOne({ userId: users[2]._id }).lean();
    expect(p3).toMatchObject({ status: 'void', points: 0 });
  });

  it('prevents duplicate scoring across repeated and concurrent settlement calls', async () => {
    await submitPrediction({
      matchId: DEMO_MATCH_ID,
      userId: users[0]._id.toString(),
      input: { innings: 1, over: 1, bucket: '6-10' },
    });

    for (let i = 0; i < 6; i += 1) {
      await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 1 });
    }

    const runs = await Promise.all(
      Array.from({ length: 5 }, () =>
        settleOverPredictions({
          matchId: DEMO_MATCH_ID,
          cycleId: 1,
          innings: 1,
          over: 1,
          actualRuns: 6,
        })
      )
    );

    const totalModified = runs.reduce((sum, r) => sum + r.settledCount, 0);
    expect(totalModified).toBe(1);

    const pred = await Prediction.findOne({ userId: users[0]._id }).lean();
    expect(pred.points).toBe(10);
    expect(pred.status).toBe('settled');
  });

  it('recovers missed settlements after a restart, including across cycle rollovers, while isolating cycles', async () => {
    // Cycle 1 over 1 prediction left pending (simulating crash right after Ball commit)
    await submitPrediction({
      matchId: DEMO_MATCH_ID,
      userId: users[0]._id.toString(),
      input: { innings: 1, over: 1, bucket: '0-5' },
    });
    for (let i = 0; i < 30; i += 1) {
      await persistDelivery(DEMO_MATCH_ID, { type: 'dot' });
    }
    // Complete cycle 1 (target 1)
    await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 4 });
    // Roll over to cycle 2 before recovery runs
    await startNextCycle(DEMO_MATCH_ID, { autoArchive: false });

    // Cycle 2 over 1 prediction MUST remain pending during recovery
    await submitPrediction({
      matchId: DEMO_MATCH_ID,
      userId: users[0]._id.toString(),
      input: { innings: 1, over: 1, bucket: '11+' },
    });

    const recovery = await recoverPendingPredictions(DEMO_MATCH_ID);
    expect(recovery.settledCount).toBe(1);

    const cycle1Pred = await Prediction.findOne({ cycleId: 1, userId: users[0]._id }).lean();
    expect(cycle1Pred).toMatchObject({ status: 'settled', actualRuns: 0, actualBucket: '0-5', points: 10 });

    const cycle2Pred = await Prediction.findOne({ cycleId: 2, userId: users[0]._id }).lean();
    expect(cycle2Pred).toMatchObject({ status: 'pending', points: 0, actualRuns: null });
  });

  it('settles automatically on admin-triggered POST /api/matches/:id/simulate', async () => {
    await submitPrediction({
      matchId: DEMO_MATCH_ID,
      userId: users[0]._id.toString(),
      input: { innings: 1, over: 1, bucket: '0-5' },
    });

    // Advance 5 legal balls, then trigger 6th legal ball via admin simulate endpoint
    for (let i = 0; i < 5; i += 1) {
      await persistDelivery(DEMO_MATCH_ID, { type: 'dot' });
    }

    const res = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);

    // If simulated delivery was a wide/no-ball, keep simulating until over 1 finishes
    let legalBalls = res.body.match.scoreboard.legalBalls;
    let safety = 0;
    while (legalBalls < 6 && safety < 10) {
      const next = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(next.status).toBe(200);
      legalBalls = next.body.match.scoreboard.legalBalls;
      safety += 1;
    }
    expect(legalBalls).toBe(6);

    const pred = await Prediction.findOne({ userId: users[0]._id }).lean();
    expect(pred.status).toBe('settled');
    expect(pred.settledAt).toBeInstanceOf(Date);
    expect([0, 3, 10]).toContain(pred.points);
  });

  it('allows failed settlement in simulator to be retried safely on next recovery pass', async () => {
    await submitPrediction({
      matchId: DEMO_MATCH_ID,
      userId: users[0]._id.toString(),
      input: { innings: 1, over: 1, bucket: '6-10' },
    });

    const sim = new MatchSimulator({
      matchId: DEMO_MATCH_ID,
      intervalMs: 1000,
      deliveryGenerator: () => ({ type: 'runs', runs: 1 }),
    });

    // Force failure during the settlement write on the 6th ball
    const spy = vi.spyOn(Prediction, 'updateMany').mockRejectedValueOnce(new Error('Simulated DB blip'));

    for (let i = 0; i < 6; i += 1) {
      await sim.runSingleTick();
    }
    await waitForSimulatorSettlement(sim);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(sim.needsSettlementRecovery).toBe(true);

    // Still pending after transient failure
    const stillPending = await Prediction.findOne({ userId: users[0]._id }).lean();
    expect(stillPending.status).toBe('pending');

    // Restore DB behavior and run next tick -> triggers automatic recovery!
    spy.mockRestore();
    await sim.runSingleTick();
    await waitForSimulatorSettlement(sim);
    await sim.stop();

    const recovered = await Prediction.findOne({ userId: users[0]._id }).lean();
    expect(recovered).toMatchObject({
      status: 'settled',
      actualRuns: 6,
      actualBucket: '6-10',
      points: 10,
    });
  });
});
