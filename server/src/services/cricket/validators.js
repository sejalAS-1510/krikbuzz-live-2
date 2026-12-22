import {
  DELIVERY_TYPES,
  MATCH_STATUS,
  SUPPORTED_DELIVERY_TYPES,
  SUPPORTED_DISMISSAL_TYPES,
  SUPPORTED_NO_BALL_BAT_RUNS,
  SUPPORTED_STANDARD_RUNS,
} from './constants.js';

export const assertMatchInProgress = (state) => {
  if (!state || typeof state !== 'object') {
    throw new Error('Match state must be a valid object.');
  }

  if (state.status === MATCH_STATUS.COMPLETED) {
    throw new Error('Cannot apply delivery: match is already completed.');
  }

  if (state.status !== MATCH_STATUS.IN_PROGRESS || !state.currentInnings) {
    throw new Error('Match state is not in progress.');
  }
};

const assertNoContradictoryFields = (raw, allowedKeys, type) => {
  for (const key of Object.keys(raw)) {
    if (raw[key] !== undefined && !allowedKeys.has(key)) {
      throw new Error(`Field "${key}" is not allowed for delivery type "${type}".`);
    }
  }
};

/**
 * Validates and normalizes a delivery input against the current innings state.
 * Rejects invalid, contradictory, or rule-violating outcomes (such as dismissals
 * on a no-ball or free hit).
 */
export const normalizeAndValidateDelivery = (rawDelivery, state) => {
  if (!rawDelivery || typeof rawDelivery !== 'object' || Array.isArray(rawDelivery)) {
    throw new Error('Delivery must be a plain object.');
  }

  const { type } = rawDelivery;
  if (!SUPPORTED_DELIVERY_TYPES.has(type)) {
    throw new Error(`Unsupported delivery type: ${String(type)}.`);
  }

  const innings = state.currentInnings;

  if (type === DELIVERY_TYPES.DOT) {
    assertNoContradictoryFields(rawDelivery, new Set(['type']), type);
    return {
      type,
      isLegalDelivery: true,
      countsBatterBall: true,
      batRuns: 0,
      extraRuns: 0,
      totalRuns: 0,
      isWicket: false,
      dismissalType: null,
      fielderId: null,
      grantsFreeHit: false,
    };
  }

  if (type === DELIVERY_TYPES.RUNS) {
    assertNoContradictoryFields(rawDelivery, new Set(['type', 'runs']), type);
    if (!Number.isInteger(rawDelivery.runs) || !SUPPORTED_STANDARD_RUNS.has(rawDelivery.runs)) {
      throw new Error(
        `Invalid runs value (${String(rawDelivery.runs)}). Supported values: 1, 2, 3, 4, 6. Use type "dot" for 0 runs.`
      );
    }

    return {
      type,
      isLegalDelivery: true,
      countsBatterBall: true,
      batRuns: rawDelivery.runs,
      extraRuns: 0,
      totalRuns: rawDelivery.runs,
      isWicket: false,
      dismissalType: null,
      fielderId: null,
      grantsFreeHit: false,
    };
  }

  if (type === DELIVERY_TYPES.WIDE) {
    assertNoContradictoryFields(rawDelivery, new Set(['type']), type);
    return {
      type,
      isLegalDelivery: false,
      countsBatterBall: false,
      batRuns: 0,
      extraRuns: 1,
      totalRuns: 1,
      isWicket: false,
      dismissalType: null,
      fielderId: null,
      grantsFreeHit: false,
    };
  }

  if (type === DELIVERY_TYPES.NO_BALL) {
    assertNoContradictoryFields(rawDelivery, new Set(['type', 'batRuns']), type);
    const batRuns = rawDelivery.batRuns === undefined ? 0 : rawDelivery.batRuns;

    if (!Number.isInteger(batRuns) || !SUPPORTED_NO_BALL_BAT_RUNS.has(batRuns)) {
      throw new Error(
        `Invalid no_ball batRuns (${String(batRuns)}). Supported values: 0, 1, 2, 3, 4, 6.`
      );
    }

    return {
      type,
      isLegalDelivery: false,
      countsBatterBall: true,
      batRuns,
      extraRuns: 1,
      totalRuns: 1 + batRuns,
      isWicket: false,
      dismissalType: null,
      fielderId: null,
      grantsFreeHit: true,
    };
  }

  // Wicket delivery (bowled or caught)
  assertNoContradictoryFields(rawDelivery, new Set(['type', 'dismissalType', 'fielderId']), type);

  if (innings.freeHit) {
    throw new Error('Dismissals (bowled or caught) are not allowed on a free hit.');
  }

  const { dismissalType } = rawDelivery;
  if (!SUPPORTED_DISMISSAL_TYPES.has(dismissalType)) {
    throw new Error(
      `Invalid dismissalType (${String(dismissalType)}). Supported values: bowled, caught.`
    );
  }

  let fielderId = null;
  if (rawDelivery.fielderId !== undefined && rawDelivery.fielderId !== null) {
    if (dismissalType !== 'caught') {
      throw new Error('fielderId is only allowed for caught dismissals.');
    }
    const bowlingTeam = state.teams[innings.bowlingTeamCode];
    const fielderExists = bowlingTeam.players.some((p) => p.id === rawDelivery.fielderId);
    if (!fielderExists) {
      throw new Error(`Unknown fielderId (${String(rawDelivery.fielderId)}) for bowling team.`);
    }
    fielderId = rawDelivery.fielderId;
  }

  return {
    type,
    isLegalDelivery: true,
    countsBatterBall: true,
    batRuns: 0,
    extraRuns: 0,
    totalRuns: 0,
    isWicket: true,
    dismissalType,
    fielderId,
    grantsFreeHit: false,
  };
};
