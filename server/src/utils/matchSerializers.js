import { AppError } from './AppError.js';

/**
 * Strictly parses the `?since=<seq>` query parameter.
 * Defaults to 0 when omitted; rejects negative, fractional, malformed, array,
 * or unsafe integer values with HTTP 400.
 */
export const parseSinceParam = (rawValue) => {
  if (rawValue === undefined) {
    return 0;
  }

  if (typeof rawValue !== 'string' || !/^\d+$/.test(rawValue)) {
    throw new AppError('Query parameter "since" must be a non-negative integer.', 400);
  }

  const parsed = Number(rawValue);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new AppError('Query parameter "since" exceeds the safe integer range.', 400);
  }

  return parsed;
};

export const serializeBall = (ball) => {
  if (!ball) {
    return null;
  }

  return {
    matchId: ball.matchId,
    cycleId: ball.cycleId,
    seq: ball.seq,
    inningsNumber: ball.inningsNumber,
    overNumber: ball.overNumber,
    type: ball.type,
    isLegalDelivery: ball.isLegalDelivery,
    batterId: ball.batterId,
    bowlerId: ball.bowlerId,
    batRuns: ball.batRuns,
    extraRuns: ball.extraRuns,
    totalRuns: ball.totalRuns,
    isWicket: ball.isWicket,
    dismissal: ball.dismissal
      ? {
          type: ball.dismissal.type,
          batterId: ball.dismissal.batterId,
          bowlerId: ball.dismissal.bowlerId,
          fielderId: ball.dismissal.fielderId ?? null,
        }
      : null,
    isFreeHit: Boolean(ball.isFreeHit),
    grantsFreeHit: Boolean(ball.grantsFreeHit),
    scoreAfter: ball.scoreAfter,
    wicketsAfter: ball.wicketsAfter,
    legalBallsAfter: ball.legalBallsAfter,
    oversAfter: ball.oversAfter,
    runRateAfter: ball.runRateAfter,
    overRuns: ball.overRuns,
    completedOverRuns: ball.completedOverRuns ?? null,
    isOverComplete: ball.isOverComplete,
    isInningsComplete: ball.isInningsComplete,
    isMatchComplete: ball.isMatchComplete,
    commentary: ball.commentary ?? null,
    timestamp: ball.timestamp instanceof Date ? ball.timestamp.toISOString() : ball.timestamp,
  };
};

const pickSafeBatter = (innings, playerId) => {
  if (!playerId || !innings?.battingStats?.[playerId]) {
    return null;
  }
  const b = innings.battingStats[playerId];
  return {
    playerId: b.playerId,
    name: b.name,
    runs: b.runs,
    ballsFaced: b.ballsFaced,
    fours: b.fours,
    sixes: b.sixes,
    strikeRate: b.strikeRate,
  };
};

const pickSafeBowler = (innings, playerId) => {
  if (!playerId || !innings?.bowlingStats?.[playerId]) {
    return null;
  }
  const bw = innings.bowlingStats[playerId];
  return {
    playerId: bw.playerId,
    name: bw.name,
    legalBalls: bw.legalBalls,
    overs: bw.overs,
    runsConceded: bw.runsConceded,
    wickets: bw.wickets,
    economyRate: bw.economyRate,
  };
};

export const serializeMatchSummary = (matchDoc) => {
  const state = matchDoc.state;
  const innings = state.currentInnings;
  const teams = {};
  for (const [code, team] of Object.entries(state.teams || {})) {
    teams[code] = { code: team.code, name: team.name };
  }

  return {
    id: matchDoc.matchId,
    matchId: matchDoc.matchId,
    format: state.format,
    status: matchDoc.status,
    cycleId: matchDoc.cycleId,
    lastSeq: matchDoc.lastSeq,
    inningsNumber: innings.inningsNumber,
    teams,
    battingTeam: {
      code: innings.battingTeamCode,
      name: innings.battingTeamName,
    },
    bowlingTeam: {
      code: innings.bowlingTeamCode,
      name: innings.bowlingTeamName,
    },
    scoreboard: {
      runs: innings.totalRuns,
      wickets: innings.wickets,
      legalBalls: innings.legalBalls,
      totalDeliveries: innings.totalDeliveries,
      overs: innings.oversDisplay,
      runRate: innings.runRate,
      target: state.target ?? null,
      requiredRunRate: innings.requiredRunRate,
      remainingRuns: innings.remainingRuns ?? null,
      remainingLegalBalls: innings.remainingLegalBalls ?? null,
      extras: {
        total: innings.extras.total,
        wides: innings.extras.wides,
        noBalls: innings.extras.noBalls,
      },
      result: state.result || null,
    },
    currentBatters: {
      striker: state.status === 'completed' ? null : pickSafeBatter(innings, innings.strikerId),
      nonStriker:
        state.status === 'completed' ? null : pickSafeBatter(innings, innings.nonStrikerId),
    },
    currentBowler:
      state.status === 'completed' ? null : pickSafeBowler(innings, innings.bowlerId),
    updatedAt: matchDoc.updatedAt instanceof Date ? matchDoc.updatedAt.toISOString() : matchDoc.updatedAt,
  };
};

export const serializeMatchSnapshot = (matchDoc, recentBalls = []) => ({
  match: {
    id: matchDoc.matchId,
    matchId: matchDoc.matchId,
    cycleId: matchDoc.cycleId,
    lastSeq: matchDoc.lastSeq,
    configVersion: matchDoc.configVersion,
    status: matchDoc.status,
    state: matchDoc.state,
    createdAt:
      matchDoc.createdAt instanceof Date ? matchDoc.createdAt.toISOString() : matchDoc.createdAt,
    updatedAt:
      matchDoc.updatedAt instanceof Date ? matchDoc.updatedAt.toISOString() : matchDoc.updatedAt,
  },
  recentBalls: recentBalls.map(serializeBall),
});
