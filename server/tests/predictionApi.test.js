import crypto from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import app from '../src/app.js';
import User from '../src/models/User.js';
import Match from '../src/models/Match.js';
import Ball from '../src/models/Ball.js';
import Prediction from '../src/models/Prediction.js';
import {
  DEMO_MATCH_ID,
  getOrCreateDemoMatch,
  persistDelivery,
  startNextCycle,
} from '../src/services/matchPersistence.js';
import { submitPrediction } from '../src/services/predictions/predictionService.js';
import { signAuthToken } from '../src/utils/jwt.js';

let replSet;
let originalJwtSecret;
let fanA;
let fanB;
let tokenA;
let tokenB;

const makeToken = (user) => signAuthToken(user);

const bowlLegalBalls = async (count, outcome = { type: 'dot' }) => {
  for (let i = 0; i < count; i += 1) {
    await persistDelivery(DEMO_MATCH_ID, outcome);
  }
};

beforeAll(async () => {
  originalJwtSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');

  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    binary: { version: '8.0.15' },
  });
  await mongoose.connect(replSet.getUri(), { dbName: 'krikbuzz_live_prediction_api_test' });
  await User.syncIndexes();
  await Match.syncIndexes();
  await Ball.syncIndexes();
  await Prediction.syncIndexes();
});

beforeEach(async () => {
  await Prediction.deleteMany({});
  await Ball.deleteMany({});
  await Match.deleteMany({});
  await User.deleteMany({});

  await getOrCreateDemoMatch();
  fanA = await User.create({
    name: 'Riya Fan',
    email: 'riya.api@example.com',
    password: 'hashed-password-placeholder',
    role: 'fan',
  });
  fanB = await User.create({
    name: 'Karan Fan',
    email: 'karan.api@example.com',
    password: 'hashed-password-placeholder',
    role: 'fan',
  });
  tokenA = makeToken(fanA);
  tokenB = makeToken(fanB);
});

afterAll(async () => {
  process.env.JWT_SECRET = originalJwtSecret;
  await mongoose.disconnect();
  if (replSet) {
    await replSet.stop();
  }
});

describe('Prediction Submission & Read APIs', () => {
  it('accepts a valid prediction for the unstarted first over and strips client-supplied fields', async () => {
    const res = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        innings: 1,
        over: 1,
        bucket: '6-10',
        userId: fanB._id.toString(),
        cycleId: 99,
        status: 'settled',
        points: 10,
        actualRuns: 8,
        actualBucket: '6-10',
      });

    expect(res.status).toBe(201);
    expect(res.body.prediction).toMatchObject({
      matchId: 'demo',
      cycleId: 1,
      innings: 1,
      over: 1,
      bucket: '6-10',
      status: 'pending',
      actualRuns: null,
      actualBucket: null,
      points: 0,
      settledAt: null,
    });
    expect(res.body.prediction.predictionGuard).toBeUndefined();
    expect(res.body.eligibility).toMatchObject({
      available: true,
      innings: 1,
      over: 1,
      currentOverStarted: false,
    });

    const saved = await Prediction.findById(res.body.prediction.id).lean();
    expect(saved.userId.toString()).toBe(fanA._id.toString());
    expect(saved.cycleId).toBe(1);
    expect(saved.status).toBe('pending');
    expect(saved.points).toBe(0);
  });

  it('rejects missing, invalid auth (401) and insufficient role (403)', async () => {
    const noAuthPost = await request(app)
      .post('/api/matches/demo/predictions')
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(noAuthPost.status).toBe(401);

    const badAuthGet = await request(app)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', 'Bearer invalid.jwt.token');
    expect(badAuthGet.status).toBe(401);

    // Insert a user with a non-permitted role directly to verify requireRole 403 end-to-end
    const restrictedInsert = await User.collection.insertOne({
      name: 'Restricted User',
      email: 'restricted@example.com',
      password: 'hashed-password-placeholder',
      role: 'suspended',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const restrictedToken = signAuthToken({ _id: restrictedInsert.insertedId, role: 'suspended' });
    const forbidden = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${restrictedToken}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(forbidden.status).toBe(403);
  });

  it('rejects invalid bucket, innings, and over (400) and unknown match (404)', async () => {
    const invalidBodies = [
      { innings: 1, over: 1, bucket: '0-4' },
      { innings: 0, over: 1, bucket: '0-5' },
      { innings: 3, over: 1, bucket: '0-5' },
      { innings: 1, over: 0, bucket: '0-5' },
      { innings: 1, over: 6, bucket: '0-5' },
      { innings: '1', over: 1, bucket: '0-5' },
    ];

    for (const body of invalidBodies) {
      const res = await request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${tokenA}`)
        .send(body);
      expect(res.status).toBe(400);
    }

    const unknownPost = await request(app)
      .post('/api/matches/does-not-exist/predictions')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(unknownPost.status).toBe(404);

    const unknownGet = await request(app)
      .get('/api/matches/does-not-exist/predictions/me')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(unknownGet.status).toBe(404);
  });

  it('rejects duplicate sequential and concurrent submissions without overwriting', async () => {
    const first = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(first.status).toBe(201);

    const dup = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ innings: 1, over: 1, bucket: '11+' });
    expect(dup.status).toBe(409);

    const saved = await Prediction.findById(first.body.prediction.id).lean();
    expect(saved.bucket).toBe('0-5');

    // Concurrent duplicate burst for over 2 after over 1 starts
    await persistDelivery(DEMO_MATCH_ID, { type: 'dot' });
    const burst = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${tokenA}`)
          .send({ innings: 1, over: 2, bucket: '6-10' })
      )
    );
    const statuses = burst.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409, 409, 409]);
  });

  it('allows different users to predict the same upcoming over concurrently', async () => {
    const [resA, resB] = await Promise.all([
      request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ innings: 1, over: 1, bucket: '0-5' }),
      request(app)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ innings: 1, over: 1, bucket: '11+' }),
    ]);

    expect(resA.status).toBe(201);
    expect(resB.status).toBe(201);
  });

  it('locks an over immediately on the first legal ball, wide, or no-ball', async () => {
    // 1. Legal delivery locks over 1
    await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 1 });
    const lockedAfterLegal = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(lockedAfterLegal.status).toBe(409);

    // Unavailable future over (over 3 while over 1 is in progress) is rejected
    const futureRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ innings: 1, over: 3, bucket: '6-10' });
    expect(futureRes.status).toBe(409);

    // Upcoming over 2 IS allowed
    const nextOverRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ innings: 1, over: 2, bucket: '6-10' });
    expect(nextOverRes.status).toBe(201);

    // 2. Finish over 1 (5 more legal balls), then bowl ONLY a wide in over 2 (legalBalls still 0 in over 2)
    await bowlLegalBalls(5);
    await persistDelivery(DEMO_MATCH_ID, { type: 'wide' });

    const lockedAfterWide = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ innings: 1, over: 2, bucket: '6-10' });
    expect(lockedAfterWide.status).toBe(409);

    // Past over 1 is rejected
    const pastOver = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    expect(pastOver.status).toBe(409);

    // 3. Finish over 2 (6 legal balls), then bowl ONLY a no-ball in over 3
    await bowlLegalBalls(6);
    await persistDelivery(DEMO_MATCH_ID, { type: 'no_ball', batRuns: 0 });

    const lockedAfterNoBall = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ innings: 1, over: 3, bucket: '11+' });
    expect(lockedAfterNoBall.status).toBe(409);
  });

  it('handles final-over unavailability, innings transition, completed match, and cycle isolation', async () => {
    // Advance to innings 1 over 5 in progress (24 + 1 = 25 legal balls)
    await bowlLegalBalls(25);
    const duringFinalOver = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ innings: 1, over: 5, bucket: '6-10' });
    expect(duringFinalOver.status).toBe(409);

    // During final over of innings 1 (once started), innings 2 over 1 IS eligible
    const inn2Early = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ innings: 2, over: 1, bucket: '6-10' });
    expect(inn2Early.status).toBe(201);
    expect(inn2Early.body.prediction.cycleId).toBe(1);

    // Complete innings 1 (5 more balls) -> transitions to innings 2, over 1 still unstarted
    await bowlLegalBalls(5);
    // Duplicate for userA on innings 2 over 1 is rejected
    const inn2Dup = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ innings: 2, over: 1, bucket: '0-5' });
    expect(inn2Dup.status).toBe(409);

    // Another user CAN still predict unstarted innings 2 over 1
    const inn2Over1 = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ innings: 2, over: 1, bucket: '0-5' });
    expect(inn2Over1.status).toBe(201);
    expect(inn2Over1.body.prediction.cycleId).toBe(1);

    // Complete innings 2 (chase target 1 via single)
    await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 1 });
    const afterComplete = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ innings: 2, over: 2, bucket: '0-5' });
    expect(afterComplete.status).toBe(409);

    const completeMe = await request(app)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(completeMe.status).toBe(200);
    expect(completeMe.body.eligibility.available).toBe(false);
    expect(completeMe.body.eligibility.reason).toBe('match_completed');
    expect(completeMe.body.predictions).toHaveLength(1);

    // Start next cycle -> old cycle predictions are isolated, fresh innings 1 over 1 is eligible
    await startNextCycle(DEMO_MATCH_ID, { autoArchive: false });
    const cycle2Me = await request(app)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(cycle2Me.status).toBe(200);
    expect(cycle2Me.body.cycleId).toBe(2);
    expect(cycle2Me.body.predictions).toHaveLength(0);
    expect(cycle2Me.body.eligibility).toMatchObject({
      available: true,
      innings: 1,
      over: 1,
    });

    const cycle2Pred = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    expect(cycle2Pred.status).toBe(201);
    expect(cycle2Pred.body.prediction.cycleId).toBe(2);
  });

  it('prevents race between simultaneous delivery persistence and prediction submission', async () => {
    const [deliveryRes, predRes] = await Promise.allSettled([
      persistDelivery(DEMO_MATCH_ID, { type: 'wide' }),
      submitPrediction({
        matchId: DEMO_MATCH_ID,
        userId: fanA._id.toString(),
        input: { innings: 1, over: 1, bucket: '6-10' },
      }),
    ]);

    // Delivery must always succeed cleanly without losing sequence integrity
    expect(deliveryRes.status).toBe('fulfilled');
    expect(deliveryRes.value.ball.seq).toBe(1);

    if (predRes.status === 'fulfilled') {
      // Prediction committed strictly BEFORE the delivery incremented match.lastSeq
      expect(predRes.value.prediction.over).toBe(1);
      const matchAfter = await Match.findOne({ matchId: DEMO_MATCH_ID }).lean();
      expect(matchAfter.predictionGuard).toBeGreaterThanOrEqual(1);
      expect(matchAfter.lastSeq).toBe(1);
    } else {
      // Delivery won first, so prediction MUST have been rejected with 409
      expect(predRes.reason.statusCode).toBe(409);
      const count = await Prediction.countDocuments({ matchId: DEMO_MATCH_ID, over: 1 });
      expect(count).toBe(0);
    }
  });

  it('isolates GET /api/matches/:id/predictions/me strictly to the authenticated user', async () => {
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ innings: 1, over: 1, bucket: '11+' });

    const meA = await request(app)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(meA.status).toBe(200);
    expect(meA.body.predictions).toHaveLength(1);
    expect(meA.body.predictions[0].bucket).toBe('0-5');

    const meB = await request(app)
      .get('/api/matches/demo/predictions/me')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(meB.status).toBe(200);
    expect(meB.body.predictions).toHaveLength(1);
    expect(meB.body.predictions[0].bucket).toBe('11+');
  });
});
