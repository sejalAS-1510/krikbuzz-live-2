import { WifiOff } from 'lucide-react';
import { getTeamColor } from '../../utils/matchHelpers.js';

export default function StickyScoreBar({
  match,
  visible = false,
  isPreview = false,
  connectionLost = false,
  connectionStatus = null,
  stickyFlow = false,
}) {
  const state = match?.state;
  const innings = state?.currentInnings;

  if (!state || !innings) {
    return null;
  }

  const battingCode = innings.battingTeamCode;
  const battingColor = getTeamColor(battingCode);
  const isCompleted = state.status === 'completed';
  const isChase = innings.inningsNumber === 2 && state.target !== null;
  const effectiveStatus = connectionLost ? 'offline' : connectionStatus;
  const showLiveBadge = !isCompleted && !isPreview && effectiveStatus === 'live';

  const rightSummary = (() => {
    if (isCompleted && state.result?.summary) {
      return state.result.summary;
    }
    if (isChase) {
      return `Need ${innings.remainingRuns} off ${innings.remainingLegalBalls}`;
    }
    if (innings.totalDeliveries === 0) {
      return 'Pre-match';
    }
    return `CRR ${innings.runRate.toFixed(2)}`;
  })();

  const positionClass = stickyFlow
    ? 'sticky top-[57px] z-20 md:top-[65px] opacity-100 pointer-events-auto'
    : `fixed inset-x-0 top-[57px] z-20 transition-opacity duration-150 md:top-[65px] ${
        visible ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
      }`;

  return (
    <div
      data-testid="sticky-score-bar"
      aria-hidden={stickyFlow ? false : !visible}
      className={`border-b border-white/[0.08] bg-[#0D1523]/95 backdrop-blur-sm ${positionClass}`}
    >
      <div className="mx-auto flex h-11 w-full max-w-[1320px] items-center justify-between gap-3 px-3.5 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: battingColor }}
            aria-hidden="true"
          />
          <span className="text-xs font-bold tracking-wide text-[#F8FAFC] sm:text-sm">
            {battingCode}
          </span>
          <span className="tabular-nums text-sm font-extrabold text-[#F8FAFC] sm:text-base">
            {innings.totalRuns}
            <span className="text-[#A8B5C7]">/{innings.wickets}</span>
          </span>
          <span className="tabular-nums text-xs text-[#A8B5C7]">({innings.oversDisplay})</span>
          {(effectiveStatus === 'offline' || effectiveStatus === 'reconnecting') && !isCompleted && (
            <WifiOff
              className="h-3.5 w-3.5 shrink-0 text-[#FBBF24]"
              aria-label={effectiveStatus === 'offline' ? 'Offline' : 'Reconnecting'}
            />
          )}
        </div>

        <div className="flex min-w-0 items-center gap-2.5">
          {showLiveBadge && (
            <span className="hidden items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#EF4444] sm:inline-flex">
              <span className="h-1.5 w-1.5 rounded-full bg-[#EF4444]" aria-hidden="true" />
              Live
            </span>
          )}
          {isCompleted && (
            <span className="hidden text-[11px] font-bold uppercase tracking-wider text-[#A8B5C7] sm:inline-flex">
              Final
            </span>
          )}
          {isPreview && !isCompleted && (
            <span className="hidden text-[11px] font-bold uppercase tracking-wider text-[#10B981] sm:inline-flex">
              Preview
            </span>
          )}
          <span
            className={`tabular-nums truncate text-xs font-semibold sm:text-[13px] ${
              isChase && !isCompleted ? 'text-[#6EE7B7]' : 'text-[#F8FAFC]'
            }`}
          >
            {rightSummary}
          </span>
        </div>
      </div>
    </div>
  );
}
