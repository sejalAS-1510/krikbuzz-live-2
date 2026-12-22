import crypto from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mockRunCloudflareAI = vi.hoisted(() => vi.fn());
vi.mock('../src/services/ai/cloudflareClient.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    runCloudflareAI: mockRunCloudflareAI,
  };
});

import app from '../src/app.js';
import ChatMessage from '../src/models/ChatMessage.js';
import Match from '../src/models/Match.js';
import User from '../src/models/User.js';
import { DEMO_MATCH_ID, getOrCreateDemoMatch } from '../src/services/matchPersistence.js';
import {
  SlidingWindowRateLimiter,
  chatRateLimiter,
} from '../src/services/chat/chatRateLimiter.js';
import { signAuthToken } from '../src/utils/jwt.js';

let replSet;
let originalJwtSecret;
let userA;
let userB;
let tokenA;
let tokenB;

beforeAll(async () => {
  originalJwtSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');

  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    binary: { version: '8.0.15' },
  });
  await mongoose.connect(replSet.getUri(), { dbName: 'krikbuzz_live_chat_api_test' });
  await User.syncIndexes();
  await Match.syncIndexes();
  await ChatMessage.syncIndexes();
});

beforeEach(async () => {
  chatRateLimiter.reset();
  mockRunCloudflareAI.mockReset();
  mockRunCloudflareAI.mockResolvedValue({
    text: 'ALLOW',
    status: 200,
    durationMs: 10,
    model: '@cf/ibm-granite/granite-4.0-h-micro',
    usage: { promptTokens: 40, completionTokens: 1, totalTokens: 41 },
  });
  await ChatMessage.deleteMany({});
  await Match.deleteMany({});
  await User.deleteMany({});

  await getOrCreateDemoMatch();
  userA = await User.create({
    name: 'Meera Chat',
    email: 'meera.chatapi@example.com',
    password: 'hashed-password-placeholder',
  });
  userB = await User.create({
    name: 'Vikram Chat',
    email: 'vikram.chatapi@example.com',
    password: 'hashed-password-placeholder',
  });
  tokenA = signAuthToken(userA);
  tokenB = signAuthToken(userB);
});

afterAll(async () => {
  chatRateLimiter.reset();
  process.env.JWT_SECRET = originalJwtSecret;
  await mongoose.disconnect();
  if (replSet) {
    await replSet.stop();
  }
});

describe('SlidingWindowRateLimiter (deterministic clock)', () => {
  it('enforces rolling 5-per-10s window with accurate Retry-After and expiry', () => {
    let clock = 100_000;
    const limiter = new SlidingWindowRateLimiter({
      maxMessages: 5,
      windowMs: 10_000,
      now: () => clock,
    });

    // 5 messages spaced 1s apart -> all allowed
    for (let i = 0; i < 5; i += 1) {
      const res = limiter.consume('user-1');
      expect(res.allowed).toBe(true);
      expect(res.remaining).toBe(4 - i);
      clock += 1000;
    }

    // At t = 105_000, oldest (100_000) expires at 110_000 -> Retry-After = 5s
    const blocked = limiter.consume('user-1');
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(5);

    // At t = 110_000, oldest (100_000) has expired -> 1 slot opens
    clock = 110_000;
    const reopened = limiter.consume('user-1');
    expect(reopened.allowed).toBe(true);
    expect(reopened.remaining).toBe(0);

    // Next attempt at t = 110_500 must wait until 101_000 + 10_000 = 111_000 -> 1s
    clock = 110_500;
    const blockedAgain = limiter.consume('user-1');
    expect(blockedAgain.allowed).toBe(false);
    expect(blockedAgain.retryAfterSeconds).toBe(1);
  });

  it('bounds tracked memory by evicting expired/oldest keys', () => {
    let clock = 0;
    const limiter = new SlidingWindowRateLimiter({
      maxMessages: 5,
      windowMs: 10_000,
      now: () => clock,
      maxKeys: 3,
    });

    limiter.consume('u1');
    limiter.consume('u2');
    limiter.consume('u3');
    limiter.consume('u4');
    expect(limiter.buckets.size).toBeLessThanOrEqual(3);
  });
});

describe('Chat REST API & Rate Limiting', () => {
  it('accepts authenticated messages (201), exposes public history (200), and hides private fields', async () => {
    const postRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        text: '  Great shot!  ',
        userId: userB._id.toString(),
        name: 'Fake Admin',
        createdAt: '2020-01-01T00:00:00.000Z',
      });

    expect(postRes.status).toBe(201);
    expect(postRes.body.message).toMatchObject({
      matchId: DEMO_MATCH_ID,
      userId: userA._id.toString(),
      name: 'Meera Chat',
      text: 'Great shot!',
    });

    await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ text: 'Massive six!' });

    // Guest history access (no Bearer token)
    const historyRes = await request(app).get('/api/matches/demo/chat');
    expect(historyRes.status).toBe(200);
    expect(historyRes.body.messages).toHaveLength(2);
    expect(historyRes.body.messages.map((m) => m.text)).toEqual(['Great shot!', 'Massive six!']);

    const raw = JSON.stringify(historyRes.body);
    expect(raw).not.toContain('email');
    expect(raw).not.toContain('password');
    expect(raw).not.toContain('@example.com');
  });

  it('rejects missing/invalid auth (401), invalid input (400), and unknown matches (404) without burning quota', async () => {
    const noAuth = await request(app).post('/api/matches/demo/chat').send({ text: 'Hi' });
    expect(noAuth.status).toBe(401);

    const badAuth = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', 'Bearer invalid.token')
      .send({ text: 'Hi' });
    expect(badAuth.status).toBe(401);

    const empty = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ text: '   ' });
    expect(empty.status).toBe(400);

    const tooLong = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ text: 'X'.repeat(301) });
    expect(tooLong.status).toBe(400);

    const unknownPost = await request(app)
      .post('/api/matches/missing/chat')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ text: 'Hello' });
    expect(unknownPost.status).toBe(404);

    const unknownGet = await request(app).get('/api/matches/missing/chat');
    expect(unknownGet.status).toBe(404);

    // Quota must remain completely intact (all 5 allowed)
    for (let i = 1; i <= 5; i += 1) {
      const ok = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ text: `Valid ${i}` });
      expect(ok.status).toBe(201);
    }
  });

  it('rejects the 6th message with 429 + Retry-After, never persists it, and isolates limits per user', async () => {
    for (let i = 1; i <= 5; i += 1) {
      const res = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ text: `Msg ${i}` });
      expect(res.status).toBe(201);
    }

    const sixth = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ text: 'Blocked 6th' });
    expect(sixth.status).toBe(429);
    const retryAfter = Number(sixth.headers['retry-after']);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(10);

    // Rejected message must never be persisted
    const persistedA = await ChatMessage.find({ userId: userA._id }).lean();
    expect(persistedA).toHaveLength(5);
    expect(persistedA.some((m) => m.text === 'Blocked 6th')).toBe(false);

    // Independent limit: userB can still post immediately
    const userBRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ text: 'User B still allowed' });
    expect(userBRes.status).toBe(201);
  });

  it('enforces the limit atomically across simultaneous request bursts', async () => {
    const burst = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${tokenA}`)
          .send({ text: `Burst ${idx + 1}` })
      )
    );

    const okCount = burst.filter((r) => r.status === 201).length;
    const rateLimitedCount = burst.filter((r) => r.status === 429).length;

    expect(okCount).toBe(5);
    expect(rateLimitedCount).toBe(5);
    expect(await ChatMessage.countDocuments({ userId: userA._id })).toBe(5);
  });
});
