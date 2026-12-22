export const TEAMS = Object.freeze({
  MUM: Object.freeze({
    code: 'MUM',
    name: 'Mumbai Mavericks',
    players: Object.freeze([
      Object.freeze({ id: 'mum-01', name: 'Aarav Sharma', role: 'batter' }),
      Object.freeze({ id: 'mum-02', name: 'Rohan Deshmukh', role: 'batter' }),
      Object.freeze({ id: 'mum-03', name: 'Kabir Mehta', role: 'wicketkeeper' }),
      Object.freeze({ id: 'mum-04', name: 'Pranav Kulkarni', role: 'batter' }),
      Object.freeze({ id: 'mum-05', name: 'Siddharth Joshi', role: 'all-rounder' }),
      Object.freeze({ id: 'mum-06', name: 'Aditya Nair', role: 'batter' }),
      Object.freeze({ id: 'mum-07', name: 'Devansh Patel', role: 'all-rounder' }),
      Object.freeze({ id: 'mum-08', name: 'Harshvardhan Rao', role: 'bowler' }),
      Object.freeze({ id: 'mum-09', name: 'Nikhil Sawant', role: 'bowler' }),
      Object.freeze({ id: 'mum-10', name: 'Varun Iyer', role: 'bowler' }),
      Object.freeze({ id: 'mum-11', name: 'Kunal Gawde', role: 'bowler' }),
    ]),
    bowlingOrder: Object.freeze(['mum-08', 'mum-09', 'mum-10', 'mum-11', 'mum-07']),
  }),
  DEL: Object.freeze({
    code: 'DEL',
    name: 'Delhi Strikers',
    players: Object.freeze([
      Object.freeze({ id: 'del-01', name: 'Arjun Malhotra', role: 'batter' }),
      Object.freeze({ id: 'del-02', name: 'Vihaan Kapoor', role: 'batter' }),
      Object.freeze({ id: 'del-03', name: 'Ishaan Verma', role: 'wicketkeeper' }),
      Object.freeze({ id: 'del-04', name: 'Raghav Khanna', role: 'batter' }),
      Object.freeze({ id: 'del-05', name: 'Tanmay Bhatia', role: 'all-rounder' }),
      Object.freeze({ id: 'del-06', name: 'Anirudh Sethi', role: 'batter' }),
      Object.freeze({ id: 'del-07', name: 'Yashwant Gill', role: 'all-rounder' }),
      Object.freeze({ id: 'del-08', name: 'Mayank Chauhan', role: 'bowler' }),
      Object.freeze({ id: 'del-09', name: 'Saurabh Tiwari', role: 'bowler' }),
      Object.freeze({ id: 'del-10', name: 'Deepak Yadav', role: 'bowler' }),
      Object.freeze({ id: 'del-11', name: 'Manish Rawat', role: 'bowler' }),
    ]),
    bowlingOrder: Object.freeze(['del-08', 'del-09', 'del-10', 'del-11', 'del-07']),
  }),
});

export const DEFAULT_MATCH_CONFIG = Object.freeze({
  matchId: 'demo',
  format: 'T5',
  oversPerInnings: 5,
  ballsPerOver: 6,
  totalInnings: 2,
  playersPerTeam: 11,
  maxWickets: 10,
  firstBattingTeamCode: 'MUM',
  firstBowlingTeamCode: 'DEL',
  teams: TEAMS,
});

const validatePositiveInteger = (value, fieldName) => {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${fieldName} must be a positive integer.`);
  }
};

const validateTeam = (team, expectedPlayers) => {
  if (!team || !team.code || !team.name || !Array.isArray(team.players)) {
    throw new Error('Each team must define code, name, and a players array.');
  }

  if (team.players.length !== expectedPlayers) {
    throw new Error(`Team ${team.code} must have exactly ${expectedPlayers} players.`);
  }

  const playerIds = new Set();
  for (const player of team.players) {
    if (!player?.id || !player?.name) {
      throw new Error(`Team ${team.code} contains a player without id or name.`);
    }
    if (playerIds.has(player.id)) {
      throw new Error(`Team ${team.code} contains duplicate player id: ${player.id}.`);
    }
    playerIds.add(player.id);
  }

  if (!Array.isArray(team.bowlingOrder) || team.bowlingOrder.length < 2) {
    throw new Error(`Team ${team.code} must define at least 2 bowlers in bowlingOrder.`);
  }

  for (const bowlerId of team.bowlingOrder) {
    if (!playerIds.has(bowlerId)) {
      throw new Error(`Team ${team.code} bowlingOrder includes unknown player id: ${bowlerId}.`);
    }
  }
};

export const resolveMatchConfig = (overrides = {}) => {
  if (overrides === null || typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw new Error('Match configuration overrides must be an object.');
  }

  const config = {
    ...DEFAULT_MATCH_CONFIG,
    ...overrides,
    teams: overrides.teams || DEFAULT_MATCH_CONFIG.teams,
  };

  if (typeof config.matchId !== 'string' || config.matchId.trim().length === 0) {
    throw new Error('matchId must be a non-empty string.');
  }

  validatePositiveInteger(config.oversPerInnings, 'oversPerInnings');
  validatePositiveInteger(config.ballsPerOver, 'ballsPerOver');
  validatePositiveInteger(config.playersPerTeam, 'playersPerTeam');
  validatePositiveInteger(config.maxWickets, 'maxWickets');

  if (config.totalInnings !== 2) {
    throw new Error('Only 2-innings limited-overs matches are supported.');
  }

  if (config.playersPerTeam < 2) {
    throw new Error('playersPerTeam must be at least 2.');
  }

  if (config.maxWickets !== config.playersPerTeam - 1) {
    throw new Error('maxWickets must equal playersPerTeam - 1.');
  }

  if (config.firstBattingTeamCode === config.firstBowlingTeamCode) {
    throw new Error('Batting and bowling teams must be different.');
  }

  const battingTeam = config.teams[config.firstBattingTeamCode];
  const bowlingTeam = config.teams[config.firstBowlingTeamCode];

  validateTeam(battingTeam, config.playersPerTeam);
  validateTeam(bowlingTeam, config.playersPerTeam);

  return structuredClone({
    matchId: config.matchId.trim(),
    format: config.format,
    oversPerInnings: config.oversPerInnings,
    ballsPerOver: config.ballsPerOver,
    totalInnings: config.totalInnings,
    playersPerTeam: config.playersPerTeam,
    maxWickets: config.maxWickets,
    firstBattingTeamCode: config.firstBattingTeamCode,
    firstBowlingTeamCode: config.firstBowlingTeamCode,
    teams: {
      [config.firstBattingTeamCode]: {
        code: battingTeam.code,
        name: battingTeam.name,
        players: battingTeam.players.map((p) => ({ ...p })),
        bowlingOrder: [...battingTeam.bowlingOrder],
      },
      [config.firstBowlingTeamCode]: {
        code: bowlingTeam.code,
        name: bowlingTeam.name,
        players: bowlingTeam.players.map((p) => ({ ...p })),
        bowlingOrder: [...bowlingTeam.bowlingOrder],
      },
    },
  });
};
