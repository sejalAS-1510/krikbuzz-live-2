import { useEffect, useId, useState } from 'react';
import { ClipboardList, Loader2, Sparkles } from 'lucide-react';
import BattingTable from './BattingTable.jsx';
import BowlingTable from './BowlingTable.jsx';
import { buildPlayerMap, getTeamColor } from '../../utils/matchHelpers.js';

function InningsSummaryCard({ summaryDoc, heading = 'AI Innings Summary', subtitle = null }) {
  if (!summaryDoc) {
    return null;
  }

  return (
    <section
      aria-label={heading}
      data-testid="ai-innings-summary"
      className="border-t border-white/[0.08] bg-[#0D1523]/75 px-4 py-3.5 sm:px-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[#A78BFA]/15 text-[#C4B5FD]">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#E9D5FF]">
            {heading}
          </h3>
          {summaryDoc.status === 'ready' && (
            <span className="rounded border border-[#A78BFA]/40 bg-[#A78BFA]/15 px-1.5 py-0.5 text-[10px] font-bold uppercase leading-none text-[#DDD6FE]">
              AI
            </span>
          )}
        </div>
        {subtitle && <span className="text-[11px] text-[#A8B5C7]">{subtitle}</span>}
      </div>

      {summaryDoc.status === 'pending' && (
        <p className="mt-2.5 flex items-center gap-2 text-xs text-[#A8B5C7]" role="status">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#A78BFA]" aria-hidden="true" />
          Generating AI innings summary...
        </p>
      )}

      {summaryDoc.status === 'failed' && (
        <p className="mt-2 text-xs text-[#A8B5C7]" role="status">
          AI innings summary is temporarily unavailable.
        </p>
      )}

      {summaryDoc.status === 'ready' && (
        <div className="mt-2.5 space-y-2">
          <p className="text-[13px] leading-relaxed text-[#F8FAFC]">{summaryDoc.summary}</p>
          {Array.isArray(summaryDoc.highlights) && summaryDoc.highlights.length === 3 && (
            <ul className="space-y-1.5 text-xs leading-relaxed text-[#CBD5E1]">
              {summaryDoc.highlights.map((item, idx) => (
                <li key={idx} className="flex items-start gap-2">
                  <span
                    className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#A78BFA]"
                    aria-hidden="true"
                  />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

export default function Scorecard({
  match,
  embedded = false,
  selectedIndex: controlledIndex,
  onSelectIndex,
  showHeading = false,
  inningsSummaries = {},
  previousMatchSummary = null,
}) {
  const state = match?.state;
  const inningsList = [];

  if (state?.completedInnings?.length) {
    inningsList.push(...state.completedInnings);
  }
  if (state?.currentInnings && state.status !== 'completed') {
    inningsList.push(state.currentInnings);
  }

  const idPrefix = useId();
  const defaultIndex = Math.max(0, inningsList.length - 1);
  const [internalIndex, setInternalIndex] = useState(defaultIndex);
  const isControlled = typeof controlledIndex === 'number' && typeof onSelectIndex === 'function';
  const selectedIndex = isControlled ? controlledIndex : internalIndex;
  const setSelectedIndex = isControlled ? onSelectIndex : setInternalIndex;

  const handleInningsKeyDown = (event, currentIndex) => {
    if (inningsList.length <= 1) return;
    let nextIndex = null;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % inningsList.length;
    else if (event.key === 'ArrowLeft')
      nextIndex = (currentIndex - 1 + inningsList.length) % inningsList.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = inningsList.length - 1;

    if (nextIndex === null) return;
    event.preventDefault();
    setSelectedIndex(nextIndex);
    const nextInn = inningsList[nextIndex];
    window.setTimeout(() => {
      document.getElementById(`${idPrefix}-innings-tab-${nextInn.inningsNumber}`)?.focus();
    }, 0);
  };

  useEffect(() => {
    if (!isControlled) {
      setInternalIndex(Math.max(0, inningsList.length - 1));
    }
  }, [inningsList.length, match?.matchId, match?.cycleId, isControlled]);

  const wrapperClass = embedded
    ? ''
    : 'overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111827]';

  if (!state || inningsList.length === 0) {
    return (
      <div className={`flex flex-col items-center justify-center px-4 py-12 text-center ${wrapperClass}`}>
        <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-full border border-white/[0.08] bg-[#0D1523] text-[#A8B5C7]">
          <ClipboardList className="h-5 w-5" aria-hidden="true" />
        </span>
        <p className="text-sm font-semibold text-[#F8FAFC]">Scorecard not available yet</p>
        <p className="mt-1 max-w-xs text-xs leading-relaxed text-[#A8B5C7]">
          Batting and bowling figures will appear once the first ball is bowled.
        </p>
      </div>
    );
  }

  const activeInnings = inningsList[Math.min(selectedIndex, inningsList.length - 1)];
  const playerMap = buildPlayerMap(state);
  const battingAccent = getTeamColor(activeInnings.battingTeamCode);
  const bowlingAccent = getTeamColor(activeInnings.bowlingTeamCode);
  const isActiveInningsCompleted =
    state.status === 'completed' || activeInnings.status === 'completed';
  const activeSummaryKey = `${match?.cycleId ?? 1}:${activeInnings.inningsNumber}`;
  const activeSummary = isActiveInningsCompleted
    ? inningsSummaries?.[activeSummaryKey] || null
    : null;
  const showPreviousSummary =
    !isActiveInningsCompleted &&
    activeInnings.inningsNumber === 1 &&
    previousMatchSummary?.status === 'ready';

  if (activeInnings.totalDeliveries === 0 && inningsList.length === 1) {
    return (
      <div className={`flex flex-col items-center justify-center px-4 py-12 text-center ${wrapperClass}`}>
        <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-full border border-white/[0.08] bg-[#0D1523] text-[#A8B5C7]">
          <ClipboardList className="h-5 w-5" aria-hidden="true" />
        </span>
        <p className="text-sm font-semibold text-[#F8FAFC]">Waiting for first delivery</p>
        <p className="mt-1 max-w-xs text-xs leading-relaxed text-[#A8B5C7]">
          {activeInnings.battingTeamName} are scheduled to bat first. Figures will appear once play starts.
        </p>
      </div>
    );
  }

  return (
    <div className={wrapperClass}>
      {showHeading && (
        <div className="flex items-center gap-2 border-b border-white/[0.08] px-3.5 py-3 sm:px-5">
          <ClipboardList className="h-4 w-4 text-[#10B981]" aria-hidden="true" />
          <h1 className="text-base font-bold text-[#F8FAFC]">Scorecard</h1>
        </div>
      )}

      {/* Clean innings switcher */}
      {inningsList.length > 1 && (
        <div
          className="flex items-center gap-2 border-b border-white/[0.08] px-3 py-2.5 sm:flex-wrap sm:px-5"
          role="tablist"
          aria-label="Select innings scorecard"
        >
          {inningsList.map((inn, idx) => {
            const selected = idx === selectedIndex;
            const accent = getTeamColor(inn.battingTeamCode);
            return (
              <button
                key={inn.inningsNumber}
                id={`${idPrefix}-innings-tab-${inn.inningsNumber}`}
                type="button"
                role="tab"
                tabIndex={selected ? 0 : -1}
                aria-selected={selected}
                aria-controls={`${idPrefix}-innings-panel-${inn.inningsNumber}`}
                onClick={() => setSelectedIndex(idx)}
                onKeyDown={(e) => handleInningsKeyDown(e, idx)}
                className={`inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg px-2 text-[11px] font-semibold transition-colors whitespace-nowrap sm:min-h-[38px] sm:flex-initial sm:gap-2 sm:px-3 sm:text-xs ${
                  selected
                    ? 'bg-[#172235] text-[#F8FAFC] ring-1 ring-inset ring-white/[0.14]'
                    : 'text-[#A8B5C7] hover:bg-white/[0.04] hover:text-[#F8FAFC]'
                }`}
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: accent }}
                  aria-hidden="true"
                />
                <span>
                  {inn.inningsNumber === 1 ? '1st' : '2nd'} · {inn.battingTeamCode}
                </span>
                <span className="tabular-nums text-[#A8B5C7]">
                  {inn.totalRuns}/{inn.wickets}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div
        role={inningsList.length > 1 ? 'tabpanel' : undefined}
        id={
          inningsList.length > 1
            ? `${idPrefix}-innings-panel-${activeInnings.inningsNumber}`
            : undefined
        }
        aria-labelledby={
          inningsList.length > 1
            ? `${idPrefix}-innings-tab-${activeInnings.inningsNumber}`
            : undefined
        }
      >
        {/* Batting section */}
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] px-4 py-3 sm:px-5">
            <div className="flex items-center gap-2">
              <span
                className="h-4 w-1 shrink-0 rounded-full"
                style={{ backgroundColor: battingAccent }}
                aria-hidden="true"
              />
              <h2 className="text-sm font-bold text-[#F8FAFC]">
                {activeInnings.battingTeamName}{' '}
                <span className="font-normal text-[#A8B5C7]">Batting</span>
              </h2>
            </div>
            <span className="tabular-nums text-xs font-medium text-[#A8B5C7]">
              RR <strong className="text-[#F8FAFC]">{activeInnings.runRate.toFixed(2)}</strong>
            </span>
          </div>
          <BattingTable innings={activeInnings} playerMap={playerMap} />
        </div>

        {/* Bowling section */}
        <div className="border-t border-white/[0.08]">
          <div className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-3 sm:px-5">
            <span
              className="h-4 w-1 shrink-0 rounded-full"
              style={{ backgroundColor: bowlingAccent }}
              aria-hidden="true"
            />
            <h2 className="text-sm font-bold text-[#F8FAFC]">
              {activeInnings.bowlingTeamName}{' '}
              <span className="font-normal text-[#A8B5C7]">Bowling</span>
            </h2>
          </div>
          <BowlingTable innings={activeInnings} />
        </div>

        {/* AI Innings Summary for completed innings */}
        {activeSummary && (
          <InningsSummaryCard
            summaryDoc={activeSummary}
            heading="AI Innings Summary"
            subtitle={`Innings ${activeInnings.inningsNumber}`}
          />
        )}

        {/* Preserve previous match's 2nd-innings AI summary right after automatic loop */}
        {showPreviousSummary && (
          <InningsSummaryCard
            summaryDoc={previousMatchSummary}
            heading="AI Innings Summary"
            subtitle="Previous Match · 2nd Innings"
          />
        )}
      </div>
    </div>
  );
}
