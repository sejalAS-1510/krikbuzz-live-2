export const roundToTwo = (value) => {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.round((value + Number.EPSILON) * 100) / 100;
};

/**
 * Formats integer legal balls as cricket overs string (e.g. 5 -> "0.5", 6 -> "1.0").
 * Overs are never stored internally as decimals.
 */
export const formatOvers = (legalBalls, ballsPerOver = 6) => {
  if (!Number.isInteger(legalBalls) || legalBalls < 0) {
    throw new Error('legalBalls must be a non-negative integer.');
  }
  if (!Number.isInteger(ballsPerOver) || ballsPerOver <= 0) {
    throw new Error('ballsPerOver must be a positive integer.');
  }

  const completedOvers = Math.floor(legalBalls / ballsPerOver);
  const ballsInCurrentOver = legalBalls % ballsPerOver;
  return `${completedOvers}.${ballsInCurrentOver}`;
};

export const calculateRunRate = (totalRuns, legalBalls, ballsPerOver = 6) => {
  if (!Number.isFinite(totalRuns) || totalRuns < 0 || !Number.isFinite(legalBalls) || legalBalls <= 0) {
    return 0;
  }
  if (!Number.isInteger(ballsPerOver) || ballsPerOver <= 0) {
    throw new Error('ballsPerOver must be a positive integer.');
  }

  return roundToTwo((totalRuns * ballsPerOver) / legalBalls);
};

export const calculateRequiredRunRate = (
  remainingRuns,
  remainingLegalBalls,
  ballsPerOver = 6
) => {
  if (
    !Number.isFinite(remainingRuns) ||
    remainingRuns <= 0 ||
    !Number.isFinite(remainingLegalBalls) ||
    remainingLegalBalls <= 0
  ) {
    return 0;
  }
  if (!Number.isInteger(ballsPerOver) || ballsPerOver <= 0) {
    throw new Error('ballsPerOver must be a positive integer.');
  }

  return roundToTwo((remainingRuns * ballsPerOver) / remainingLegalBalls);
};

export const calculateStrikeRate = (runs, ballsFaced) => {
  if (!Number.isFinite(runs) || runs < 0 || !Number.isFinite(ballsFaced) || ballsFaced <= 0) {
    return 0;
  }
  return roundToTwo((runs * 100) / ballsFaced);
};

export const calculateEconomyRate = (runsConceded, legalBalls, ballsPerOver = 6) => {
  if (
    !Number.isFinite(runsConceded) ||
    runsConceded < 0 ||
    !Number.isFinite(legalBalls) ||
    legalBalls <= 0
  ) {
    return 0;
  }
  if (!Number.isInteger(ballsPerOver) || ballsPerOver <= 0) {
    throw new Error('ballsPerOver must be a positive integer.');
  }
  return roundToTwo((runsConceded * ballsPerOver) / legalBalls);
};

/**
 * Selects the next bowler from bowlingOrder while preventing consecutive overs
 * from the same bowler. For the default 5-over T5 format, the 5-bowler order
 * assigns a distinct bowler to every over.
 */
export const getNextBowlerId = (bowlingTeam, previousBowlerId, completedOvers) => {
  const order = bowlingTeam.bowlingOrder;
  const startIndex = completedOvers % order.length;

  for (let offset = 0; offset < order.length; offset += 1) {
    const candidate = order[(startIndex + offset) % order.length];
    if (candidate !== previousBowlerId) {
      return candidate;
    }
  }

  throw new Error(`No eligible next bowler found for team ${bowlingTeam.code}.`);
};
