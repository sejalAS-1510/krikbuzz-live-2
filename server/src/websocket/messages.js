import { serializeBall, serializeMatchSummary } from '../utils/matchSerializers.js';

/**
 * Builds the canonical WebSocket "ball" message payload.
 * Used identically for both historical replay and live post-commit broadcasts.
 * Top-level `type` is always "ball" and is never overwritten by `ball.type`.
 */
export const buildBallMessage = ({ ball, matchDoc = null }) => {
  const serializedBall = serializeBall(ball);
  const summary = matchDoc ? serializeMatchSummary(matchDoc) : null;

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
          // Compact authoritative match snapshot sent on live broadcasts only so
          // replayed historical balls can never overwrite newer scoreboard state.
          matchState: matchDoc.state,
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
