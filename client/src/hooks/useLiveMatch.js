import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildMatchWebSocketUrl,
  fetchMatchBallsSince,
  fetchMatchSnapshot,
  fetchMatchSummaries,
} from '../services/api.js';
import {
  loadOfflineScorecard,
  saveOfflineScorecard,
} from '../utils/offlineScorecard.js';

const MAX_CLIENT_BALLS = 200;
const BASE_RECONNECT_MS = 500;
const MAX_RECONNECT_MS = 15000;

const computeBackoffDelay = (attempt) => {
  const exponential = Math.min(MAX_RECONNECT_MS, BASE_RECONNECT_MS * 2 ** Math.min(attempt, 6));
  const jitter = 0.7 + Math.random() * 0.6;
  return Math.round(exponential * jitter);
};

const mergeBallBounded = (currentBalls, incomingBall, cycleId) => {
  const base =
    cycleId !== undefined && currentBalls.length > 0 && currentBalls[0].cycleId !== cycleId
      ? []
      : currentBalls;

  if (base.some((b) => b.seq === incomingBall.seq)) {
    return base;
  }

  const next = [...base, incomingBall].sort((a, b) => a.seq - b.seq);
  return next.length > MAX_CLIENT_BALLS ? next.slice(next.length - MAX_CLIENT_BALLS) : next;
};

const upsertCompletedInnings = (existingList, incomingInnings) => {
  const byNumber = new Map();
  for (const inn of Array.isArray(existingList) ? existingList : []) {
    if (inn && Number.isInteger(inn.inningsNumber)) {
      byNumber.set(inn.inningsNumber, inn);
    }
  }
  for (const inn of Array.isArray(incomingInnings) ? incomingInnings : [incomingInnings]) {
    if (inn && Number.isInteger(inn.inningsNumber)) {
      byNumber.set(inn.inningsNumber, inn);
    }
  }
  return [...byNumber.values()].sort((a, b) => a.inningsNumber - b.inningsNumber);
};

const hasAllPriorInnings = (completedList, upToInningsNumber) => {
  if (upToInningsNumber <= 1) return true;
  const present = new Set(
    (Array.isArray(completedList) ? completedList : []).map((inn) => inn?.inningsNumber)
  );
  for (let n = 1; n < upToInningsNumber; n += 1) {
    if (!present.has(n)) return false;
  }
  return true;
};

const resolveIncomingMatchState = (prevMatch, msg) => {
  // Explicit full authoritative snapshot (legacy / fallback)
  if ((msg.stateScope === 'full' || !msg.stateScope) && msg.matchState) {
    return { state: msg.matchState, needsSnapshot: false };
  }

  // Compact innings-break or match-completion transition (reuses static teams/config
  // and previously received completedInnings without duplicating currentInnings)
  if (msg.stateScope === 'transition' && msg.currentInnings) {
    const prevState = prevMatch?.state;
    const sameCycle = prevMatch?.cycleId === msg.cycleId;
    if (!prevState?.teams || !prevState?.config || !sameCycle) {
      return { state: null, needsSnapshot: true };
    }

    const incomingInningsNum =
      msg.currentInningsNumber ?? msg.currentInnings.inningsNumber;
    const isCompleted =
      msg.status === 'completed' || msg.ball?.isMatchComplete === true;

    let nextCompleted = Array.isArray(prevState.completedInnings)
      ? prevState.completedInnings
      : [];

    if (Array.isArray(msg.completedInningsDelta) && msg.completedInningsDelta.length > 0) {
      nextCompleted = upsertCompletedInnings(nextCompleted, msg.completedInningsDelta);
    }

    if (isCompleted) {
      // Match completion carries final innings once in `currentInnings`; ensure
      // earlier innings (e.g. innings 1) are already present before reconstructing.
      if (!hasAllPriorInnings(nextCompleted, incomingInningsNum)) {
        return { state: null, needsSnapshot: true };
      }
      nextCompleted = upsertCompletedInnings(nextCompleted, msg.currentInnings);
    } else if (!hasAllPriorInnings(nextCompleted, incomingInningsNum)) {
      return { state: null, needsSnapshot: true };
    }

    return {
      state: {
        ...prevState,
        status: msg.status || prevState.status,
        currentInningsNumber: incomingInningsNum,
        target: msg.target !== undefined ? msg.target : prevState.target,
        result: msg.result !== undefined ? msg.result : prevState.result,
        completedInnings: nextCompleted,
        currentInnings: msg.currentInnings,
      },
      needsSnapshot: false,
    };
  }

  // Explicit partial live update: merge safely only within the exact same cycle & innings
  if (msg.stateScope === 'partial' && msg.currentInnings) {
    const prevState = prevMatch?.state;
    const sameCycle = prevMatch?.cycleId === msg.cycleId;
    const incomingInningsNum =
      msg.currentInningsNumber ?? msg.currentInnings.inningsNumber;
    const sameInnings =
      prevState?.currentInningsNumber === incomingInningsNum;
    const hasCompletedPrior = hasAllPriorInnings(
      prevState?.completedInnings,
      incomingInningsNum
    );

    if (
      prevState?.teams &&
      prevState?.config &&
      sameCycle &&
      sameInnings &&
      hasCompletedPrior
    ) {
      return {
        state: {
          ...prevState,
          status: msg.status || prevState.status,
          currentInningsNumber: incomingInningsNum,
          target: msg.target !== undefined ? msg.target : prevState.target,
          result: msg.result !== undefined ? msg.result : prevState.result,
          currentInnings: msg.currentInnings,
        },
        needsSnapshot: false,
      };
    }

    // Cannot safely merge across cycle/innings/missing base state -> fetch authoritative snapshot
    return { state: null, needsSnapshot: true };
  }

  return { state: null, needsSnapshot: false };
};

const classifyLiveEvent = (ball, msg, seq, prevMatch, nextMatchState) => {
  const prevInnings = prevMatch?.state?.currentInnings;
  const nextInnings = nextMatchState?.currentInnings;
  const sameInnings =
    prevInnings && nextInnings && prevInnings.inningsNumber === nextInnings.inningsNumber;

  const runsChanged = sameInnings
    ? nextInnings.totalRuns !== prevInnings.totalRuns
    : (ball.totalRuns ?? 0) > 0;
  const wicketsChanged = sameInnings
    ? nextInnings.wickets !== prevInnings.wickets
    : Boolean(ball.isWicket || ball.type === 'wicket');

  let kind = 'dot';
  let label = null;

  if (ball.isWicket || ball.type === 'wicket') {
    kind = 'wicket';
    label = 'WICKET';
  } else if (ball.batRuns === 6) {
    kind = 'six';
    label = 'SIX';
  } else if (ball.batRuns === 4) {
    kind = 'four';
    label = 'FOUR';
  } else if (ball.type === 'no_ball' || Boolean(nextInnings?.freeHit)) {
    kind = 'free_hit';
    label = 'FREE HIT';
  } else if ((ball.totalRuns ?? 0) > 0) {
    kind = 'score';
  }

  return {
    seq,
    cycleId: msg.cycleId,
    overNumber: ball.overNumber ?? msg.overNumber ?? nextInnings?.currentOverNumber ?? 1,
    kind,
    label,
    runsChanged,
    wicketsChanged,
    at: Date.now(),
  };
};

/**
 * Connects to the real backend match snapshot REST endpoint and native /ws stream.
 * Handles StrictMode double-mounts, exponential backoff with jitter, offline/online
 * events, tab visibility recovery, sequence deduplication, gap backfill, and
 * cycle transitions without duplicating the scoring engine in React.
 */
export const useLiveMatch = (matchId = 'demo', { enabled = true } = {}) => {
  const [match, setMatch] = useState(null);
  const [balls, setBalls] = useState([]);
  const [lastSeq, setLastSeq] = useState(0);
  const [connectionStatus, setConnectionStatus] = useState(() =>
    typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'connecting'
  );
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState('');
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [lastScoreChangeAt, setLastScoreChangeAt] = useState(0);
  const [liveEvent, setLiveEvent] = useState(null);
  const [lastSettlementEvent, setLastSettlementEvent] = useState(null);
  const [leaderboardUpdate, setLeaderboardUpdate] = useState(null);
  const [lastChatMessage, setLastChatMessage] = useState(null);
  const [inningsSummaries, setInningsSummaries] = useState({});
  const [previousMatchSummary, setPreviousMatchSummary] = useState(null);
  const [isOfflineSnapshot, setIsOfflineSnapshot] = useState(false);
  const [savedAt, setSavedAt] = useState(null);

  // Refs avoid stale closures inside WS/timer callbacks while keeping StrictMode clean
  const mountedRef = useRef(false);
  const generationRef = useRef(0);
  const wsRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  const attemptRef = useRef(0);
  const lastSeqRef = useRef(0);
  const matchRef = useRef(null);
  const isOfflineSnapshotRef = useRef(false);
  const gapBufferRef = useRef([]);
  const recoveringGapRef = useRef(false);
  const snapshotSyncInFlightRef = useRef(false);
  const fetchControllerRef = useRef(null);
  const connectWsRef = useRef(null);
  const lastLbVersionRef = useRef(0);

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const closeActiveSocket = useCallback(() => {
    const socket = wsRef.current;
    wsRef.current = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close(1000, 'Client cleanup');
      } catch {
        // Ignore close errors on already-closed sockets
      }
    }
  }, []);

  const syncAuthoritativeSnapshot = useCallback(async (gen) => {
    if (snapshotSyncInFlightRef.current || !mountedRef.current || gen !== generationRef.current) {
      return;
    }
    snapshotSyncInFlightRef.current = true;
    try {
      const snap = await fetchMatchSnapshot(matchId);
      if (!mountedRef.current || gen !== generationRef.current) {
        return;
      }
      if (snap?.match && snap.match.lastSeq >= (matchRef.current?.lastSeq ?? 0)) {
        const persistedAt = new Date().toISOString();
        matchRef.current = snap.match;
        isOfflineSnapshotRef.current = false;
        setMatch(snap.match);
        setIsOfflineSnapshot(false);
        setSavedAt(persistedAt);
        void saveOfflineScorecard(snap.match);
      }
    } catch {
      // Snapshot sync is best-effort; next live message or reconnect will refresh
    } finally {
      snapshotSyncInFlightRef.current = false;
    }
  }, [matchId]);

  const applyOrderedBall = useCallback(
    (msg, gen) => {
      if (!mountedRef.current || gen !== generationRef.current) {
        return;
      }

      const ball = msg.ball || msg;
      const seq = msg.seq ?? ball.seq;
      if (!Number.isInteger(seq) || seq <= lastSeqRef.current) {
        return;
      }

      const prevMatch = matchRef.current;
      const prevCycleId = prevMatch?.cycleId;
      const isNewCycle = prevCycleId !== undefined && msg.cycleId > prevCycleId;

      lastSeqRef.current = seq;
      setLastSeq(seq);

      setBalls((prev) => mergeBallBounded(prev, ball, msg.cycleId));

      // Resolve authoritative full or safely-merged partial state only if strictly newer
      if (seq > (prevMatch?.lastSeq ?? 0)) {
        const { state: nextState, needsSnapshot } = resolveIncomingMatchState(prevMatch, msg);
        if (nextState) {
          const updatedMatch = {
            ...(prevMatch || { id: matchId, matchId, configVersion: 1 }),
            cycleId: msg.cycleId,
            lastSeq: seq,
            status: msg.status || nextState.status,
            state: nextState,
            updatedAt: msg.timestamp || new Date().toISOString(),
          };
          matchRef.current = updatedMatch;
          isOfflineSnapshotRef.current = false;
          setMatch(updatedMatch);
          setIsOfflineSnapshot(false);
          setSavedAt(updatedMatch.updatedAt);
          setLastScoreChangeAt(Date.now());
          setLiveEvent(classifyLiveEvent(ball, msg, seq, prevMatch, nextState));
          void saveOfflineScorecard(updatedMatch);
        } else if (isNewCycle || needsSnapshot || (!msg.matchState && !msg.currentInnings)) {
          // Cross-cycle/cross-innings mismatch or replay without state -> sync authoritative snapshot once
          void syncAuthoritativeSnapshot(gen);
        }
      }
    },
    [matchId, syncAuthoritativeSnapshot]
  );

  const recoverSequenceGap = useCallback(
    async (gen) => {
      if (recoveringGapRef.current || !mountedRef.current || gen !== generationRef.current) {
        return;
      }
      recoveringGapRef.current = true;

      try {
        while (mountedRef.current && gen === generationRef.current) {
          const fromSeq = lastSeqRef.current;
          const data = await fetchMatchBallsSince(matchId, fromSeq);
          if (!mountedRef.current || gen !== generationRef.current) {
            return;
          }

          const missed = Array.isArray(data?.balls) ? data.balls : [];
          for (const ball of missed) {
            if (ball.seq === lastSeqRef.current + 1) {
              applyOrderedBall(
                {
                  type: 'ball',
                  seq: ball.seq,
                  matchId: ball.matchId,
                  cycleId: ball.cycleId,
                  inningsNumber: ball.inningsNumber,
                  overNumber: ball.overNumber,
                  timestamp: ball.timestamp,
                  ball,
                },
                gen
              );
            }
          }

          // Drain buffered live messages that are now contiguous
          gapBufferRef.current.sort((a, b) => a.seq - b.seq);
          while (gapBufferRef.current.length > 0) {
            const head = gapBufferRef.current[0];
            if (head.seq <= lastSeqRef.current) {
              gapBufferRef.current.shift();
              continue;
            }
            if (head.seq === lastSeqRef.current + 1) {
              gapBufferRef.current.shift();
              applyOrderedBall(head, gen);
              continue;
            }
            break;
          }

          // Stop once buffer is empty or if DB returned nothing new to avoid tight loop
          if (gapBufferRef.current.length === 0 || missed.length === 0) {
            if (gapBufferRef.current.length > 0) {
              // Keep buffer cleared only on unrecoverable abort; reconnect will catch up cleanly
              gapBufferRef.current.length = 0;
            }
            break;
          }
        }
      } catch {
        // Trigger clean reconnect to re-sync from authoritative lastSeq
        if (mountedRef.current && gen === generationRef.current) {
          closeActiveSocket();
          if (connectWsRef.current) {
            const delay = computeBackoffDelay(attemptRef.current);
            attemptRef.current += 1;
            setReconnectAttempt(attemptRef.current);
            setConnectionStatus(navigator.onLine ? 'reconnecting' : 'offline');
            clearReconnectTimer();
            reconnectTimerRef.current = window.setTimeout(() => {
              connectWsRef.current?.(gen);
            }, delay);
          }
        }
      } finally {
        recoveringGapRef.current = false;
      }
    },
    [applyOrderedBall, clearReconnectTimer, closeActiveSocket, matchId]
  );

  const scheduleReconnect = useCallback(
    (gen) => {
      if (!mountedRef.current || gen !== generationRef.current) {
        return;
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setConnectionStatus('offline');
        return;
      }

      clearReconnectTimer();
      const delay = computeBackoffDelay(attemptRef.current);
      attemptRef.current += 1;
      setReconnectAttempt(attemptRef.current);
      setConnectionStatus('reconnecting');

      reconnectTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current && gen === generationRef.current) {
          connectWsRef.current?.(gen);
        }
      }, delay);
    },
    [clearReconnectTimer]
  );

  const connectWebSocket = useCallback(
    (gen) => {
      if (!mountedRef.current || gen !== generationRef.current) {
        return;
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setConnectionStatus('offline');
        return;
      }

      closeActiveSocket();
      clearReconnectTimer();

      const wsUrl = buildMatchWebSocketUrl(matchId, lastSeqRef.current);
      let socket;
      try {
        socket = new WebSocket(wsUrl);
      } catch {
        scheduleReconnect(gen);
        return;
      }

      wsRef.current = socket;

      socket.onopen = () => {
        if (!mountedRef.current || gen !== generationRef.current || wsRef.current !== socket) {
          socket.close();
          return;
        }
        attemptRef.current = 0;
        setReconnectAttempt(0);
        setConnectionStatus('live');
        setError('');
      };

      socket.onmessage = (event) => {
        if (!mountedRef.current || gen !== generationRef.current || wsRef.current !== socket) {
          return;
        }

        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        if (msg?.type === 'cycle_started') {
          const prevCycleId = matchRef.current?.cycleId ?? 0;
          if (msg.cycleId > prevCycleId) {
            const prevState = matchRef.current?.state;
            const nextState = msg.matchState
              ? msg.matchState
              : prevState?.teams && prevState?.config && msg.currentInnings
                ? {
                    ...prevState,
                    status: msg.status || 'in_progress',
                    currentInningsNumber:
                      msg.currentInningsNumber ?? msg.currentInnings.inningsNumber ?? 1,
                    target: null,
                    result: null,
                    completedInnings: [],
                    currentInnings: msg.currentInnings,
                  }
                : null;

            if (nextState) {
              const nextMatch = {
                ...(matchRef.current || { id: matchId, matchId, configVersion: 1 }),
                cycleId: msg.cycleId,
                lastSeq: msg.lastSeq ?? lastSeqRef.current,
                status: msg.status || nextState.status,
                state: nextState,
                updatedAt: msg.timestamp || new Date().toISOString(),
              };
              // Preserve the previous cycle's 2nd-innings AI summary so users can still read it after auto-looping
              setInningsSummaries((prev) => {
                const prevCycleId = matchRef.current?.cycleId;
                const inn2 = prevCycleId ? prev[`${prevCycleId}:2`] : null;
                if (inn2?.status === 'ready') {
                  setPreviousMatchSummary(inn2);
                }
                const next = {};
                for (const [k, v] of Object.entries(prev)) {
                  if (v?.cycleId >= msg.cycleId) {
                    next[k] = v;
                  }
                }
                return next;
              });
              matchRef.current = nextMatch;
              isOfflineSnapshotRef.current = false;
              setMatch(nextMatch);
              setIsOfflineSnapshot(false);
              setSavedAt(nextMatch.updatedAt);
              setBalls([]);
              setLiveEvent(null);
              void saveOfflineScorecard(nextMatch);
            } else {
              // Base static teams/config missing -> fetch authoritative snapshot once
              setBalls([]);
              setLiveEvent(null);
              void syncAuthoritativeSnapshot(gen);
            }
          }
          return;
        }

        if (msg?.type === 'predictions_settled') {
          setLastSettlementEvent({
            matchId: msg.matchId,
            cycleId: msg.cycleId,
            innings: msg.innings,
            over: msg.over,
            timestamp: msg.timestamp || new Date().toISOString(),
            at: Date.now(),
          });
          return;
        }

        if (msg?.type === 'leaderboard_update' && Array.isArray(msg.leaderboard)) {
          const incomingVersion = typeof msg.version === 'number' ? msg.version : 0;
          if (incomingVersion >= lastLbVersionRef.current) {
            lastLbVersionRef.current = incomingVersion;
            setLeaderboardUpdate({
              version: incomingVersion,
              generatedAt: msg.generatedAt || msg.timestamp || new Date().toISOString(),
              leaderboard: msg.leaderboard,
            });
          }
          return;
        }

        if (msg?.type === 'chat_message' && msg.message && msg.message.id) {
          setLastChatMessage({
            ...msg.message,
            matchId: msg.matchId,
            receivedAt: Date.now(),
          });
          return;
        }

        if (
          msg?.type === 'innings_summary' &&
          msg.matchId === matchId &&
          Number.isInteger(msg.cycleId) &&
          Number.isInteger(msg.inningsNumber)
        ) {
          const entry = {
            matchId: msg.matchId,
            cycleId: msg.cycleId,
            inningsNumber: msg.inningsNumber,
            status: msg.status,
            summary: msg.summary || null,
            highlights: Array.isArray(msg.highlights) ? msg.highlights : [],
            model: msg.model || null,
            generatedAt: msg.generatedAt || null,
          };
          const activeCycleId = matchRef.current?.cycleId;
          // Ignore stale updates from older cycles unless it's a ready inn 2 summary we can keep visible
          if (activeCycleId !== undefined && msg.cycleId < activeCycleId) {
            if (msg.inningsNumber === 2 && msg.status === 'ready') {
              setPreviousMatchSummary((prev) =>
                !prev || msg.cycleId >= prev.cycleId ? entry : prev
              );
            }
            return;
          }
          setInningsSummaries((prev) => {
            const key = `${msg.cycleId}:${msg.inningsNumber}`;
            // Never overwrite a ready summary with a late pending/failed update
            if (prev[key]?.status === 'ready' && entry.status !== 'ready') {
              return prev;
            }
            return { ...prev, [key]: entry };
          });
          return;
        }

        if (
          msg?.type === 'commentary' &&
          msg.matchId === matchId &&
          Number.isInteger(msg.cycleId) &&
          Number.isInteger(msg.seq) &&
          typeof msg.commentary === 'string' &&
          msg.commentary.trim().length > 0
        ) {
          // Ignore stale commentary from previous cycles; never touch lastSeq or liveEvent
          const activeCycleId = matchRef.current?.cycleId;
          if (activeCycleId !== undefined && msg.cycleId !== activeCycleId) {
            return;
          }
          setBalls((prev) => {
            const idx = prev.findIndex(
              (b) => b.cycleId === msg.cycleId && b.seq === msg.seq
            );
            if (idx === -1 || prev[idx].commentary === msg.commentary) {
              return prev;
            }
            const next = prev.slice();
            next[idx] = { ...prev[idx], commentary: msg.commentary };
            return next;
          });
          return;
        }

        if (msg?.type !== 'ball' || !Number.isInteger(msg.seq)) {
          return;
        }

        if (msg.seq <= lastSeqRef.current) {
          return;
        }

        if (recoveringGapRef.current || msg.seq > lastSeqRef.current + 1) {
          if (!gapBufferRef.current.some((entry) => entry.seq === msg.seq)) {
            gapBufferRef.current.push(msg);
          }
          void recoverSequenceGap(gen);
          return;
        }

        applyOrderedBall(msg, gen);
      };

      socket.onerror = () => {
        // Error is followed by onclose, which drives retry
      };

      socket.onclose = () => {
        if (!mountedRef.current || gen !== generationRef.current || wsRef.current !== socket) {
          return;
        }
        wsRef.current = null;
        scheduleReconnect(gen);
      };
    },
    [applyOrderedBall, clearReconnectTimer, closeActiveSocket, matchId, recoverSequenceGap, scheduleReconnect]
  );

  connectWsRef.current = connectWebSocket;

  const initialize = useCallback(async () => {
    const gen = generationRef.current + 1;
    generationRef.current = gen;

    clearReconnectTimer();
    closeActiveSocket();
    gapBufferRef.current.length = 0;
    recoveringGapRef.current = false;

    if (fetchControllerRef.current) {
      fetchControllerRef.current.abort();
    }
    const controller = new AbortController();
    fetchControllerRef.current = controller;

    if (!enabled) {
      setLoading(false);
      return;
    }

    if (!matchRef.current) {
      setLoading(true);
    }
    setError('');
    const browserOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    setConnectionStatus(browserOffline ? 'offline' : 'connecting');

    const restoreOfflineSnapshot = async (fallbackMessage) => {
      if (matchRef.current) {
        setLoading(false);
        setConnectionStatus('offline');
        return true;
      }
      const cached = await loadOfflineScorecard(matchId);
      if (!mountedRef.current || gen !== generationRef.current) {
        return true;
      }
      if (cached) {
        matchRef.current = cached;
        lastSeqRef.current = cached.lastSeq ?? 0;
        isOfflineSnapshotRef.current = true;
        setMatch(cached);
        setLastSeq(lastSeqRef.current);
        setBalls([]);
        setLiveEvent(null);
        setIsOfflineSnapshot(true);
        setSavedAt(cached.savedAt || cached.updatedAt || null);
        setError('');
        setLoading(false);
        setConnectionStatus('offline');
        return true;
      }

      isOfflineSnapshotRef.current = false;
      setIsOfflineSnapshot(false);
      setSavedAt(null);
      setLoading(false);
      setError(fallbackMessage);
      setConnectionStatus(
        typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'reconnecting'
      );
      return false;
    };

    if (browserOffline) {
      await restoreOfflineSnapshot(
        'You are offline and no saved scorecard is available yet. Connect once to save it for offline viewing.'
      );
      return;
    }

    try {
      const snapshot = await fetchMatchSnapshot(matchId, { signal: controller.signal });
      if (!mountedRef.current || gen !== generationRef.current) {
        return;
      }

      const snapMatch = snapshot?.match || null;
      const snapBalls = Array.isArray(snapshot?.recentBalls)
        ? snapshot.recentBalls.slice(-MAX_CLIENT_BALLS)
        : [];
      const persistedAt = new Date().toISOString();

      matchRef.current = snapMatch;
      lastSeqRef.current = snapMatch?.lastSeq ?? 0;
      isOfflineSnapshotRef.current = false;

      setMatch(snapMatch);
      setBalls(snapBalls);
      setLastSeq(lastSeqRef.current);
      setIsOfflineSnapshot(false);
      setSavedAt(snapMatch ? persistedAt : null);
      setLiveEvent(null);
      setLoading(false);
      setError('');

      if (snapMatch) {
        void saveOfflineScorecard(snapMatch);
      }

      // Restore persisted AI innings summaries without blocking live scoring or WS connect
      void fetchMatchSummaries(matchId, { signal: controller.signal })
        .then((res) => {
          if (!mountedRef.current || gen !== generationRef.current || !res) return;
          const map = {};
          for (const item of Array.isArray(res.summaries) ? res.summaries : []) {
            if (Number.isInteger(item?.cycleId) && Number.isInteger(item?.inningsNumber)) {
              map[`${item.cycleId}:${item.inningsNumber}`] = item;
            }
          }
          setInningsSummaries(map);
          if (res.previousMatchSummary?.status === 'ready') {
            setPreviousMatchSummary(res.previousMatchSummary);
          }
        })
        .catch(() => {
          // Summary recovery is progressive enhancement; never block scoreboard/WS
        });

      connectWebSocket(gen);
    } catch (err) {
      if (err?.name === 'AbortError' || !mountedRef.current || gen !== generationRef.current) {
        return;
      }
      await restoreOfflineSnapshot(
        err?.message || 'Unable to connect to the live match service.'
      );
    }
  }, [clearReconnectTimer, closeActiveSocket, connectWebSocket, enabled, matchId]);

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }

    mountedRef.current = true;
    void initialize();

    const handleOnline = () => {
      if (!mountedRef.current) return;
      attemptRef.current = 0;
      setReconnectAttempt(0);
      if (!matchRef.current || isOfflineSnapshotRef.current) {
        void initialize();
      } else {
        connectWsRef.current?.(generationRef.current);
      }
    };

    const handleOffline = () => {
      if (!mountedRef.current) return;
      clearReconnectTimer();
      closeActiveSocket();
      setConnectionStatus('offline');
    };

    const handleVisibilityChange = () => {
      if (!mountedRef.current || document.visibilityState !== 'visible') return;
      const socket = wsRef.current;
      if (
        typeof navigator !== 'undefined' &&
        navigator.onLine &&
        (!socket || socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING)
      ) {
        attemptRef.current = 0;
        if (!matchRef.current || isOfflineSnapshotRef.current) {
          void initialize();
        } else {
          connectWsRef.current?.(generationRef.current);
        }
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
      clearReconnectTimer();
      closeActiveSocket();
      if (fetchControllerRef.current) {
        fetchControllerRef.current.abort();
      }
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [clearReconnectTimer, closeActiveSocket, enabled, initialize]);

  const retry = useCallback(() => {
    attemptRef.current = 0;
    setReconnectAttempt(0);
    if (!matchRef.current || isOfflineSnapshotRef.current) {
      void initialize();
    } else {
      setConnectionStatus(
        typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'connecting'
      );
      connectWebSocket(generationRef.current);
    }
  }, [connectWebSocket, initialize]);

  return {
    match,
    balls,
    lastSeq,
    connectionStatus,
    loading,
    error,
    reconnectAttempt,
    lastScoreChangeAt,
    liveEvent,
    lastSettlementEvent,
    leaderboardUpdate,
    lastChatMessage,
    inningsSummaries,
    previousMatchSummary,
    isOfflineSnapshot,
    savedAt,
    retry,
  };
};
