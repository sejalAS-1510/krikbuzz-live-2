import { env } from '../config/env.js';
import { getCloudflareConfig } from '../services/ai/cloudflareClient.js';
import {
  COMMENTARY_CACHE_VERSION,
  COMMENTARY_TARGET_DAILY_NEURONS,
  DELIVERIES_PER_DAY_AT_2500MS,
  TEMPLATE_TIMEOUT_MS,
  buildCommentarySignature,
  calculateRawNeurons,
  getAllBaseKeys,
  getCommentaryBaseKey,
} from '../services/ai/commentaryService.js';
import {
  CommentaryCacheService,
  createMemoryCacheStore,
} from '../services/ai/commentaryCache.js';

/**
 * Isolated manual verification script for constrained AI-generated cricket
 * sentence templates with authoritative placeholder substitution across all
 * 28 reachable T5 signatures (NO MongoDB Atlas connection required).
 *
 * Execute manually once server/.env is configured with Cloudflare credentials:
 *
 *   node server/src/scripts/verifyAICommentary.js
 *
 * Security guarantees:
 * - Never prints credentials, Authorization headers, or raw provider responses.
 * - Uses bounded attempts per base key (no infinite loops).
 */
const TARGET_VARIATIONS = 3;
const MAX_FILL_ATTEMPTS = 5;

const SYNTHETIC_PLAYERS = {
  batter: 'Aarav Sharma',
  bowler: 'Mayank Chauhan',
  fielder: 'Rohan Verma',
};

const SUPPORTED_FIXTURES = [
  // Dot & legal runs (standard + free hit) = 12
  { label: 'dot', type: 'dot', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: false, dismissal: null, isFreeHit: false },
  { label: 'dot-fh', type: 'dot', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: false, dismissal: null, isFreeHit: true },
  { label: 'single', type: 'runs', batRuns: 1, extraRuns: 0, totalRuns: 1, isWicket: false, dismissal: null, isFreeHit: false },
  { label: 'single-fh', type: 'runs', batRuns: 1, extraRuns: 0, totalRuns: 1, isWicket: false, dismissal: null, isFreeHit: true },
  { label: 'double', type: 'runs', batRuns: 2, extraRuns: 0, totalRuns: 2, isWicket: false, dismissal: null, isFreeHit: false },
  { label: 'double-fh', type: 'runs', batRuns: 2, extraRuns: 0, totalRuns: 2, isWicket: false, dismissal: null, isFreeHit: true },
  { label: 'triple', type: 'runs', batRuns: 3, extraRuns: 0, totalRuns: 3, isWicket: false, dismissal: null, isFreeHit: false },
  { label: 'triple-fh', type: 'runs', batRuns: 3, extraRuns: 0, totalRuns: 3, isWicket: false, dismissal: null, isFreeHit: true },
  { label: 'four', type: 'runs', batRuns: 4, extraRuns: 0, totalRuns: 4, isWicket: false, dismissal: null, isFreeHit: false },
  { label: 'four-fh', type: 'runs', batRuns: 4, extraRuns: 0, totalRuns: 4, isWicket: false, dismissal: null, isFreeHit: true },
  { label: 'six', type: 'runs', batRuns: 6, extraRuns: 0, totalRuns: 6, isWicket: false, dismissal: null, isFreeHit: false },
  { label: 'six-fh', type: 'runs', batRuns: 6, extraRuns: 0, totalRuns: 6, isWicket: false, dismissal: null, isFreeHit: true },
  // Wickets = 2
  { label: 'wicket-bowled', type: 'wicket', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: true, dismissal: { type: 'bowled' }, isFreeHit: false },
  { label: 'wicket-caught', type: 'wicket', batRuns: 0, extraRuns: 0, totalRuns: 0, isWicket: true, dismissal: { type: 'caught' }, isFreeHit: false },
  // Wides = 2
  { label: 'wide', type: 'wide', batRuns: 0, extraRuns: 1, totalRuns: 1, isWicket: false, dismissal: null, isFreeHit: false },
  { label: 'wide-fh', type: 'wide', batRuns: 0, extraRuns: 1, totalRuns: 1, isWicket: false, dismissal: null, isFreeHit: true },
  // No-balls (standard) = 6
  { label: 'no-ball-0', type: 'no_ball', batRuns: 0, extraRuns: 1, totalRuns: 1, isWicket: false, dismissal: null, isFreeHit: false, grantsFreeHit: true },
  { label: 'no-ball-1', type: 'no_ball', batRuns: 1, extraRuns: 1, totalRuns: 2, isWicket: false, dismissal: null, isFreeHit: false, grantsFreeHit: true },
  { label: 'no-ball-2', type: 'no_ball', batRuns: 2, extraRuns: 1, totalRuns: 3, isWicket: false, dismissal: null, isFreeHit: false, grantsFreeHit: true },
  { label: 'no-ball-3', type: 'no_ball', batRuns: 3, extraRuns: 1, totalRuns: 4, isWicket: false, dismissal: null, isFreeHit: false, grantsFreeHit: true },
  { label: 'no-ball-4', type: 'no_ball', batRuns: 4, extraRuns: 1, totalRuns: 5, isWicket: false, dismissal: null, isFreeHit: false, grantsFreeHit: true },
  { label: 'no-ball-6', type: 'no_ball', batRuns: 6, extraRuns: 1, totalRuns: 7, isWicket: false, dismissal: null, isFreeHit: false, grantsFreeHit: true },
  // No-balls during an existing free hit = 6
  { label: 'no-ball-0-fh', type: 'no_ball', batRuns: 0, extraRuns: 1, totalRuns: 1, isWicket: false, dismissal: null, isFreeHit: true, grantsFreeHit: true },
  { label: 'no-ball-1-fh', type: 'no_ball', batRuns: 1, extraRuns: 1, totalRuns: 2, isWicket: false, dismissal: null, isFreeHit: true, grantsFreeHit: true },
  { label: 'no-ball-2-fh', type: 'no_ball', batRuns: 2, extraRuns: 1, totalRuns: 3, isWicket: false, dismissal: null, isFreeHit: true, grantsFreeHit: true },
  { label: 'no-ball-3-fh', type: 'no_ball', batRuns: 3, extraRuns: 1, totalRuns: 4, isWicket: false, dismissal: null, isFreeHit: true, grantsFreeHit: true },
  { label: 'no-ball-4-fh', type: 'no_ball', batRuns: 4, extraRuns: 1, totalRuns: 5, isWicket: false, dismissal: null, isFreeHit: true, grantsFreeHit: true },
  { label: 'no-ball-6-fh', type: 'no_ball', batRuns: 6, extraRuns: 1, totalRuns: 7, isWicket: false, dismissal: null, isFreeHit: true, grantsFreeHit: true },
];

const run = async () => {
  const missing = [];
  if (!env.cloudflareAccountId) missing.push('CLOUDFLARE_ACCOUNT_ID');
  if (!env.cloudflareApiToken) missing.push('CLOUDFLARE_API_TOKEN');

  if (missing.length > 0) {
    console.error(`[error] Missing required environment variable(s): ${missing.join(', ')}`);
    process.exitCode = 1;
    return;
  }

  const cfg = getCloudflareConfig();
  if (!cfg.configured) {
    console.error('[error] Cloudflare AI configuration format is invalid.');
    process.exitCode = 1;
    return;
  }

  const debugMode = process.argv.includes('--debug');
  const allBaseKeys = getAllBaseKeys();
  const keysArg = process.argv.find((arg) => arg.startsWith('--keys='));
  const requestedKeys = keysArg
    ? keysArg
        .slice('--keys='.length)
        .split(',')
        .map((k) => k.trim())
        .filter((k) => allBaseKeys.includes(k))
    : allBaseKeys;
  const targetFixtures = keysArg
    ? SUPPORTED_FIXTURES.filter((f) => requestedKeys.includes(getCommentaryBaseKey(f)))
    : SUPPORTED_FIXTURES;

  if (keysArg && requestedKeys.length === 0) {
    console.error(`[error] No valid base keys in --keys. Valid keys: ${allBaseKeys.join(', ')}`);
    process.exitCode = 1;
    return;
  }

  console.log(
    `[check] Verifying AI sentence templates (${cfg.model}, version=${COMMENTARY_CACHE_VERSION}, baseKeys=${requestedKeys.join(',')}, signatures=${targetFixtures.length}, targetPool=${TARGET_VARIATIONS}, debug=${debugMode})`
  );

  const memoryStore = createMemoryCacheStore();
  const cache = new CommentaryCacheService({
    store: memoryStore,
    version: COMMENTARY_CACHE_VERSION,
    targetSize: TARGET_VARIATIONS,
    maxFillAttempts: MAX_FILL_ATTEMPTS,
    backoffFn: () => 0,
    transientRecoveryMs: 0,
  });

  // Phase 1: Warm selected base outcome template pools
  const seenBase = new Set();
  const uncoveredBaseKeys = [];
  let totalRejected = 0;

  for (const fixture of targetFixtures) {
    const baseKey = getCommentaryBaseKey(fixture);
    if (seenBase.has(baseKey)) continue;
    seenBase.add(baseKey);

    const failures = [];
    const rejectedSamples = [];
    let keyTimeouts = 0;
    let callsForKey = 0;
    for (let attempt = 1; attempt <= MAX_FILL_ATTEMPTS; attempt += 1) {
      const current = await memoryStore.get(baseKey, COMMENTARY_CACHE_VERSION);
      if ((current?.variations?.length ?? 0) >= TARGET_VARIATIONS) break;
      callsForKey += 1;
      const res = await cache.fillOneVariation(fixture, baseKey, {
        isBackground: false,
        timeoutMs: TEMPLATE_TIMEOUT_MS,
      });
      if (!res.valid) {
        failures.push(res.reason || 'invalid');
        totalRejected += 1;
        if (res.reason === 'timeout') keyTimeouts += 1;
        if (debugMode) {
          rejectedSamples.push({
            attempt,
            reason: res.reason || 'invalid',
            template: res.rejectedTemplate || null,
          });
        }
      }
    }

    const doc = await memoryStore.get(baseKey, COMMENTARY_CACHE_VERSION);
    const variations = doc?.variations || [];
    if (variations.length === 0) uncoveredBaseKeys.push({ baseKey, failures });

    console.log(
      JSON.stringify({
        phase: 'base_warmup',
        baseKey,
        templateCount: variations.length,
        templates: variations,
        validationFailures: failures,
        ...(debugMode && rejectedSamples.length > 0 ? { rejectedSamples } : {}),
        timeoutAttempts: keyTimeouts,
        attemptsUsed: callsForKey,
        nonTimeoutAttemptsUsed: doc?.generationAttempts ?? 0,
      })
    );
  }

  // Phase 2: Render matching reachable delivery signatures with synthetic player names
  const uncoveredSignatures = [];
  const unresolvedPlaceholders = [];
  let coveredSignatures = 0;
  let replayHits = 0;
  let replayMisses = 0;

  for (const fixture of targetFixtures) {
    const signature = buildCommentarySignature(fixture);
    const resolved = await cache.getOrFillVariation(fixture, {
      playerNames: SYNTHETIC_PLAYERS,
      timeoutMs: TEMPLATE_TIMEOUT_MS,
    });
    if (resolved.cacheHit) replayHits += 1;
    else replayMisses += 1;

    const hasUnresolved =
      typeof resolved.commentary === 'string' && /\{|\}/.test(resolved.commentary);
    if (hasUnresolved) {
      unresolvedPlaceholders.push({ label: fixture.label, signature });
    }

    if (resolved.valid && resolved.commentary && !hasUnresolved) {
      coveredSignatures += 1;
    } else {
      uncoveredSignatures.push({ label: fixture.label, signature, reason: resolved.reason });
    }

    console.log(
      JSON.stringify({
        phase: 'signature_replay',
        label: fixture.label,
        baseKey: resolved.baseKey,
        signature,
        cacheHit: resolved.cacheHit,
        template: resolved.template ?? null,
        renderedCommentary: resolved.commentary,
      })
    );
  }

  await cache.waitForBackgroundFills(2000);

  const metrics = cache.getMetrics();
  const initialWarmupNeurons = calculateRawNeurons({
    promptTokens: metrics.promptTokens,
    completionTokens: metrics.completionTokens,
  });
  const fullyCovered =
    uncoveredBaseKeys.length === 0 &&
    uncoveredSignatures.length === 0 &&
    unresolvedPlaceholders.length === 0;

  console.log(
    JSON.stringify({
      summary: true,
      cacheVersion: COMMENTARY_CACHE_VERSION,
      targetedMode: Boolean(keysArg),
      baseKeyCount: requestedKeys.length,
      coveredBaseKeys: requestedKeys.length - uncoveredBaseKeys.length,
      uncoveredBaseKeys,
      reachableSignatures: targetFixtures.length,
      coveredSignatures,
      uncoveredCount: uncoveredSignatures.length,
      unresolvedPlaceholders,
      totalApiCalls: metrics.generationCalls,
      totalRejectedGenerations: totalRejected,
      failedGenerations: metrics.failedGenerations,
      timeoutAttempts: metrics.timeoutAttempts,
      timeoutMs: TEMPLATE_TIMEOUT_MS,
      totalPromptTokens: metrics.promptTokens,
      totalCompletionTokens: metrics.completionTokens,
      initialCacheGenerationNeurons: Number(initialWarmupNeurons.toFixed(4)),
      replayHitsAllSignatures: replayHits,
      replayMissesAllSignatures: replayMisses,
      steadyStateZeroCostGuaranteed: fullyCovered && !keysArg,
      steadyStateDailyNeurons: fullyCovered && !keysArg ? 0 : null,
      deliveriesPerDayAt2500ms: DELIVERIES_PER_DAY_AT_2500MS,
      targetDailyNeurons: COMMENTARY_TARGET_DAILY_NEURONS,
      underTargetBudget: fullyCovered && !keysArg ? true : null,
    })
  );

  process.exitCode = fullyCovered ? 0 : 1;
};

await run();
