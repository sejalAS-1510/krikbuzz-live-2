import crypto from 'node:crypto';
import http from 'node:http';
import mongoose from 'mongoose';
import request from 'supertest';
import { WebSocket } from 'ws';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import app from '../src/app.js';
import Ball from '../src/models/Ball.js';
import BallArchive from '../src/models/BallArchive.js';
import CommentaryJob from '../src/models/CommentaryJob.js';
import Match from '../src/models/Match.js';
import User from '../src/models/User.js';
import {
  COMMENTARY_MAX_TOKENS,
  COMMENTARY_TEMPERATURE,
  buildCompactBallFact,
  estimateCommentaryNeurons,
  generateBallCommentary,
  generateBallCommentaryWithRetry,
  projectDailyCommentaryUsage,
  validateCommentaryLine,
} from '../src/services/ai/commentaryService.js';
import {
  CommentaryWorker,
  commentaryWorker,
} from '../src/services/ai/commentaryWorker.js';
import { archiveCompletedCycle, attachBallCommentary } from '../src/services/ballArchive.js';
import {
  DEMO_MATCH_ID,
  getBallsSince,
  getOrCreateDemoMatch,
  persistDelivery,
  startNextCycle,
} from '../src/services/matchPersistence.js';
import { createWebSocketGateway } from '../src/websocket/wsServer.js';
import { signAuthToken } from '../src/utils/jwt.js';

let replSet;
let server;
let wsGateway;
let wsPort;
let originalJwtSecret;
let adminToken;
const openSockets = [];

const connectWs = (matchId = DEMO_MATCH_ID, since = 0) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${wsPort}/ws?matchId=${matchId}&since=${since}`);
    openSockets.push(ws);
    const messages = [];
    ws.on('message', (data) => {
      try {
        messages.push(JSON.parse(data.toString()));
      } catch {
        // ignore
      }
    });
    ws.once('open', () => resolve({ ws, messages }));
    ws.once('error', reject);
  });

const waitFor = async (predicate, timeoutMs = 4000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
};

const closeAllSockets = () => {
  while (openSockets.length > 0) {
    const ws = openSockets.pop();
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.terminate();
    }
  }
};

const playCompleteCycle = async (matchId) => {
  let safety = 0;
  while (safety < 120) {
    safety += 1;
    const match = await Match.findOne({ matchId }).lean();
    if (match.status === 'completed') {
      return match;
    }
    const outcome = match.state.currentInnings.freeHit
      ? { type: 'runs', runs: 6 }
      : { type: 'runs', runs: 6 };
    await persistDelivery(matchId, outcome);
  }
  throw new Error('Cycle did not complete in safety bound');
};

beforeAll(async () => {
  originalJwtSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');

  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    binary: { version: '8.0.15' },
  });
  await mongoose.connect(replSet.getUri(), { dbName: 'krikbuzz_live_commentary_test' });
  await User.syncIndexes();
  await Match.syncIndexes();
  await Ball.syncIndexes();
  await BallArchive.syncIndexes();
  await CommentaryJob.syncIndexes();

  server = http.createServer(app);
  wsGateway = createWebSocketGateway({ server });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  wsPort = server.address().port;
});

beforeEach(async () => {
  closeAllSockets();
  await CommentaryJob.deleteMany({});
  await BallArchive.deleteMany({});
  await Ball.deleteMany({});
  await Match.deleteMany({});
  await User.deleteMany({});

  await getOrCreateDemoMatch();
  const admin = await User.create({
    name: 'Admin Tester',
    email: 'admin.commentary@example.com',
    password: 'hashed-password-placeholder',
    role: 'admin',
  });
  adminToken = signAuthToken(admin);
});

afterAll(async () => {
  closeAllSockets();
  await commentaryWorker.stop();
  if (wsGateway) await wsGateway.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  process.env.JWT_SECRET = originalJwtSecret;
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
});

describe('AI Commentary Prompting, Budget Math & Factual Grounding', () => {
  it('computes accurate unrounded neuron estimates and daily projections including retry overhead', () => {
    const perBall = estimateCommentaryNeurons({ promptTokens: 65, completionTokens: 10 });
    expect(perBall).toBeCloseTo(0.20181, 5);

    const projection = projectDailyCommentaryUsage({
      avgPromptTokens: 65,
      avgCompletionTokens: 10,
      deliveriesPerDay: 34_560,
    });
    expect(projection.projectedDailyNeurons).toBeCloseTo(6974.55, 1);
    expect(projection.projectedDailyNeuronsWithRetries).toBeCloseTo(6974.55, 1);
    expect(projection.remainingDailyAllowance).toBeCloseTo(3025.45, 1);
    expect(projection.underTargetBudget).toBe(true);

    // Unrounded token totals + 15% retry rate at lean target (45 in / 8 out)
    const leanWithRetries = projectDailyCommentaryUsage({
      totalPromptTokens: 45 * 12,
      totalCompletionTokens: 8 * 12,
      totalCalls: 12,
      retryRate: 0.15,
      deliveriesPerDay: 34_560,
    });
    expect(leanWithRetries.projectedDailyNeurons).toBeCloseTo(5206.6, 1);
    expect(leanWithRetries.projectedDailyNeuronsWithRetries).toBeCloseTo(5987.59, 1);
    expect(leanWithRetries.underTargetBudget).toBe(true);
  });

  it('builds clear delivery-only facts without scoreboard, overs, or player names', () => {
    const base = {
      batterId: 'mum-01',
      bowlerId: 'del-05',
      scoreAfter: 18,
      wicketsAfter: 1,
      oversAfter: '1.3',
      isFreeHit: false,
    };

    const cases = [
      [{ ...base, type: 'dot', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: false }, 'dot ball, no runs'],
      [{ ...base, type: 'runs', batRuns: 1, extraRuns: 0, totalRuns: 1, isWicket: false }, 'single, 1 run'],
      [{ ...base, type: 'runs', batRuns: 2, extraRuns: 0, totalRuns: 2, isWicket: false }, 'double, 2 runs'],
      [{ ...base, type: 'runs', batRuns: 3, extraRuns: 0, totalRuns: 3, isWicket: false }, 'triple, 3 runs'],
      [{ ...base, type: 'runs', batRuns: 4, extraRuns: 0, totalRuns: 4, isWicket: false }, 'boundary four, 4 runs'],
      [{ ...base, type: 'runs', batRuns: 6, extraRuns: 0, totalRuns: 6, isWicket: false }, 'maximum six, 6 runs'],
      [{ ...base, type: 'wicket', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: true, dismissal: { type: 'bowled' } }, 'wicket, batter bowled'],
      [{ ...base, type: 'wicket', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: true, dismissal: { type: 'caught' } }, 'wicket, batter caught'],
      [{ ...base, type: 'wide', batRuns: 0, extraRuns: 1, totalRuns: 1, isWicket: false }, 'wide ball, 1 extra'],
      [{ ...base, type: 'no_ball', batRuns: 0, extraRuns: 1, totalRuns: 1, isWicket: false }, 'no-ball, 1 extra, free hit next'],
      [{ ...base, type: 'no_ball', batRuns: 4, extraRuns: 1, totalRuns: 5, isWicket: false }, 'no-ball, 1 extra and 4 bat runs (5 total), free hit next'],
      [{ ...base, type: 'runs', batRuns: 6, extraRuns: 0, totalRuns: 6, isWicket: false, isFreeHit: true }, 'free hit maximum six, 6 runs'],
    ];

    for (const [ball, expected] of cases) {
      const fact = buildCompactBallFact(ball);
      expect(fact).toBe(expected);
      expect(fact).not.toContain('mum-01');
      expect(fact).not.toContain('del-05');
      expect(fact).not.toContain('18/1');
      expect(fact).not.toContain('1.3');
    }
  });

  it('accepts all 12 natural desired commentary examples and rejects bare label echoes', () => {
    const validExamples = [
      [{ type: 'dot', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: false }, 'No runs from this delivery.'],
      [{ type: 'runs', batRuns: 1, extraRuns: 0, totalRuns: 1, isWicket: false }, 'A single added to the total.'],
      [{ type: 'runs', batRuns: 2, extraRuns: 0, totalRuns: 2, isWicket: false }, 'Two runs added to the score.'],
      [{ type: 'runs', batRuns: 3, extraRuns: 0, totalRuns: 3, isWicket: false }, 'Three runs from that delivery.'],
      [{ type: 'runs', batRuns: 4, extraRuns: 0, totalRuns: 4, isWicket: false }, 'FOUR! A boundary for the batter!'],
      [{ type: 'runs', batRuns: 6, extraRuns: 0, totalRuns: 6, isWicket: false }, 'SIX! Maximum off the bat!'],
      [{ type: 'wicket', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: true, dismissal: { type: 'bowled' } }, 'OUT! The batter is bowled!'],
      [{ type: 'wicket', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: true, dismissal: { type: 'caught' } }, 'OUT! The catch is taken!'],
      [{ type: 'wide', batRuns: 0, extraRuns: 1, totalRuns: 1, isWicket: false }, 'A wide adds one extra.'],
      [{ type: 'no_ball', batRuns: 0, extraRuns: 1, totalRuns: 1, isWicket: false }, 'No-ball! A free hit follows.'],
      [{ type: 'no_ball', batRuns: 4, extraRuns: 1, totalRuns: 5, isWicket: false }, 'FOUR off a no-ball, five in total!'],
      [{ type: 'runs', batRuns: 6, extraRuns: 0, totalRuns: 6, isWicket: false, isFreeHit: true }, 'SIX from the free hit!'],
    ];

    for (const [ball, line] of validExamples) {
      expect(validateCommentaryLine(line, ball)).toEqual({
        valid: true,
        reason: null,
        commentary: line,
      });
    }

    // Bare label echoes observed in live verification must be rejected
    expect(
      validateCommentaryLine('Dot ball', { type: 'dot', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: false }).valid
    ).toBe(false);
    expect(
      validateCommentaryLine('1 run', { type: 'runs', batRuns: 1, extraRuns: 0, totalRuns: 1, isWicket: false }).valid
    ).toBe(false);
    expect(
      validateCommentaryLine('2 runs', { type: 'runs', batRuns: 2, extraRuns: 0, totalRuns: 2, isWicket: false }).valid
    ).toBe(false);
    expect(
      validateCommentaryLine('wicket bowled', { type: 'wicket', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: true, dismissal: { type: 'bowled' } }).valid
    ).toBe(false);
    expect(
      validateCommentaryLine('FOUR', { type: 'runs', batRuns: 4, extraRuns: 0, totalRuns: 4, isWicket: false }).valid
    ).toBe(false);
    expect(
      validateCommentaryLine('SIX', { type: 'runs', batRuns: 6, extraRuns: 0, totalRuns: 6, isWicket: false }).valid
    ).toBe(false);
  });

  it('uses targeted corrective prompts on bounded retries and sums actual retry token usage', async () => {
    const freeHitSix = {
      type: 'runs',
      batRuns: 6,
      extraRuns: 0,
      totalRuns: 6,
      isWicket: false,
      dismissal: null,
      isFreeHit: true,
    };

    const aiMock = vi
      .fn()
      .mockResolvedValueOnce({
        text: 'SIX! Maximum off the bat!',
        model: '@cf/ibm-granite/granite-4.0-h-micro',
        status: 200,
        durationMs: 30,
        usage: { promptTokens: 50, completionTokens: 6 },
      })
      .mockResolvedValueOnce({
        text: 'SIX from the free hit!',
        model: '@cf/ibm-granite/granite-4.0-h-micro',
        status: 200,
        durationMs: 28,
        usage: { promptTokens: 64, completionTokens: 6 },
      });

    const outcome = await generateBallCommentaryWithRetry(freeHitSix, {
      maxRetries: 1,
      aiClient: aiMock,
    });

    expect(aiMock).toHaveBeenCalledTimes(2);
    // Second call must include a targeted corrective instruction mentioning "free hit"
    expect(aiMock.mock.calls[1][0].messages[1].content).toContain('free hit');
    expect(aiMock.mock.calls[1][0].messages[1].content).not.toBe(
      aiMock.mock.calls[0][0].messages[1].content
    );
    expect(outcome.firstAttemptValid).toBe(false);
    expect(outcome.firstAttemptReason).toBe('missing_free_hit');
    expect(outcome.valid).toBe(true);
    expect(outcome.attempts).toBe(2);
    expect(outcome.commentary).toBe('SIX from the free hit!');
    expect(outcome.totalPromptTokens).toBe(114);
    expect(outcome.totalCompletionTokens).toBe(12);
  });

  it('rejects every real bad Cloudflare response plus semantic, numeric, and hallucination defects', () => {
    // Regression tests for all 6 actual bad Cloudflare outputs observed in manual verification
    expect(
      validateCommentaryLine('Zero runs, 10 wickets in 0.4 overs.', {
        type: 'dot', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: false, scoreAfter: 10, wicketsAfter: 0, oversAfter: '0.4',
      }).valid
    ).toBe(false);

    expect(
      validateCommentaryLine('2 runs, bowler concedes 0 runs.', {
        type: 'runs', batRuns: 2, extraRuns: 0, totalRuns: 2, isWicket: false, scoreAfter: 13, wicketsAfter: 0, oversAfter: '1.0',
      }).valid
    ).toBe(false);

    expect(
      validateCommentaryLine('3 runs, 16 wickets down in 1 over.', {
        type: 'runs', batRuns: 3, extraRuns: 0, totalRuns: 3, isWicket: false, scoreAfter: 16, wicketsAfter: 0, oversAfter: '1.1',
      }).valid
    ).toBe(false);

    expect(
      validateCommentaryLine('Impressive 20 wickets in 1.2 overs.', {
        type: 'runs', batRuns: 4, extraRuns: 0, totalRuns: 4, isWicket: false, scoreAfter: 20, wicketsAfter: 0, oversAfter: '1.2',
      }).valid
    ).toBe(false);

    expect(
      validateCommentaryLine('Fast bowler claims crucial wicket.', {
        type: 'wicket', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: true, dismissal: { type: 'bowled' },
      }).valid
    ).toBe(false);

    expect(
      validateCommentaryLine('Batsman at 4.', {
        type: 'no_ball', batRuns: 4, extraRuns: 1, totalRuns: 5, isWicket: false,
      }).valid
    ).toBe(false);

    const fourBall = {
      type: 'runs', batRuns: 4, extraRuns: 0, totalRuns: 4, isWicket: false, dismissal: null,
      scoreAfter: 12, wicketsAfter: 0, overNumber: 1, overRuns: 8, oversAfter: '0.3',
    };

    // Shot technique, fielding position, weather, distance, history
    expect(validateCommentaryLine('Gorgeous cover drive for four!', fourBall).reason).toBe('unsupported_detail');
    expect(validateCommentaryLine('Smashed past mid-wicket for four!', fourBall).reason).toBe('unsupported_detail');
    expect(validateCommentaryLine('Four runs despite the light rain!', fourBall).reason).toBe('unsupported_detail');
    expect(validateCommentaryLine('Launched 95 meters for four!', fourBall).reason).toBe('unsupported_detail');
    expect(validateCommentaryLine('A career best shot for four!', fourBall).reason).toBe('unsupported_detail');

    // Outcome, dismissal, written-number, and omission checks
    expect(validateCommentaryLine('Massive six added!', fourBall).reason).toBe('outcome_mismatch');
    expect(validateCommentaryLine('Nice stroke by the batter.', fourBall).reason).toBe('missing_outcome');
    expect(validateCommentaryLine('Four runs, five total.', fourBall).reason).toBe('ungrounded_written_number');
    expect(
      validateCommentaryLine('Caught safely, huge wicket!', {
        type: 'wicket', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: true, dismissal: { type: 'bowled' },
      }).reason
    ).toBe('dismissal_mismatch');
    expect(
      validateCommentaryLine('OUT! Wicket taken.', {
        type: 'wicket', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: true, dismissal: { type: 'bowled' },
      }).reason
    ).toBe('missing_dismissal_type');
    expect(
      validateCommentaryLine('SIX! Maximum runs!', {
        type: 'runs', batRuns: 6, extraRuns: 0, totalRuns: 6, isWicket: false, isFreeHit: true,
      }).reason
    ).toBe('missing_free_hit');

    // Repeated player names, empty & overly long output
    expect(
      validateCommentaryLine('Aarav Sharma slams four runs!', fourBall, {
        forbiddenNames: ['Aarav Sharma'],
      }).reason
    ).toBe('repeated_player_name');
    expect(validateCommentaryLine('   ', fourBall).reason).toBe('empty_commentary');
    expect(validateCommentaryLine('word '.repeat(40), fourBall).reason).toBe('too_long');
  });

  it('calls the AI client with lean maxTokens and low temperature, returning normalized usage + neurons', async () => {
    const aiMock = vi.fn().mockResolvedValue({
      text: '"SIX! Maximum runs off the bat."',
      model: '@cf/ibm-granite/granite-4.0-h-micro',
      status: 200,
      durationMs: 42,
      usage: { promptTokens: 45, completionTokens: 8, totalTokens: 53 },
    });

    const outcome = await generateBallCommentary(
      {
        type: 'runs',
        batRuns: 6,
        extraRuns: 0,
        totalRuns: 6,
        isWicket: false,
        dismissal: null,
        isFreeHit: false,
      },
      { aiClient: aiMock }
    );

    expect(aiMock.mock.calls[0][0].maxTokens).toBe(COMMENTARY_MAX_TOKENS);
    expect(aiMock.mock.calls[0][0].maxTokens).toBe(28);
    expect(aiMock.mock.calls[0][0].temperature).toBe(COMMENTARY_TEMPERATURE);
    expect(aiMock.mock.calls[0][0].temperature).toBe(0.25);
    expect(outcome.valid).toBe(true);
    expect(outcome.commentary).toBe('SIX! Maximum runs off the bat.');
    expect(outcome.estimatedNeurons).toBeCloseTo(0.150654, 5);
  });
});

describe('Non-Blocking CommentaryWorker, Recovery & WebSocket Integration', () => {
  it('never blocks ball broadcast, handles out-of-order responses, persists to Ball, and broadcasts exact WS commentary event', async () => {
    const resolvers = new Map();
    const worker = new CommentaryWorker({
      enabled: true,
      maxConcurrency: 2,
      maxRetries: 2,
      recoveryIntervalMs: 0,
      isConfigured: () => true,
      generator: (ball) =>
        new Promise((resolve) => {
          resolvers.set(ball.seq, resolve);
        }),
    });

    const wsCommentaryEvents = [];
    const off = worker.onCommentary((evt) => {
      wsCommentaryEvents.push(evt);
      // Mirror wsServer.js exact payload
      const json = JSON.stringify({
        type: 'commentary',
        matchId: evt.matchId,
        cycleId: evt.cycleId,
        seq: evt.seq,
        commentary: evt.commentary,
      });
      for (const client of wsGateway.wss.clients) {
        if (client.readyState === WebSocket.OPEN) {
          client.send(json);
        }
      }
    });

    try {
      worker.start();
      const client = await connectWs(DEMO_MATCH_ID, 0);
      await new Promise((r) => setTimeout(r, 80));

      const d1 = await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 4 });
      const d2 = await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 1 });

      // Broadcast balls immediately BEFORE AI resolves
      wsGateway.broadcastBall({ ball: d1.ball, match: d1.match });
      wsGateway.broadcastBall({ ball: d2.ball, match: d2.match });
      worker.schedule(d1);
      worker.schedule(d2);
      // Duplicate schedule must be ignored
      expect(worker.schedule(d1)).toBe(false);

      expect(await waitFor(() => resolvers.size === 2)).toBe(true);
      expect(await waitFor(() => client.messages.filter((m) => m.type === 'ball').length === 2)).toBe(true);

      // Resolve seq 2 FIRST (out of order!)
      resolvers.get(2)({
        valid: true,
        commentary: 'Smart single keeps things moving.',
        usage: { promptTokens: 58, completionTokens: 7 },
        estimatedNeurons: 0.16,
      });
      await waitFor(() => wsCommentaryEvents.length === 1);

      // Resolve seq 1 LATER
      resolvers.get(1)({
        valid: true,
        commentary: 'A valuable boundary!',
        usage: { promptTokens: 58, completionTokens: 6 },
        estimatedNeurons: 0.15,
      });
      await waitFor(() => wsCommentaryEvents.length === 2);
      await waitFor(() => client.messages.filter((m) => m.type === 'commentary').length === 2);

      // Verify exact WS event contract
      const commMsgs = client.messages.filter((m) => m.type === 'commentary');
      expect(commMsgs.find((m) => m.seq === 1)).toEqual({
        type: 'commentary',
        matchId: DEMO_MATCH_ID,
        cycleId: 1,
        seq: 1,
        commentary: 'A valuable boundary!',
      });
      expect(commMsgs.find((m) => m.seq === 2)).toEqual({
        type: 'commentary',
        matchId: DEMO_MATCH_ID,
        cycleId: 1,
        seq: 2,
        commentary: 'Smart single keeps things moving.',
      });

      // Verify persistence & replay include commentary without changing seq
      const replayed = await getBallsSince(DEMO_MATCH_ID, 0);
      expect(replayed.map((b) => [b.seq, b.commentary])).toEqual([
        [1, 'A valuable boundary!'],
        [2, 'Smart single keeps things moving.'],
      ]);
      expect(await CommentaryJob.countDocuments({})).toBe(0);

      // Verify existing valid commentary is never overwritten
      const skip = await attachBallCommentary(DEMO_MATCH_ID, 1, 'Should not overwrite', {
        onlyIfEmpty: true,
      });
      expect(skip.updated).toBe(false);
      expect(skip.commentary).toBe('A valuable boundary!');
    } finally {
      off();
      await worker.stop();
    }
  });

  it('retries with backoff on provider failures, marks exhausted jobs failed, and never persists fake commentary', async () => {
    let calls = 0;
    const worker = new CommentaryWorker({
      enabled: true,
      maxConcurrency: 1,
      maxRetries: 1,
      recoveryIntervalMs: 0,
      isConfigured: () => true,
      backoffFn: () => 50,
      generator: async () => {
        calls += 1;
        if (calls === 1) {
          const err = new Error('timeout');
          err.aiReason = 'timeout';
          throw err;
        }
        return { valid: false, reason: 'unsupported_detail', commentary: null };
      },
    });

    try {
      worker.start();
      const d1 = await persistDelivery(DEMO_MATCH_ID, { type: 'dot' });
      worker.schedule(d1);

      expect(
        await waitFor(async () => {
          const job = await CommentaryJob.findOne({ matchId: DEMO_MATCH_ID, seq: 1 }).lean();
          return job?.attempts === 1 && job?.status === 'pending';
        })
      ).toBe(true);

      await new Promise((r) => setTimeout(r, 70));
      await worker.recoverPendingJobs({ limit: 5 });

      expect(
        await waitFor(async () => {
          const job = await CommentaryJob.findOne({ matchId: DEMO_MATCH_ID, seq: 1 }).lean();
          return job?.status === 'failed' && job?.attempts === 2;
        })
      ).toBe(true);

      const savedBall = await Ball.findOne({ matchId: DEMO_MATCH_ID, seq: 1 }).lean();
      expect(savedBall.commentary).toBeNull();
      expect(savedBall.seq).toBe(1);
    } finally {
      await worker.stop();
    }
  });

  it('recovers post-feature pending jobs after restart without backfilling pre-feature balls', async () => {
    // Ball 1: pre-feature delivery (no CommentaryJob)
    await persistDelivery(DEMO_MATCH_ID, { type: 'dot' });
    // Ball 2: post-feature delivery with pending job
    const d2 = await persistDelivery(DEMO_MATCH_ID, { type: 'runs', runs: 6 });
    await CommentaryJob.create({
      matchId: DEMO_MATCH_ID,
      cycleId: d2.ball.cycleId,
      seq: d2.ball.seq,
      status: 'pending',
      attempts: 0,
      nextAttemptAt: new Date(Date.now() - 1000),
    });

    const recovered = [];
    const worker = new CommentaryWorker({
      enabled: true,
      maxConcurrency: 2,
      maxRetries: 2,
      recoveryIntervalMs: 0,
      isConfigured: () => true,
      generator: async (ball) => ({
        valid: true,
        commentary: `Massive six on ball ${ball.seq}!`,
        usage: { promptTokens: 55, completionTokens: 6 },
        estimatedNeurons: 0.14,
      }),
    });
    const off = worker.onCommentary((evt) => recovered.push(evt));

    try {
      worker.start();
      const count = await worker.recoverPendingJobs({ limit: 10 });
      expect(count).toBe(1);
      expect(await waitFor(() => recovered.length === 1)).toBe(true);

      const b1 = await Ball.findOne({ matchId: DEMO_MATCH_ID, seq: 1 }).lean();
      const b2 = await Ball.findOne({ matchId: DEMO_MATCH_ID, seq: 2 }).lean();
      expect(b1.commentary).toBeNull(); // Pre-feature untouched
      expect(b2.commentary).toBe('Massive six on ball 2!');
    } finally {
      off();
      await worker.stop();
    }
  });

  it('attaches commentary safely to archived BallArchive deliveries without overwriting existing commentary', async () => {
    await playCompleteCycle(DEMO_MATCH_ID);
    await startNextCycle(DEMO_MATCH_ID, { autoArchive: false });
    await playCompleteCycle(DEMO_MATCH_ID);
    await startNextCycle(DEMO_MATCH_ID, { autoArchive: false });
    await archiveCompletedCycle(DEMO_MATCH_ID, 1);

    const attached = await attachBallCommentary(DEMO_MATCH_ID, 1, 'Archived six line!', {
      onlyIfEmpty: true,
    });
    expect(attached).toMatchObject({
      location: 'archive',
      cycleId: 1,
      seq: 1,
      updated: true,
      commentary: 'Archived six line!',
    });

    const skipped = await attachBallCommentary(DEMO_MATCH_ID, 1, 'Overwrite attempt', {
      onlyIfEmpty: true,
    });
    expect(skipped).toMatchObject({
      location: 'archive',
      cycleId: 1,
      seq: 1,
      updated: false,
      skipped: 'already_set',
      commentary: 'Archived six line!',
    });

    const replayed = await getBallsSince(DEMO_MATCH_ID, 0, { maxSeq: 2 });
    expect(replayed[0].commentary).toBe('Archived six line!');
  });

  it('returns admin POST /api/matches/demo/simulate immediately without waiting on AI commentary', async () => {
    const start = Date.now();
    const res = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    const elapsed = Date.now() - start;

    expect(res.status).toBe(200);
    expect(res.body.delivery.seq).toBe(1);
    expect(res.body.delivery.commentary).toBeNull();
    expect(elapsed).toBeLessThan(1500);
  });
});
