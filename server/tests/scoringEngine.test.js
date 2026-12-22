import { describe, it, expect } from 'vitest';
import {
  applyDelivery,
  calculateEconomyRate,
  calculateRequiredRunRate,
  calculateRunRate,
  calculateStrikeRate,
  createInitialMatchState,
  formatOvers,
  getMatchResult,
} from '../src/services/cricket/index.js';

const applySequence = (initialState, deliveries) => {
  let state = initialState;
  const applied = [];

  for (const raw of deliveries) {
    const result = applyDelivery(state, raw);
    state = result.state;
    applied.push(result.delivery);
  }

  return { state, deliveries: applied };
};

const assertFiniteNumber = (value) => {
  expect(typeof value).toBe('number');
  expect(Number.isFinite(value)).toBe(true);
  expect(Number.isNaN(value)).toBe(false);
};

const assertNoInvalidNumbersInInnings = (innings) => {
  assertFiniteNumber(innings.totalRuns);
  assertFiniteNumber(innings.wickets);
  assertFiniteNumber(innings.legalBalls);
  assertFiniteNumber(innings.totalDeliveries);
  assertFiniteNumber(innings.completedOvers);
  assertFiniteNumber(innings.runRate);
  assertFiniteNumber(innings.extras.total);
  assertFiniteNumber(innings.extras.wides);
  assertFiniteNumber(innings.extras.noBalls);
  assertFiniteNumber(innings.currentOverRuns);
  assertFiniteNumber(innings.requiredRunRate);

  for (const batter of Object.values(innings.battingStats)) {
    assertFiniteNumber(batter.runs);
    assertFiniteNumber(batter.ballsFaced);
    assertFiniteNumber(batter.fours);
    assertFiniteNumber(batter.sixes);
    assertFiniteNumber(batter.strikeRate);
  }

  for (const bowler of Object.values(innings.bowlingStats)) {
    assertFiniteNumber(bowler.legalBalls);
    assertFiniteNumber(bowler.runsConceded);
    assertFiniteNumber(bowler.wickets);
    assertFiniteNumber(bowler.economyRate);
  }
};

describe('Cricket Scoring Engine — Calculations & Helpers', () => {
  it('formats overs strictly from integer legal balls', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(5)).toBe('0.5');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(11)).toBe('1.5');
    expect(formatOvers(12)).toBe('2.0');
    expect(formatOvers(30)).toBe('5.0');

    expect(() => formatOvers(-1)).toThrow();
    expect(() => formatOvers(1.5)).toThrow();
    expect(() => formatOvers(6, 0)).toThrow();
  });

  it('calculates run rate safely without NaN or Infinity', () => {
    expect(calculateRunRate(0, 0)).toBe(0);
    expect(calculateRunRate(10, 0)).toBe(0);
    expect(calculateRunRate(16, 6)).toBe(16);
    expect(calculateRunRate(10, 3)).toBe(20);
    expect(calculateRunRate(25, 11)).toBe(13.64);
  });

  it('calculates required run rate safely for zero balls and completed chases', () => {
    expect(calculateRequiredRunRate(10, 0)).toBe(0);
    expect(calculateRequiredRunRate(0, 6)).toBe(0);
    expect(calculateRequiredRunRate(-4, 6)).toBe(0);
    expect(calculateRequiredRunRate(12, 6)).toBe(12);
    expect(calculateRequiredRunRate(10, 4)).toBe(15);
    expect(calculateRequiredRunRate(1, 1)).toBe(6);
  });

  it('calculates strike rate and economy rate safely for zero denominators', () => {
    expect(calculateStrikeRate(0, 0)).toBe(0);
    expect(calculateStrikeRate(13, 6)).toBe(216.67);
    expect(calculateEconomyRate(0, 0)).toBe(0);
    expect(calculateEconomyRate(5, 0)).toBe(0);
    expect(calculateEconomyRate(16, 6)).toBe(16);
    expect(calculateEconomyRate(7, 3)).toBe(14);
  });
});

describe('Cricket Scoring Engine — Initial State & Configuration', () => {
  it('creates the default T5 Mumbai Mavericks vs Delhi Strikers state', () => {
    const state = createInitialMatchState();

    expect(state.matchId).toBe('demo');
    expect(state.format).toBe('T5');
    expect(state.status).toBe('in_progress');
    expect(state.config).toEqual({
      oversPerInnings: 5,
      ballsPerOver: 6,
      totalInnings: 2,
      playersPerTeam: 11,
      maxWickets: 10,
    });

    expect(state.teams.MUM.name).toBe('Mumbai Mavericks');
    expect(state.teams.DEL.name).toBe('Delhi Strikers');
    expect(state.teams.MUM.players).toHaveLength(11);
    expect(state.teams.DEL.players).toHaveLength(11);
    expect(new Set(state.teams.MUM.bowlingOrder).size).toBe(5);
    expect(new Set(state.teams.DEL.bowlingOrder).size).toBe(5);

    const allIds = [
      ...state.teams.MUM.players.map((p) => p.id),
      ...state.teams.DEL.players.map((p) => p.id),
    ];
    expect(new Set(allIds).size).toBe(22);

    const innings = state.currentInnings;
    expect(innings.inningsNumber).toBe(1);
    expect(innings.battingTeamCode).toBe('MUM');
    expect(innings.bowlingTeamCode).toBe('DEL');
    expect(innings.totalRuns).toBe(0);
    expect(innings.wickets).toBe(0);
    expect(innings.legalBalls).toBe(0);
    expect(innings.totalDeliveries).toBe(0);
    expect(innings.oversDisplay).toBe('0.0');
    expect(innings.runRate).toBe(0);
    expect(innings.strikerId).toBe('mum-01');
    expect(innings.nonStrikerId).toBe('mum-02');
    expect(innings.bowlerId).toBe('del-08');
    expect(innings.target).toBeNull();
    expect(innings.freeHit).toBe(false);
    expect(state.completedInnings).toEqual([]);
    expect(getMatchResult(state).outcome).toBe('in_progress');
    assertNoInvalidNumbersInInnings(innings);
  });

  it('rejects invalid custom match configuration', () => {
    expect(() => createInitialMatchState({ oversPerInnings: 0 })).toThrow();
    expect(() => createInitialMatchState({ ballsPerOver: -6 })).toThrow();
    expect(() => createInitialMatchState({ totalInnings: 1 })).toThrow();
    expect(() =>
      createInitialMatchState({ firstBattingTeamCode: 'MUM', firstBowlingTeamCode: 'MUM' })
    ).toThrow();
  });
});

describe('Cricket Scoring Engine — Delivery Outcomes & Immutability', () => {
  it('handles dot ball, single (rotates strike), double (keeps strike), triple (rotates), four, and six', () => {
    const initial = createInitialMatchState();
    const snapshot = structuredClone(initial);

    let { state, delivery } = applyDelivery(initial, { type: 'dot' });
    expect(initial).toEqual(snapshot); // input state untouched
    expect(delivery.type).toBe('dot');
    expect(delivery.isLegalDelivery).toBe(true);
    expect(state.currentInnings.totalRuns).toBe(0);
    expect(state.currentInnings.legalBalls).toBe(1);
    expect(state.currentInnings.strikerId).toBe('mum-01');

    ({ state, delivery } = applyDelivery(state, { type: 'runs', runs: 1 }));
    expect(state.currentInnings.totalRuns).toBe(1);
    expect(state.currentInnings.strikerId).toBe('mum-02');
    expect(state.currentInnings.nonStrikerId).toBe('mum-01');

    ({ state, delivery } = applyDelivery(state, { type: 'runs', runs: 2 }));
    expect(state.currentInnings.totalRuns).toBe(3);
    expect(state.currentInnings.strikerId).toBe('mum-02');

    ({ state, delivery } = applyDelivery(state, { type: 'runs', runs: 3 }));
    expect(state.currentInnings.totalRuns).toBe(6);
    expect(state.currentInnings.strikerId).toBe('mum-01');

    ({ state, delivery } = applyDelivery(state, { type: 'runs', runs: 4 }));
    expect(state.currentInnings.totalRuns).toBe(10);
    expect(state.currentInnings.battingStats['mum-01'].fours).toBe(1);
    expect(state.currentInnings.strikerId).toBe('mum-01');

    ({ state, delivery } = applyDelivery(state, { type: 'runs', runs: 6 }));
    expect(state.currentInnings.totalRuns).toBe(16);
    expect(state.currentInnings.battingStats['mum-01'].sixes).toBe(1);
    expect(delivery.isOverComplete).toBe(true);
    expect(delivery.completedOverRuns).toBe(16);
    // End of over swaps strike: mum-01 -> non-striker, mum-02 -> striker
    expect(state.currentInnings.strikerId).toBe('mum-02');
    expect(state.currentInnings.nonStrikerId).toBe('mum-01');
  });

  it('does not consume legal ball, batter ball faced, or rotate strike on a wide', () => {
    const initial = createInitialMatchState();
    const { state, delivery } = applyDelivery(initial, { type: 'wide' });

    expect(delivery.isLegalDelivery).toBe(false);
    expect(delivery.batRuns).toBe(0);
    expect(delivery.extraRuns).toBe(1);
    expect(delivery.totalRuns).toBe(1);
    expect(state.currentInnings.totalRuns).toBe(1);
    expect(state.currentInnings.legalBalls).toBe(0);
    expect(state.currentInnings.totalDeliveries).toBe(1);
    expect(state.currentInnings.extras).toEqual({ total: 1, wides: 1, noBalls: 0 });
    expect(state.currentInnings.battingStats['mum-01'].ballsFaced).toBe(0);
    expect(state.currentInnings.bowlingStats['del-08'].legalBalls).toBe(0);
    expect(state.currentInnings.bowlingStats['del-08'].runsConceded).toBe(1);
    expect(state.currentInnings.strikerId).toBe('mum-01');
    assertNoInvalidNumbersInInnings(state.currentInnings);
  });

  it('handles no-ball without and with bat runs, including strike rotation and batter stats', () => {
    const initial = createInitialMatchState();

    // No-ball with 0 bat runs
    let res = applyDelivery(initial, { type: 'no_ball', batRuns: 0 });
    expect(res.delivery.isLegalDelivery).toBe(false);
    expect(res.delivery.batRuns).toBe(0);
    expect(res.delivery.extraRuns).toBe(1);
    expect(res.delivery.totalRuns).toBe(1);
    expect(res.delivery.grantsFreeHit).toBe(true);
    expect(res.state.currentInnings.freeHit).toBe(true);
    expect(res.state.currentInnings.legalBalls).toBe(0);
    expect(res.state.currentInnings.battingStats['mum-01'].ballsFaced).toBe(1);
    expect(res.state.currentInnings.battingStats['mum-01'].runs).toBe(0);
    expect(res.state.currentInnings.strikerId).toBe('mum-01');

    // No-ball with 1 bat run (odd bat runs rotate strike, only bat run credited to batter)
    res = applyDelivery(res.state, { type: 'no_ball', batRuns: 1 });
    expect(res.delivery.isFreeHit).toBe(true);
    expect(res.delivery.batRuns).toBe(1);
    expect(res.delivery.extraRuns).toBe(1);
    expect(res.delivery.totalRuns).toBe(2);
    expect(res.state.currentInnings.totalRuns).toBe(3);
    expect(res.state.currentInnings.extras).toEqual({ total: 2, wides: 0, noBalls: 2 });
    expect(res.state.currentInnings.battingStats['mum-01'].runs).toBe(1);
    expect(res.state.currentInnings.battingStats['mum-01'].ballsFaced).toBe(2);
    expect(res.state.currentInnings.bowlingStats['del-08'].runsConceded).toBe(3);
    expect(res.state.currentInnings.strikerId).toBe('mum-02');
    expect(res.state.currentInnings.freeHit).toBe(true);

    // No-ball with 4 bat runs
    res = applyDelivery(res.state, { type: 'no_ball', batRuns: 4 });
    expect(res.state.currentInnings.totalRuns).toBe(8);
    expect(res.state.currentInnings.battingStats['mum-02'].runs).toBe(4);
    expect(res.state.currentInnings.battingStats['mum-02'].fours).toBe(1);
    expect(res.state.currentInnings.strikerId).toBe('mum-02');
    expect(res.state.currentInnings.freeHit).toBe(true);
  });

  it('preserves free hit across illegal deliveries, rejects dismissals, and clears after legal delivery', () => {
    let { state } = applyDelivery(createInitialMatchState(), { type: 'no_ball' });
    expect(state.currentInnings.freeHit).toBe(true);

    // Wide keeps free hit active
    ({ state } = applyDelivery(state, { type: 'wide' }));
    expect(state.currentInnings.freeHit).toBe(true);

    // Another no-ball keeps free hit active
    ({ state } = applyDelivery(state, { type: 'no_ball', batRuns: 0 }));
    expect(state.currentInnings.freeHit).toBe(true);

    // Bowled and caught dismissals are rejected on a free hit
    expect(() => applyDelivery(state, { type: 'wicket', dismissalType: 'bowled' })).toThrow(
      /free hit/i
    );
    expect(() => applyDelivery(state, { type: 'wicket', dismissalType: 'caught' })).toThrow(
      /free hit/i
    );

    // Legal delivery consumes the free hit
    const res = applyDelivery(state, { type: 'dot' });
    expect(res.delivery.isFreeHit).toBe(true);
    expect(res.state.currentInnings.freeHit).toBe(false);

    // Next legal ball allows wickets again
    const wicketRes = applyDelivery(res.state, {
      type: 'wicket',
      dismissalType: 'caught',
      fielderId: 'del-01',
    });
    expect(wicketRes.delivery.isWicket).toBe(true);
    expect(wicketRes.delivery.dismissal).toEqual({
      type: 'caught',
      batterId: 'mum-01',
      bowlerId: 'del-08',
      fielderId: 'del-01',
    });
  });

  it('handles wicket introducing next batter and wicket on last ball of over', () => {
    const initial = createInitialMatchState();
    const { state, deliveries } = applySequence(initial, [
      { type: 'wicket', dismissalType: 'bowled' }, // ball 1: mum-01 out, mum-03 enters
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' },
      { type: 'wicket', dismissalType: 'caught', fielderId: 'del-02' }, // ball 6: mum-03 out, mum-04 enters -> over rotates strike
    ]);

    expect(state.currentInnings.wickets).toBe(2);
    expect(state.currentInnings.battingStats['mum-01'].isOut).toBe(true);
    expect(state.currentInnings.battingStats['mum-03'].isOut).toBe(true);
    expect(state.currentInnings.bowlingStats['del-08'].wickets).toBe(2);

    const lastBall = deliveries[5];
    expect(lastBall.overNumber).toBe(1);
    expect(lastBall.batterId).toBe('mum-03');
    expect(lastBall.bowlerId).toBe('del-08');
    expect(lastBall.isOverComplete).toBe(true);
    expect(lastBall.completedOverRuns).toBe(0);

    // mum-04 entered at striker end, then end-of-over rotation puts mum-02 on strike
    expect(state.currentInnings.strikerId).toBe('mum-02');
    expect(state.currentInnings.nonStrikerId).toBe('mum-04');
    expect(state.currentInnings.bowlerId).toBe('del-09');
  });

  it('rejects invalid and contradictory delivery payloads', () => {
    const state = createInitialMatchState();

    expect(() => applyDelivery(state, null)).toThrow();
    expect(() => applyDelivery(state, { type: 'six' })).toThrow();
    expect(() => applyDelivery(state, { type: 'runs', runs: 0 })).toThrow();
    expect(() => applyDelivery(state, { type: 'runs', runs: 5 })).toThrow();
    expect(() => applyDelivery(state, { type: 'runs', runs: 4, dismissalType: 'bowled' })).toThrow();
    expect(() => applyDelivery(state, { type: 'dot', runs: 1 })).toThrow();
    expect(() => applyDelivery(state, { type: 'wide', batRuns: 1 })).toThrow();
    expect(() => applyDelivery(state, { type: 'wide', dismissalType: 'bowled' })).toThrow();
    expect(() => applyDelivery(state, { type: 'no_ball', dismissalType: 'bowled' })).toThrow();
    expect(() => applyDelivery(state, { type: 'no_ball', batRuns: 5 })).toThrow();
    expect(() => applyDelivery(state, { type: 'wicket', dismissalType: 'lbw' })).toThrow();
    expect(() =>
      applyDelivery(state, { type: 'wicket', dismissalType: 'bowled', fielderId: 'del-01' })
    ).toThrow();
    expect(() =>
      applyDelivery(state, { type: 'wicket', dismissalType: 'caught', fielderId: 'mum-01' })
    ).toThrow();
  });
});

describe('Cricket Scoring Engine — Full Over & Bowler Rotation', () => {
  it('matches the deterministic full-over specification exactly', () => {
    const initial = createInitialMatchState();
    const { state, deliveries } = applySequence(initial, [
      { type: 'runs', runs: 1 },
      { type: 'runs', runs: 4 },
      { type: 'wide' },
      { type: 'dot' },
      { type: 'runs', runs: 2 },
      { type: 'no_ball', batRuns: 0 },
      { type: 'runs', runs: 6 },
      { type: 'runs', runs: 1 },
    ]);

    const lastDelivery = deliveries[deliveries.length - 1];
    expect(lastDelivery.inningsNumber).toBe(1);
    expect(lastDelivery.overNumber).toBe(1);
    expect(lastDelivery.batterId).toBe('mum-02');
    expect(lastDelivery.bowlerId).toBe('del-08');
    expect(lastDelivery.scoreAfter).toBe(16);
    expect(lastDelivery.wicketsAfter).toBe(0);
    expect(lastDelivery.legalBallsAfter).toBe(6);
    expect(lastDelivery.oversAfter).toBe('1.0');
    expect(lastDelivery.runRateAfter).toBe(16);
    expect(lastDelivery.overRuns).toBe(16);
    expect(lastDelivery.completedOverRuns).toBe(16);
    expect(lastDelivery.isOverComplete).toBe(true);
    expect(lastDelivery.isInningsComplete).toBe(false);
    expect(lastDelivery.isMatchComplete).toBe(false);

    // State after over reset
    const innings = state.currentInnings;
    expect(innings.totalRuns).toBe(16);
    expect(innings.legalBalls).toBe(6);
    expect(innings.totalDeliveries).toBe(8);
    expect(innings.completedOvers).toBe(1);
    expect(innings.oversDisplay).toBe('1.0');
    expect(innings.runRate).toBe(16);
    expect(innings.extras).toEqual({ total: 2, wides: 1, noBalls: 1 });
    expect(innings.currentOverNumber).toBe(2);
    expect(innings.currentOverRuns).toBe(0);
    expect(innings.currentOverDeliveries).toEqual([]);
    expect(innings.lastCompletedOver).toEqual({
      overNumber: 1,
      bowlerId: 'del-08',
      legalBalls: 6,
      totalDeliveries: 8,
      runs: 16,
    });

    // Odd run on final ball rotates twice (odd + end-of-over) => mum-02 remains on strike
    expect(innings.strikerId).toBe('mum-02');
    expect(innings.nonStrikerId).toBe('mum-01');
    expect(innings.bowlerId).toBe('del-09');

    // Batter and bowler statistics
    expect(innings.battingStats['mum-01']).toMatchObject({
      runs: 1,
      ballsFaced: 1,
      fours: 0,
      sixes: 0,
      strikeRate: 100,
      isOut: false,
    });
    expect(innings.battingStats['mum-02']).toMatchObject({
      runs: 13,
      ballsFaced: 6,
      fours: 1,
      sixes: 1,
      strikeRate: 216.67,
      isOut: false,
    });
    expect(innings.bowlingStats['del-08']).toMatchObject({
      legalBalls: 6,
      overs: '1.0',
      runsConceded: 16,
      wickets: 0,
      economyRate: 16,
    });
    assertNoInvalidNumbersInInnings(innings);
  });

  it('uses 5 distinct bowlers across a full 5-over innings with no consecutive repeats', () => {
    const dots = Array.from({ length: 30 }, () => ({ type: 'dot' }));
    const { state, deliveries } = applySequence(createInitialMatchState(), dots);

    const bowlerPerOver = [];
    for (let over = 1; over <= 5; over += 1) {
      const firstBall = deliveries.find((d) => d.overNumber === over);
      bowlerPerOver.push(firstBall.bowlerId);
    }

    expect(bowlerPerOver).toEqual(['del-08', 'del-09', 'del-10', 'del-11', 'del-07']);
    expect(new Set(bowlerPerOver).size).toBe(5);
    expect(state.currentInningsNumber).toBe(2);
  });
});

describe('Cricket Scoring Engine — Innings Transitions & Match Results', () => {
  it('ends first innings on 10 wickets, sets target, swaps teams, and preserves transition metadata', () => {
    const wickets = Array.from({ length: 10 }, () => ({ type: 'wicket', dismissalType: 'bowled' }));
    const { state, deliveries } = applySequence(createInitialMatchState(), wickets);

    const lastBall = deliveries[9];
    expect(lastBall.inningsNumber).toBe(1);
    expect(lastBall.overNumber).toBe(2);
    expect(lastBall.batterId).toBe('mum-11');
    expect(lastBall.bowlerId).toBe('del-09');
    expect(lastBall.wicketsAfter).toBe(10);
    expect(lastBall.oversAfter).toBe('1.4');
    expect(lastBall.isInningsComplete).toBe(true);
    expect(lastBall.isMatchComplete).toBe(false);

    expect(state.completedInnings).toHaveLength(1);
    expect(state.completedInnings[0].status).toBe('completed');
    expect(state.completedInnings[0].wickets).toBe(10);
    expect(state.target).toBe(1);

    expect(state.currentInningsNumber).toBe(2);
    expect(state.currentInnings.battingTeamCode).toBe('DEL');
    expect(state.currentInnings.bowlingTeamCode).toBe('MUM');
    expect(state.currentInnings.target).toBe(1);
    expect(state.currentInnings.remainingRuns).toBe(1);
    expect(state.currentInnings.remainingLegalBalls).toBe(30);
    expect(state.currentInnings.requiredRunRate).toBe(0.2);
    assertNoInvalidNumbersInInnings(state.currentInnings);
  });

  it('completes a successful chase and rejects deliveries after match completion', () => {
    const initial = createInitialMatchState({ oversPerInnings: 1 });
    // Innings 1: 6 + 4 + 0 + 0 + 0 + 0 = 10 (target = 11)
    let { state } = applySequence(initial, [
      { type: 'runs', runs: 6 },
      { type: 'runs', runs: 4 },
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' },
    ]);
    expect(state.target).toBe(11);

    // Innings 2: 6 + 6 = 12 (wins by 10 wickets mid-over)
    const chase = applySequence(state, [
      { type: 'runs', runs: 6 },
      { type: 'runs', runs: 6 },
    ]);
    state = chase.state;
    const winningDelivery = chase.deliveries[1];

    expect(winningDelivery.isInningsComplete).toBe(true);
    expect(winningDelivery.isMatchComplete).toBe(true);
    expect(winningDelivery.isOverComplete).toBe(false);
    expect(state.status).toBe('completed');
    expect(state.completedInnings).toHaveLength(2);
    expect(state.currentInnings.remainingRuns).toBe(0);
    expect(state.currentInnings.requiredRunRate).toBe(0);
    expect(getMatchResult(state)).toEqual({
      outcome: 'win',
      winnerTeamCode: 'DEL',
      winnerTeamName: 'Delhi Strikers',
      marginType: 'wickets',
      margin: 10,
      summary: 'Delhi Strikers won by 10 wickets',
    });
    assertNoInvalidNumbersInInnings(state.currentInnings);

    expect(() => applyDelivery(state, { type: 'dot' })).toThrow(/completed/i);
  });

  it('allows completing a chase immediately via a wide or no-ball', () => {
    // Win via wide
    let { state } = applySequence(createInitialMatchState({ oversPerInnings: 1 }), [
      { type: 'runs', runs: 1 },
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' },
    ]);
    expect(state.target).toBe(2);

    ({ state } = applySequence(state, [{ type: 'runs', runs: 1 }]));
    expect(state.status).toBe('in_progress');
    expect(state.currentInnings.remainingRuns).toBe(1);

    const wideWin = applyDelivery(state, { type: 'wide' });
    expect(wideWin.delivery.isMatchComplete).toBe(true);
    expect(wideWin.state.status).toBe('completed');
    expect(getMatchResult(wideWin.state).winnerTeamCode).toBe('DEL');

    // Win via no-ball
    const noBallWin = applyDelivery(state, { type: 'no_ball', batRuns: 0 });
    expect(noBallWin.delivery.isMatchComplete).toBe(true);
    expect(noBallWin.state.status).toBe('completed');
    expect(getMatchResult(noBallWin.state).winnerTeamCode).toBe('DEL');
  });

  it('determines defending team victory by runs and preserves completed over runs', () => {
    const initial = createInitialMatchState({ oversPerInnings: 1 });
    let { state } = applySequence(initial, [
      { type: 'runs', runs: 6 },
      { type: 'runs', runs: 6 },
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' },
    ]);
    // Target = 13

    const defend = applySequence(state, [
      { type: 'runs', runs: 2 },
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' },
    ]);
    state = defend.state;
    const lastBall = defend.deliveries[5];

    expect(lastBall.isOverComplete).toBe(true);
    expect(lastBall.completedOverRuns).toBe(2);
    expect(lastBall.isMatchComplete).toBe(true);
    expect(state.status).toBe('completed');
    expect(state.currentInnings.requiredRunRate).toBe(0);
    expect(getMatchResult(state)).toEqual({
      outcome: 'win',
      winnerTeamCode: 'MUM',
      winnerTeamName: 'Mumbai Mavericks',
      marginType: 'runs',
      margin: 10,
      summary: 'Mumbai Mavericks won by 10 runs',
    });
    assertNoInvalidNumbersInInnings(state.currentInnings);
  });

  it('detects a tied match accurately', () => {
    const initial = createInitialMatchState({ oversPerInnings: 1 });
    const balls = [
      { type: 'runs', runs: 4 },
      { type: 'runs', runs: 2 },
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' },
      { type: 'dot' },
    ];
    const { state } = applySequence(initial, [...balls, ...balls]);

    expect(state.status).toBe('completed');
    expect(state.completedInnings[0].totalRuns).toBe(6);
    expect(state.completedInnings[1].totalRuns).toBe(6);
    expect(getMatchResult(state)).toEqual({
      outcome: 'tie',
      winnerTeamCode: null,
      winnerTeamName: null,
      marginType: null,
      margin: null,
      summary: 'Match tied',
    });
    assertNoInvalidNumbersInInnings(state.currentInnings);
  });

  it('preserves actual run rate, batting strike rates, and bowling economy rates after innings and match completion', () => {
    const initial = createInitialMatchState({ oversPerInnings: 1 });

    // Innings 1: 4 + 6 + 1 + 0 + 2 + 1 = 14 (RR 14.00)
    let { state } = applySequence(initial, [
      { type: 'runs', runs: 4 },
      { type: 'runs', runs: 6 },
      { type: 'runs', runs: 1 },
      { type: 'dot' },
      { type: 'runs', runs: 2 },
      { type: 'runs', runs: 1 },
    ]);

    const first = state.completedInnings[0];
    expect(first.status).toBe('completed');
    expect(first.totalRuns).toBe(14);
    expect(first.runRate).toBe(14);
    expect(first.battingStats['mum-01'].runs).toBe(11);
    expect(first.battingStats['mum-01'].ballsFaced).toBe(3);
    expect(first.battingStats['mum-01'].strikeRate).toBe(366.67);
    expect(first.battingStats['mum-02'].runs).toBe(3);
    expect(first.battingStats['mum-02'].ballsFaced).toBe(3);
    expect(first.battingStats['mum-02'].strikeRate).toBe(100);
    expect(first.bowlingStats['del-08'].economyRate).toBe(14);

    // Innings 2: chase completes on ball 3 (6 + 6 + 4 = 16; RR 32.00; RRR 0)
    ({ state } = applySequence(state, [
      { type: 'runs', runs: 6 },
      { type: 'runs', runs: 6 },
      { type: 'runs', runs: 4 },
    ]));

    expect(state.status).toBe('completed');
    const second = state.completedInnings[1];
    expect(second.runRate).toBe(32);
    expect(second.requiredRunRate).toBe(0);
    expect(second.battingStats['del-01'].runs).toBe(16);
    expect(second.battingStats['del-01'].ballsFaced).toBe(3);
    expect(second.battingStats['del-01'].strikeRate).toBe(533.33);
    expect(second.bowlingStats['mum-08'].economyRate).toBe(32);

    // First innings stats remain preserved after match completion
    expect(state.completedInnings[0].runRate).toBe(14);
    expect(state.completedInnings[0].bowlingStats['del-08'].economyRate).toBe(14);
    expect(state.completedInnings[0].remainingLegalBalls).toBe(0);
    expect(state.completedInnings[1].remainingLegalBalls).toBe(0);
  });

  it('tracks remainingLegalBalls accurately across both innings, illegal deliveries, completion, and early chase', () => {
    // 0 legal balls -> 30 remaining
    let state = createInitialMatchState();
    expect(state.currentInnings.remainingLegalBalls).toBe(30);

    // 10 legal balls + 2 illegal deliveries -> 20 remaining
    ({ state } = applySequence(state, [
      { type: 'runs', runs: 1 },
      { type: 'wide' },
      { type: 'runs', runs: 4 },
      { type: 'no_ball', batRuns: 0 },
      { type: 'dot' },
      { type: 'runs', runs: 2 },
      { type: 'dot' },
      { type: 'runs', runs: 1 },
      { type: 'runs', runs: 4 },
      { type: 'dot' },
      { type: 'runs', runs: 1 },
      { type: 'runs', runs: 2 },
    ]));
    expect(state.currentInnings.legalBalls).toBe(10);
    expect(state.currentInnings.totalDeliveries).toBe(12);
    expect(state.currentInnings.remainingLegalBalls).toBe(20);

    // 11th legal ball -> 19 remaining
    ({ state } = applyDelivery(state, { type: 'dot' }));
    expect(state.currentInnings.legalBalls).toBe(11);
    expect(state.currentInnings.remainingLegalBalls).toBe(19);

    // Illegal deliveries must NOT reduce remainingLegalBalls
    ({ state } = applyDelivery(state, { type: 'wide' }));
    ({ state } = applyDelivery(state, { type: 'no_ball', batRuns: 1 }));
    expect(state.currentInnings.legalBalls).toBe(11);
    expect(state.currentInnings.remainingLegalBalls).toBe(19);

    // Advance to 29 legal balls -> 1 remaining
    ({ state } = applySequence(state, Array.from({ length: 18 }, () => ({ type: 'dot' }))));
    expect(state.currentInnings.legalBalls).toBe(29);
    expect(state.currentInnings.remainingLegalBalls).toBe(1);

    // 30th legal ball completes innings 1 -> completed innings has 0 remaining, fresh innings 2 resets to 30
    ({ state } = applyDelivery(state, { type: 'dot' }));
    expect(state.completedInnings[0].legalBalls).toBe(30);
    expect(state.completedInnings[0].remainingLegalBalls).toBe(0);
    expect(state.currentInningsNumber).toBe(2);
    expect(state.currentInnings.legalBalls).toBe(0);
    expect(state.currentInnings.remainingLegalBalls).toBe(30);

    // All-out innings also sets remainingLegalBalls to 0
    const allOut = applySequence(
      createInitialMatchState(),
      Array.from({ length: 10 }, () => ({ type: 'wicket', dismissalType: 'bowled' }))
    ).state;
    expect(allOut.completedInnings[0].legalBalls).toBe(10);
    expect(allOut.completedInnings[0].remainingLegalBalls).toBe(0);
    expect(allOut.currentInnings.remainingLegalBalls).toBe(30);

    // Early chase reaching target sets remainingLegalBalls to 0 on completed innings 2
    const earlyChase = applyDelivery(allOut, { type: 'runs', runs: 1 }).state;
    expect(earlyChase.status).toBe('completed');
    expect(earlyChase.currentInnings.legalBalls).toBe(1);
    expect(earlyChase.currentInnings.remainingLegalBalls).toBe(0);
  });
});
