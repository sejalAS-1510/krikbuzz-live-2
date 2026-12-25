import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, MessageSquareText } from 'lucide-react';
import {
  buildPlayerMap,
  formatBallCommentary,
  getDeliveryDisplay,
} from '../../utils/matchHelpers.js';

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'boundaries', label: 'Boundaries' },
  { id: 'wickets', label: 'Wickets' },
];

const getRowHighlight = (ball) => {
  if (ball.isWicket || ball.type === 'wicket') {
    return 'bg-[#F43F5E]/[0.08] hover:bg-[#F43F5E]/[0.11]';
  }
  if (ball.batRuns === 6) {
    return 'bg-[#A78BFA]/[0.07] hover:bg-[#A78BFA]/[0.10]';
  }
  if (ball.batRuns === 4) {
    return 'bg-[#38BDF8]/[0.06] hover:bg-[#38BDF8]/[0.09]';
  }
  return 'hover:bg-white/[0.025]';
};

export default function CommentaryFeed({ balls = [], match, embedded = false, liveEvent = null }) {
  const [filter, setFilter] = useState('all');
  const [unseenCount, setUnseenCount] = useState(0);
  const [isReadingOlder, setIsReadingOlder] = useState(false);
  const listRef = useRef(null);
  const prevLatestSeqRef = useRef(0);
  const mountedAtRef = useRef(Date.now());
  const playerMap = useMemo(() => buildPlayerMap(match?.state), [match?.state]);

  const filteredBalls = useMemo(() => {
    const ordered = [...balls].sort((a, b) => b.seq - a.seq);
    if (filter === 'boundaries') {
      return ordered.filter((b) => b.batRuns === 4 || b.batRuns === 6);
    }
    if (filter === 'wickets') {
      return ordered.filter((b) => b.isWicket || b.type === 'wicket');
    }
    return ordered;
  }, [balls, filter]);

  const latestSeq = balls.length > 0 ? Math.max(...balls.map((b) => b.seq)) : 0;

  useEffect(() => {
    if (latestSeq > prevLatestSeqRef.current) {
      if (isReadingOlder && prevLatestSeqRef.current > 0) {
        setUnseenCount((prev) => prev + 1);
      }
      prevLatestSeqRef.current = latestSeq;
    } else if (latestSeq === 0) {
      prevLatestSeqRef.current = 0;
      setUnseenCount(0);
    }
  }, [isReadingOlder, latestSeq]);

  const handleScroll = () => {
    const node = listRef.current;
    if (!node) return;
    const scrolledDown = node.scrollTop > 40;
    setIsReadingOlder(scrolledDown);
    if (!scrolledDown && unseenCount > 0) {
      setUnseenCount(0);
    }
  };

  const jumpToLatest = () => {
    if (listRef.current) {
      listRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
    setIsReadingOlder(false);
    setUnseenCount(0);
  };

  const containerClass = embedded
    ? 'relative'
    : 'relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111827]';

  if (!balls.length) {
    return (
      <div
        className={`flex flex-col items-center justify-center px-4 py-12 text-center ${containerClass}`}
      >
        <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-full border border-white/[0.08] bg-[#0D1523] text-[#A8B5C7]">
          <MessageSquareText className="h-5 w-5" aria-hidden="true" />
        </span>
        <p className="text-sm font-semibold text-[#F8FAFC]">No deliveries yet</p>
        <p className="mt-1 max-w-xs text-xs leading-relaxed text-[#A8B5C7]">
          Ball-by-ball updates, boundaries, wickets, and over summaries will appear here as play begins.
        </p>
      </div>
    );
  }

  return (
    <section aria-label="Ball-by-ball commentary" className={containerClass}>
      {/* Compact filter toolbar (no redundant second heading) */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/[0.08] px-4 py-2.5 sm:px-5">
        <div className="flex items-center gap-1.5" role="group" aria-label="Filter commentary">
          {FILTERS.map((item) => {
            const active = filter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(item.id)}
                className={`inline-flex min-h-[40px] min-w-[44px] items-center justify-center rounded-lg px-3 text-xs font-semibold transition-colors sm:min-h-[34px] ${
                  active
                    ? 'bg-[#10B981]/15 text-[#6EE7B7] ring-1 ring-inset ring-[#10B981]/40'
                    : 'text-[#A8B5C7] hover:bg-white/[0.04] hover:text-[#F8FAFC]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <span className="text-xs text-[#B8C4D4] lg:text-[13px]">Latest first</span>
      </div>

      {unseenCount > 0 && isReadingOlder && (
        <div className="flex justify-center border-b border-white/[0.08] bg-[#0D1523] px-4 py-1.5">
          <button
            type="button"
            onClick={jumpToLatest}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#10B981]/50 bg-[#10B981]/15 px-3 py-1 text-xs font-semibold text-[#6EE7B7] hover:bg-[#10B981]/25"
          >
            <ArrowUp className="h-3 w-3" aria-hidden="true" />
            {unseenCount} new {unseenCount === 1 ? 'delivery' : 'deliveries'} · Jump to latest
          </button>
        </div>
      )}

      {filteredBalls.length === 0 ? (
        <div className="px-4 py-10 text-center text-xs text-[#A8B5C7]">
          No {filter} recorded yet. Switch back to All to view every delivery.
        </div>
      ) : (
        <ul
          ref={listRef}
          onScroll={handleScroll}
          tabIndex={0}
          aria-label="Delivery commentary list"
          className="scroll-thin divide-y divide-white/[0.06] lg:max-h-[560px] lg:overflow-y-auto"
        >
          {filteredBalls.map((ball) => {
            const display = getDeliveryDisplay(ball);
            const batterName = playerMap[ball.batterId]?.name || ball.batterId;
            const bowlerName = playerMap[ball.bowlerId]?.name || ball.bowlerId;
            const teamCode =
              ball.inningsNumber === 1
                ? match?.state?.completedInnings?.[0]?.battingTeamCode ||
                  match?.state?.currentInnings?.battingTeamCode
                : match?.state?.currentInnings?.battingTeamCode;
            const hasAiCommentary =
              typeof ball.commentary === 'string' && ball.commentary.trim().length > 0;
            const text = hasAiCommentary
              ? ball.commentary
              : formatBallCommentary(ball, playerMap);
            const isFreshLive = Boolean(
              liveEvent &&
                !isReadingOlder &&
                ball.seq === liveEvent.seq &&
                ball.cycleId === liveEvent.cycleId &&
                liveEvent.at >= mountedAtRef.current
            );

            return (
              <li
                key={`${ball.cycleId}-${ball.seq}`}
                data-live-row={isFreshLive ? 'true' : undefined}
                className={isFreshLive ? 'kb-anim-commentary-in' : undefined}
              >
                {ball.isOverComplete && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-[#0D1523] px-4 py-2 text-xs sm:px-5 lg:py-2.5 lg:text-[13px]">
                    <span className="font-semibold text-[#F8FAFC]">
                      End of Over {ball.overNumber}{' '}
                      <span className="font-normal text-[#B8C4D4]">
                        · Innings {ball.inningsNumber}
                      </span>
                    </span>
                    <span className="tabular-nums flex items-center gap-3 text-[#B8C4D4]">
                      <span>
                        <strong className="font-semibold text-[#F8FAFC]">
                          {ball.completedOverRuns ?? ball.overRuns}
                        </strong>{' '}
                        runs in over
                      </span>
                      <span className="font-bold text-[#F8FAFC]">
                        {teamCode} {ball.scoreAfter}/{ball.wicketsAfter}
                      </span>
                    </span>
                  </div>
                )}

                <div
                  className={`flex items-start gap-3 px-4 py-3.5 transition-colors sm:gap-4 sm:px-5 lg:py-4 ${getRowHighlight(
                    ball
                  )}`}
                >
                  {/* Over number & outcome badge */}
                  <div className="flex w-[44px] shrink-0 flex-col items-center gap-1 pt-0.5">
                    <span className="tabular-nums text-[11px] font-semibold text-[#B8C4D4] lg:text-xs">
                      {ball.isLegalDelivery ? ball.oversAfter : `${ball.overNumber - 1}.•`}
                    </span>
                    <span
                      className={`tabular-nums inline-flex h-8 min-w-[32px] items-center justify-center rounded-full border px-1.5 text-[11px] font-bold ${display.className}`}
                      aria-label={display.textLabel}
                      title={display.textLabel}
                    >
                      {display.label}
                    </span>
                  </div>

                  {/* Bowler to batter + commentary text */}
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-semibold text-[#F8FAFC] lg:text-[14px]">
                      {bowlerName}{' '}
                      <span className="font-normal text-[#B8C4D4]">to</span>{' '}
                      {batterName}
                    </p>
                    <p className="mt-0.5 text-[13px] leading-relaxed text-[#CBD5E1] lg:text-[14px]">
                      {hasAiCommentary && (
                        <span
                          className="mr-1.5 inline-flex items-center rounded border border-[#A78BFA]/35 bg-[#A78BFA]/10 px-1.5 py-0 align-baseline text-[10px] font-semibold uppercase tracking-wide text-[#C4B5FD]"
                          title="AI-generated commentary"
                        >
                          AI
                        </span>
                      )}
                      {text}
                    </p>
                  </div>

                  {/* Updated score right-aligned */}
                  <div className="shrink-0 pt-0.5 text-right">
                    <span className="tabular-nums text-xs font-bold text-[#F8FAFC] sm:text-[13px]">
                      {ball.scoreAfter}/{ball.wicketsAfter}
                    </span>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
