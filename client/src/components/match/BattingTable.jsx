import { formatDismissalText } from '../../utils/matchHelpers.js';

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
      <path
        d="M11.8 2L14 4.2L6.8 11.4L4.6 9.2L11.8 2Z"
        fill="currentColor"
        fillOpacity="0.9"
      />
      <path d="M4.6 9.2L2 14L6.8 11.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

export default function BattingTable({ innings, playerMap }) {
  if (!innings?.battingStats) {
    return null;
  }

  const batters = Object.values(innings.battingStats).filter(
    (b) =>
      b.ballsFaced > 0 ||
      b.runs > 0 ||
      b.isOut ||
      b.playerId === innings.strikerId ||
      b.playerId === innings.nonStrikerId
  );

  const isInProgress = innings.status === 'in_progress';

  return (
    <div className="scroll-thin overflow-x-auto">
      <table className="w-full border-collapse text-left text-xs sm:text-[13px]">
        <caption className="sr-only">{innings.battingTeamName} batting scorecard</caption>
        <thead>
          <tr className="border-b border-white/[0.06] bg-[#0D1523] text-[10px] font-semibold uppercase tracking-wider text-[#A8B5C7] sm:text-[11px]">
            <th scope="col" className="px-2.5 py-2 sm:px-5 sm:py-2.5">
              Batter
            </th>
            <th scope="col" className="px-1.5 py-2 text-right sm:px-2 sm:py-2.5">
              R
            </th>
            <th scope="col" className="px-1.5 py-2 text-right sm:px-2 sm:py-2.5">
              B
            </th>
            <th scope="col" className="px-1.5 py-2 text-right sm:px-2 sm:py-2.5">
              4s
            </th>
            <th scope="col" className="px-1.5 py-2 text-right sm:px-2 sm:py-2.5">
              6s
            </th>
            <th scope="col" className="px-2.5 py-2 text-right sm:px-5 sm:py-2.5">
              SR
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-white/[0.06]">
          {batters.map((batter) => {
            const isStriker = isInProgress && batter.playerId === innings.strikerId;
            const isNonStriker = isInProgress && batter.playerId === innings.nonStrikerId;
            const dismissalText = formatDismissalText(batter.dismissal, playerMap);

            return (
              <tr
                key={batter.playerId}
                className={
                  isStriker
                    ? 'bg-[#10B981]/[0.05]'
                    : isNonStriker
                      ? 'bg-white/[0.02]'
                      : 'hover:bg-white/[0.02]'
                }
              >
                <td className="max-w-[145px] px-2.5 py-2 sm:max-w-none sm:px-5 sm:py-2.5">
                  <div className="flex items-center gap-1.5 font-semibold text-[#F8FAFC]">
                    <span className="truncate">{batter.name}</span>
                    {isStriker && (
                      <>
                        <BatIcon />
                        <span className="sr-only">(on strike)</span>
                      </>
                    )}
                    {isNonStriker && <span className="sr-only">(non-striker)</span>}
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-[#A8B5C7]">{dismissalText}</p>
                </td>
                <td className="tabular-nums px-1.5 py-2 text-right font-bold text-[#F8FAFC] sm:px-2 sm:py-2.5">
                  {batter.runs}
                </td>
                <td className="tabular-nums px-1.5 py-2 text-right text-[#A8B5C7] sm:px-2 sm:py-2.5">
                  {batter.ballsFaced}
                </td>
                <td className="tabular-nums px-1.5 py-2 text-right text-[#38BDF8] sm:px-2 sm:py-2.5">
                  {batter.fours}
                </td>
                <td className="tabular-nums px-1.5 py-2 text-right text-[#A78BFA] sm:px-2 sm:py-2.5">
                  {batter.sixes}
                </td>
                <td className="tabular-nums px-2.5 py-2 text-right text-[#A8B5C7] sm:px-5 sm:py-2.5">
                  <span className="sm:hidden">{batter.strikeRate.toFixed(0)}</span>
                  <span className="hidden sm:inline">{batter.strikeRate.toFixed(1)}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="border-t border-white/[0.08] bg-[#0D1523]/55 text-xs">
            <td colSpan={6} className="px-2.5 py-2 sm:px-5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[#A8B5C7]">Extras</span>
                <span className="tabular-nums text-[#A8B5C7]">
                  <strong className="font-bold text-[#FBBF24]">
                    {innings.extras?.total ?? 0}
                  </strong>{' '}
                  (WD {innings.extras?.wides ?? 0}, NB {innings.extras?.noBalls ?? 0})
                </span>
              </div>
            </td>
          </tr>
          <tr className="border-t border-white/[0.06] bg-[#0D1523] text-xs sm:text-[13px]">
            <td colSpan={6} className="px-2.5 py-2.5 sm:px-5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-[#F8FAFC]">Total</span>
                <span className="tabular-nums font-bold text-[#F8FAFC]">
                  {innings.totalRuns}/{innings.wickets}{' '}
                  <span className="font-normal text-[#A8B5C7]">({innings.oversDisplay} ov)</span>
                </span>
              </div>
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
