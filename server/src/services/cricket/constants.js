export const DELIVERY_TYPES = Object.freeze({
  DOT: 'dot',
  RUNS: 'runs',
  WICKET: 'wicket',
  WIDE: 'wide',
  NO_BALL: 'no_ball',
});

export const DISMISSAL_TYPES = Object.freeze({
  BOWLED: 'bowled',
  CAUGHT: 'caught',
});

export const INNINGS_STATUS = Object.freeze({
  IN_PROGRESS: 'in_progress',
  COMPLETED: 'completed',
});

export const MATCH_STATUS = Object.freeze({
  IN_PROGRESS: 'in_progress',
  COMPLETED: 'completed',
});

export const SUPPORTED_STANDARD_RUNS = new Set([1, 2, 3, 4, 6]);
export const SUPPORTED_NO_BALL_BAT_RUNS = new Set([0, 1, 2, 3, 4, 6]);
export const SUPPORTED_DISMISSAL_TYPES = new Set(Object.values(DISMISSAL_TYPES));
export const SUPPORTED_DELIVERY_TYPES = new Set(Object.values(DELIVERY_TYPES));
