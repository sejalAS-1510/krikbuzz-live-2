import { AlertCircle, Loader2, RefreshCw, Trophy } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth.js';
import { getUserInitials } from '../../utils/validation.js';

const getRankStyle = (rank) => {
  if (rank === 1) return 'border-[#FBBF24]/60 bg-[#FBBF24]/15 text-[#FDE68A]';
  if (rank === 2) return 'border-[#CBD5E1]/40 bg-[#CBD5E1]/10 text-[#E2E8F0]';
  if (rank === 3) return 'border-[#D97706]/50 bg-[#D97706]/15 text-[#FCD34D]';
  return 'border-white/[0.08] bg-[#0D1523] text-[#A8B5C7]';
};

export default function Leaderboard({
  entries = [],
  loading = false,
  error = '',
  onRetry = null,
  embedded = false,
}) {
  const { user } = useAuth();
  const wrapperClass = embedded ? '' : 'rounded-2xl border border-white/[0.08] bg-[#111827]';

  if (loading && !entries.length) {
    return (
      <div
        role="status"
        aria-live="polite"
        className={`flex flex-col items-center justify-center px-4 py-12 text-center ${wrapperClass}`}
      >
        <Loader2 className="mb-3 h-6 w-6 animate-spin text-[#10B981]" aria-hidden="true" />
        <p className="text-sm font-medium text-[#A8B5C7]">Loading standings…</p>
      </div>
    );
  }

  if (error && !entries.length) {
    return (
      <div
        role="alert"
        className={`flex flex-col items-center justify-center px-4 py-10 text-center ${wrapperClass}`}
      >
        <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-full border border-[#F43F5E]/35 bg-[#F43F5E]/10 text-[#FDA4AF]">
          <AlertCircle className="h-5 w-5" aria-hidden="true" />
        </span>
        <p className="text-sm font-semibold text-[#F8FAFC]">Unable to load leaderboard</p>
        <p className="mt-1 max-w-xs text-xs leading-relaxed text-[#A8B5C7]">{error}</p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="mt-4 inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/[0.12] bg-[#0D1523] px-3.5 text-xs font-semibold text-[#F8FAFC] transition-colors hover:border-[#10B981] hover:text-[#6EE7B7]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </button>
        )}
      </div>
    );
  }

  if (!entries.length) {
    return (
      <div
        className={`flex flex-col items-center justify-center px-4 py-10 text-center ${wrapperClass}`}
      >
        <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-full border border-white/[0.08] bg-[#0D1523] text-[#FBBF24]">
          <Trophy className="h-5 w-5" aria-hidden="true" />
        </span>
        <p className="text-sm font-semibold text-[#F8FAFC]">No rankings yet</p>
        <p className="mt-1 max-w-xs text-xs leading-relaxed text-[#A8B5C7]">
          Standings appear once the first over with fan predictions settles.
        </p>
      </div>
    );
  }

  return (
    <section aria-label="Prediction leaderboard" className={wrapperClass}>
      {!embedded && (
        <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
          <div className="flex items-center gap-2">
            <Trophy className="h-4 w-4 text-[#FBBF24]" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Leaderboard</h2>
          </div>
          <span className="text-xs text-[#A8B5C7]">Points</span>
        </div>
      )}

      {embedded && (
        <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-[#A8B5C7]">
          <span>Rank &amp; Fan</span>
          <span>Points</span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 border-b border-[#F43F5E]/25 bg-[#F43F5E]/10 px-4 py-2 text-xs text-[#FDA4AF]"
        >
          <span>{error}</span>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="shrink-0 font-semibold underline hover:text-[#F8FAFC]"
            >
              Retry
            </button>
          )}
        </div>
      )}

      <ol className="divide-y divide-white/[0.06]">
        {entries.map((entry) => {
          const isCurrentUser = Boolean(user && entry.userId && entry.userId === user.id);
          const initials = entry.initials || getUserInitials(entry.name || 'Fan');
          const totalPoints = entry.totalPoints ?? entry.points ?? 0;
          const hasStats =
            typeof entry.correctCount === 'number' && typeof entry.predictionCount === 'number';

          return (
            <li
              key={entry.userId || entry.rank}
              className={`flex items-center justify-between gap-3 px-4 py-3 ${
                isCurrentUser ? 'bg-[#10B981]/10' : ''
              }`}
            >
              <div className="flex min-w-0 items-center gap-3">
                <span
                  className={`tabular-nums flex h-7 w-7 shrink-0 items-center justify-center rounded-md border text-xs font-bold ${getRankStyle(
                    entry.rank
                  )}`}
                  aria-label={`Rank ${entry.rank}`}
                >
                  {entry.rank}
                </span>
                <span
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/[0.08] bg-[#0D1523] text-[11px] font-semibold text-[#F8FAFC]"
                  aria-hidden="true"
                >
                  {initials}
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-[#F8FAFC]">
                    {entry.name}
                    {isCurrentUser && (
                      <span className="ml-1.5 text-xs font-semibold text-[#10B981]">(You)</span>
                    )}
                  </p>
                  {hasStats && (
                    <p className="tabular-nums text-[11px] text-[#A8B5C7]">
                      {entry.correctCount} exact · {entry.predictionCount}{' '}
                      {entry.predictionCount === 1 ? 'pick' : 'picks'}
                    </p>
                  )}
                </div>
              </div>

              <span className="tabular-nums shrink-0 text-sm font-bold text-[#F8FAFC]">
                {totalPoints}{' '}
                <span className="text-xs font-normal text-[#A8B5C7]">pts</span>
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
