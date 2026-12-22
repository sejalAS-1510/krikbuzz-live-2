export default function BowlingTable({ innings }) {
  if (!innings?.bowlingStats) {
    return null;
  }

  const bowlers = Object.values(innings.bowlingStats).filter(
    (b) => b.legalBalls > 0 || b.runsConceded > 0 || b.wickets > 0 || b.playerId === innings.bowlerId
  );

  const isInProgress = innings.status === 'in_progress';

  return (
    <div className="scroll-thin overflow-x-auto">
      <table className="w-full border-collapse text-left text-xs sm:text-[13px]">
        <caption className="sr-only">{innings.bowlingTeamName} bowling figures</caption>
        <thead>
          <tr className="border-b border-white/[0.06] bg-[#0D1523] text-[10px] font-semibold uppercase tracking-wider text-[#A8B5C7] sm:text-[11px]">
            <th scope="col" className="px-2.5 py-2 sm:px-5 sm:py-2.5">
              Bowler
            </th>
            <th scope="col" className="px-1.5 py-2 text-right sm:px-2 sm:py-2.5">
              O
            </th>
            <th scope="col" className="px-1.5 py-2 text-right sm:px-2 sm:py-2.5">
              R
            </th>
            <th scope="col" className="px-1.5 py-2 text-right sm:px-2 sm:py-2.5">
              W
            </th>
            <th scope="col" className="px-2.5 py-2 text-right sm:px-5 sm:py-2.5">
              ECON
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-white/[0.06]">
          {bowlers.map((bowler) => {
            const isActive = isInProgress && bowler.playerId === innings.bowlerId;

            return (
              <tr
                key={bowler.playerId}
                className={isActive ? 'bg-[#10B981]/[0.05]' : 'hover:bg-white/[0.02]'}
              >
                <td className="max-w-[160px] px-2.5 py-2 sm:max-w-none sm:px-5 sm:py-2.5">
                  <div className="flex items-center gap-2 font-semibold text-[#F8FAFC]">
                    <span className="truncate">{bowler.name}</span>
                    {isActive && (
                      <span
                        className="inline-flex h-1.5 w-1.5 shrink-0 rounded-full bg-[#10B981]"
                        title="Currently bowling"
                        aria-label="(currently bowling)"
                      />
                    )}
                  </div>
                </td>
                <td className="tabular-nums px-1.5 py-2 text-right text-[#A8B5C7] sm:px-2 sm:py-2.5">
                  {bowler.overs}
                </td>
                <td className="tabular-nums px-1.5 py-2 text-right text-[#F8FAFC] sm:px-2 sm:py-2.5">
                  {bowler.runsConceded}
                </td>
                <td className="tabular-nums px-1.5 py-2 text-right font-bold text-[#F43F5E] sm:px-2 sm:py-2.5">
                  {bowler.wickets}
                </td>
                <td className="tabular-nums px-2.5 py-2 text-right text-[#A8B5C7] sm:px-5 sm:py-2.5">
                  {bowler.economyRate.toFixed(2)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
