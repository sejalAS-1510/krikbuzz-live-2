import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Match from '../src/models/Match.js';
import Ball from '../src/models/Ball.js';
import {
  DEMO_MATCH_ID,
  getBallsSince,
  getCurrentMatch,
  getOrCreateDemoMatch,
  persistDelivery,
  startNextCycle,
} from '../src/services/matchPersistence.js';

let replSet;
let replSetUri;

const playCompleteOneOverMatch = async (matchId = DEMO_MATCH_ID) => {
  // Innings 1 (6 legal balls): 6 + 4 + 0 + 0 + 0 + 0 = 10 (target 11)
  await persistDelivery(matchId, { type: 'runs', runs: 6 });
  await persistDelivery(matchId, { type: 'runs', runs: 4 });
  await persistDelivery(matchId, { type: 'dot' });
  await persistDelivery(matchId, { type: 'dot' });
  await persistDelivery(matchId, { type: 'dot' });
  await persistDelivery(matchId, { type: 'dot' });

  // Innings 2 (2 legal balls): 6 + 6 = 12 (DEL wins by 10 wickets)
  await persistDelivery(matchId, { type: 'runs', runs: 6 });
  return persistDelivery(matchId, { type: 'runs', runs: 6 });
};

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    binary: { version: '8.0.15' },
  });
  replSetUri = replSet.getUri();
  await mongoose.connect(replSetUri, { dbName: 'krikbuzz_live_persistence_test' });
  await Match.syncIndexes();
  await Ball.syncIndexes();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  await Ball.deleteMany({});
  await Match.deleteMany({});
});

afterAll(async () => {
  vi.restoreAllMocks();
  await mongoose.disconnect();
  if (replSet) {
    await replSet.stop();
  }
});

describe('Match & Ball Persistence — Initialization & Indexes', () => {
  it('initializes demo match once and keeps repeated initialization idempotent', async () => {
    const first = await getOrCreateDemoMatch();
    expect(first.matchId).toBe(DEMO_MATCH_ID);
    expect(first.cycleId).toBe(1);
    expect(first.lastSeq).toBe(0);
    expect(first.configVersion).toBe(1);
    expect(first.status).toBe('in_progress');
    expect(first.createdAt).toBeInstanceOf(Date);
    expect(first.updatedAt).toBeInstanceOf(Date);

    // Progress state then call getOrCreateDemoMatch again — must preserve state
    await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 4 });
    const repeated = await getOrCreateDemoMatch();

    expect(repeated.lastSeq).toBe(1);
    expect(repeated.state.currentInnings.totalRuns).toBe(4);
    expect(await Match.countDocuments({})).toBe(1);
  });

  it('handles concurrent demo initialization safely without duplicate documents', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () => getOrCreateDemoMatch())
    );

    const uniqueIds = new Set(results.map((doc) => doc._id.toString()));
    expect(uniqueIds.size).toBe(1);
    expect(await Match.countDocuments({ matchId: DEMO_MATCH_ID })).toBe(1);
  });

  it('creates required unique and compound indexes without redundant duplicates', async () => {
    const matchIndexes = await Match.collection.indexes();
    const matchIdIndex = matchIndexes.find((idx) => idx.key.matchId === 1);
    expect(matchIdIndex).toBeDefined();
    expect(matchIdIndex.unique).toBe(true);

    const ballIndexes = await Ball.collection.indexes();
    const seqIndex = ballIndexes.find(
      (idx) => idx.key.matchId === 1 && idx.key.seq === 1 && Object.keys(idx.key).length === 2
    );
    expect(seqIndex).toBeDefined();
    expect(seqIndex.unique).toBe(true);

    const cycleIndex = ballIndexes.find(
      (idx) =>
        idx.key.matchId === 1 &&
        idx.key.cycleId === 1 &&
        idx.key.inningsNumber === 1 &&
        idx.key.overNumber === 1 &&
        idx.key.seq === 1
    );
    expect(cycleIndex).toBeDefined();
  });
});

describe('Match & Ball Persistence — Sequencing, Atomicity & Concurrency', () => {
  it('assigns seq starting at 1 and increments for legal and illegal deliveries', async () => {
    await getOrCreateDemoMatch();

    const r1 = await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 1 });
    const r2 = await persistDelivery(DEMO_MATCH_ID, { type: 'wide' });
    const r3 = await persistDelivery(DEMO_MATCH_ID, { type: 'no_ball', batRuns: 2 });

    // Free-hit wicket rejection must abort without advancing lastSeq
    await expect(
      persistDelivery(DEMO_MATCH_ID, { type: 'wicket', dismissalType: 'bowled' })
    ).rejects.toThrow(/free hit/i);

    const r4 = await persistDelivery(DEMO_MATCH_ID, { type: 'dot' }); // consumes free hit
    const r5 = await persistDelivery(DEMO_MATCH_ID, {
      type: 'wicket',
      dismissalType: 'caught',
      fielderId: 'del-01',
    });

    expect([r1.ball.seq, r2.ball.seq, r3.ball.seq, r4.ball.seq, r5.ball.seq]).toEqual([
      1, 2, 3, 4, 5,
    ]);
    expect(r2.ball.isLegalDelivery).toBe(false);
    expect(r3.ball.isLegalDelivery).toBe(false);
    expect(r3.ball.extraRuns).toBe(1);
    expect(r3.ball.batRuns).toBe(2);
    expect(r4.ball.isFreeHit).toBe(true);
    expect(r5.ball.dismissal).toEqual({
      type: 'caught',
      batterId: 'mum-02',
      bowlerId: 'del-08',
      fielderId: 'del-01',
    });

    const stored = await getCurrentMatch(DEMO_MATCH_ID);
    expect(stored.lastSeq).toBe(5);
    expect(stored.state.currentInnings.totalRuns).toBe(5);
    expect(stored.state.currentInnings.wickets).toBe(1);
    expect(stored.state.currentInnings.legalBalls).toBe(3);
    expect(stored.state.currentInnings.totalDeliveries).toBe(5);
    expect(stored.state.currentInnings.oversDisplay).toBe('0.3');
    expect(stored.state.currentInnings.runRate).toBe(10);

    // Verify compact Ball document size and no embedded full match state
    expect(r1.ball).not.toHaveProperty('state');
    expect(r1.ball.commentary).toBeNull();
    const normalSize = mongoose.mongo.BSON.calculateObjectSize(r1.ball);
    const wicketSize = mongoose.mongo.BSON.calculateObjectSize(r5.ball);
    expect(normalSize).toBeLessThan(700);
    expect(wicketSize).toBeLessThan(800);
  });

  it('rejects duplicate (matchId, seq) values at the database level', async () => {
    await getOrCreateDemoMatch();
    const { ball } = await persistDelivery(DEMO_MATCH_ID, { type: 'dot' });

    const duplicate = { ...ball };
    delete duplicate._id;

    await expect(Ball.create(duplicate)).rejects.toMatchObject({ code: 11000 });
  });

  it('serializes concurrent delivery writes with no duplicate or skipped sequences', async () => {
    await getOrCreateDemoMatch();

    const outcomes = [
      { type: 'runs', runs: 1 },
      { type: 'runs', runs: 2 },
      { type: 'wide' },
      { type: 'runs', runs: 4 },
      { type: 'dot' },
      { type: 'no_ball', batRuns: 0 },
      { type: 'runs', runs: 6 },
      { type: 'runs', runs: 1 },
    ];

    const results = await Promise.all(
      outcomes.map((outcome) => persistDelivery(DEMO_MATCH_ID, outcome))
    );

    const seqs = results.map((r) => r.ball.seq).sort((a, b) => a - b);
    expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

    const match = await getCurrentMatch(DEMO_MATCH_ID);
    expect(match.lastSeq).toBe(8);
    expect(match.state.currentInnings.totalRuns).toBe(16);
    expect(match.state.currentInnings.legalBalls).toBe(6);
    expect(match.state.currentInnings.oversDisplay).toBe('1.0');
    expect(await Ball.countDocuments({ matchId: DEMO_MATCH_ID })).toBe(8);
  });

  it('rolls back Match update when Ball insert fails, leaving no sequence gaps', async () => {
    await getOrCreateDemoMatch();
    await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 4 });

    const spy = vi.spyOn(Ball, 'create').mockRejectedValueOnce(new Error('Simulated write failure'));

    await expect(persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 6 })).rejects.toThrow(
      'Simulated write failure'
    );
    spy.mockRestore();

    // State and lastSeq must remain at seq 1 / score 4
    const afterFailure = await getCurrentMatch(DEMO_MATCH_ID);
    expect(afterFailure.lastSeq).toBe(1);
    expect(afterFailure.state.currentInnings.totalRuns).toBe(4);
    expect(await Ball.countDocuments({ matchId: DEMO_MATCH_ID })).toBe(1);

    // Next valid write must receive seq 2 (no skipped sequence number)
    const recovered = await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 2 });
    expect(recovered.ball.seq).toBe(2);
    expect(recovered.match.lastSeq).toBe(2);
    expect(recovered.match.state.currentInnings.totalRuns).toBe(6);
  });
});

describe('Match & Ball Persistence — Replay, Cycles & Recovery', () => {
  it('supports ordered replay from 0, intermediate seq, latest seq, maxSeq, and rejects invalid since', async () => {
    await getOrCreateDemoMatch();
    for (let i = 0; i < 5; i += 1) {
      await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 1 });
    }

    const from0 = await getBallsSince(DEMO_MATCH_ID, 0);
    expect(from0.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5]);

    const from2 = await getBallsSince(DEMO_MATCH_ID, 2);
    expect(from2.map((b) => b.seq)).toEqual([3, 4, 5]);

    const bounded = await getBallsSince(DEMO_MATCH_ID, 1, { maxSeq: 4 });
    expect(bounded.map((b) => b.seq)).toEqual([2, 3, 4]);

    const emptyRange = await getBallsSince(DEMO_MATCH_ID, 4, { maxSeq: 4 });
    expect(emptyRange).toEqual([]);

    const fromLatest = await getBallsSince(DEMO_MATCH_ID, 5);
    expect(fromLatest).toEqual([]);

    await expect(getBallsSince(DEMO_MATCH_ID, -1)).rejects.toThrow();
    await expect(getBallsSince(DEMO_MATCH_ID, 1.5)).rejects.toThrow();
    await expect(getBallsSince(DEMO_MATCH_ID, '0')).rejects.toThrow();
    await expect(getBallsSince(DEMO_MATCH_ID, Number.NaN)).rejects.toThrow();
    await expect(getBallsSince(DEMO_MATCH_ID, Number.POSITIVE_INFINITY)).rejects.toThrow();
    await expect(getBallsSince(DEMO_MATCH_ID, 0, { maxSeq: -1 })).rejects.toThrow();
  });

  it('manages match cycles, rejects premature/duplicate resets, replays across cycles, and preserves stats', async () => {
    await getOrCreateDemoMatch({ oversPerInnings: 1 });

    // Premature cycle reset while in progress must fail
    await expect(startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1 })).rejects.toThrow(/not completed/i);

    const finishCycle1 = await playCompleteOneOverMatch(DEMO_MATCH_ID);
    expect(finishCycle1.match.status).toBe('completed');
    expect(finishCycle1.ball.seq).toBe(8);
    expect(finishCycle1.ball.isMatchComplete).toBe(true);

    // Completed innings statistics preserved (only requiredRunRate becomes 0)
    const completedInnings = finishCycle1.match.state.completedInnings;
    expect(completedInnings).toHaveLength(2);
    expect(completedInnings[0].runRate).toBe(10);
    expect(completedInnings[0].bowlingStats['del-08'].economyRate).toBe(10);
    expect(completedInnings[1].runRate).toBe(36);
    expect(completedInnings[1].requiredRunRate).toBe(0);
    expect(completedInnings[1].battingStats['del-01'].strikeRate).toBe(600);
    expect(completedInnings[1].bowlingStats['mum-08'].economyRate).toBe(36);

    // Start cycle 2 — increments cycleId, preserves lastSeq (8), preserves cycle 1 balls
    const cycle2 = await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1 });
    expect(cycle2.matchId).toBe(DEMO_MATCH_ID);
    expect(cycle2.cycleId).toBe(2);
    expect(cycle2.lastSeq).toBe(8);
    expect(cycle2.status).toBe('in_progress');
    expect(cycle2.state.currentInnings.totalRuns).toBe(0);

    // Duplicate cycle reset while cycle 2 is in progress must fail
    await expect(startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1 })).rejects.toThrow(/not completed/i);

    // Next delivery continues monotonic seq at 9 in cycle 2
    const c2Ball = await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 4 });
    expect(c2Ball.ball.cycleId).toBe(2);
    expect(c2Ball.ball.seq).toBe(9);

    // Replay across cycle boundary returns all balls strictly ascending
    const replayAll = await getBallsSince(DEMO_MATCH_ID, 0);
    expect(replayAll.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(replayAll.slice(0, 8).every((b) => b.cycleId === 1)).toBe(true);
    expect(replayAll[8].cycleId).toBe(2);
  });

  it('recovers persisted match state intact after disconnecting and reconnecting', async () => {
    await getOrCreateDemoMatch();
    await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 6 });
    await persistDelivery(DEMO_MATCH_ID, { type: 'wide' });

    await mongoose.disconnect();
    await mongoose.connect(replSetUri, { dbName: 'krikbuzz_live_persistence_test' });

    const recovered = await getCurrentMatch(DEMO_MATCH_ID);
    expect(recovered.matchId).toBe(DEMO_MATCH_ID);
    expect(recovered.cycleId).toBe(1);
    expect(recovered.lastSeq).toBe(2);
    expect(recovered.state.currentInnings.totalRuns).toBe(7);
    expect(recovered.state.currentInnings.legalBalls).toBe(1);
    expect(recovered.state.currentInnings.extras.wides).toBe(1);

    // Calling getOrCreateDemoMatch after restart must NOT reset state
    const afterInit = await getOrCreateDemoMatch();
    expect(afterInit.lastSeq).toBe(2);
    expect(afterInit.state.currentInnings.totalRuns).toBe(7);

    const replay = await getBallsSince(DEMO_MATCH_ID, 0);
    expect(replay.map((b) => b.seq)).toEqual([1, 2]);
  });
});
