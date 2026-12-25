import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  Lock,
  Target,
  Trophy,
} from 'lucide-react';
import { useAuth } from '../../hooks/useAuth.js';

const BUCKETS = [
  { id: '0-5', label: '0–5 runs', description: 'Tight over' },
  { id: '6-10', label: '6–10 runs', description: 'Par scoring' },
  { id: '11+', label: '11+ runs', description: 'Big over' },
];

// Display-only helper for guests (authenticated users always use server-returned eligibility)
const getGuestDisplayTarget = (match) => {
  const state = match?.state;
  const innings = state?.currentInnings;
  if (!state || !innings || state.status === 'completed') {
    return { available: false, reason: 'match_completed', innings: null, over: null };
  }
  const oversPerInnings = state.config?.oversPerInnings || 5;
  const totalInnings = state.config?.totalInnings || 2;
  const started = (innings.currentOverDeliveries?.length ?? 0) > 0;

  if (!started) {
    return { available: true, reason: null, innings: innings.inningsNumber, over: innings.currentOverNumber };
  }
  if (innings.currentOverNumber < oversPerInnings) {
    return { available: true, reason: null, innings: innings.inningsNumber, over: innings.currentOverNumber + 1 };
  }
  if (innings.inningsNumber < totalInnings) {
    return { available: true, reason: null, innings: innings.inningsNumber + 1, over: 1 };
  }
  return { available: false, reason: 'final_over_in_progress', innings: null, over: null };
};

const getResultBadge = (prediction) => {
  if (prediction.status === 'void') {
    return {
      text: 'VOID',
      className: 'border-white/[0.12] bg-white/[0.06] text-[#A8B5C7]',
      containerClass: 'border-white/[0.08] bg-[#0D1523]',
    };
  }
  if (prediction.points === 10) {
    return {
      text: '+10 pts',
      className: 'border-[#10B981]/50 bg-[#10B981]/15 text-[#6EE7B7]',
      containerClass: 'border-[#10B981]/35 bg-[#10B981]/[0.08]',
    };
  }
  if (prediction.points === 3) {
    return {
      text: '+3 pts',
      className: 'border-[#FBBF24]/50 bg-[#FBBF24]/15 text-[#FDE68A]',
      containerClass: 'border-[#FBBF24]/30 bg-[#FBBF24]/[0.07]',
    };
  }
  return {
    text: '0 pts',
    className: 'border-white/[0.14] bg-white/[0.06] text-[#CBD5E1]',
    containerClass: 'border-white/[0.08] bg-[#0D1523]',
  };
};

export default function PredictionCard({
  match,
  previewMode = false,
  predictionState = null,
  offline = false,
  onOpenLeaderboard = null,
  prominentLeaderboard = false,
  headingTag = 'h2',
}) {
  const Heading = headingTag;
  const { isAuthenticated } = useAuth();
  const isCompleted = match?.status === 'completed' || match?.state?.status === 'completed';

  // Dev-only local preview state (used strictly when ?preview=mock in dev)
  const [selectedBucket, setSelectedBucket] = useState(null);
  const [previewLockedBucket, setPreviewLockedBucket] = useState(null);
  const [previewResult, setPreviewResult] = useState(null);

  const serverEligibility = predictionState?.eligibility || null;
  const target = !previewMode && isAuthenticated && serverEligibility
    ? serverEligibility
    : getGuestDisplayTarget(match);

  const livePredictions = predictionState?.predictions || [];
  const currentPrediction =
    !previewMode && target.available
      ? livePredictions.find(
          (p) => p.innings === target.innings && p.over === target.over
        ) || null
      : null;

  // Most recent settled/void result (never computed on the client)
  const resolvedPredictions = livePredictions.filter(
    (p) => p.status === 'settled' || p.status === 'void'
  );
  const latestResolved = resolvedPredictions.length > 0
    ? resolvedPredictions[resolvedPredictions.length - 1]
    : null;

  // Overdue pending prediction from a previous over awaiting async settlement
  const pendingPrevious = !previewMode
    ? livePredictions.find(
        (p) =>
          p.status === 'pending' &&
          (!target.available || p.innings !== target.innings || p.over !== target.over)
      ) || null
    : null;

  const targetKey = `${match?.cycleId ?? 0}:${target.innings ?? 'x'}:${target.over ?? 'x'}:${isCompleted ? 'done' : 'open'}`;

  useEffect(() => {
    setSelectedBucket(null);
    setPreviewLockedBucket(null);
    setPreviewResult(null);
    if (!previewMode) {
      predictionState?.clearError?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, previewMode]);

  const handlePreviewLock = () => {
    if (!selectedBucket) return;
    setPreviewLockedBucket(selectedBucket);
    setPreviewResult(null);
  };

  const handleLiveSubmit = async () => {
    if (offline || !selectedBucket || !target.available || !predictionState?.submit) return;
    const res = await predictionState.submit({
      innings: target.innings,
      over: target.over,
      bucket: selectedBucket,
    });
    if (res?.ok) {
      setSelectedBucket(null);
    }
  };

  const activeLockedBucket = previewMode
    ? previewLockedBucket
    : currentPrediction?.bucket || null;
  const isSubmitting = Boolean(!previewMode && predictionState?.submitting);
  const controlsDisabled =
    offline ||
    isCompleted ||
    !target.available ||
    !isAuthenticated ||
    Boolean(activeLockedBucket) ||
    isSubmitting;

  const subtitle = (() => {
    if (isCompleted || target.reason === 'match_completed') return 'Match completed';
    if (!target.available) return 'Final over in progress';
    return `Innings ${target.innings} · Over ${target.over}`;
  })();

  const resultBadge = latestResolved ? getResultBadge(latestResolved) : null;

  return (
    <section
      aria-label="Predict next over"
      className="rounded-2xl border border-white/[0.08] bg-[#111827] p-4 sm:p-5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#10B981]/15 text-[#10B981]">
            <Target className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <Heading className="text-[15px] font-bold text-[#F8FAFC]">Predict Next Over</Heading>
            <p className="text-xs text-[#B8C4D4] lg:text-[13px]" data-testid="prediction-target-label">
              {subtitle}
            </p>
          </div>
        </div>

        {onOpenLeaderboard && !prominentLeaderboard && (
          <button
            type="button"
            onClick={onOpenLeaderboard}
            aria-label="Open leaderboard"
            className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#0D1523] px-2.5 text-xs font-semibold text-[#F8FAFC] transition-colors hover:border-[#FBBF24]/40 hover:bg-[#172235]"
          >
            <Trophy className="h-3.5 w-3.5 text-[#FBBF24]" aria-hidden="true" />
            <span className="hidden sm:inline">Ranks</span>
          </button>
        )}
      </div>

      {offline && (
        <p
          role="status"
          className="mt-3 rounded-xl border border-[#FBBF24]/30 bg-[#FBBF24]/10 px-3 py-2 text-xs text-[#FDE68A]"
        >
          Predictions are paused while offline.
        </p>
      )}

      {isCompleted ? (
        <p className="mt-4 rounded-xl border border-white/[0.08] bg-[#0D1523] px-3.5 py-3 text-xs text-[#A8B5C7]">
          Over predictions are closed because this match has finished.
        </p>
      ) : !target.available ? (
        <p className="mt-4 rounded-xl border border-white/[0.08] bg-[#0D1523] px-3.5 py-3 text-xs text-[#A8B5C7]">
          The final over is in progress. Predictions reopen automatically for the next match.
        </p>
      ) : (
        <>
          <div
            className="mt-4 grid grid-cols-3 gap-2"
            role="radiogroup"
            aria-label={`Runs scored in Innings ${target.innings} Over ${target.over}`}
          >
            {BUCKETS.map((bucket, idx) => {
              const currentSelection = activeLockedBucket || selectedBucket;
              const isSelected = currentSelection === bucket.id;
              const isTabStop = controlsDisabled
                ? false
                : currentSelection
                  ? isSelected
                  : idx === 0;

              return (
                <button
                  key={bucket.id}
                  id={`pred-radio-${bucket.id}`}
                  type="button"
                  role="radio"
                  tabIndex={isTabStop ? 0 : -1}
                  aria-checked={isSelected}
                  disabled={controlsDisabled}
                  onClick={() => setSelectedBucket(bucket.id)}
                  onKeyDown={(e) => {
                    if (controlsDisabled) return;
                    let nextIdx = null;
                    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                      nextIdx = (idx + 1) % BUCKETS.length;
                    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                      nextIdx = (idx - 1 + BUCKETS.length) % BUCKETS.length;
                    } else if (e.key === ' ' || e.key === 'Spacebar') {
                      e.preventDefault();
                      setSelectedBucket(bucket.id);
                      return;
                    }
                    if (nextIdx === null) return;
                    e.preventDefault();
                    const container = e.currentTarget.parentElement;
                    const nextBucket = BUCKETS[nextIdx].id;
                    setSelectedBucket(nextBucket);
                    window.setTimeout(() => {
                      container?.querySelectorAll('[role="radio"]')?.[nextIdx]?.focus();
                    }, 0);
                  }}
                  className={`flex min-h-[60px] flex-col items-center justify-center rounded-xl border px-2 py-2 text-center transition-colors ${
                    isSelected
                      ? 'border-[#10B981] bg-[#10B981]/15 text-[#F8FAFC]'
                      : 'border-white/[0.08] bg-[#0D1523] text-[#F8FAFC] hover:border-white/[0.18]'
                  } ${controlsDisabled ? 'cursor-not-allowed opacity-65' : ''}`}
                >
                  <span className="tabular-nums text-[13px] font-bold">{bucket.label}</span>
                  <span className="mt-0.5 text-[11px] text-[#B8C4D4] lg:text-xs">{bucket.description}</span>
                </button>
              );
            })}
          </div>

          {!isAuthenticated ? (
            <div className="mt-3.5 flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0D1523] px-3 py-2.5">
              <p className="text-xs text-[#B8C4D4]">Sign in to predict upcoming overs.</p>
              <Link
                to="/login"
                className="inline-flex min-h-[44px] shrink-0 items-center rounded-lg bg-[#10B981] px-3.5 text-xs font-semibold text-[#080D17] transition-colors hover:bg-[#059669] hover:text-[#F8FAFC] sm:min-h-[36px] sm:px-3"
              >
                Log in
              </Link>
            </div>
          ) : !activeLockedBucket ? (
            <button
              type="button"
              onClick={previewMode ? handlePreviewLock : handleLiveSubmit}
              disabled={!selectedBucket || isSubmitting}
              className="mt-3.5 flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-[#10B981] px-4 text-sm font-semibold text-[#080D17] transition-colors hover:bg-[#059669] hover:text-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Locking...
                </>
              ) : (
                <>
                  <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                  Lock Prediction
                </>
              )}
            </button>
          ) : (
            <div className="mt-3.5 space-y-2.5">
              <div
                role="status"
                data-testid="prediction-locked-status"
                className="flex items-center justify-between gap-2 rounded-xl border border-[#10B981]/35 bg-[#10B981]/10 px-3 py-2.5 text-xs"
              >
                <span className="flex items-center gap-1.5 font-semibold text-[#6EE7B7]">
                  <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  Locked · {activeLockedBucket} runs
                  {previewMode ? ' (local preview)' : ''}
                </span>
                {previewMode ? (
                  <button
                    type="button"
                    onClick={() => {
                      setPreviewLockedBucket(null);
                      setSelectedBucket(null);
                      setPreviewResult(null);
                    }}
                    className="text-xs font-medium text-[#A8B5C7] underline hover:text-[#F8FAFC]"
                  >
                    Change
                  </button>
                ) : (
                  <span className="text-[11px] font-medium text-[#A8B5C7]">
                    Inn {target.innings} · Ov {target.over}
                  </span>
                )}
              </div>

              {previewMode && previewResult === 'exact' && (
                <div
                  role="status"
                  className="flex items-center gap-2 rounded-xl border border-[#10B981]/50 bg-[#10B981]/15 px-3 py-2 text-xs text-[#6EE7B7]"
                >
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    Exact match preview: <strong>+10 points</strong>
                  </span>
                </div>
              )}

              {previewMode && previewResult === 'near' && (
                <div
                  role="status"
                  className="flex items-center gap-2 rounded-xl border border-[#FBBF24]/45 bg-[#FBBF24]/10 px-3 py-2 text-xs text-[#FDE68A]"
                >
                  <Target className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    Adjacent bucket preview: <strong>+3 points</strong>
                  </span>
                </div>
              )}

              {previewMode && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px] text-[#A8B5C7]">
                  <span>Preview state:</span>
                  <button
                    type="button"
                    onClick={() => setPreviewResult('exact')}
                    className="rounded-md border border-white/[0.1] bg-[#0D1523] px-2 py-0.5 hover:border-[#10B981] hover:text-[#6EE7B7]"
                  >
                    Correct (+10)
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewResult('near')}
                    className="rounded-md border border-white/[0.1] bg-[#0D1523] px-2 py-0.5 hover:border-[#FBBF24] hover:text-[#FDE68A]"
                  >
                    Adjacent (+3)
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Inline API/conflict error */}
      {!previewMode && isAuthenticated && predictionState?.error && (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-xl border border-[#F43F5E]/35 bg-[#F43F5E]/10 px-3 py-2 text-xs text-[#FDA4AF]"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{predictionState.error}</span>
        </div>
      )}

      {/* Previous over awaiting async settlement */}
      {!previewMode && isAuthenticated && pendingPrevious && (
        <div
          role="status"
          className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#0D1523] px-3 py-2 text-xs text-[#A8B5C7]"
        >
          <span className="flex items-center gap-1.5">
            <Clock className="h-3.5 w-3.5 shrink-0 text-[#FBBF24]" aria-hidden="true" />
            Inn {pendingPrevious.innings} · Ov {pendingPrevious.over} ({pendingPrevious.bucket})
          </span>
          <span className="text-[11px] font-medium text-[#FDE68A]">Awaiting result…</span>
        </div>
      )}

      {/* Most recent real server-settled result */}
      {!previewMode && isAuthenticated && latestResolved && resultBadge && (
        <div
          role="status"
          data-testid="prediction-latest-result"
          className={`mt-3 rounded-xl border px-3 py-2.5 text-xs ${resultBadge.containerClass}`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[#F8FAFC]">
              Last result · Inn {latestResolved.innings} Ov {latestResolved.over}
            </span>
            <span
              className={`tabular-nums rounded-md border px-1.5 py-0.5 text-[11px] font-bold ${resultBadge.className}`}
            >
              {resultBadge.text}
            </span>
          </div>
          <p className="mt-1 tabular-nums text-[#A8B5C7]">
            Picked <strong className="text-[#F8FAFC]">{latestResolved.bucket}</strong>
            {latestResolved.status === 'void'
              ? ' · Over not played'
              : ` · Actual: ${latestResolved.actualRuns} ${
                  latestResolved.actualRuns === 1 ? 'run' : 'runs'
                } (${latestResolved.actualBucket})`}
          </p>
        </div>
      )}

      <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-xs text-[#B8C4D4] lg:text-[13px]">
        <span>
          <strong className="text-[#F8FAFC]">+10</strong> exact,{' '}
          <strong className="text-[#F8FAFC]">+3</strong> adjacent
        </span>
        {previewMode && !isCompleted && (
          <span className="text-[11px] text-[#B8C4D4] lg:text-xs">Local preview</span>
        )}
      </div>

      {onOpenLeaderboard && prominentLeaderboard && (
        <button
          type="button"
          onClick={onOpenLeaderboard}
          aria-label="Open leaderboard"
          className="mt-3.5 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[#FBBF24]/30 bg-[#0D1523] px-4 text-sm font-semibold text-[#F8FAFC] transition-colors hover:border-[#FBBF24]/55 hover:bg-[#172235]"
        >
          <Trophy className="h-4 w-4 text-[#FBBF24]" aria-hidden="true" />
          View Leaderboard
        </button>
      )}
    </section>
  );
}
