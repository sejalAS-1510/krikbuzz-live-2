import { serializeBall, serializeMatchSummary } from '../utils/matchSerializers.js';

/**
 * Trims untouched players from `currentInnings` stats maps for partial live
 * broadcasts while preserving every active, dismissed, or participated player,
 * current-over deliveries, extras, rates, and chase metadata.
 */
export const compactCurrentInnings = (innings) => {
  if (!innings) {
    return null;
  }

  const battingStats = {};
  for (const [id, batter] of Object.entries(innings.battingStats || {})) {
    if (
      batter.ballsFaced > 0 ||
      batter.runs > 0 ||
      batter.isOut ||
      id === innings.strikerId ||
      id === innings.nonStrikerId
    ) {
      battingStats[id] = batter;
    }
  }

  const bowlingStats = {};
  for (const [id, bowler] of Object.entries(innings.bowlingStats || {})) {
    if (
      bowler.legalBalls > 0 ||
      bowler.runsConceded > 0 ||
      bowler.wickets > 0 ||
      id === innings.bowlerId
    ) {
      bowlingStats[id] = bowler;
    }
  }

  return {
    ...innings,
    battingStats,
    bowlingStats,
  };
};

/**
 * Compacts a completed innings snapshot for transition broadcasts:
 * keeps every authoritative scorecard stat (participated batters/bowlers,
 * extras, totals, fallOfWickets, lastCompletedOver) while dropping the
 * live-only `currentOverDeliveries` array and untouched squad entries.
 */
export const compactCompletedInnings = (innings) => {
  if (!innings) {
    return null;
  }

  return {
    ...compactCurrentInnings(innings),
    currentOverDeliveries: [],
  };
};

/**
 * Determines whether a live ball broadcast represents an innings-break or
 * match-completion transition requiring compacted completed-innings metadata.
 *
 * Note: Ball 1 of innings 2 no longer needs a redundant full payload — clients
 * that missed the innings break automatically refresh via REST snapshot if
 * `completedInnings[0]` is missing.
 */
const isTransitionBall = (serializedBall, matchState) =>
  Boolean(
    serializedBall.isInningsComplete ||
      serializedBall.isMatchComplete ||
      matchState?.status === 'completed'
  );

/**
 * Builds the canonical WebSocket "ball" message payload.
 * Used identically for both historical replay and live post-commit broadcasts.
 * Top-level `type` is always "ball" and is never overwritten by `ball.type`.
 *
 * State scopes:
 * - Historical replay (`matchDoc === null`): omits `stateScope`, `matchState`,
 *   `currentInnings`, and `completedInningsDelta`.
 * - Live transition (`stateScope: "transition"`): omits static `teams`/`config`,
 *   untouched players, and duplicate `completedInnings` entries.
 *   - End of innings 1: sends compacted `completedInningsDelta: [inn1]` (with
 *     `currentOverDeliveries: []`) plus compacted opening `currentInnings`.
 *   - Match completion: sends compacted `currentInnings` once (preserving final
 *     over deliveries) plus `result` and `status: "completed"` — clients append
 *     it into `completedInnings` (or refresh REST snapshot if prior innings missing).
 * - Ordinary live delivery (`stateScope: "partial"`): omits static `teams`,
 *   `config`, and `completedInnings`, carrying compacted `currentInnings`,
 *   `currentInningsNumber`, `target`, and `result`.
 */
export const buildBallMessage = ({ ball, matchDoc = null }) => {
  const serializedBall = serializeBall(ball);
  const summary = matchDoc ? serializeMatchSummary(matchDoc) : null;
  const isTransition = summary ? isTransitionBall(serializedBall, matchDoc.state) : false;
  const isMatchCompleted =
    summary && (serializedBall.isMatchComplete || matchDoc.state?.status === 'completed');

  let statePayload = {};
  if (summary) {
    if (isTransition) {
      const completedInnings = Array.isArray(matchDoc.state.completedInnings)
        ? matchDoc.state.completedInnings
        : [];
      const latestCompleted =
        completedInnings.length > 0 ? completedInnings[completedInnings.length - 1] : null;

      statePayload = {
        stateScope: 'transition',
        currentInningsNumber: matchDoc.state.currentInningsNumber,
        target: matchDoc.state.target ?? null,
        result: matchDoc.state.result ?? null,
        currentInnings: compactCurrentInnings(matchDoc.state.currentInnings),
        // Match completion carries the final innings in `currentInnings` once
        // (preserving Final Over deliveries) so completedInnings[1] is never duplicated.
        ...(!isMatchCompleted && latestCompleted
          ? {
              completedInningsDelta: [compactCompletedInnings(latestCompleted)],
            }
          : {}),
      };
    } else {
      statePayload = {
        stateScope: 'partial',
        currentInningsNumber: matchDoc.state.currentInningsNumber,
        target: matchDoc.state.target ?? null,
        result: matchDoc.state.result ?? null,
        currentInnings: compactCurrentInnings(matchDoc.state.currentInnings),
      };
    }
  }

  return {
    type: 'ball',
    seq: serializedBall.seq,
    matchId: serializedBall.matchId,
    cycleId: serializedBall.cycleId,
    inningsNumber: serializedBall.inningsNumber,
    overNumber: serializedBall.overNumber,
    timestamp: serializedBall.timestamp,
    ball: serializedBall,
    scoreboard: summary
      ? summary.scoreboard
      : {
          runs: serializedBall.scoreAfter,
          wickets: serializedBall.wicketsAfter,
          legalBalls: serializedBall.legalBallsAfter,
          overs: serializedBall.oversAfter,
          runRate: serializedBall.runRateAfter,
          overRuns: serializedBall.overRuns,
          completedOverRuns: serializedBall.completedOverRuns,
          isOverComplete: serializedBall.isOverComplete,
          isInningsComplete: serializedBall.isInningsComplete,
          isMatchComplete: serializedBall.isMatchComplete,
        },
    ...(summary
      ? {
          status: summary.status,
          battingTeam: summary.battingTeam,
          bowlingTeam: summary.bowlingTeam,
          currentBatters: summary.currentBatters,
          currentBowler: summary.currentBowler,
          ...statePayload,
        }
      : {}),
  };
};

/**
 * Builds a generic room broadcast event for future features
 * (commentary updates, chat messages, leaderboard updates, predictions, cycle changes).
 */
export const buildRoomEvent = (eventType, matchId, payload = {}) => ({
  type: eventType,
  matchId,
  timestamp: new Date().toISOString(),
  ...payload,
});
