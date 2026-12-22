import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import Prediction from '../src/models/Prediction.js';
import User from '../src/models/User.js';
import {
  calculatePredictionPoints,
  getBucketForRuns,
  PREDICTION_BUCKETS,
  PREDICTION_STATUS,
} from '../src/services/predictions/predictionScoring.js';
import { validatePredictionInput } from '../src/services/predictions/predictionValidation.js';

let replSet;
let userA;
let userB;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    binary: { version: '8.0.15' },
  });
  await mongoose.connect(replSet.getUri(), { dbName: 'krikbuzz_live_prediction_test' });
  await User.syncIndexes();
  await Prediction.syncIndexes();
});

beforeEach(async () => {
  await Prediction.deleteMany({});
  await User.deleteMany({});
  userA = await User.create({
    name: 'Aarav Fan',
    email: 'aarav.pred@example.com',
    password: 'hashed-password-placeholder',
  });
  userB = await User.create({
    name: 'Meera Fan',
    email: 'meera.pred@example.com',
    password: 'hashed-password-placeholder',
  });
});

afterAll(async () => {
  await mongoose.disconnect();
  if (replSet) {
    await replSet.stop();
  }
});

describe('Prediction Scoring Utilities', () => {
  it('maps bucket boundaries accurately', () => {
    expect(getBucketForRuns(0)).toBe('0-5');
    expect(getBucketForRuns(5)).toBe('0-5');
    expect(getBucketForRuns(6)).toBe('6-10');
    expect(getBucketForRuns(10)).toBe('6-10');
    expect(getBucketForRuns(11)).toBe('11+');
    expect(getBucketForRuns(36)).toBe('11+');
  });

  it('rejects invalid run values', () => {
    const invalidRuns = [-1, -10, 1.5, 5.1, NaN, Infinity, -Infinity, '6', null, undefined, {}, []];
    for (const value of invalidRuns) {
      expect(() => getBucketForRuns(value)).toThrow();
    }
  });

  it('calculates all nine scoring combinations correctly', () => {
    const matrix = [
      ['0-5', '0-5', 10],
      ['0-5', '6-10', 3],
      ['0-5', '11+', 0],
      ['6-10', '0-5', 3],
      ['6-10', '6-10', 10],
      ['6-10', '11+', 3],
      ['11+', '0-5', 0],
      ['11+', '6-10', 3],
      ['11+', '11+', 10],
    ];

    for (const [predicted, actual, expectedPoints] of matrix) {
      expect(calculatePredictionPoints(predicted, actual)).toBe(expectedPoints);
    }
  });

  it('rejects invalid bucket values', () => {
    const invalidBuckets = ['', '0-4', '0-5 ', ' 6-10', '11', '11-15', 'HIGH', 6, null, undefined];
    for (const value of invalidBuckets) {
      expect(() => calculatePredictionPoints(value, '0-5')).toThrow();
      expect(() => calculatePredictionPoints('0-5', value)).toThrow();
    }
  });
});

describe('Prediction Input Validation', () => {
  it('accepts valid payloads and strips client-supplied identity, cycle, and scoring fields', () => {
    const sanitized = validatePredictionInput({
      innings: 1,
      over: 3,
      bucket: '6-10',
      userId: 'spoofed-user-id',
      matchId: 'other-match',
      cycleId: 99,
      status: 'settled',
      actualRuns: 8,
      actualBucket: '6-10',
      points: 10,
      settledAt: new Date().toISOString(),
    });

    expect(sanitized).toEqual({ innings: 1, over: 3, bucket: '6-10' });
    expect(Object.keys(sanitized).sort()).toEqual(['bucket', 'innings', 'over']);
  });

  it('validates innings and over against provided match configuration', () => {
    expect(
      validatePredictionInput(
        { innings: 2, over: 20, bucket: '11+' },
        { totalInnings: 2, oversPerInnings: 20 }
      )
    ).toEqual({ innings: 2, over: 20, bucket: '11+' });

    expect(() =>
      validatePredictionInput(
        { innings: 2, over: 21, bucket: '11+' },
        { totalInnings: 2, oversPerInnings: 20 }
      )
    ).toThrow(/over must be an integer between 1 and 20/);
  });

  it('rejects non-object, out-of-range, non-integer, and non-exact bucket inputs', () => {
    const badPayloads = [
      null,
      undefined,
      'invalid',
      [],
      { innings: 0, over: 1, bucket: '0-5' },
      { innings: 3, over: 1, bucket: '0-5' },
      { innings: 1.5, over: 1, bucket: '0-5' },
      { innings: '1', over: 1, bucket: '0-5' },
      { innings: 1, over: 0, bucket: '0-5' },
      { innings: 1, over: 6, bucket: '0-5' },
      { innings: 1, over: 2.5, bucket: '0-5' },
      { innings: 1, over: '3', bucket: '0-5' },
      { innings: 1, over: 3, bucket: '6-10 ' },
      { innings: 1, over: 3, bucket: '0-6' },
      { innings: 1, over: 3, bucket: 10 },
      { innings: 1, over: 3 },
    ];

    for (const payload of badPayloads) {
      expect(() => validatePredictionInput(payload)).toThrow();
    }
  });
});

describe('Prediction Model — Indexes, Uniqueness & State Consistency', () => {
  it('defines the required unique, settlement, and leaderboard indexes', async () => {
    const indexes = await Prediction.collection.indexes();
    const uniqueIdx = indexes.find(
      (idx) =>
        idx.unique === true &&
        JSON.stringify(idx.key) ===
          JSON.stringify({ matchId: 1, cycleId: 1, innings: 1, over: 1, userId: 1 })
    );
    const settlementIdx = indexes.find(
      (idx) =>
        JSON.stringify(idx.key) ===
        JSON.stringify({ matchId: 1, cycleId: 1, innings: 1, over: 1, status: 1 })
    );
    const leaderboardIdx = indexes.find(
      (idx) =>
        JSON.stringify(idx.key) ===
        JSON.stringify({ matchId: 1, status: 1, userId: 1, points: 1 })
    );

    expect(uniqueIdx).toBeDefined();
    expect(settlementIdx).toBeDefined();
    expect(leaderboardIdx).toBeDefined();
  });

  it('rejects sequential and concurrent duplicate predictions at database level', async () => {
    const baseDoc = {
      matchId: 'demo',
      cycleId: 1,
      userId: userA._id,
      innings: 1,
      over: 3,
      bucket: '6-10',
    };

    const first = await Prediction.create(baseDoc);
    expect(first.status).toBe(PREDICTION_STATUS.PENDING);
    expect(first.points).toBe(0);
    expect(first.actualRuns).toBeNull();
    expect(first.actualBucket).toBeNull();
    expect(first.settledAt).toBeNull();

    // Sequential duplicate
    await expect(Prediction.create(baseDoc)).rejects.toMatchObject({ code: 11000 });

    // Concurrent duplicates for a fresh over
    const concurrentDoc = { ...baseDoc, over: 4 };
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => Prediction.create(concurrentDoc))
    );
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(4);
    for (const item of rejected) {
      expect(item.reason.code).toBe(11000);
    }
  });

  it('allows predictions across different users, innings, overs, and cycles', async () => {
    const docs = [
      { matchId: 'demo', cycleId: 1, userId: userA._id, innings: 1, over: 2, bucket: '0-5' },
      { matchId: 'demo', cycleId: 1, userId: userB._id, innings: 1, over: 2, bucket: '11+' },
      { matchId: 'demo', cycleId: 1, userId: userA._id, innings: 1, over: 3, bucket: '6-10' },
      { matchId: 'demo', cycleId: 1, userId: userA._id, innings: 2, over: 2, bucket: '0-5' },
      { matchId: 'demo', cycleId: 2, userId: userA._id, innings: 1, over: 2, bucket: '6-10' },
    ];

    const created = await Prediction.insertMany(docs);
    expect(created).toHaveLength(5);
    expect(PREDICTION_BUCKETS).toEqual(['0-5', '6-10', '11+']);
  });

  it('enforces state consistency across pending, settled, and void predictions', async () => {
    const now = new Date();

    // Valid settled prediction (exact match -> 10 pts)
    const settled = await Prediction.create({
      matchId: 'demo',
      cycleId: 1,
      userId: userA._id,
      innings: 1,
      over: 1,
      bucket: '6-10',
      status: PREDICTION_STATUS.SETTLED,
      actualRuns: 8,
      actualBucket: '6-10',
      points: 10,
      settledAt: now,
    });
    expect(settled.points).toBe(10);

    // Valid void prediction
    const voided = await Prediction.create({
      matchId: 'demo',
      cycleId: 1,
      userId: userA._id,
      innings: 2,
      over: 5,
      bucket: '11+',
      status: PREDICTION_STATUS.VOID,
      actualRuns: null,
      actualBucket: null,
      points: 0,
      settledAt: now,
    });
    expect(voided.status).toBe(PREDICTION_STATUS.VOID);

    // Inconsistent pending (non-zero points)
    await expect(
      Prediction.create({
        matchId: 'demo',
        cycleId: 1,
        userId: userB._id,
        innings: 1,
        over: 1,
        bucket: '0-5',
        status: PREDICTION_STATUS.PENDING,
        points: 10,
      })
    ).rejects.toThrow();

    // Inconsistent settled (actualBucket mismatches actualRuns)
    await expect(
      Prediction.create({
        matchId: 'demo',
        cycleId: 1,
        userId: userB._id,
        innings: 1,
        over: 2,
        bucket: '0-5',
        status: PREDICTION_STATUS.SETTLED,
        actualRuns: 12,
        actualBucket: '6-10',
        points: 3,
        settledAt: now,
      })
    ).rejects.toThrow();

    // Inconsistent settled (points mismatch bucket comparison)
    await expect(
      Prediction.create({
        matchId: 'demo',
        cycleId: 1,
        userId: userB._id,
        innings: 1,
        over: 3,
        bucket: '0-5',
        status: PREDICTION_STATUS.SETTLED,
        actualRuns: 12,
        actualBucket: '11+',
        points: 10,
        settledAt: now,
      })
    ).rejects.toThrow();

    // Inconsistent void (missing settledAt)
    await expect(
      Prediction.create({
        matchId: 'demo',
        cycleId: 1,
        userId: userB._id,
        innings: 1,
        over: 4,
        bucket: '0-5',
        status: PREDICTION_STATUS.VOID,
        settledAt: null,
      })
    ).rejects.toThrow();
  });
});
