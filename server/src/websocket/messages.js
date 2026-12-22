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
 * Determines whether a live ball broadcast should include the complete matchState
 * (innings transitions, match completion, and opening ball of innings 2) or a
 * compact partial state payload omitting static `teams`, `config`, and `completedInnings`.
 */
const shouldSendFullState = (serializedBall, matchState) =>
  Boolean(
    serializedBall.isInningsComplete ||
      serializedBall.isMatchComplete ||
      matchState?.status === 'completed' ||
      (serializedBall.inningsNumber === 2 &&
        (matchState?.currentInnings?.totalDeliveries ?? 0) <= 1)
  );

/**
 * Builds the canonical WebSocket "ball" message payload.
 * Used identically for both historical replay and live post-commit broadcasts.
 * Top-level `type` is always "ball" and is never overwritten by `ball.type`.
 *
 * State scopes:
 * - Historical replay (`matchDoc === null`): omits `stateScope`, `matchState`, and `currentInnings`.
 * - Live transition (`stateScope: "full"`): includes full authoritative `matchState`.
 * - Ordinary live delivery (`stateScope: "partial"`): omits static `teams`, `config`,
 *   and `completedInnings`, carrying `currentInnings` (participated/active players only),
 *   `currentInningsNumber`, `target`, and `result`.
 */
export const buildBallMessage = ({ ball, matchDoc = null }) => {
  const serializedBall = serializeBall(ball);
  const summary = matchDoc ? serializeMatchSummary(matchDoc) : null;
  const sendFull = summary ? shouldSendFullState(serializedBall, matchDoc.state) : false;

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
          ...(sendFull
            ? {
                stateScope: 'full',
                matchState: matchDoc.state,
              }
            : {
                stateScope: 'partial',
                currentInningsNumber: matchDoc.state.currentInningsNumber,
                target: matchDoc.state.target ?? null,
                result: matchDoc.state.result ?? null,
                currentInnings: compactCurrentInnings(matchDoc.state.currentInnings),
              }),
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
