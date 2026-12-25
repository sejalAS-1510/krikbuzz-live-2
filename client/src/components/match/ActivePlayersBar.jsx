import { getTeamColor } from '../../utils/matchHelpers.js';

function BatIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="inline-block shrink-0 text-[#10B981]"
      aria-hidden="true"
    >
      <path d="M11.8 2L14 4.2L6.8 11.4L4.6 9.2L11.8 2Z" fill="currentColor" fillOpacity="0.95" />
      <path
        d="M4.6 9.2L2 14L6.8 11.4"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export default function ActivePlayersBar({ match }) {
  const state = match?.state;
  const innings = state?.currentInnings;

  if (!state || !innings) {
    return null;
  }

  if (state.status === 'completed' || innings.status === 'completed') {
    return (
      <div
        aria-label="Innings complete notice"
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#111827] px-4 py-2.5 text-sm text-[#A8B5C7]"
      >
        <span className="font-medium text-[#F8FAFC]">
          Innings complete — no active batters or bowler.
        </span>
        <span className="text-xs">View full figures in the Scorecard tab.</span>
      </div>
    );
  }

  const striker = innings.strikerId ? innings.battingStats?.[innings.strikerId] : null;
  const nonStriker = innings.nonStrikerId ? innings.battingStats?.[innings.nonStrikerId] : null;
  const bowler = innings.bowlerId ? innings.bowlingStats?.[innings.bowlerId] : null;
  const isPreMatch = innings.totalDeliveries === 0;
  const batColor = getTeamColor(innings.battingTeamCode);
  const bowlColor = getTeamColor(innings.bowlingTeamCode);

  const renderBatter = (batter, isStriker) => {
    if (!batter) return null;

    return (
      <div className="flex min-w-0 items-center justify-between gap-3 px-4 py-2.5 lg:py-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: isStriker ? '#10B981' : batColor }}
            aria-hidden="true"
          />
          <span className="truncate text-sm font-semibold text-[#F8FAFC]">{batter.name}</span>
          {isStriker && (
            <>
              <BatIcon />
              <span className="sr-only">(on strike)</span>
            </>
          )}
          <span className="hidden text-xs text-[#B8C4D4] lg:text-[13px] xl:inline">
            {isPreMatch ? (isStriker ? 'Opening' : 'Non-striker') : isStriker ? 'Striker' : ''}
          </span>
        </div>

        <div className="flex shrink-0 items-baseline gap-2.5 tabular-nums">
          <span className="text-sm font-bold text-[#F8FAFC]">
            {batter.runs}
            <span className="ml-0.5 text-xs font-normal text-[#B8C4D4] lg:text-[13px]">
              ({batter.ballsFaced})
            </span>
          </span>
          <span className="w-[54px] text-right text-xs text-[#B8C4D4] lg:w-[60px] lg:text-[13px]">
            SR {batter.strikeRate.toFixed(0)}
          </span>
        </div>
      </div>
    );
  };

  return (
    <section
      aria-label="Active batters and current bowler"
      className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#111827]"
    >
      <div className="grid divide-y divide-white/[0.08] lg:grid-cols-3 lg:divide-x lg:divide-y-0">
        {renderBatter(striker, true)}
        {renderBatter(nonStriker, false)}

        {bowler && (
          <div className="flex min-w-0 items-center justify-between gap-3 px-4 py-2.5 lg:py-3.5">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: bowlColor }}
                aria-hidden="true"
              />
              <span className="truncate text-sm font-semibold text-[#F8FAFC]">{bowler.name}</span>
              <span className="hidden text-xs text-[#B8C4D4] lg:text-[13px] xl:inline">
                {isPreMatch ? 'Opening' : 'Bowling'}
              </span>
            </div>

            <div className="flex shrink-0 items-baseline gap-2.5 tabular-nums">
              <span className="text-sm font-bold text-[#F8FAFC]">
                {bowler.wickets}-{bowler.runsConceded}
                <span className="ml-0.5 text-xs font-normal text-[#B8C4D4] lg:text-[13px]">
                  ({bowler.overs})
                </span>
              </span>
              <span className="w-[62px] text-right text-xs text-[#B8C4D4] lg:w-[68px] lg:text-[13px]">
                Ec {bowler.economyRate.toFixed(1)}
              </span>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
