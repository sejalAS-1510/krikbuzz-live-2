const DB_NAME = 'krikbuzz-offline';
const DB_VERSION = 1;
const STORE_NAME = 'scorecards';

const storageKey = (matchId) => `latest:${matchId}`;

const isPlainObject = (value) =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value));

const isNewerOrEqualSnapshot = (incoming, existing) => {
  if (!existing) return true;
  if (incoming.cycleId > existing.cycleId) return true;
  if (incoming.cycleId < existing.cycleId) return false;
  return incoming.lastSeq >= existing.lastSeq;
};

/**
 * Validates that a match object contains a fully reconstructed authoritative
 * scorecard (never an incomplete raw WebSocket partial/transition frame) and
 * copies ONLY strictly allowlisted public scorecard fields.
 *
 * Returns null if incomplete or invalid. Never includes tokens, users, emails,
 * chat history, predictions, or AI questions.
 */
export const sanitizePublicScorecard = (match, savedAt = new Date().toISOString()) => {
  if (!isPlainObject(match) || !isPlainObject(match.state)) {
    return null;
  }

  const { matchId, cycleId, lastSeq, status, state } = match;
  if (typeof matchId !== 'string' || !matchId.trim()) return null;
  if (!Number.isInteger(cycleId) || cycleId < 1) return null;
  if (!Number.isInteger(lastSeq) || lastSeq < 0) return null;

  if (!isPlainObject(state.teams) || Object.keys(state.teams).length === 0) return null;
  if (!isPlainObject(state.config)) return null;
  if (!isPlainObject(state.currentInnings)) return null;

  const inningsNum = state.currentInningsNumber ?? state.currentInnings.inningsNumber;
  if (!Number.isInteger(inningsNum) || inningsNum < 1) return null;

  const completedInnings = Array.isArray(state.completedInnings)
    ? state.completedInnings
    : [];

  // Require all prior innings before caching innings 2+ or completed matches
  const completedNumbers = new Set(completedInnings.map((i) => i?.inningsNumber));
  for (let n = 1; n < inningsNum; n += 1) {
    if (!completedNumbers.has(n)) return null;
  }
  if ((status === 'completed' || state.status === 'completed') && !completedNumbers.has(inningsNum)) {
    return null;
  }

  // Strictly allowlist public team metadata (id, name, code, players id/name only)
  const safeTeams = {};
  for (const [code, team] of Object.entries(state.teams)) {
    if (!isPlainObject(team)) continue;
    safeTeams[code] = {
      code: team.code,
      name: team.name,
      players: Array.isArray(team.players)
        ? team.players.map((p) => ({ id: p.id, name: p.name }))
        : [],
    };
  }

  const safeConfig = {
    matchId: state.config.matchId ?? matchId,
    format: state.config.format ?? state.format ?? 'T5',
    oversPerInnings: state.config.oversPerInnings,
    ballsPerOver: state.config.ballsPerOver,
    totalInnings: state.config.totalInnings,
    playersPerTeam: state.config.playersPerTeam,
    maxWickets: state.config.maxWickets,
  };

  return {
    id: matchId,
    matchId,
    cycleId,
    lastSeq,
    configVersion: Number.isInteger(match.configVersion) ? match.configVersion : 1,
    status: status || state.status || 'in_progress',
    updatedAt: match.updatedAt || savedAt,
    savedAt,
    state: {
      matchId: state.matchId ?? matchId,
      format: state.format ?? safeConfig.format,
      status: state.status || status || 'in_progress',
      config: safeConfig,
      teams: safeTeams,
      currentInningsNumber: inningsNum,
      target: state.target ?? null,
      result: state.result ?? null,
      completedInnings: completedInnings.map((inn) => ({
        inningsNumber: inn.inningsNumber,
        battingTeamCode: inn.battingTeamCode,
        battingTeamName: inn.battingTeamName,
        bowlingTeamCode: inn.bowlingTeamCode,
        bowlingTeamName: inn.bowlingTeamName,
        status: inn.status,
        totalRuns: inn.totalRuns,
        wickets: inn.wickets,
        legalBalls: inn.legalBalls,
        totalDeliveries: inn.totalDeliveries,
        oversDisplay: inn.oversDisplay,
        runRate: inn.runRate,
        requiredRunRate: inn.requiredRunRate,
        remainingRuns: inn.remainingRuns ?? null,
        remainingLegalBalls: inn.remainingLegalBalls ?? null,
        extras: inn.extras,
        fallOfWickets: inn.fallOfWickets ?? [],
        battingStats: inn.battingStats ?? {},
        bowlingStats: inn.bowlingStats ?? {},
        lastCompletedOver: inn.lastCompletedOver ?? null,
        currentOverDeliveries: [],
      })),
      currentInnings: state.currentInnings,
    },
  };
};

const openScorecardDb = () =>
  new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB open failed'));
  });

/**
 * Persists the latest valid public scorecard in IndexedDB (bounded to 1 record
 * per matchId). Strictly rejects incomplete payloads and refuses to overwrite a
 * newer `(cycleId, lastSeq)` record.
 */
export const saveOfflineScorecard = async (match) => {
  const sanitized = sanitizePublicScorecard(match);
  if (!sanitized) {
    return false;
  }

  let db;
  try {
    db = await openScorecardDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const key = storageKey(sanitized.matchId);
      let written = false;

      const getReq = store.get(key);
      getReq.onsuccess = () => {
        const existing = getReq.result || null;
        if (!isNewerOrEqualSnapshot(sanitized, existing)) {
          written = false;
          return;
        }
        store.put(sanitized, key);
        written = true;
      };

      tx.oncomplete = () => resolve(written);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    });
  } catch {
    return false;
  } finally {
    if (db) {
      db.close();
    }
  }
};

/**
 * Loads the latest valid public scorecard for `matchId` from IndexedDB.
 * Returns null if missing, corrupt, incomplete, or IndexedDB is unavailable.
 */
export const loadOfflineScorecard = async (matchId = 'demo') => {
  let db;
  try {
    db = await openScorecardDb();
    const record = await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(storageKey(matchId));
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });

    if (!record) return null;
    // Re-validate integrity on read
    return sanitizePublicScorecard(record, record.savedAt || record.updatedAt);
  } catch {
    return null;
  } finally {
    if (db) {
      db.close();
    }
  }
};

export const formatOfflineTimestamp = (isoString) => {
  if (!isoString) return '';
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return '';
  try {
    return parsed.toLocaleString(undefined, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return parsed.toISOString();
  }
};
