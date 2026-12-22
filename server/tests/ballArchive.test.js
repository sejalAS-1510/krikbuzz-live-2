import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Match from '../src/models/Match.js';
import Ball from '../src/models/Ball.js';
import BallArchive, { ARCHIVE_ENCODING } from '../src/models/BallArchive.js';
import {
  DEMO_MATCH_ID,
  archiveCompletedCycle,
  archiveEligibleCycles,
  attachBallCommentary,
  getBallsSince,
  getOrCreateDemoMatch,
  iterateBallsSince,
  persistDelivery,
  startNextCycle,
} from '../src/services/matchPersistence.js';
import { decodeArchiveDocument } from '../src/services/ballArchive.js';

let replSet;
let replSetUri;

const playCompleteOneOverMatch = async (matchId = DEMO_MATCH_ID) => {
  // Innings 1 (7 deliveries incl. 1 wide, 6 legal balls) = 11 runs (target 12)
  await persistDelivery(matchId, { type: 'runs', runs: 4 });
  await persistDelivery(matchId, { type: 'wide' });
  await persistDelivery(matchId, { type: 'runs', runs: 6 });
  await persistDelivery(matchId, { type: 'dot' });
  await persistDelivery(matchId, { type: 'wicket', dismissalType: 'caught', fielderId: 'del-02' });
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
  await mongoose.connect(replSetUri, { dbName: 'krikbuzz_live_archive_test' });
  await Match.syncIndexes();
  await Ball.syncIndexes();
  await BallArchive.syncIndexes();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  await BallArchive.deleteMany({});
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

describe('BallArchive — Hot Retention, Compression & Lossless Integrity', () => {
  it('keeps current and immediately previous cycles hot and archives older eligible cycles', async () => {
    await getOrCreateDemoMatch({ oversPerInnings: 1 });

    // Cycle 1 complete (seqs 1..9)
    await playCompleteOneOverMatch();
    await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1 }); // Now cycle 2; cycle 1 stays hot
    expect(await BallArchive.countDocuments({})).toBe(0);
    expect(await Ball.countDocuments({ matchId: DEMO_MATCH_ID, cycleId: 1 })).toBe(9);

    // Cycle 2 complete (seqs 10..18)
    await playCompleteOneOverMatch();
    await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1 }); // Now cycle 3; cycle 1 archived, cycle 2 stays hot
    expect(await BallArchive.countDocuments({})).toBe(1);
    expect(await Ball.countDocuments({ matchId: DEMO_MATCH_ID, cycleId: 1 })).toBe(0);
    expect(await Ball.countDocuments({ matchId: DEMO_MATCH_ID, cycleId: 2 })).toBe(9);

    const archive1 = await BallArchive.findOne({ matchId: DEMO_MATCH_ID, cycleId: 1 }).lean();
    expect(archive1.encoding).toBe(ARCHIVE_ENCODING);
    expect(archive1.firstSeq).toBe(1);
    expect(archive1.lastSeq).toBe(9);
    expect(archive1.count).toBe(9);
    expect(
      Buffer.isBuffer(archive1.payload) || archive1.payload?._bsontype === 'Binary'
    ).toBe(true);
    expect(archive1.createdAt).toBeInstanceOf(Date);

    // Current and previous cycles must reject explicit premature archival
    await expect(archiveCompletedCycle(DEMO_MATCH_ID, 2)).rejects.toThrow(/not eligible/i);
    await expect(archiveCompletedCycle(DEMO_MATCH_ID, 3)).rejects.toThrow(/not eligible/i);
  });

  it('preserves every delivery field, commentary, dismissal, and exact timestamp losslessly', async () => {
    await getOrCreateDemoMatch({ oversPerInnings: 1 });
    await playCompleteOneOverMatch();
    await attachBallCommentary(DEMO_MATCH_ID, 5, 'Caught brilliantly at backward point!');

    const originalCycle1 = await Ball.find({ matchId: DEMO_MATCH_ID, cycleId: 1 })
      .sort({ seq: 1 })
      .lean();

    await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1 });
    await playCompleteOneOverMatch();
    await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1 }); // Archives cycle 1

    const replayedCycle1 = await getBallsSince(DEMO_MATCH_ID, 0, { maxSeq: 9 });
    expect(replayedCycle1).toHaveLength(originalCycle1.length);

    for (let i = 0; i < originalCycle1.length; i += 1) {
      const orig = originalCycle1[i];
      const back = replayedCycle1[i];
      expect(back).toEqual(orig);
      expect(back.timestamp).toBeInstanceOf(Date);
      expect(back.timestamp.getTime()).toBe(orig.timestamp.getTime());
    }
    expect(replayedCycle1[4].commentary).toBe('Caught brilliantly at backward point!');
  });

  it('prevents duplicate archives and handles idempotent re-archival cleanly', async () => {
    await getOrCreateDemoMatch({ oversPerInnings: 1 });
    await playCompleteOneOverMatch();
    await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1 });
    await playCompleteOneOverMatch();
    await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1 }); // Archives cycle 1

    const secondRun = await archiveCompletedCycle(DEMO_MATCH_ID, 1);
    expect(secondRun.alreadyArchived).toBe(true);
    expect(await BallArchive.countDocuments({ matchId: DEMO_MATCH_ID, cycleId: 1 })).toBe(1);

    // Direct duplicate insert must violate unique index
    const existing = await BallArchive.findOne({ matchId: DEMO_MATCH_ID, cycleId: 1 }).lean();
    const copy = { ...existing };
    delete copy._id;
    await expect(BallArchive.create(copy)).rejects.toMatchObject({ code: 11000 });
  });

  it('creates required unique BallArchive indexes without redundancy', async () => {
    const indexes = await BallArchive.collection.indexes();
    const hasUnique = (field) =>
      indexes.some((idx) => idx.key.matchId === 1 && idx.key[field] === 1 && idx.unique === true);

    expect(hasUnique('cycleId')).toBe(true);
    expect(hasUnique('firstSeq')).toBe(true);
    expect(hasUnique('lastSeq')).toBe(true);
  });
});

describe('BallArchive — Replay, Iterator & Concurrency', () => {
  it('replays from hot only, archive only, and across multiple archives + hot storage with exact boundaries', async () => {
    await getOrCreateDemoMatch({ oversPerInnings: 1 });

    // Play 4 complete cycles (36 balls) + 2 balls into cycle 5 (total 38 balls)
    // Expected at cycle 5: cycles 1, 2, 3 archived; cycles 4 and 5 hot
    for (let c = 1; c <= 4; c += 1) {
      await playCompleteOneOverMatch();
      await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1 });
    }
    await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 1 }); // seq 37 (cycle 5)
    await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 2 }); // seq 38 (cycle 5)

    expect(await BallArchive.countDocuments({ matchId: DEMO_MATCH_ID })).toBe(3);
    expect(await Ball.countDocuments({ matchId: DEMO_MATCH_ID })).toBe(11); // cycle 4 (9) + cycle 5 (2)

    // Entirely from archives (seqs 5..22 across cycles 1, 2, 3)
    const archiveOnly = await getBallsSince(DEMO_MATCH_ID, 4, { maxSeq: 22 });
    expect(archiveOnly.map((b) => b.seq)).toEqual(Array.from({ length: 18 }, (_, i) => i + 5));

    // Entirely from hot storage (seqs 30..38 across cycles 4 and 5)
    const hotOnly = await getBallsSince(DEMO_MATCH_ID, 29);
    expect(hotOnly.map((b) => b.seq)).toEqual([30, 31, 32, 33, 34, 35, 36, 37, 38]);

    // Full cross-archive + hot replay (seqs 1..38)
    const full = await getBallsSince(DEMO_MATCH_ID, 0);
    expect(full.map((b) => b.seq)).toEqual(Array.from({ length: 38 }, (_, i) => i + 1));

    // Exact boundary edge cases
    const exactSingle = await getBallsSince(DEMO_MATCH_ID, 9, { maxSeq: 10 });
    expect(exactSingle.map((b) => b.seq)).toEqual([10]);
    expect(await getBallsSince(DEMO_MATCH_ID, 10, { maxSeq: 10 })).toEqual([]);
    expect(await getBallsSince(DEMO_MATCH_ID, 38)).toEqual([]);

    // Batched async iterator yields exact same sequence with bounded batches
    const batches = [];
    const iteratedSeqs = [];
    for await (const batch of iterateBallsSince(DEMO_MATCH_ID, 3, { maxSeq: 37, batchSize: 7 })) {
      expect(batch.length).toBeLessThanOrEqual(7);
      batches.push(batch.length);
      iteratedSeqs.push(...batch.map((b) => b.seq));
    }
    expect(iteratedSeqs).toEqual(Array.from({ length: 34 }, (_, i) => i + 4));
    expect(batches.length).toBeGreaterThan(1);
  });

  it('guarantees zero missing or duplicate sequences during concurrent archival and replay', async () => {
    await getOrCreateDemoMatch({ oversPerInnings: 1 });

    // Create 3 cycles without auto-archiving yet
    await playCompleteOneOverMatch();
    await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1, autoArchive: false });
    await playCompleteOneOverMatch();
    await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1, autoArchive: false });
    await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 4 }); // seq 19

    // Fire archival and multiple replays simultaneously
    const [archRes, r1, r2, r3] = await Promise.all([
      archiveEligibleCycles(DEMO_MATCH_ID, { maxCycles: 2 }),
      getBallsSince(DEMO_MATCH_ID, 0),
      getBallsSince(DEMO_MATCH_ID, 4, { maxSeq: 16 }),
      getBallsSince(DEMO_MATCH_ID, 0),
    ]);

    expect(archRes).toHaveLength(1);
    expect(archRes[0].archived).toBe(true);
    expect(r1.map((b) => b.seq)).toEqual(Array.from({ length: 19 }, (_, i) => i + 1));
    expect(r2.map((b) => b.seq)).toEqual(Array.from({ length: 12 }, (_, i) => i + 5));
    expect(r3.map((b) => b.seq)).toEqual(Array.from({ length: 19 }, (_, i) => i + 1));
  });

  it('attaches delayed commentary safely to either hot or archived deliveries', async () => {
    await getOrCreateDemoMatch({ oversPerInnings: 1 });
    await playCompleteOneOverMatch();
    await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1 });
    await playCompleteOneOverMatch();
    await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1 }); // Cycle 1 archived, cycle 2 hot

    const archivedUpdate = await attachBallCommentary(DEMO_MATCH_ID, 3, 'Delayed AI note on archived six.');
    expect(archivedUpdate).toEqual({
      location: 'archive',
      cycleId: 1,
      seq: 3,
      commentary: 'Delayed AI note on archived six.',
    });

    const hotUpdate = await attachBallCommentary(DEMO_MATCH_ID, 12, 'Delayed AI note on hot six.');
    expect(hotUpdate).toEqual({
      location: 'hot',
      seq: 12,
      commentary: 'Delayed AI note on hot six.',
    });

    const replayed = await getBallsSince(DEMO_MATCH_ID, 0);
    expect(replayed.find((b) => b.seq === 3).commentary).toBe('Delayed AI note on archived six.');
    expect(replayed.find((b) => b.seq === 12).commentary).toBe('Delayed AI note on hot six.');
  });
});

describe('BallArchive — Failure Recovery & Corruption Detection', () => {
  it('rolls back archival on failure, never deletes hot docs, does not block next cycle, and retries on recovery', async () => {
    await getOrCreateDemoMatch({ oversPerInnings: 1 });
    await playCompleteOneOverMatch();
    await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1 });
    await playCompleteOneOverMatch();

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const createSpy = vi
      .spyOn(BallArchive, 'create')
      .mockRejectedValueOnce(new Error('Simulated archive write failure'));

    // Cycle transition to cycle 3 MUST succeed even though archiving cycle 1 fails
    const cycle3 = await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1 });
    expect(cycle3.cycleId).toBe(3);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    createSpy.mockRestore();

    // Hot docs for cycle 1 MUST remain completely intact
    expect(await BallArchive.countDocuments({ matchId: DEMO_MATCH_ID })).toBe(0);
    expect(await Ball.countDocuments({ matchId: DEMO_MATCH_ID, cycleId: 1 })).toBe(9);

    // Simulate restart (disconnect & reconnect) then retry pending archival
    await mongoose.disconnect();
    await mongoose.connect(replSetUri, { dbName: 'krikbuzz_live_archive_test' });

    const retried = await archiveEligibleCycles(DEMO_MATCH_ID, { maxCycles: 2 });
    expect(retried).toHaveLength(1);
    expect(retried[0].archived).toBe(true);
    expect(retried[0].cycleId).toBe(1);
    expect(await BallArchive.countDocuments({ matchId: DEMO_MATCH_ID, cycleId: 1 })).toBe(1);
    expect(await Ball.countDocuments({ matchId: DEMO_MATCH_ID, cycleId: 1 })).toBe(0);

    // Replay remains complete and strictly ascending
    const replay = await getBallsSince(DEMO_MATCH_ID, 0);
    expect(replay.map((b) => b.seq)).toEqual(Array.from({ length: 18 }, (_, i) => i + 1));
  });

  it('detects corrupt archive payloads and metadata with explicit errors', async () => {
    await getOrCreateDemoMatch({ oversPerInnings: 1 });
    await playCompleteOneOverMatch();
    await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1 });
    await playCompleteOneOverMatch();
    await startNextCycle(DEMO_MATCH_ID, { oversPerInnings: 1 });

    // 1. Corrupt gzip bytes
    await BallArchive.updateOne(
      { matchId: DEMO_MATCH_ID, cycleId: 1 },
      { $set: { payload: Buffer.from('not-valid-gzip') } }
    );
    await expect(getBallsSince(DEMO_MATCH_ID, 0)).rejects.toThrow(/Corrupt BallArchive gzip payload/i);

    // 2. Unsupported encoding
    const doc = await BallArchive.findOne({ matchId: DEMO_MATCH_ID, cycleId: 1 }).lean();
    await expect(decodeArchiveDocument({ ...doc, encoding: 'unknown-v99' })).rejects.toThrow(
      /Unsupported archive encoding/i
    );
  });
});
