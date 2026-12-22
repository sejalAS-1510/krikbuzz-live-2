import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import ChatMessage, { MAX_CHAT_MESSAGE_LENGTH } from '../src/models/ChatMessage.js';
import Match from '../src/models/Match.js';
import User from '../src/models/User.js';
import { createInitialMatchState } from '../src/services/cricket/index.js';
import { DEMO_MATCH_ID, getOrCreateDemoMatch } from '../src/services/matchPersistence.js';
import {
  DEFAULT_CHAT_HISTORY_LIMIT,
  createChatMessage,
  getRecentChatMessages,
} from '../src/services/chat/chatService.js';
import { validateChatMessageInput } from '../src/services/chat/chatValidation.js';

let replSet;
let userA;
let userB;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    binary: { version: '8.0.15' },
  });
  await mongoose.connect(replSet.getUri(), { dbName: 'krikbuzz_live_chat_test' });
  await User.syncIndexes();
  await Match.syncIndexes();
  await ChatMessage.syncIndexes();
});

beforeEach(async () => {
  await ChatMessage.deleteMany({});
  await Match.deleteMany({});
  await User.deleteMany({});

  await getOrCreateDemoMatch();
  userA = await User.create({
    name: 'Ananya Fan',
    email: 'ananya.chat@example.com',
    password: 'hashed-password-placeholder',
  });
  userB = await User.create({
    name: 'Rohan Fan',
    email: 'rohan.chat@example.com',
    password: 'hashed-password-placeholder',
  });
});

afterAll(async () => {
  await mongoose.disconnect();
  if (replSet) {
    await replSet.stop();
  }
});

describe('Chat Input Validation', () => {
  it('accepts valid trimmed text up to 300 characters and strips protected fields', () => {
    const exact300 = 'A'.repeat(MAX_CHAT_MESSAGE_LENGTH);
    expect(MAX_CHAT_MESSAGE_LENGTH).toBe(300);

    const sanitized = validateChatMessageInput({
      text: '  Great shot!  ',
      userId: 'spoofed-user',
      matchId: 'other-match',
      name: 'Fake Admin',
      role: 'admin',
      createdAt: '2020-01-01T00:00:00.000Z',
    });

    expect(sanitized).toEqual({ text: 'Great shot!' });
    expect(Object.keys(sanitized)).toEqual(['text']);
    expect(validateChatMessageInput({ text: exact300 })).toEqual({ text: exact300 });
  });

  it('rejects empty, whitespace-only, non-string, malformed, and oversized messages', () => {
    const invalidInputs = [
      null,
      undefined,
      'Great shot!',
      [],
      {},
      { text: '' },
      { text: '    \n\t  ' },
      { text: 123 },
      { text: null },
      { text: 'B'.repeat(MAX_CHAT_MESSAGE_LENGTH + 1) },
    ];

    for (const input of invalidInputs) {
      expect(() => validateChatMessageInput(input)).toThrow();
    }
  });
});

describe('ChatMessage Model & Persistence Service', () => {
  it('creates the compound chronological index with no TTL index', async () => {
    const indexes = await ChatMessage.collection.indexes();
    const chronoIdx = indexes.find(
      (idx) =>
        JSON.stringify(idx.key) ===
        JSON.stringify({ matchId: 1, createdAt: -1, _id: -1 })
    );
    const ttlIdx = indexes.find((idx) => idx.expireAfterSeconds !== undefined);

    expect(chronoIdx).toBeDefined();
    expect(ttlIdx).toBeUndefined();
  });

  it('persists messages with authoritative sender identity, server timestamp, and safe public output', async () => {
    const spoofedTime = new Date('2020-01-01T00:00:00.000Z');
    const saved = await createChatMessage({
      matchId: DEMO_MATCH_ID,
      userId: userA._id.toString(),
      input: {
        text: '  What a cover drive!  ',
        userId: userB._id.toString(),
        matchId: 'spoofed-match',
        name: 'Spoofed Name',
        createdAt: spoofedTime.toISOString(),
      },
    });

    expect(saved.matchId).toBe(DEMO_MATCH_ID);
    expect(saved.userId).toBe(userA._id.toString());
    expect(saved.name).toBe('Ananya Fan');
    expect(saved.text).toBe('What a cover drive!');
    expect(new Date(saved.createdAt).getFullYear()).toBeGreaterThanOrEqual(2026);

    // Ensure zero private user fields leak
    const raw = JSON.stringify(saved);
    expect(raw).not.toContain('email');
    expect(raw).not.toContain('password');
    expect(raw).not.toContain('@example.com');
    expect(raw).not.toContain('role');

    // Unknown match rejected with 404
    await expect(
      createChatMessage({
        matchId: 'missing-match',
        userId: userA._id.toString(),
        input: { text: 'Hello' },
      })
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('keeps messages isolated by matchId and supports multiple users without exposing private fields', async () => {
    const otherState = createInitialMatchState({ matchId: 'match-b' });
    await Match.create({
      matchId: 'match-b',
      cycleId: 1,
      lastSeq: 0,
      status: otherState.status,
      state: otherState,
    });

    await createChatMessage({ matchId: DEMO_MATCH_ID, userId: userA._id.toString(), input: { text: 'Demo 1' } });
    await createChatMessage({ matchId: DEMO_MATCH_ID, userId: userB._id.toString(), input: { text: 'Demo 2' } });
    await createChatMessage({ matchId: 'match-b', userId: userA._id.toString(), input: { text: 'Other 1' } });

    const demoMessages = await getRecentChatMessages(DEMO_MATCH_ID);
    const otherMessages = await getRecentChatMessages('match-b');

    expect(demoMessages).toHaveLength(2);
    expect(demoMessages.map((m) => m.text)).toEqual(['Demo 1', 'Demo 2']);
    expect(demoMessages.map((m) => m.name)).toEqual(['Ananya Fan', 'Rohan Fan']);

    expect(otherMessages).toHaveLength(1);
    expect(otherMessages[0].text).toBe('Other 1');

    const serialized = JSON.stringify(demoMessages);
    expect(serialized).not.toContain('email');
    expect(serialized).not.toContain('password');
    expect(serialized).not.toContain('@example.com');
  });

  it('returns latest 50 messages in deterministic chronological order including equal-timestamp ties', async () => {
    expect(DEFAULT_CHAT_HISTORY_LIMIT).toBe(50);

    const sameTimestamp = new Date('2026-12-22T12:00:00.000Z');
    const docs = Array.from({ length: 60 }, (_, idx) => ({
      matchId: DEMO_MATCH_ID,
      userId: idx % 2 === 0 ? userA._id : userB._id,
      text: `Message ${idx + 1}`,
      // First 50 share ascending timestamps; last 10 share exact same timestamp to test _id tie-break
      createdAt: idx >= 50 ? sameTimestamp : new Date(sameTimestamp.getTime() - (60 - idx) * 1000),
    }));
    await ChatMessage.insertMany(docs);

    const latest = await getRecentChatMessages(DEMO_MATCH_ID);
    expect(latest).toHaveLength(50);
    expect(latest[0].text).toBe('Message 11');
    expect(latest[49].text).toBe('Message 60');

    // Confirm monotonic chronological sequence
    for (let i = 1; i < latest.length; i += 1) {
      const prevTime = Date.parse(latest[i - 1].createdAt);
      const currTime = Date.parse(latest[i].createdAt);
      expect(currTime).toBeGreaterThanOrEqual(prevTime);
    }
  });

  it('falls back safely to "Fan" if a sender user record is later removed', async () => {
    await createChatMessage({
      matchId: DEMO_MATCH_ID,
      userId: userA._id.toString(),
      input: { text: 'Still here!' },
    });
    await User.deleteOne({ _id: userA._id });

    const messages = await getRecentChatMessages(DEMO_MATCH_ID);
    expect(messages).toHaveLength(1);
    expect(messages[0].name).toBe('Fan');
    expect(messages[0].text).toBe('Still here!');
  });
});
