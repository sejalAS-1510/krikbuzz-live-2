import { useEffect, useRef } from 'react';
import { getDeliveryDisplay } from '../../utils/matchHelpers.js';

export default function CurrentOver({ match, liveEvent = null }) {
  const innings = match?.state?.currentInnings;
  const ballsPerOver = match?.state?.config?.ballsPerOver || 6;
  const scrollRef = useRef(null);
  const mountedAtRef = useRef(Date.now());

  const deliveries = innings?.currentOverDeliveries || [];

  // Keep the newest delivery scrolled into view when extra illegal deliveries overflow
  useEffect(() => {
    const node = scrollRef.current;
    if (node && node.scrollWidth > node.clientWidth) {
      node.scrollLeft = node.scrollWidth;
    }
  }, [deliveries.length, innings?.currentOverNumber]);

  if (!innings) {
    return null;
  }

  const isCompleted = match.state.status === 'completed';
  const legalInThisOver = deliveries.filter((d) => d.isLegalDelivery).length;
  const remainingSlots = isCompleted ? 0 : Math.max(0, ballsPerOver - legalInThisOver);

  return (
    <section
      aria-label={`Over ${innings.currentOverNumber} deliveries`}
      className="rounded-xl border border-white/[0.08] bg-[#111827] px-3 py-2.5 sm:px-4 sm:py-3"
    >
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center justify-between gap-3 sm:justify-start">
          <div className="flex items-center gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[#B8C4D4] whitespace-nowrap lg:text-[13px]">
              {isCompleted
                ? `Final Over · ${innings.currentOverNumber}`
                : `This Over · ${innings.currentOverNumber}`}
            </h2>
            {innings.freeHit && !isCompleted && (
              <span
                key={liveEvent?.kind === 'free_hit' ? `fh-${liveEvent.seq}` : 'fh-static'}
                className="kb-anim-event-pill rounded border border-[#FBBF24]/50 bg-[#FBBF24]/18 px-1.5 py-0.5 text-[10px] font-bold uppercase leading-none tracking-wide text-[#FDE68A]"
              >
                Free Hit
              </span>
            )}
          </div>
          <span className="tabular-nums text-xs font-semibold text-[#F8FAFC] sm:hidden">
            {innings.currentOverRuns}{' '}
            <span className="font-normal text-[#A8B5C7]">
              {innings.currentOverRuns === 1 ? 'run' : 'runs'}
            </span>
          </span>
        </div>

        <div
          ref={scrollRef}
          className="scroll-thin flex flex-1 items-center gap-1.5 overflow-x-auto pb-0.5 sm:justify-center sm:gap-2"
        >
          {deliveries.length === 0 && remainingSlots > 0 && (
            <span className="sr-only">No deliveries bowled yet in this over.</span>
          )}

          {deliveries.map((ball, index) => {
            const display = getDeliveryDisplay(ball);
            const isNewestLive = Boolean(
              liveEvent &&
                index === deliveries.length - 1 &&
                liveEvent.cycleId === match?.cycleId &&
                liveEvent.overNumber === innings.currentOverNumber &&
                liveEvent.at >= mountedAtRef.current
            );
            return (
              <span
                key={`${ball.overNumber}-${index}-${ball.type}-${isNewestLive ? liveEvent.seq : 's'}`}
                data-live-ball={isNewestLive ? 'true' : undefined}
                className={`tabular-nums inline-flex h-[30px] min-w-[30px] shrink-0 items-center justify-center rounded-full border px-1.5 text-[11px] font-bold sm:h-9 sm:min-w-[36px] sm:px-2 sm:text-xs ${display.className} ${
                  isNewestLive ? 'kb-anim-ball-in' : ''
                }`}
                title={display.textLabel}
                aria-label={display.textLabel}
              >
                {display.label}
              </span>
            );
          })}

          {Array.from({ length: remainingSlots }).map((_, idx) => (
            <span
              key={`slot-${idx}`}
              className="inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-full border border-dashed border-white/[0.16] bg-[#0D1523]/50 sm:h-9 sm:w-9"
              aria-hidden="true"
            />
          ))}
        </div>

        <p className="tabular-nums hidden shrink-0 text-sm font-bold text-[#F8FAFC] sm:block">
          {innings.currentOverRuns}{' '}
          <span className="text-xs font-normal text-[#B8C4D4] lg:text-[13px]">
            {innings.currentOverRuns === 1 ? 'run' : 'runs'}
          </span>
        </p>
      </div>
    </section>
  );
}
