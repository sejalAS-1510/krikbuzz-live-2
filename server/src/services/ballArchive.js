import { promisify } from 'node:util';
import zlib from 'node:zlib';
import mongoose from 'mongoose';
import Ball from '../models/Ball.js';
import BallArchive, { ARCHIVE_ENCODING } from '../models/BallArchive.js';
import Match from '../models/Match.js';
import { AppError } from '../utils/AppError.js';

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

export const DEFAULT_MAX_CYCLES_PER_PASS = 2;

const assertSequenceContinuity = (balls, expectedMatchId, expectedCycleId) => {
  if (!Array.isArray(balls) || balls.length === 0) {
    throw new AppError(
      `Cannot archive empty delivery list for match "${expectedMatchId}" cycle ${expectedCycleId}.`,
      500
    );
  }

  for (let i = 0; i < balls.length; i += 1) {
    const ball = balls[i];
    if (!ball || typeof ball !== 'object') {
      throw new AppError(`Invalid delivery entry at index ${i} in cycle ${expectedCycleId}.`, 500);
    }
    if (ball.matchId !== expectedMatchId || ball.cycleId !== expectedCycleId) {
      throw new AppError(
        `Delivery mismatch in cycle ${expectedCycleId}: found matchId=${ball.matchId}, cycleId=${ball.cycleId}.`,
        500
      );
    }
    if (!Number.isInteger(ball.seq) || ball.seq < 1) {
      throw new AppError(`Invalid sequence number ${String(ball.seq)} in cycle ${expectedCycleId}.`, 500);
    }
    if (i > 0 && ball.seq !== balls[i - 1].seq + 1) {
      throw new AppError(
        `Non-contiguous sequence in match "${expectedMatchId}" cycle ${expectedCycleId}: ${balls[i - 1].seq} -> ${ball.seq}.`,
        500
      );
    }
  }
};

const toBuffer = (raw) => {
  if (Buffer.isBuffer(raw)) {
    return raw;
  }
  // Handle MongoDB Binary wrapper if returned via raw driver
  if (raw && typeof raw.value === 'function') {
    return Buffer.from(raw.value(true));
  }
  if (raw && raw.buffer && raw.buffer instanceof Uint8Array) {
    return Buffer.from(raw.buffer);
  }
  throw new AppError('Archive payload is not a valid binary buffer.', 500);
};

const restoreBallTypes = (raw) => {
  const restored = { ...raw };
  if (typeof restored._id === 'string' && mongoose.Types.ObjectId.isValid(restored._id)) {
    restored._id = new mongoose.Types.ObjectId(restored._id);
  }
  if (typeof restored.timestamp === 'string' || typeof restored.timestamp === 'number') {
    const parsedDate = new Date(restored.timestamp);
    if (Number.isNaN(parsedDate.getTime())) {
      throw new AppError(`Invalid timestamp in archived delivery seq ${String(raw.seq)}.`, 500);
    }
    restored.timestamp = parsedDate;
  }
  return restored;
};

/**
 * Losslessly compresses a contiguous cycle of Ball documents using gzip-json-v1
 * and verifies round-trip decompression before returning the archive payload.
 */
export const compressCycleBalls = async (balls, matchId, cycleId) => {
  const sorted = [...balls].sort((a, b) => a.seq - b.seq);
  assertSequenceContinuity(sorted, matchId, cycleId);

  const firstSeq = sorted[0].seq;
  const lastSeq = sorted[sorted.length - 1].seq;
  const count = sorted.length;

  const jsonBuffer = Buffer.from(JSON.stringify(sorted), 'utf8');
  const payload = await gzipAsync(jsonBuffer, { level: zlib.constants.Z_DEFAULT_COMPRESSION });

  // Verify lossless decompression before persisting or deleting any hot records
  const verifiedBalls = await decodeArchiveDocument({
    matchId,
    cycleId,
    firstSeq,
    lastSeq,
    count,
    encoding: ARCHIVE_ENCODING,
    payload,
  });

  if (verifiedBalls.length !== count) {
    throw new AppError('Archive round-trip count mismatch.', 500);
  }

  for (let i = 0; i < count; i += 1) {
    const orig = sorted[i];
    const check = verifiedBalls[i];
    const origTime = orig.timestamp instanceof Date ? orig.timestamp.getTime() : new Date(orig.timestamp).getTime();
    const checkTime = check.timestamp instanceof Date ? check.timestamp.getTime() : new Date(check.timestamp).getTime();
    if (orig.seq !== check.seq || origTime !== checkTime || orig.commentary !== check.commentary) {
      throw new AppError(
        `Archive round-trip integrity check failed at seq ${orig.seq}.`,
        500
      );
    }
  }

  return {
    matchId,
    cycleId,
    firstSeq,
    lastSeq,
    count,
    encoding: ARCHIVE_ENCODING,
    payload,
  };
};

/**
 * Decompresses and validates a BallArchive document, throwing an explicit error
 * on unsupported encoding, corrupted gzip data, invalid JSON, or sequence mismatch.
 */
export const decodeArchiveDocument = async (archiveDoc) => {
  if (!archiveDoc || typeof archiveDoc !== 'object') {
    throw new AppError('Archive document is missing or invalid.', 500);
  }

  const { matchId, cycleId, firstSeq, lastSeq, count, encoding } = archiveDoc;

  if (encoding !== ARCHIVE_ENCODING) {
    throw new AppError(
      `Unsupported archive encoding "${String(encoding)}" for match "${matchId}" cycle ${cycleId}.`,
      500
    );
  }

  let decompressed;
  try {
    decompressed = await gunzipAsync(toBuffer(archiveDoc.payload));
  } catch (error) {
    throw new AppError(
      `Corrupt BallArchive gzip payload for match "${matchId}" cycle ${cycleId}: ${error.message}`,
      500
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(decompressed.toString('utf8'));
  } catch (error) {
    throw new AppError(
      `Corrupt BallArchive JSON payload for match "${matchId}" cycle ${cycleId}: ${error.message}`,
      500
    );
  }

  if (!Array.isArray(parsed) || parsed.length !== count) {
    throw new AppError(
      `Corrupt BallArchive count for match "${matchId}" cycle ${cycleId}: expected ${count}, got ${Array.isArray(parsed) ? parsed.length : 'non-array'}.`,
      500
    );
  }

  const restored = parsed.map(restoreBallTypes);
  assertSequenceContinuity(restored, matchId, cycleId);

  if (restored[0].seq !== firstSeq || restored[restored.length - 1].seq !== lastSeq) {
    throw new AppError(
      `Corrupt BallArchive sequence bounds for match "${matchId}" cycle ${cycleId}: expected ${firstSeq}..${lastSeq}.`,
      500
    );
  }

  return restored;
};

/**
 * Atomically archives a single completed cycle older than the immediately
 * previous cycle (cycleId <= match.cycleId - 2). Never removes hot Ball
 * documents if validation, compression, or insertion fails.
 */
export const archiveCompletedCycle = async (matchId, cycleId) => {
  if (typeof matchId !== 'string' || matchId.trim().length === 0) {
    throw new AppError('matchId must be a non-empty string.', 400);
  }
  if (!Number.isInteger(cycleId) || cycleId < 1) {
    throw new AppError('cycleId must be a positive integer.', 400);
  }

  const normalizedId = matchId.trim();
  const session = await mongoose.startSession();
  let outcome = null;

  try {
    await session.withTransaction(
      async () => {
        outcome = null;

        const matchDoc = await Match.findOne({ matchId: normalizedId }).session(session).lean();
        if (!matchDoc) {
          throw new AppError(`Match "${normalizedId}" not found.`, 404);
        }

        // Keep current and immediately previous cycles hot
        const maxEligibleCycleId = matchDoc.cycleId - 2;
        if (cycleId > maxEligibleCycleId) {
          throw new AppError(
            `Cycle ${cycleId} is not eligible for archival yet (current cycle: ${matchDoc.cycleId}).`,
            409
          );
        }

        const existingArchive = await BallArchive.findOne({
          matchId: normalizedId,
          cycleId,
        })
          .session(session)
          .lean();

        if (existingArchive) {
          // Verify existing archive before cleaning up any leftover hot docs from a prior interrupted run
          await decodeArchiveDocument(existingArchive);
          const leftover = await Ball.deleteMany(
            {
              matchId: normalizedId,
              cycleId,
              seq: { $gte: existingArchive.firstSeq, $lte: existingArchive.lastSeq },
            },
            { session }
          );
          outcome = {
            archived: false,
            alreadyArchived: true,
            cleanedHotCount: leftover.deletedCount,
            cycleId,
            firstSeq: existingArchive.firstSeq,
            lastSeq: existingArchive.lastSeq,
            count: existingArchive.count,
          };
          return;
        }

        const hotBalls = await Ball.find({ matchId: normalizedId, cycleId })
          .sort({ seq: 1 })
          .session(session)
          .lean();

        if (hotBalls.length === 0) {
          outcome = {
            archived: false,
            empty: true,
            cycleId,
          };
          return;
        }

        const archivePayload = await compressCycleBalls(hotBalls, normalizedId, cycleId);
        const [createdArchive] = await BallArchive.create([archivePayload], { session });

        const deleteResult = await Ball.deleteMany(
          {
            matchId: normalizedId,
            cycleId,
            seq: { $gte: archivePayload.firstSeq, $lte: archivePayload.lastSeq },
          },
          { session }
        );

        if (deleteResult.deletedCount !== archivePayload.count) {
          throw new AppError(
            `Archive deletion count mismatch for cycle ${cycleId}: expected ${archivePayload.count}, deleted ${deleteResult.deletedCount}.`,
            500
          );
        }

        outcome = {
          archived: true,
          alreadyArchived: false,
          cycleId,
          firstSeq: createdArchive.firstSeq,
          lastSeq: createdArchive.lastSeq,
          count: createdArchive.count,
          payloadBytes:
            typeof createdArchive.payload?.byteLength === 'number'
              ? createdArchive.payload.byteLength
              : createdArchive.payload?.length?.() ?? archivePayload.payload.length,
        };
      },
      {
        readConcern: { level: 'majority' },
        writeConcern: { w: 'majority' },
      }
    );

    return outcome;
  } finally {
    await session.endSession();
  }
};

/**
 * Finds and archives up to `maxCycles` completed cycles older than the previous
 * cycle. Bounded per invocation so cycle transitions stay fast and predictable.
 */
export const archiveEligibleCycles = async (
  matchId,
  { maxCycles = DEFAULT_MAX_CYCLES_PER_PASS } = {}
) => {
  if (typeof matchId !== 'string' || matchId.trim().length === 0) {
    throw new AppError('matchId must be a non-empty string.', 400);
  }
  if (!Number.isInteger(maxCycles) || maxCycles < 1) {
    throw new AppError('maxCycles must be a positive integer.', 400);
  }

  const normalizedId = matchId.trim();
  const matchDoc = await Match.findOne({ matchId: normalizedId }).lean();
  if (!matchDoc) {
    throw new AppError(`Match "${normalizedId}" not found.`, 404);
  }

  const maxEligibleCycleId = matchDoc.cycleId - 2;
  if (maxEligibleCycleId < 1) {
    return [];
  }

  const pendingCycles = await Ball.distinct('cycleId', {
    matchId: normalizedId,
    cycleId: { $lte: maxEligibleCycleId },
  });

  const ordered = pendingCycles.sort((a, b) => a - b).slice(0, maxCycles);
  const results = [];

  for (const cycleId of ordered) {
    results.push(await archiveCompletedCycle(normalizedId, cycleId));
  }

  return results;
};

/**
 * Safely attaches delayed commentary to a delivery whether it still lives in
 * hot Ball storage or has already been compressed into BallArchive.
 * When `onlyIfEmpty` is true, existing non-null commentary is never overwritten.
 */
export const attachBallCommentary = async (
  matchId,
  seq,
  commentary,
  { onlyIfEmpty = false } = {}
) => {
  if (typeof matchId !== 'string' || matchId.trim().length === 0) {
    throw new AppError('matchId must be a non-empty string.', 400);
  }
  if (!Number.isInteger(seq) || seq < 1) {
    throw new AppError('seq must be a positive integer.', 400);
  }
  if (typeof commentary !== 'string' || commentary.trim().length === 0 || commentary.trim().length > 500) {
    throw new AppError('commentary must be a non-empty string up to 500 characters.', 400);
  }

  const normalizedId = matchId.trim();
  const normalizedCommentary = commentary.trim();
  const session = await mongoose.startSession();
  let result = null;

  try {
    await session.withTransaction(
      async () => {
        result = null;

        const hotQuery = onlyIfEmpty
          ? { matchId: normalizedId, seq, commentary: null }
          : { matchId: normalizedId, seq };

        const updatedHot = await Ball.findOneAndUpdate(
          hotQuery,
          { $set: { commentary: normalizedCommentary } },
          { session, returnDocument: 'after', runValidators: true }
        ).lean();

        if (updatedHot) {
          result = onlyIfEmpty
            ? {
                location: 'hot',
                cycleId: updatedHot.cycleId,
                seq,
                commentary: updatedHot.commentary,
                updated: true,
              }
            : { location: 'hot', seq, commentary: updatedHot.commentary };
          return;
        }

        if (onlyIfEmpty) {
          const existingHot = await Ball.findOne({ matchId: normalizedId, seq })
            .select('cycleId commentary')
            .session(session)
            .lean();
          if (existingHot) {
            result = {
              location: 'hot',
              cycleId: existingHot.cycleId,
              seq,
              commentary: existingHot.commentary,
              updated: false,
              skipped: 'already_set',
            };
            return;
          }
        }

        const archiveDoc = await BallArchive.findOne({
          matchId: normalizedId,
          firstSeq: { $lte: seq },
          lastSeq: { $gte: seq },
        })
          .session(session)
          .lean();

        if (!archiveDoc) {
          throw new AppError(`Delivery seq ${seq} not found for match "${normalizedId}".`, 404);
        }

        const balls = await decodeArchiveDocument(archiveDoc);
        const target = balls.find((b) => b.seq === seq);
        if (!target) {
          throw new AppError(`Delivery seq ${seq} missing inside archive cycle ${archiveDoc.cycleId}.`, 500);
        }

        if (onlyIfEmpty && target.commentary) {
          result = {
            location: 'archive',
            cycleId: archiveDoc.cycleId,
            seq,
            commentary: target.commentary,
            updated: false,
            skipped: 'already_set',
          };
          return;
        }

        target.commentary = normalizedCommentary;
        const recompressed = await compressCycleBalls(balls, normalizedId, archiveDoc.cycleId);

        const updatedArchive = await BallArchive.findOneAndUpdate(
          { _id: archiveDoc._id, payload: archiveDoc.payload },
          { $set: { payload: recompressed.payload } },
          { session, returnDocument: 'after', runValidators: true }
        );

        if (!updatedArchive) {
          throw new AppError('Concurrent archive update conflict; please retry.', 409);
        }

        result = onlyIfEmpty
          ? {
              location: 'archive',
              cycleId: archiveDoc.cycleId,
              seq,
              commentary: normalizedCommentary,
              updated: true,
            }
          : {
              location: 'archive',
              cycleId: archiveDoc.cycleId,
              seq,
              commentary: normalizedCommentary,
            };
      },
      {
        readConcern: { level: 'majority' },
        writeConcern: { w: 'majority' },
      }
    );

    return result;
  } finally {
    await session.endSession();
  }
};
