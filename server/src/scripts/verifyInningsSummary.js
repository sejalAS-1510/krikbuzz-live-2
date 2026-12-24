/**
 * Manual verification script for G2 — AI Innings Summary (Cloudflare Workers AI).
 * Uses synthetic completed-innings fixtures only (zero Atlas / database access).
 *
 * Modes:
 *   node server/src/scripts/verifyInningsSummary.js --fixtures-only
 *     Validates all 4 synthetic fixtures using the pure scoring engine without
 *     loading server/.env, credentials, MongoDB, or external AI services.
 *
 *   node server/src/scripts/verifyInningsSummary.js
 *     Runs the same 4 fixtures against real Cloudflare Workers AI (requires
 *     CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in server/.env).
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  MATCH_STATUS,
  applyDelivery,
  createInitialMatchState,
} from '../services/cricket/index.js';

/**
 * Plays deterministic delivery outcomes through the real scoring engine until
 * the target innings (`1` or `2`) genuinely completes under engine rules.
 * Illegal deliveries (wides / no-balls) never count toward legal balls.
 */
export const buildFixture = (
  name,
  getOutcome,
  { targetInnings = 1, oversPerInnings = 5, maxDeliveries = 120 } = {}
) => {
  if (targetInnings !== 1 && targetInnings !== 2) {
    throw new Error(`Invalid targetInnings "${targetInnings}" for fixture "${name}".`);
  }

  let state = createInitialMatchState({ oversPerInnings });
  const balls = [];
  let seq = 0;
  let inn1Deliveries = 0;
  let inn2Deliveries = 0;

  while (seq < maxDeliveries) {
    const inn1Done = state.completedInnings.some((inn) => inn.inningsNumber === 1);
    const inn2Done =
      state.status === MATCH_STATUS.COMPLETED ||
      state.completedInnings.some((inn) => inn.inningsNumber === 2);

    if (targetInnings === 1 && inn1Done) break;
    if (targetInnings === 2 && inn2Done) break;

    const currentInnings = state.currentInnings.inningsNumber;
    const deliveryIndex = currentInnings === 1 ? inn1Deliveries : inn2Deliveries;
    const outcome = getOutcome({
      inningsNumber: currentInnings,
      deliveryIndex,
      state,
      isFreeHit: Boolean(state.currentInnings.freeHit),
    });

    const step = applyDelivery(state, outcome);
    state = step.state;
    seq += 1;
    if (currentInnings === 1) inn1Deliveries += 1;
    else inn2Deliveries += 1;

    balls.push({
      inningsNumber: step.delivery.inningsNumber,
      overNumber: step.delivery.overNumber,
      type: step.delivery.type,
      isLegalDelivery: step.delivery.isLegalDelivery,
      totalRuns: step.delivery.totalRuns,
    });
  }

  const completedInnings = state.completedInnings.find(
    (inn) => inn.inningsNumber === targetInnings
  );

  if (!completedInnings) {
    throw new Error(
      `Fixture "${name}" did not complete innings ${targetInnings} after ${seq} deliveries ` +
        `(legalBalls=${state.currentInnings.legalBalls}, wickets=${state.currentInnings.wickets}).`
    );
  }

  const inningsBalls = balls.filter((b) => b.inningsNumber === targetInnings);
  const legalCount = inningsBalls.filter((b) => b.isLegalDelivery).length;
  const illegalCount = inningsBalls.length - legalCount;
  const matchDoc = { matchId: 'demo', cycleId: 1, lastSeq: seq, state };

  return {
    name,
    inningsNumber: targetInnings,
    matchDoc,
    balls,
    stats: {
      totalDeliveries: inningsBalls.length,
      legalBalls: legalCount,
      illegalDeliveries: illegalCount,
      runs: completedInnings.totalRuns,
      wickets: completedInnings.wickets,
      overs: completedInnings.oversDisplay,
      status: completedInnings.status,
      matchStatus: state.status,
      target: targetInnings === 2 ? state.target : completedInnings.totalRuns + 1,
      resultSummary: targetInnings === 2 ? state.result?.summary || null : null,
      extrasTotal: completedInnings.extras?.total ?? 0,
    },
  };
};

/**
 * Constructs all 4 canonical synthetic verification fixtures using the real
 * scoring engine (zero env loading, zero DB, zero network).
 */
export const buildSyntheticFixtures = () => {
  // 1. Normal competitive 1st innings (includes a wide + no-ball to verify illegal deliveries
  //    do not shorten the 30-legal-ball T5 innings)
  const normal = buildFixture(
    'normal_first_innings',
    ({ deliveryIndex, isFreeHit }) => {
      if (deliveryIndex === 2) return { type: 'wide' };
      if (deliveryIndex === 14) return { type: 'no_ball', batRuns: 1 };
      if (!isFreeHit && (deliveryIndex === 6 || deliveryIndex === 20)) {
        return { type: 'wicket', dismissalType: 'bowled' };
      }
      if (deliveryIndex % 6 === 0) return { type: 'runs', runs: 4 };
      if (deliveryIndex % 9 === 0) return { type: 'runs', runs: 6 };
      return { type: 'runs', runs: deliveryIndex % 2 === 0 ? 1 : 2 };
    },
    { targetInnings: 1, oversPerInnings: 5 }
  );

  // 2. Low-scoring wicket-heavy 1st innings
  const lowScoring = buildFixture(
    'low_scoring_first_innings',
    ({ deliveryIndex }) => {
      if (deliveryIndex === 3 || deliveryIndex === 7 || deliveryIndex === 12 || deliveryIndex === 20) {
        return { type: 'wicket', dismissalType: 'caught' };
      }
      if (deliveryIndex % 4 === 0) return { type: 'runs', runs: 1 };
      return { type: 'dot' };
    },
    { targetInnings: 1, oversPerInnings: 5 }
  );

  // 3. All-out 1st innings (10 legal wickets before 5 overs expire)
  const allOut = buildFixture(
    'all_out_first_innings',
    ({ deliveryIndex }) => {
      if (deliveryIndex === 0) return { type: 'runs', runs: 4 };
      if (deliveryIndex === 4) return { type: 'runs', runs: 2 };
      if (deliveryIndex === 9) return { type: 'runs', runs: 1 };
      return { type: 'wicket', dismissalType: deliveryIndex % 2 === 0 ? 'bowled' : 'caught' };
    },
    { targetInnings: 1, oversPerInnings: 5 }
  );

  // 4. Successful early 2nd-innings chase (low inn 1 target chased cleanly in < 5 overs)
  const earlyChase = buildFixture(
    'early_chase_second_innings',
    ({ inningsNumber, deliveryIndex }) => {
      if (inningsNumber === 1) {
        return deliveryIndex % 5 === 0 ? { type: 'runs', runs: 2 } : { type: 'dot' };
      }
      return { type: 'runs', runs: 6 };
    },
    { targetInnings: 2, oversPerInnings: 5 }
  );

  return [normal, lowScoring, allOut, earlyChase];
};

const runFixturesOnly = () => {
  const fixtures = buildSyntheticFixtures();
  console.log('=== G2 Synthetic Fixtures Validation (--fixtures-only) ===');

  for (const fixture of fixtures) {
    const { stats } = fixture;
    console.log(
      `\n[${fixture.name}] innings=${fixture.inningsNumber} status=${stats.status} matchStatus=${stats.matchStatus}`
    );
    console.log(
      `  deliveries=${stats.totalDeliveries} legalBalls=${stats.legalBalls} illegal=${stats.illegalDeliveries} ` +
        `score=${stats.runs}/${stats.wickets} overs=${stats.overs} extras=${stats.extrasTotal}`
    );
    if (stats.resultSummary) {
      console.log(`  result=${stats.resultSummary}`);
    }
  }

  console.log(`\nValidated: ${fixtures.length}/${fixtures.length} fixtures completed cleanly.`);
  process.exit(0);
};

const runLiveCloudflareVerification = async () => {
  // Dynamically load env, Cloudflare client, and summary service only in live mode
  // so --fixtures-only never touches server/.env or credentials.
  await import('../config/env.js');
  const { getCloudflareConfig } = await import('../services/ai/cloudflareClient.js');
  const {
    estimateDailyInningsSummaryNeurons,
    extractInningsFacts,
    generateInningsSummary,
  } = await import('../services/ai/inningsSummaryService.js');

  const cfg = getCloudflareConfig();
  if (!cfg.configured) {
    console.error(
      'Cloudflare Workers AI credentials are not configured. Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.'
    );
    process.exit(1);
  }

  const fixtures = buildSyntheticFixtures();
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let passed = 0;

  for (const fixture of fixtures) {
    const facts = extractInningsFacts(fixture.matchDoc, fixture.inningsNumber, fixture.balls);
    console.log(`\n=== Fixture: ${fixture.name} (innings ${fixture.inningsNumber}) ===`);
    console.log(
      `Stats: ${fixture.stats.runs}/${fixture.stats.wickets} (${fixture.stats.overs} ov, ` +
        `${fixture.stats.totalDeliveries} deliveries / ${fixture.stats.legalBalls} legal)`
    );

    const result = await generateInningsSummary(facts);
    if (result.usage) {
      totalPromptTokens += result.usage.promptTokens || 0;
      totalCompletionTokens += result.usage.completionTokens || 0;
    }

    console.log('Valid:', result.valid, result.reason ? `(${result.reason})` : '');
    if (result.valid) {
      passed += 1;
      console.log('Summary:', result.summary);
      result.highlights.forEach((h, i) => console.log(`  ${i + 1}. ${h}`));
    }
    console.log('Usage:', JSON.stringify(result.usage));
  }

  const avgUsage = {
    promptTokens: totalPromptTokens / fixtures.length,
    completionTokens: totalCompletionTokens / fixtures.length,
  };
  console.log('\n=== Daily Consumption Estimate (at 2500ms simulator cadence) ===');
  console.log(JSON.stringify(estimateDailyInningsSummaryNeurons(avgUsage), null, 2));
  console.log(`\nPassed: ${passed}/${fixtures.length} fixtures`);
  process.exit(passed === fixtures.length ? 0 : 1);
};

const isMainModule =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainModule) {
  const fixturesOnly = process.argv.includes('--fixtures-only');
  if (fixturesOnly) {
    try {
      runFixturesOnly();
    } catch (err) {
      console.error('Fixture validation failed:', err?.message || 'Unknown error');
      process.exit(1);
    }
  } else {
    runLiveCloudflareVerification().catch((err) => {
      console.error('Verification failed:', err?.aiReason || err?.message || 'Unknown error');
      process.exit(1);
    });
  }
}
