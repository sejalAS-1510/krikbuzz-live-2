import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchMatchLeaderboard } from '../services/api.js';

/**
 * Loads the public match leaderboard and applies version-guarded real-time
 * WebSocket `leaderboard_update` snapshots with reconnect recovery.
 */
export const useLeaderboard = ({
  matchId = 'demo',
  leaderboardUpdate = null,
  connectionStatus = null,
  enabled = true,
}) => {
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState('');

  const versionRef = useRef(0);
  const hasLoadedRef = useRef(false);
  const requestGenRef = useRef(0);
  const abortRef = useRef(null);
  const prevConnectionRef = useRef(connectionStatus);

  const loadLeaderboard = useCallback(async () => {
    if (!enabled || !matchId) {
      return;
    }

    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;
    const gen = requestGenRef.current + 1;
    requestGenRef.current = gen;

    if (!hasLoadedRef.current) {
      setLoading(true);
    }
    setError('');

    try {
      const data = await fetchMatchLeaderboard(matchId, { signal: controller.signal });
      if (gen !== requestGenRef.current) {
        return;
      }

      const incomingVersion = typeof data?.version === 'number' ? data.version : 0;
      if (incomingVersion >= versionRef.current || !hasLoadedRef.current) {
        versionRef.current = Math.max(versionRef.current, incomingVersion);
        hasLoadedRef.current = true;
        setEntries(Array.isArray(data?.leaderboard) ? data.leaderboard : []);
      }
      setError('');
    } catch (err) {
      if (err?.name === 'AbortError' || gen !== requestGenRef.current) {
        return;
      }
      setError(err?.message || 'Unable to load leaderboard right now.');
    } finally {
      if (gen === requestGenRef.current) {
        setLoading(false);
      }
    }
  }, [enabled, matchId]);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      setError('');
      return undefined;
    }

    void loadLeaderboard();
    return () => {
      if (abortRef.current) {
        abortRef.current.abort();
      }
    };
  }, [enabled, loadLeaderboard]);

  // Apply real-time leaderboard updates strictly in monotonic version order
  useEffect(() => {
    if (!enabled || !leaderboardUpdate || !Array.isArray(leaderboardUpdate.leaderboard)) {
      return;
    }
    const incomingVersion =
      typeof leaderboardUpdate.version === 'number' ? leaderboardUpdate.version : 0;
    if (incomingVersion >= versionRef.current) {
      versionRef.current = incomingVersion;
      hasLoadedRef.current = true;
      setEntries(leaderboardUpdate.leaderboard);
      setError('');
      setLoading(false);
    }
  }, [enabled, leaderboardUpdate]);

  // Refresh authoritative standings once when WebSocket recovers
  useEffect(() => {
    const prev = prevConnectionRef.current;
    prevConnectionRef.current = connectionStatus;
    if (
      enabled &&
      connectionStatus === 'live' &&
      (prev === 'offline' || prev === 'reconnecting')
    ) {
      void loadLeaderboard();
    }
  }, [enabled, connectionStatus, loadLeaderboard]);

  return {
    entries,
    loading,
    error,
    refresh: loadLeaderboard,
  };
};
