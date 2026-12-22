import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Lock, Target, Trophy } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth.js';

const BUCKETS = [
  { id: '0-5', label: '0–5 runs', description: 'Tight over' },
  { id: '6-10', label: '6–10 runs', description: 'Par scoring' },
  { id: '11+', label: '11+ runs', description: 'Big over' },
];

export default function PredictionCard({
  match,
  available = true,
  onOpenLeaderboard = null,
  prominentLeaderboard = false,
}) {
  const { isAuthenticated } = useAuth();
  const innings = match?.state?.currentInnings;
  const isCompleted = match?.state?.status === 'completed';
  const maxOvers = match?.state?.config?.oversPerInnings || 5;

  const upcomingOver = innings
    ? Math.min(
        maxOvers,
        innings.currentOverDeliveries?.length > 0
          ? innings.currentOverNumber + 1
          : innings.currentOverNumber
      )
    : 1;

  const [selectedBucket, setSelectedBucket] = useState(null);
  const [lockedBucket, setLockedBucket] = useState(null);
  const [previewResult, setPreviewResult] = useState(null); // null | 'exact' | 'near'

  useEffect(() => {
    setSelectedBucket(null);
    setLockedBucket(null);
    setPreviewResult(null);
  }, [upcomingOver, match?.state?.status]);

  const handleLock = () => {
    if (!selectedBucket) return;
    setLockedBucket(selectedBucket);
    setPreviewResult(null);
  };

  const handleReset = () => {
    setLockedBucket(null);
    setSelectedBucket(null);
    setPreviewResult(null);
  };

  const controlsDisabled = !available || isCompleted || !isAuthenticated || Boolean(lockedBucket);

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
            <h2 className="text-[15px] font-bold text-[#F8FAFC]">Predict Next Over</h2>
            <p className="text-xs text-[#A8B5C7]">
              {isCompleted
                ? 'Match completed'
                : available
                  ? `Upcoming: Over ${upcomingOver}`
                  : `Upcoming: Over ${upcomingOver}`}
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

      {isCompleted ? (
        <p className="mt-4 rounded-xl border border-white/[0.08] bg-[#0D1523] px-3.5 py-3 text-xs text-[#A8B5C7]">
          Over predictions are closed because this match has finished.
        </p>
      ) : (
        <>
          <div
            className="mt-4 grid grid-cols-3 gap-2"
            role="radiogroup"
            aria-label={`Runs scored in Over ${upcomingOver}`}
          >
            {BUCKETS.map((bucket) => {
              const isSelected = available && (lockedBucket || selectedBucket) === bucket.id;

              return (
                <button
                  key={bucket.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  disabled={controlsDisabled}
                  onClick={() => setSelectedBucket(bucket.id)}
                  className={`flex min-h-[60px] flex-col items-center justify-center rounded-xl border px-2 py-2 text-center transition-colors ${
                    isSelected
                      ? 'border-[#10B981] bg-[#10B981]/15 text-[#F8FAFC]'
                      : 'border-white/[0.08] bg-[#0D1523] text-[#F8FAFC] hover:border-white/[0.18]'
                  } ${controlsDisabled ? 'cursor-not-allowed opacity-60' : ''}`}
                >
                  <span className="tabular-nums text-[13px] font-bold">{bucket.label}</span>
                  <span className="mt-0.5 text-[11px] text-[#A8B5C7]">{bucket.description}</span>
                </button>
              );
            })}
          </div>

          {!available ? (
            <button
              type="button"
              disabled
              className="mt-3.5 flex min-h-[42px] w-full cursor-not-allowed items-center justify-center gap-2 rounded-xl bg-[#10B981]/15 px-4 text-xs font-semibold text-[#6EE7B7]/85"
            >
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Predictions opening soon
            </button>
          ) : !isAuthenticated ? (
            <div className="mt-3.5 flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0D1523] px-3 py-2.5">
              <p className="text-xs text-[#A8B5C7]">Sign in to lock your over prediction.</p>
              <Link
                to="/login"
                className="inline-flex min-h-[34px] shrink-0 items-center rounded-lg bg-[#10B981] px-3 text-xs font-semibold text-[#080D17] transition-colors hover:bg-[#059669] hover:text-[#F8FAFC]"
              >
                Log in
              </Link>
            </div>
          ) : !lockedBucket ? (
            <button
              type="button"
              onClick={handleLock}
              disabled={!selectedBucket}
              className="mt-3.5 flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl bg-[#10B981] px-4 text-sm font-semibold text-[#080D17] transition-colors hover:bg-[#059669] hover:text-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Lock Prediction
            </button>
          ) : (
            <div className="mt-3.5 space-y-2.5">
              <div
                role="status"
                className="flex items-center justify-between gap-2 rounded-xl border border-[#10B981]/35 bg-[#10B981]/10 px-3 py-2 text-xs"
              >
                <span className="flex items-center gap-1.5 font-medium text-[#6EE7B7]">
                  <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  Locked: {lockedBucket} runs (local preview)
                </span>
                <button
                  type="button"
                  onClick={handleReset}
                  className="text-xs font-medium text-[#A8B5C7] underline hover:text-[#F8FAFC]"
                >
                  Change
                </button>
              </div>

              {previewResult === 'exact' && (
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

              {previewResult === 'near' && (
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
            </div>
          )}
        </>
      )}

      <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-xs text-[#A8B5C7]">
        <span>
          <strong className="text-[#F8FAFC]">+10</strong> exact,{' '}
          <strong className="text-[#F8FAFC]">+3</strong> adjacent
        </span>
        {available && !isCompleted && (
          <span className="text-[11px] text-[#A8B5C7]">Local preview</span>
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
