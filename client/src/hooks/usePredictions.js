import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchMyPredictions, submitMatchPrediction } from '../services/api.js';

const SETTLEMENT_RETRY_DELAYS_MS = [600, 1500, 3000];

const hasOverduePendingPrediction = (predictions, match) => {
  if (!Array.isArray(predictions) || predictions.length === 0 || !match?.state) {
    return false;
  }
  const innings = match.state.currentInnings;
  const isMatchCompleted =
    match.status === 'completed' || match.state.status === 'completed';

  return predictions.some((pred) => {
    if (pred.status !== 'pending') return false;
    if (isMatchCompleted) return true;
    if (!innings) return false;
    if (pred.innings < innings.inningsNumber) return true;
    if (pred.innings === innings.inningsNumber && pred.over < innings.currentOverNumber) {
      return true;
    }
    return false;
  });
};

const upsertPrediction = (list, next) => {
  const idx = list.findIndex(
    (p) =>
      p.id === next.id ||
      (p.cycleId === next.cycleId && p.innings === next.innings && p.over === next.over)
  );
  if (idx === -1) {
    return [...list, next].sort((a, b) => a.innings - b.innings || a.over - b.over);
  }
  const copy = [...list];
  copy[idx] = next;
  return copy;
};

/**
 * Manages authenticated prediction fetching, submission, locking, and bounded
 * settlement-result retries without polling on every delivery.
 */
export const usePredictions = ({
  matchId = 'demo',
  match,
  token,
  isAuthenticated,
  connectionStatus,
  lastSettlementEvent = null,
  enabled = true,
}) => {
  const [predictions, setPredictions] = useState([]);
  const [eligibility, setEligibility] = useState(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const requestGenRef = useRef(0);
  const abortRef = useRef(null);
  const retryTimerRef = useRef(null);
  const retryAttemptRef = useRef(0);
  const submittingRef = useRef(false);
  const matchRef = useRef(match);
  const prevCycleRef = useRef(match?.cycleId ?? null);
  const prevConnectionRef = useRef(connectionStatus);
  const lastHandledSettlementAtRef = useRef(0);

  matchRef.current = match;

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const resetState = useCallback(() => {
    requestGenRef.current += 1;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    clearRetryTimer();
    retryAttemptRef.current = 0;
    submittingRef.current = false;
    setPredictions([]);
    setEligibility(null);
    setLoading(false);
    setSubmitting(false);
    setError('');
  }, [clearRetryTimer]);

  const loadPredictions = useCallback(
    async ({ isRetry = false } = {}) => {
      if (!enabled || !isAuthenticated || !token || !matchId) {
        return;
      }

      if (!isRetry) {
        clearRetryTimer();
        retryAttemptRef.current = 0;
      }

      if (abortRef.current) {
        abortRef.current.abort();
      }
      const controller = new AbortController();
      abortRef.current = controller;
      const gen = requestGenRef.current + 1;
      requestGenRef.current = gen;

      if (!isRetry) {
        setLoading(true);
      }

      try {
        const data = await fetchMyPredictions(matchId, token, { signal: controller.signal });
        if (gen !== requestGenRef.current) {
          return;
        }

        const nextPredictions = Array.isArray(data?.predictions) ? data.predictions : [];
        setPredictions(nextPredictions);
        setEligibility(data?.eligibility || null);
        setError('');

        // Bounded delayed retry ONLY when an already-ended over is still awaiting async settlement
        if (
          hasOverduePendingPrediction(nextPredictions, matchRef.current) &&
          retryAttemptRef.current < SETTLEMENT_RETRY_DELAYS_MS.length
        ) {
          const delay = SETTLEMENT_RETRY_DELAYS_MS[retryAttemptRef.current];
          retryAttemptRef.current += 1;
          clearRetryTimer();
          retryTimerRef.current = window.setTimeout(() => {
            void loadPredictions({ isRetry: true });
          }, delay);
        } else if (!hasOverduePendingPrediction(nextPredictions, matchRef.current)) {
          retryAttemptRef.current = 0;
        }
      } catch (err) {
        if (err?.name === 'AbortError' || gen !== requestGenRef.current) {
          return;
        }
        setError(err?.message || 'Unable to load your predictions right now.');
      } finally {
        if (gen === requestGenRef.current) {
          setLoading(false);
        }
      }
    },
    [clearRetryTimer, enabled, isAuthenticated, matchId, token]
  );

  // Reset immediately on logout or when disabled (e.g., dev preview mode)
  useEffect(() => {
    if (!enabled || !isAuthenticated || !token) {
      resetState();
    }
  }, [enabled, isAuthenticated, token, resetState]);

  // Clear previous-cycle predictions immediately when a new cycle starts
  const currentCycleId = match?.cycleId ?? null;
  useEffect(() => {
    if (
      prevCycleRef.current !== null &&
      currentCycleId !== null &&
      currentCycleId !== prevCycleRef.current
    ) {
      clearRetryTimer();
      retryAttemptRef.current = 0;
      setPredictions([]);
      setEligibility(null);
      setError('');
    }
    prevCycleRef.current = currentCycleId;
  }, [currentCycleId, clearRetryTimer]);

  // Trigger refresh ONLY on meaningful transitions (never on every ball)
  const innings = match?.state?.currentInnings;
  const currentOverStarted = (innings?.currentOverDeliveries?.length ?? 0) > 0;
  const triggerKey =
    enabled && isAuthenticated && token && match
      ? `${match.matchId}:${match.cycleId}:${match.status}:${innings?.inningsNumber ?? 0}:${innings?.currentOverNumber ?? 0}:${currentOverStarted ? 1 : 0}`
      : null;

  useEffect(() => {
    if (!triggerKey) {
      return undefined;
    }
    void loadPredictions();
    return undefined;
  }, [triggerKey, loadPredictions]);

  // Refresh immediately on live predictions_settled WebSocket notifications
  useEffect(() => {
    if (
      !enabled ||
      !isAuthenticated ||
      !token ||
      !lastSettlementEvent ||
      lastSettlementEvent.at <= lastHandledSettlementAtRef.current
    ) {
      return;
    }
    if (lastSettlementEvent.matchId && lastSettlementEvent.matchId !== matchId) {
      return;
    }
    lastHandledSettlementAtRef.current = lastSettlementEvent.at;
    void loadPredictions();
  }, [enabled, isAuthenticated, token, lastSettlementEvent, matchId, loadPredictions]);

  // Refresh once when WebSocket recovers from offline/reconnecting
  useEffect(() => {
    const prev = prevConnectionRef.current;
    prevConnectionRef.current = connectionStatus;
    if (
      enabled &&
      isAuthenticated &&
      token &&
      connectionStatus === 'live' &&
      (prev === 'offline' || prev === 'reconnecting')
    ) {
      void loadPredictions();
    }
  }, [connectionStatus, enabled, isAuthenticated, token, loadPredictions]);

  useEffect(
    () => () => {
      clearRetryTimer();
      if (abortRef.current) {
        abortRef.current.abort();
      }
    },
    [clearRetryTimer]
  );

  const submit = useCallback(
    async ({ innings: targetInnings, over: targetOver, bucket }) => {
      if (!enabled || !isAuthenticated || !token || submittingRef.current) {
        return { ok: false };
      }

      submittingRef.current = true;
      setSubmitting(true);
      setError('');

      try {
        const data = await submitMatchPrediction(
          matchId,
          { innings: targetInnings, over: targetOver, bucket },
          token
        );

        if (data?.prediction) {
          setPredictions((prev) => upsertPrediction(prev, data.prediction));
        }
        if (data?.eligibility) {
          setEligibility(data.eligibility);
        }
        return { ok: true, prediction: data?.prediction };
      } catch (err) {
        const message = err?.message || 'Unable to lock your prediction right now.';
        setError(message);

        // On 409 conflict (duplicate, locked, or state changed), re-sync authoritative state
        if (err?.status === 409) {
          void loadPredictions();
        }
        return { ok: false, error: message, status: err?.status };
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
    },
    [enabled, isAuthenticated, loadPredictions, matchId, token]
  );

  const clearError = useCallback(() => setError(''), []);

  return {
    predictions,
    eligibility,
    loading,
    submitting,
    error,
    submit,
    refresh: loadPredictions,
    clearError,
  };
};
