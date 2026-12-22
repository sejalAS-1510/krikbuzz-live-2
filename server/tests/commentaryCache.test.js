import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import Ball from '../src/models/Ball.js';
import CommentaryCache from '../src/models/CommentaryCache.js';
import CommentaryJob from '../src/models/CommentaryJob.js';
import Match from '../src/models/Match.js';
import {
  CommentaryCacheService,
  createMongoCacheStore,
  pickVariationAvoidingRepeat,
} from '../src/services/ai/commentaryCache.js';
import {
  BASE_KEY_SPECS,
  TEMPLATE_TIMEOUT_MS,
  buildCommentarySignature,
  generateCommentaryTemplate,
  getAllBaseKeys,
  getCommentaryBaseKey,
  renderCommentaryTemplate,
  validateCommentaryLine,
  validateCommentaryTemplate,
} from '../src/services/ai/commentaryService.js';
import { CommentaryWorker } from '../src/services/ai/commentaryWorker.js';
import {
  DEMO_MATCH_ID,
  getOrCreateDemoMatch,
  persistDelivery,
} from '../src/services/matchPersistence.js';

let replSet;

const SYNTHETIC_PLAYERS = {
  batter: 'Aarav Sharma',
  bowler: 'Mayank Chauhan',
  fielder: 'Rohan Verma',
};

const waitFor = async (predicate, timeoutMs = 4000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
};

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    binary: { version: '8.0.15' },
  });
  await mongoose.connect(replSet.getUri(), { dbName: 'krikbuzz_live_commentary_cache_test' });
  await Match.syncIndexes();
  await Ball.syncIndexes();
  await CommentaryJob.syncIndexes();
  await CommentaryCache.syncIndexes();
});

beforeEach(async () => {
  await CommentaryCache.deleteMany({});
  await CommentaryJob.deleteMany({});
  await Ball.deleteMany({});
  await Match.deleteMany({});
  await getOrCreateDemoMatch();
});

afterAll(async () => {
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
});

describe('AI-Generated Sentence Templates — Validation, Placeholders & Grounding', () => {
  it('accepts natural broadcast templates and rejects standalone reactions, predictions, no-ball causes, and bad placeholders', () => {
    // Intended broadcast-style templates must all pass
    const validTemplates = {
      dot: 'A dot ball from {bowler}.',
      runs_1: '{batter} picks up a single.',
      runs_2: '{batter} adds two runs.',
      runs_3: 'Three runs for {batter}.',
      runs_4: 'FOUR! A boundary for {batter}.',
      runs_6: 'SIX! Maximum for {batter}.',
      wicket_bowled: 'OUT! {bowler} bowls {batter}.',
      wicket_caught: 'OUT! {batter} is caught by {fielder}.',
      wide: 'A wide from {bowler} adds one extra.',
      no_ball_0: 'No-ball from {bowler}, one extra run.',
      no_ball_runs: 'No-ball! {batRuns} off the bat, {totalRuns} in total.',
    };

    for (const [baseKey, tpl] of Object.entries(validTemplates)) {
      expect(validateCommentaryTemplate(tpl, baseKey)).toEqual({
        valid: true,
        reason: null,
        template: tpl,
      });
    }

    // Narrow wicket_caught normalization and reversed dismissal attribution rejection
    expect(
      validateCommentaryTemplate('{batter} caught {fielder}!', 'wicket_caught')
    ).toEqual({
      valid: true,
      reason: null,
      template: '{batter} caught by {fielder}!',
    });
    expect(
      validateCommentaryTemplate('{fielder} catches {batter}.', 'wicket_caught').valid
    ).toBe(true);
    expect(
      renderCommentaryTemplate(
        validateCommentaryTemplate('{batter} caught {fielder}!', 'wicket_caught').template,
        { type: 'wicket', batRuns: 0, extraRuns: 0, isWicket: true, dismissal: { type: 'caught' } },
        SYNTHETIC_PLAYERS
      )
    ).toBe('Aarav Sharma caught by Rohan Verma!');
    expect(
      validateCommentaryTemplate('{fielder} is caught by {batter}!', 'wicket_caught')
    ).toMatchObject({ valid: false, reason: 'incorrect_attribution' });
    expect(
      validateCommentaryTemplate('{batter} catches {fielder}.', 'wicket_caught')
    ).toMatchObject({ valid: false, reason: 'incorrect_attribution' });
    expect(
      validateCommentaryTemplate('{batter} bowls {bowler}!', 'wicket_bowled')
    ).toMatchObject({ valid: false, reason: 'incorrect_attribution' });

    // All 3 requested wicket_bowled phrasings must pass (strictly distinct from caught)
    for (const tpl of [
      '{bowler} bowls {batter}!',
      '{batter} is bowled by {bowler}!',
      'OUT! {batter} is bowled!',
    ]) {
      expect(validateCommentaryTemplate(tpl, 'wicket_bowled')).toEqual({
        valid: true,
        reason: null,
        template: tpl,
      });
    }
    expect(
      validateCommentaryTemplate('OUT! {batter} is caught by {fielder}!', 'wicket_bowled').valid
    ).toBe(false);

    // Narrow runs_4 grammatical normalization only for exact "{batter} hits a four for {bowler}."
    expect(
      validateCommentaryTemplate('{batter} hits a four for {bowler}.', 'runs_4')
    ).toEqual({
      valid: true,
      reason: null,
      template: '{batter} hits a four off {bowler}.',
    });
    expect(
      renderCommentaryTemplate(
        validateCommentaryTemplate('{batter} hits a four for {bowler}.', 'runs_4').template,
        { type: 'runs', batRuns: 4, extraRuns: 0, totalRuns: 4, isWicket: false, isFreeHit: false },
        SYNTHETIC_PLAYERS
      )
    ).toBe('Aarav Sharma hits a four off Mayank Chauhan.');
    expect(
      renderCommentaryTemplate(
        validateCommentaryTemplate('{batter} hits a four for {bowler}.', 'runs_4').template,
        { type: 'runs', batRuns: 4, extraRuns: 0, totalRuns: 4, isWicket: false, isFreeHit: true },
        SYNTHETIC_PLAYERS
      )
    ).toBe('Aarav Sharma hits a four off Mayank Chauhan. (Free hit.)');

    // Unrelated incorrect attribution MUST remain rejected (no global "for" -> "off" replace)
    expect(
      validateCommentaryTemplate('{batter} hits a six for {bowler}.', 'runs_6')
    ).toMatchObject({ valid: false, reason: 'incorrect_attribution' });
    expect(
      validateCommentaryTemplate('{batter} scores four for {bowler}.', 'runs_4')
    ).toMatchObject({ valid: false, reason: 'incorrect_attribution' });
    expect(
      validateCommentaryTemplate('{batter} hits a four by {bowler}.', 'runs_4')
    ).toMatchObject({ valid: false, reason: 'incorrect_attribution' });
    expect(
      validateCommentaryTemplate('{batter} hits a four off {bowler}.', 'runs_4').valid
    ).toBe(true);

    // no_ball_0 must NOT allow {batter} (extras belong to the team)
    expect(
      validateCommentaryTemplate('No-ball extra awarded to {batter}.', 'no_ball_0')
    ).toMatchObject({ valid: false, reason: 'disallowed_placeholder' });
    expect(
      validateCommentaryTemplate('No-ball from {bowler}, one extra run.', 'no_ball_0').valid
    ).toBe(true);

    // Baseball terminology rejected
    expect(
      validateCommentaryTemplate('{batter} is struck out by {bowler}!', 'wicket_bowled').valid
    ).toBe(false);
    expect(
      validateCommentaryTemplate('Huge strikeout for {bowler} on {batter}!', 'wicket_bowled').valid
    ).toBe(false);

    // Redundant repeated run/boundary wording rejected (e.g. "hits a four for four")
    expect(
      validateCommentaryTemplate('{batter} hits a four for four.', 'runs_4')
    ).toMatchObject({ valid: false, reason: 'redundant_wording' });
    expect(
      validateCommentaryTemplate('{batter} hits a six for six.', 'runs_6')
    ).toMatchObject({ valid: false, reason: 'redundant_wording' });
    // Distinct valid phrasing remains accepted
    expect(
      validateCommentaryTemplate('{batter} scores a boundary for four.', 'runs_4').valid
    ).toBe(true);

    // Malformed numeric-placeholder templates rejected
    expect(
      validateCommentaryTemplate('A wide by {bowler}, granting one extra run to {extraRuns}.', 'wide')
    ).toMatchObject({ valid: false, reason: 'malformed_placeholder' });
    expect(
      validateCommentaryTemplate('No-ball by {bowler}, {totalRuns} total, giving {extraRuns} to {batRuns}.', 'no_ball_runs')
    ).toMatchObject({ valid: false, reason: 'malformed_placeholder' });

    // Standalone reactions & fluff must be rejected
    expect(validateCommentaryTemplate('Stale Silence!', 'dot').valid).toBe(false);
    expect(validateCommentaryTemplate('Cricket bliss!', 'runs_4').valid).toBe(false);
    expect(validateCommentaryTemplate('Victory in sight!', 'runs_6').valid).toBe(false);

    // Invented no-ball causes must be rejected
    expect(
      validateCommentaryTemplate('No-ball due to overstep by {bowler}.', 'no_ball_0').valid
    ).toBe(false);
    expect(
      validateCommentaryTemplate('Front foot no-ball from {bowler}.', 'no_ball_0').valid
    ).toBe(false);

    // Disallowed / unknown / malformed placeholders must be rejected
    expect(
      validateCommentaryTemplate('FOUR! {batter} hits {speed} boundary.', 'runs_4').reason
    ).toBe('disallowed_placeholder');
    expect(
      validateCommentaryTemplate('FOUR! A boundary for {fielder}.', 'runs_4').reason
    ).toBe('disallowed_placeholder');
    expect(
      validateCommentaryTemplate('FOUR! A boundary for {batter.', 'runs_4').reason
    ).toBe('malformed_placeholder');

    // Invented player counts & physical actions rejected
    expect(
      validateCommentaryTemplate('3 batsmen score for {batter}.', 'runs_3').valid
    ).toBe(false);
    expect(
      validateCommentaryTemplate('{batter} scampering for two runs.', 'runs_2').valid
    ).toBe(false);

    // runs_4 wrong outcome rejected
    expect(
      validateCommentaryTemplate('SIX! A big hit for {batter}.', 'runs_4').valid
    ).toBe(false);

    // Existing full-line regressions still rejected
    expect(
      validateCommentaryLine('3 batsmen score.', {
        type: 'runs', batRuns: 3, extraRuns: 0, totalRuns: 3, isWicket: false,
      }).valid
    ).toBe(false);
    expect(
      validateCommentaryLine('Four boundaries, four runs scored!', {
        type: 'runs', batRuns: 4, extraRuns: 0, totalRuns: 4, isWicket: false,
      }).valid
    ).toBe(false);
    expect(
      validateCommentaryLine('Batter dismissed by bowled.', {
        type: 'wicket', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: true, dismissal: { type: 'bowled' },
      }).valid
    ).toBe(false);
    expect(
      validateCommentaryLine('Wide delivery, free hit awarded.', {
        type: 'wide', batRuns: 0, extraRuns: 1, totalRuns: 1, isWicket: false, isFreeHit: false,
      }).valid
    ).toBe(false);
  });

  it('sends targeted few-shot examples per base key including runs_4', async () => {
    const aiMock = vi.fn().mockResolvedValue({
      text: 'FOUR! A boundary for {batter}.',
      model: '@cf/ibm-granite/granite-4.0-h-micro',
      status: 200,
      durationMs: 25,
      usage: { promptTokens: 90, completionTokens: 9 },
    });

    const res = await generateCommentaryTemplate(
      { type: 'runs', batRuns: 4, extraRuns: 0, isWicket: false, isFreeHit: false },
      { aiClient: aiMock }
    );

    const prompt = aiMock.mock.calls[0][0].messages[1].content;
    expect(aiMock.mock.calls[0][0].timeoutMs).toBe(TEMPLATE_TIMEOUT_MS);
    expect(aiMock.mock.calls[0][0].timeoutMs).toBe(20_000);
    expect(prompt).toContain('FOUR! A boundary for {batter}.');
    expect(prompt).toContain('{batter}');
    expect(res).toMatchObject({
      valid: true,
      baseKey: 'runs_4',
      template: 'FOUR! A boundary for {batter}.',
    });

    // Rejected wicket_bowled output surfaces sanitized rejectedTemplate and triggers specific retry guidance
    const bowledMock = vi
      .fn()
      .mockResolvedValueOnce({
        text: 'Commentator: OUT! {bowler} dismisses {batter}!',
        model: '@cf/ibm-granite/granite-4.0-h-micro',
        status: 200,
        durationMs: 25,
        usage: { promptTokens: 80, completionTokens: 8 },
      })
      .mockResolvedValueOnce({
        text: 'OUT! {batter} is bowled by {bowler}!',
        model: '@cf/ibm-granite/granite-4.0-h-micro',
        status: 200,
        durationMs: 24,
        usage: { promptTokens: 85, completionTokens: 8 },
      });

    const bowledBall = {
      type: 'wicket',
      batRuns: 0,
      extraRuns: 0,
      isWicket: true,
      dismissal: { type: 'bowled' },
    };
    const first = await generateCommentaryTemplate(bowledBall, { aiClient: bowledMock });
    expect(first).toMatchObject({
      valid: false,
      reason: 'missing_dismissal_type',
      rejectedTemplate: 'OUT! {bowler} dismisses {batter}!',
    });

    const second = await generateCommentaryTemplate(bowledBall, {
      aiClient: bowledMock,
      retryReason: first.reason,
    });
    expect(bowledMock.mock.calls[1][0].messages[1].content).toContain('"bowled" or "bowls"');
    expect(second).toMatchObject({
      valid: true,
      baseKey: 'wicket_bowled',
      template: 'OUT! {batter} is bowled by {bowler}!',
    });
  });

  it('renders all 28 reachable signatures from 11 base templates with zero unresolved placeholders and deterministic free-hit context', () => {
    const templates = {};
    for (const [k, spec] of Object.entries(BASE_KEY_SPECS)) {
      templates[k] = spec.examples[0];
    }
    expect(getAllBaseKeys()).toHaveLength(11);

    const fixtures = [];
    const signatures = new Set();
    for (const isFreeHit of [false, true]) {
      fixtures.push({ type: 'dot', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: false, isFreeHit });
      for (const batRuns of [1, 2, 3, 4, 6]) {
        fixtures.push({ type: 'runs', batRuns, extraRuns: 0, totalRuns: batRuns, isWicket: false, isFreeHit });
      }
      fixtures.push({ type: 'wide', batRuns: 0, extraRuns: 1, totalRuns: 1, isWicket: false, isFreeHit });
      for (const batRuns of [0, 1, 2, 3, 4, 6]) {
        fixtures.push({
          type: 'no_ball',
          batRuns,
          extraRuns: 1,
          totalRuns: batRuns + 1,
          isWicket: false,
          isFreeHit,
          grantsFreeHit: true,
        });
      }
    }
    fixtures.push({ type: 'wicket', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: true, dismissal: { type: 'bowled' } });
    fixtures.push({ type: 'wicket', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: true, dismissal: { type: 'caught' } });

    for (const ball of fixtures) {
      signatures.add(buildCommentarySignature(ball));
      const baseKey = getCommentaryBaseKey(ball);
      const rendered = renderCommentaryTemplate(templates[baseKey], ball, SYNTHETIC_PLAYERS);
      expect(rendered).toBeTruthy();
      expect(rendered).not.toMatch(/\{|\}/);
      if (ball.type === 'no_ball') {
        expect(rendered).toContain(ball.isFreeHit ? 'Free hit continues.' : 'Free hit next.');
      } else if (ball.type === 'wide' && ball.isFreeHit) {
        expect(rendered).toContain('Free hit continues.');
      } else if (ball.isFreeHit) {
        expect(rendered).toContain('(Free hit.)');
      }
    }
    expect(signatures.size).toBe(28);
  });

  it('rotates variations without immediate repetition when pool size >= 2', () => {
    const pool = ['Tpl A', 'Tpl B', 'Tpl C'];
    const p1 = pickVariationAvoidingRepeat(pool, -1);
    const p2 = pickVariationAvoidingRepeat(pool, p1.index);
    const p3 = pickVariationAvoidingRepeat(pool, p2.index);
    const p4 = pickVariationAvoidingRepeat(pool, p3.index);
    expect([p1.text, p2.text, p3.text, p4.text]).toEqual(['Tpl A', 'Tpl B', 'Tpl C', 'Tpl A']);
  });
});

describe('CommentaryCacheService — Template Caching, Reuse, Recovery & Worker Integration', () => {
  it('reuses cached runs_4 templates across standard & free-hit deliveries, deduplicates misses, persists, and invalidates by version', async () => {
    const templates = [
      'FOUR! A boundary for {batter}.',
      '{batter} scores a boundary for four.',
      'Four runs for {batter} off {bowler}.',
    ];
    let idx = 0;
    const generator = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 40));
      const template = templates[idx % templates.length];
      idx += 1;
      return {
        valid: true,
        template,
        phrase: template,
        usage: { promptTokens: 85, completionTokens: 9 },
      };
    });

    const fourStd = { type: 'runs', batRuns: 4, extraRuns: 0, totalRuns: 4, isWicket: false, isFreeHit: false };
    const fourFh = { type: 'runs', batRuns: 4, extraRuns: 0, totalRuns: 4, isWicket: false, isFreeHit: true };

    const service = new CommentaryCacheService({
      store: createMongoCacheStore(),
      generator,
      version: 'v5',
      targetSize: 3,
      backoffFn: () => 0,
    });

    const concurrent = await Promise.all([
      service.getOrFillVariation(fourStd, { playerNames: SYNTHETIC_PLAYERS }),
      service.getOrFillVariation(fourFh, { playerNames: SYNTHETIC_PLAYERS }),
      service.getOrFillVariation(fourStd, { playerNames: SYNTHETIC_PLAYERS }),
    ]);
    expect(generator).toHaveBeenCalledTimes(1);
    expect(concurrent[0].commentary).toBe('FOUR! A boundary for Aarav Sharma.');
    expect(concurrent[1].commentary).toBe('FOUR! A boundary for Aarav Sharma. (Free hit.)');

    // Subsequent hits lazily fill pool to 3
    await service.getOrFillVariation(fourStd, { playerNames: SYNTHETIC_PLAYERS });
    await service.waitForBackgroundFills();
    await service.getOrFillVariation(fourStd, { playerNames: SYNTHETIC_PLAYERS });
    await service.waitForBackgroundFills();

    const doc = await CommentaryCache.findOne({ signature: 'runs_4', version: 'v5' }).lean();
    expect(doc.variations).toHaveLength(3);

    // Version bump invalidates old v5 pool cleanly
    const v6Gen = vi.fn().mockResolvedValue({
      valid: true,
      template: 'Four runs added for {batter}!',
      phrase: 'Four runs added for {batter}!',
      usage: { promptTokens: 80, completionTokens: 8 },
    });
    const v6Service = new CommentaryCacheService({
      store: createMongoCacheStore(),
      generator: v6Gen,
      version: 'v6',
      targetSize: 3,
    });
    const v6Res = await v6Service.getOrFillVariation(fourStd, { playerNames: SYNTHETIC_PLAYERS });
    expect(v6Gen).toHaveBeenCalledTimes(1);
    expect(v6Res.commentary).toBe('Four runs added for Aarav Sharma!');
  });

  it('recovers uncovered base key after transient timeouts instead of permanently abandoning it', async () => {
    let calls = 0;
    const gen = vi.fn(async () => {
      calls += 1;
      if (calls <= 2) {
        const err = new Error('timeout');
        err.aiReason = 'timeout';
        throw err;
      }
      return {
        valid: true,
        template: 'A dot ball from {bowler}.',
        phrase: 'A dot ball from {bowler}.',
        usage: { promptTokens: 70, completionTokens: 7 },
      };
    });

    const dotBall = { type: 'dot', batRuns: 0, extraRuns: 0, isWicket: false, isFreeHit: false };
    const service = new CommentaryCacheService({
      store: createMongoCacheStore(),
      generator: gen,
      version: 'v5',
      targetSize: 1,
      maxFillAttempts: 2,
      backoffFn: () => 0,
      transientRecoveryMs: 0,
    });

    expect((await service.getOrFillVariation(dotBall, { playerNames: SYNTHETIC_PLAYERS })).valid).toBe(false);
    expect((await service.getOrFillVariation(dotBall, { playerNames: SYNTHETIC_PLAYERS })).valid).toBe(false);
    expect(service.getMetrics().timeoutAttempts).toBe(2);
    const recovered = await service.getOrFillVariation(dotBall, { playerNames: SYNTHETIC_PLAYERS });
    expect(recovered.valid).toBe(true);
    expect(recovered.commentary).toBe('A dot ball from Mayank Chauhan.');
  });

  it('resolves authoritative player names in CommentaryWorker and persists rendered sentences on Ball', async () => {
    const generator = vi.fn().mockResolvedValue({
      valid: true,
      template: 'A dot ball from {bowler}.',
      phrase: 'A dot ball from {bowler}.',
      usage: { promptTokens: 72, completionTokens: 7 },
    });

    const cacheService = new CommentaryCacheService({
      store: createMongoCacheStore(),
      generator,
      version: 'v5',
      targetSize: 1,
    });

    const worker = new CommentaryWorker({
      enabled: true,
      maxConcurrency: 2,
      maxRetries: 1,
      recoveryIntervalMs: 0,
      isConfigured: () => true,
      cacheService,
    });

    const emitted = [];
    const off = worker.onCommentary((evt) => emitted.push(evt));

    try {
      worker.start();
      const d1 = await persistDelivery(DEMO_MATCH_ID, { type: 'dot' });
      const d2 = await persistDelivery(DEMO_MATCH_ID, { type: 'dot' });

      worker.schedule(d1);
      expect(await waitFor(() => emitted.length === 1)).toBe(true);
      worker.schedule(d2);
      expect(await waitFor(() => emitted.length === 2)).toBe(true);

      expect(generator).toHaveBeenCalledTimes(1);
      const balls = await Ball.find({ matchId: DEMO_MATCH_ID }).sort({ seq: 1 }).lean();
      // Authoritative player name substituted — never raw player ID like "del-05"
      expect(balls[0].commentary).toMatch(/^A dot ball from [A-Z][a-z]+ [A-Z][a-z]+\.$/);
      expect(balls[0].commentary).not.toContain('del-');
      expect(balls[0].commentary).not.toContain('{bowler}');
    } finally {
      off();
      await worker.stop();
    }
  });
});
