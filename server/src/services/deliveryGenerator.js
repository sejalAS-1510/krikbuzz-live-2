export const DEFAULT_DELIVERY_WEIGHTS = Object.freeze({
  dot: 24,
  single: 28,
  double: 12,
  triple: 2,
  four: 12,
  six: 7,
  wicket: 7,
  wide: 5,
  no_ball: 3,
});

export const DEFAULT_NO_BALL_RUN_WEIGHTS = Object.freeze({
  0: 50,
  1: 24,
  2: 10,
  3: 2,
  4: 10,
  6: 4,
});

const validateRng = (rng) => {
  if (typeof rng !== 'function') {
    throw new Error('rng must be a function returning a number in [0, 1).');
  }
};

const drawSample = (rng) => {
  const value = rng();
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 1) {
    throw new Error('rng must return a finite number in [0, 1).');
  }
  return value;
};

const pickWeighted = (entries, rng) => {
  let totalWeight = 0;
  for (const [, weight] of entries) {
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) {
      throw new Error('Delivery probability weights must be non-negative finite numbers.');
    }
    totalWeight += weight;
  }

  if (totalWeight <= 0) {
    throw new Error('At least one delivery weight must be greater than zero.');
  }

  let threshold = drawSample(rng) * totalWeight;
  for (const [key, weight] of entries) {
    if (weight <= 0) continue;
    threshold -= weight;
    if (threshold < 0) {
      return key;
    }
  }

  // Fallback to last positive-weight entry for floating-point edge safety
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (entries[i][1] > 0) return entries[i][0];
  }

  throw new Error('Failed to select a weighted delivery outcome.');
};

/**
 * Generates a realistic, rule-valid delivery outcome compatible with the pure
 * scoring engine's applyDelivery() without mutating match state.
 * Respects free hits (no bowled/caught dismissals) and picks valid fielders.
 */
export const generateDeliveryOutcome = (
  matchState,
  {
    rng = Math.random,
    weights = DEFAULT_DELIVERY_WEIGHTS,
    noBallRunWeights = DEFAULT_NO_BALL_RUN_WEIGHTS,
  } = {}
) => {
  validateRng(rng);

  if (!matchState?.currentInnings || !matchState?.teams) {
    throw new Error('Valid in-progress match state is required to generate a delivery.');
  }

  const innings = matchState.currentInnings;
  const isFreeHit = Boolean(innings.freeHit);

  // Exclude bowled/caught dismissals when a free hit is active
  const outcomeEntries = [
    ['dot', weights.dot ?? 0],
    ['single', weights.single ?? 0],
    ['double', weights.double ?? 0],
    ['triple', weights.triple ?? 0],
    ['four', weights.four ?? 0],
    ['six', weights.six ?? 0],
    ['wicket', isFreeHit ? 0 : (weights.wicket ?? 0)],
    ['wide', weights.wide ?? 0],
    ['no_ball', weights.no_ball ?? 0],
  ];

  const choice = pickWeighted(outcomeEntries, rng);

  switch (choice) {
    case 'dot':
      return { type: 'dot' };
    case 'single':
      return { type: 'runs', runs: 1 };
    case 'double':
      return { type: 'runs', runs: 2 };
    case 'triple':
      return { type: 'runs', runs: 3 };
    case 'four':
      return { type: 'runs', runs: 4 };
    case 'six':
      return { type: 'runs', runs: 6 };
    case 'wide':
      return { type: 'wide' };
    case 'no_ball': {
      const batRunsKey = pickWeighted(
        Object.entries(noBallRunWeights).map(([k, w]) => [Number(k), w]),
        rng
      );
      return { type: 'no_ball', batRuns: batRunsKey };
    }
    case 'wicket': {
      const dismissalType = drawSample(rng) < 0.45 ? 'bowled' : 'caught';
      if (dismissalType === 'bowled') {
        return { type: 'wicket', dismissalType: 'bowled' };
      }

      const bowlingTeam = matchState.teams[innings.bowlingTeamCode];
      const players = bowlingTeam?.players || [];
      if (players.length === 0) {
        return { type: 'wicket', dismissalType: 'bowled' };
      }
      const fielder = players[Math.floor(drawSample(rng) * players.length)];
      return { type: 'wicket', dismissalType: 'caught', fielderId: fielder.id };
    }
    default:
      throw new Error(`Unsupported generated delivery choice: ${choice}`);
  }
};
