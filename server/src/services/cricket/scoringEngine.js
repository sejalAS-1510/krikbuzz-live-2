import {
  calculateEconomyRate,
  calculateRequiredRunRate,
  calculateRunRate,
  calculateStrikeRate,
  formatOvers,
  getNextBowlerId,
} from './calculations.js';
import { DELIVERY_TYPES, INNINGS_STATUS, MATCH_STATUS } from './constants.js';
import { resolveMatchConfig } from './matchConfig.js';
import { assertMatchInProgress, normalizeAndValidateDelivery } from './validators.js';

const createBattingStatsMap = (team) => {
  const stats = {};
  for (const player of team.players) {
    stats[player.id] = {
      playerId: player.id,
      name: player.name,
      runs: 0,
      ballsFaced: 0,
      fours: 0,
      sixes: 0,
      strikeRate: 0,
      isOut: false,
      dismissal: null,
    };
  }
  return stats;
};

const createBowlingStatsMap = (team) => {
  const stats = {};
  for (const player of team.players) {
    stats[player.id] = {
      playerId: player.id,
      name: player.name,
      legalBalls: 0,
      overs: '0.0',
      runsConceded: 0,
      wickets: 0,
      economyRate: 0,
    };
  }
  return stats;
};

const createInningsState = ({
  inningsNumber,
  battingTeam,
  bowlingTeam,
  config,
  target = null,
}) => {
  const maxLegalBalls = config.oversPerInnings * config.ballsPerOver;
  const remainingRuns = target !== null ? target : null;
  const remainingLegalBalls = maxLegalBalls;

  return {
    inningsNumber,
    status: INNINGS_STATUS.IN_PROGRESS,
    battingTeamCode: battingTeam.code,
    battingTeamName: battingTeam.name,
    bowlingTeamCode: bowlingTeam.code,
    bowlingTeamName: bowlingTeam.name,
    totalRuns: 0,
    wickets: 0,
    legalBalls: 0,
    totalDeliveries: 0,
    completedOvers: 0,
    oversDisplay: formatOvers(0, config.ballsPerOver),
    runRate: 0,
    extras: {
      total: 0,
      wides: 0,
      noBalls: 0,
    },
    strikerId: battingTeam.players[0].id,
    nonStrikerId: battingTeam.players[1].id,
    nextBatterIndex: 2,
    bowlerId: getNextBowlerId(bowlingTeam, null, 0),
    freeHit: false,
    currentOverNumber: 1,
    currentOverRuns: 0,
    currentOverDeliveries: [],
    lastCompletedOver: null,
    target,
    remainingRuns,
    remainingLegalBalls,
    requiredRunRate:
      target !== null
        ? calculateRequiredRunRate(target, remainingLegalBalls, config.ballsPerOver)
        : 0,
    battingStats: createBattingStatsMap(battingTeam),
    bowlingStats: createBowlingStatsMap(bowlingTeam),
  };
};

const buildMatchResult = (firstInnings, secondInnings, config) => {
  const target = firstInnings.totalRuns + 1;

  if (secondInnings.totalRuns >= target) {
    const wicketsRemaining = config.maxWickets - secondInnings.wickets;
    const unit = wicketsRemaining === 1 ? 'wicket' : 'wickets';
    return {
      outcome: 'win',
      winnerTeamCode: secondInnings.battingTeamCode,
      winnerTeamName: secondInnings.battingTeamName,
      marginType: 'wickets',
      margin: wicketsRemaining,
      summary: `${secondInnings.battingTeamName} won by ${wicketsRemaining} ${unit}`,
    };
  }

  if (secondInnings.totalRuns === firstInnings.totalRuns) {
    return {
      outcome: 'tie',
      winnerTeamCode: null,
      winnerTeamName: null,
      marginType: null,
      margin: null,
      summary: 'Match tied',
    };
  }

  const runMargin = firstInnings.totalRuns - secondInnings.totalRuns;
  const unit = runMargin === 1 ? 'run' : 'runs';
  return {
    outcome: 'win',
    winnerTeamCode: firstInnings.battingTeamCode,
    winnerTeamName: firstInnings.battingTeamName,
    marginType: 'runs',
    margin: runMargin,
    summary: `${firstInnings.battingTeamName} won by ${runMargin} ${unit}`,
  };
};

const swapStrike = (innings) => {
  const temp = innings.strikerId;
  innings.strikerId = innings.nonStrikerId;
  innings.nonStrikerId = temp;
};

/**
 * Creates a fresh, deterministic initial match state without side effects.
 */
export const createInitialMatchState = (configOverrides = {}) => {
  const config = resolveMatchConfig(configOverrides);
  const battingTeam = config.teams[config.firstBattingTeamCode];
  const bowlingTeam = config.teams[config.firstBowlingTeamCode];

  return {
    matchId: config.matchId,
    format: config.format,
    status: MATCH_STATUS.IN_PROGRESS,
    config: {
      oversPerInnings: config.oversPerInnings,
      ballsPerOver: config.ballsPerOver,
      totalInnings: config.totalInnings,
      playersPerTeam: config.playersPerTeam,
      maxWickets: config.maxWickets,
    },
    teams: config.teams,
    currentInningsNumber: 1,
    target: null,
    currentInnings: createInningsState({
      inningsNumber: 1,
      battingTeam,
      bowlingTeam,
      config,
      target: null,
    }),
    completedInnings: [],
    result: null,
  };
};

/**
 * Returns the match result snapshot without exposing mutable internal references.
 */
export const getMatchResult = (state) => {
  if (!state || typeof state !== 'object') {
    throw new Error('Match state must be a valid object.');
  }

  if (state.status === MATCH_STATUS.COMPLETED && state.result) {
    return structuredClone(state.result);
  }

  return {
    outcome: 'in_progress',
    winnerTeamCode: null,
    winnerTeamName: null,
    marginType: null,
    margin: null,
    summary: 'Match in progress',
  };
};

/**
 * Applies a single deterministic delivery to a match state without mutating the input.
 * Returns { state, delivery } where delivery preserves the pre-transition innings,
 * over, batter, and bowler identities for downstream storage and broadcasting.
 */
export const applyDelivery = (currentState, rawDelivery) => {
  assertMatchInProgress(currentState);
  const normalized = normalizeAndValidateDelivery(rawDelivery, currentState);

  const nextState = structuredClone(currentState);
  const innings = nextState.currentInnings;
  const { oversPerInnings, ballsPerOver, maxWickets } = nextState.config;
  const maxLegalBalls = oversPerInnings * ballsPerOver;

  const battingTeam = nextState.teams[innings.battingTeamCode];
  const bowlingTeam = nextState.teams[innings.bowlingTeamCode];

  // Capture delivery identity before any rotation or transition
  const deliveryInningsNumber = innings.inningsNumber;
  const deliveryOverNumber = Math.floor(innings.legalBalls / ballsPerOver) + 1;
  const deliveryBatterId = innings.strikerId;
  const deliveryBowlerId = innings.bowlerId;
  const wasFreeHit = innings.freeHit;

  const batterStats = innings.battingStats[deliveryBatterId];
  const bowlerStats = innings.bowlingStats[deliveryBowlerId];

  // Update team totals and counters
  innings.totalRuns += normalized.totalRuns;
  innings.totalDeliveries += 1;
  innings.currentOverRuns += normalized.totalRuns;

  if (normalized.isLegalDelivery) {
    innings.legalBalls += 1;
  }

  if (normalized.type === DELIVERY_TYPES.WIDE) {
    innings.extras.total += 1;
    innings.extras.wides += 1;
  } else if (normalized.type === DELIVERY_TYPES.NO_BALL) {
    innings.extras.total += 1;
    innings.extras.noBalls += 1;
  }

  // Update batter stats
  if (normalized.countsBatterBall) {
    batterStats.ballsFaced += 1;
  }
  batterStats.runs += normalized.batRuns;
  if (normalized.batRuns === 4) {
    batterStats.fours += 1;
  } else if (normalized.batRuns === 6) {
    batterStats.sixes += 1;
  }
  batterStats.strikeRate = calculateStrikeRate(batterStats.runs, batterStats.ballsFaced);

  // Update bowler stats
  bowlerStats.runsConceded += normalized.totalRuns;
  if (normalized.isLegalDelivery) {
    bowlerStats.legalBalls += 1;
    bowlerStats.overs = formatOvers(bowlerStats.legalBalls, ballsPerOver);
  }
  if (normalized.isWicket) {
    bowlerStats.wickets += 1;
  }
  bowlerStats.economyRate = calculateEconomyRate(
    bowlerStats.runsConceded,
    bowlerStats.legalBalls,
    ballsPerOver
  );

  // Handle dismissal metadata
  let dismissal = null;
  if (normalized.isWicket) {
    innings.wickets += 1;
    dismissal = {
      type: normalized.dismissalType,
      batterId: deliveryBatterId,
      bowlerId: deliveryBowlerId,
      fielderId: normalized.fielderId,
    };
    batterStats.isOut = true;
    batterStats.dismissal = dismissal;
  }

  // Update free hit status
  if (normalized.type === DELIVERY_TYPES.NO_BALL) {
    innings.freeHit = true;
  } else if (normalized.isLegalDelivery) {
    innings.freeHit = false;
  }
  // Wides preserve the current freeHit flag

  // Update derived scoreboard fields using integer legal balls
  innings.completedOvers = Math.floor(innings.legalBalls / ballsPerOver);
  innings.oversDisplay = formatOvers(innings.legalBalls, ballsPerOver);
  innings.runRate = calculateRunRate(innings.totalRuns, innings.legalBalls, ballsPerOver);

  const isOverComplete =
    normalized.isLegalDelivery && innings.legalBalls > 0 && innings.legalBalls % ballsPerOver === 0;
  const overRunsAtDelivery = innings.currentOverRuns;
  const completedOverRuns = isOverComplete ? overRunsAtDelivery : null;

  const isTargetReached =
    deliveryInningsNumber === 2 &&
    nextState.target !== null &&
    innings.totalRuns >= nextState.target;
  const isAllOut = innings.wickets >= maxWickets;
  const isOversExhausted = innings.legalBalls >= maxLegalBalls;
  const isInningsComplete = isAllOut || isOversExhausted || isTargetReached;
  const isMatchComplete = deliveryInningsNumber === 2 && isInningsComplete;

  // Always keep remaining legal balls in sync for both innings (0 once completed)
  innings.remainingLegalBalls = isInningsComplete
    ? 0
    : Math.max(0, maxLegalBalls - innings.legalBalls);

  // Update chase tracking fields for innings 2
  if (deliveryInningsNumber === 2 && nextState.target !== null) {
    innings.remainingRuns = Math.max(0, nextState.target - innings.totalRuns);
    innings.requiredRunRate = isInningsComplete
      ? 0
      : calculateRequiredRunRate(innings.remainingRuns, innings.remainingLegalBalls, ballsPerOver);
  }

  // Bounded current-over delivery summary (no unbounded full-match history stored in state)
  innings.currentOverDeliveries.push({
    overNumber: deliveryOverNumber,
    type: normalized.type,
    isLegalDelivery: normalized.isLegalDelivery,
    batterId: deliveryBatterId,
    bowlerId: deliveryBowlerId,
    batRuns: normalized.batRuns,
    extraRuns: normalized.extraRuns,
    totalRuns: normalized.totalRuns,
    isWicket: normalized.isWicket,
    dismissal,
    isFreeHit: wasFreeHit,
  });

  // Strike rotation, next batter, and over transition
  if (normalized.batRuns % 2 === 1) {
    swapStrike(innings);
  }

  if (normalized.isWicket) {
    if (!isAllOut && innings.nextBatterIndex < battingTeam.players.length) {
      innings.strikerId = battingTeam.players[innings.nextBatterIndex].id;
      innings.nextBatterIndex += 1;
    } else {
      innings.strikerId = null;
    }
  }

  if (isOverComplete) {
    innings.lastCompletedOver = {
      overNumber: deliveryOverNumber,
      bowlerId: deliveryBowlerId,
      legalBalls: ballsPerOver,
      totalDeliveries: innings.currentOverDeliveries.length,
      runs: completedOverRuns,
    };

    if (!isInningsComplete) {
      swapStrike(innings);
      innings.bowlerId = getNextBowlerId(bowlingTeam, deliveryBowlerId, innings.completedOvers);
      innings.currentOverNumber = innings.completedOvers + 1;
      innings.currentOverRuns = 0;
      innings.currentOverDeliveries = [];
    }
  }

  // Innings and match completion transitions
  if (isInningsComplete) {
    innings.status = INNINGS_STATUS.COMPLETED;

    if (deliveryInningsNumber === 1) {
      const completedFirstInnings = structuredClone(innings);
      nextState.completedInnings.push(completedFirstInnings);
      nextState.target = completedFirstInnings.totalRuns + 1;
      nextState.currentInningsNumber = 2;
      nextState.currentInnings = createInningsState({
        inningsNumber: 2,
        battingTeam: bowlingTeam,
        bowlingTeam: battingTeam,
        config: nextState.config,
        target: nextState.target,
      });
    } else {
      const firstInnings = nextState.completedInnings[0];
      const completedSecondInnings = structuredClone(innings);
      nextState.completedInnings.push(completedSecondInnings);
      nextState.status = MATCH_STATUS.COMPLETED;
      nextState.result = buildMatchResult(firstInnings, completedSecondInnings, nextState.config);
    }
  }

  const delivery = {
    matchId: nextState.matchId,
    inningsNumber: deliveryInningsNumber,
    overNumber: deliveryOverNumber,
    type: normalized.type,
    isLegalDelivery: normalized.isLegalDelivery,
    batterId: deliveryBatterId,
    bowlerId: deliveryBowlerId,
    batRuns: normalized.batRuns,
    extraRuns: normalized.extraRuns,
    totalRuns: normalized.totalRuns,
    isWicket: normalized.isWicket,
    dismissal,
    isFreeHit: wasFreeHit,
    grantsFreeHit: normalized.grantsFreeHit,
    scoreAfter: innings.totalRuns,
    wicketsAfter: innings.wickets,
    legalBallsAfter: innings.legalBalls,
    oversAfter: innings.oversDisplay,
    runRateAfter: innings.runRate,
    overRuns: overRunsAtDelivery,
    completedOverRuns,
    isOverComplete,
    isInningsComplete,
    isMatchComplete,
  };

  return { state: nextState, delivery };
};
