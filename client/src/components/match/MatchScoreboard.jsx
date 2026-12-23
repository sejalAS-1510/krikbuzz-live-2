import { Trophy, WifiOff } from 'lucide-react';
import { getMatchSituation, getTeamColor } from '../../utils/matchHelpers.js';

function TeamCrest({ code, color, size = 44, className = '' }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 44 44"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`shrink-0 ${className}`}
      aria-hidden="true"
    >
      <path
        d="M22 3L37.5 9V21.5C37.5 30.6 31.1 37.5 22 41C12.9 37.5 6.5 30.6 6.5 21.5V9L22 3Z"
        fill="#0D1523"
        stroke={color}
        strokeWidth="2"
      />
      <path
        d="M22 7.5L33 11.8V21.2C33 27.9 28.4 33.1 22 35.8C15.6 33.1 11 27.9 11 21.2V11.8L22 7.5Z"
        fill={color}
        fillOpacity="0.16"
      />
      <path d="M13 27.5L22 32.5L31 27.5" stroke={color} strokeWidth="1.25" strokeOpacity="0.55" />
      <text
        x="22"
        y="24.5"
        textAnchor="middle"
        fill="#F8FAFC"
        fontSize="11.5"
        fontWeight="800"
        letterSpacing="0.05em"
        fontFamily='"Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif'
      >
        {code}
      </text>
    </svg>
  );
}

const clampPercent = (value) => {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
};

const EVENT_STYLES = {
  four: {
    border: 'border-[#38BDF8]/55',
    badge: 'border-[#38BDF8]/50 bg-[#38BDF8]/15 text-[#7DD3FC]',
  },
  six: {
    border: 'border-[#A78BFA]/60',
    badge: 'border-[#A78BFA]/55 bg-[#A78BFA]/18 text-[#DDD6FE]',
  },
  wicket: {
    border: 'border-[#F43F5E]/60',
    badge: 'border-[#F43F5E]/60 bg-[#F43F5E]/20 text-[#FDA4AF]',
  },
  free_hit: {
    border: 'border-[#FBBF24]/55',
    badge: 'border-[#FBBF24]/55 bg-[#FBBF24]/18 text-[#FDE68A]',
  },
  score: {
    border: 'border-[#10B981]/50',
    badge: '',
  },
};

export default function MatchScoreboard({
  match,
  isPreview = false,
  connectionLost = false,
  connectionStatus = null,
  liveEvent = null,
}) {
  const state = match?.state;
  const innings = state?.currentInnings;

  if (!state || !innings) {
    return null;
  }

  const battingCode = innings.battingTeamCode;
  const bowlingCode = innings.bowlingTeamCode;
  const battingColor = getTeamColor(battingCode);
  const bowlingColor = getTeamColor(bowlingCode);
  const firstInnings = state.completedInnings?.[0] || null;
  const isCompleted = state.status === 'completed';
  const isChase = innings.inningsNumber === 2 && state.target !== null;
  const maxLegalBalls = state.config.oversPerInnings * state.config.ballsPerOver;
  const situation = getMatchSituation(match);

  const effectiveStatus = connectionLost ? 'offline' : connectionStatus;
  const showLiveBadge = !isCompleted && !isPreview && effectiveStatus === 'live';
  const showOfflineBadge = !isPreview && effectiveStatus === 'offline';

  // Progress bar: NOT win probability — factual innings completion or chase target progress
  const progressPct = isCompleted
    ? 100
    : isChase && state.target > 0
      ? clampPercent((innings.totalRuns / state.target) * 100)
      : maxLegalBalls > 0
        ? clampPercent((innings.legalBalls / maxLegalBalls) * 100)
        : 0;

  const progressLabel = isChase
    ? `Chase progress: ${innings.totalRuns} of ${state.target} target runs`
    : `First innings progress: ${innings.legalBalls} of ${maxLegalBalls} legal balls`;

  const inningsLabel = isCompleted
    ? 'Final'
    : innings.inningsNumber === 1
      ? '1st Innings'
      : '2nd Innings';

  const eventStyle = liveEvent ? EVENT_STYLES[liveEvent.kind] || null : null;
  const shouldPopScore = Boolean(
    liveEvent && (liveEvent.runsChanged || liveEvent.wicketsChanged)
  );
  const borderClass = eventStyle?.border || 'border-white/[0.08]';

  return (
    <section
      aria-label="Match scoreboard"
      data-live-event={liveEvent?.kind || undefined}
      className={`relative overflow-hidden rounded-2xl border bg-[#111827] motion-safe:transition-colors motion-safe:duration-300 ${borderClass}`}
      style={{
        backgroundImage:
          'radial-gradient(ellipse 70% 85% at 50% 0%, rgba(16, 185, 129, 0.11), rgba(17, 24, 39, 0) 70%)',
      }}
    >
      {/* Original lightweight stadium silhouette, floodlights & pitch markings */}
      <svg
        viewBox="0 0 1320 260"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        preserveAspectRatio="xMidYMid slice"
        className="pointer-events-none absolute inset-0 h-full w-full opacity-[0.12]"
        aria-hidden="true"
      >
        {/* Left & right floodlight towers */}
        <path d="M120 260L138 62M156 260L138 62M116 62H160M120 50H156" stroke="#94A3B8" strokeWidth="1.2" />
        <circle cx="138" cy="56" r="18" fill="#10B981" fillOpacity="0.18" />
        <path d="M1200 260L1182 62M1164 260L1182 62M1160 62H1204M1164 50H1200" stroke="#94A3B8" strokeWidth="1.2" />
        <circle cx="1182" cy="56" r="18" fill="#10B981" fillOpacity="0.18" />
        {/* Stadium bowl arcs */}
        <path d="M0 205C220 155 440 135 660 135C880 135 1100 155 1320 205" stroke="#10B981" strokeWidth="1.1" />
        <path d="M60 250C260 198 460 176 660 176C860 176 1060 198 1260 250" stroke="#94A3B8" strokeWidth="0.9" strokeDasharray="6 6" />
        {/* Central pitch outline */}
        <rect x="634" y="168" width="52" height="92" stroke="#94A3B8" strokeWidth="1" strokeOpacity="0.7" />
        <line x1="628" y1="184" x2="692" y2="184" stroke="#94A3B8" strokeWidth="0.9" strokeOpacity="0.6" />
      </svg>

      <div className="relative z-10 p-4 md:px-7 md:py-5">
        <h1 className="sr-only">
          {innings.battingTeamName} vs {innings.bowlingTeamName} — Live Match Scoreboard
        </h1>
        {/* Top row: status + format + innings (minimal, no duplicate badges) */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs md:text-[13px]">
            {showLiveBadge && (
              <span
                className="inline-flex items-center gap-1.5 font-bold uppercase tracking-wider text-[#EF4444]"
                aria-label="Live stream connected"
              >
                <span
                  className="h-2 w-2 rounded-full bg-[#EF4444] motion-safe:animate-pulse"
                  aria-hidden="true"
                />
                Live
              </span>
            )}
            {isCompleted && (
              <span className="inline-flex items-center gap-1.5 font-bold uppercase tracking-wider text-[#F8FAFC]">
                Completed
                {showOfflineBadge && (
                  <span className="inline-flex items-center gap-1 font-semibold text-[#FBBF24]">
                    · Offline
                  </span>
                )}
              </span>
            )}
            {!isCompleted && !isPreview && effectiveStatus === 'connecting' && (
              <span className="font-semibold uppercase tracking-wider text-[#A8B5C7]">
                Connecting
              </span>
            )}
            {!isCompleted && !isPreview && effectiveStatus === 'reconnecting' && (
              <span className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wider text-[#FBBF24]">
                <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
                Reconnecting
              </span>
            )}
            {!isCompleted && effectiveStatus === 'offline' && (
              <span className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wider text-[#FBBF24]">
                <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
                Offline
              </span>
            )}
            {isPreview && !isCompleted && effectiveStatus !== 'offline' && (
              <span className="font-bold uppercase tracking-wider text-[#10B981]">
                Preview
              </span>
            )}

            <span className="text-white/20" aria-hidden="true">
              ·
            </span>
            <span className="font-medium text-[#A8B5C7]">
              {state.format || 'T5'} · {inningsLabel}
            </span>
          </div>

          <div className="flex min-h-[22px] shrink-0 items-center justify-end">
            {liveEvent?.label && eventStyle?.badge ? (
              <span
                key={`evt-${liveEvent.seq}`}
                role="status"
                aria-live="polite"
                data-testid="scoreboard-event-badge"
                className={`kb-anim-event-pill inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase leading-none tracking-wider ${eventStyle.badge}`}
              >
                {liveEvent.label}
              </span>
            ) : (
              <span className="hidden text-xs text-[#A8B5C7] sm:inline">
                {state.config.oversPerInnings} overs / side
              </span>
            )}
          </div>
        </div>

        {/* Desktop unified two-team layout (no nested team cards) */}
        <div className="mt-4 hidden items-center md:grid md:grid-cols-[minmax(0,1fr)_1px_minmax(0,1fr)] md:gap-5 lg:gap-8">
          {/* Active batting team */}
          <div className="flex items-center justify-between gap-3 lg:gap-4">
            <div className="flex min-w-0 items-center gap-2.5 lg:gap-3.5">
              <TeamCrest
                code={battingCode}
                color={battingColor}
                size={48}
                className="h-10 w-10 lg:h-12 lg:w-12"
              />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 lg:gap-2">
                  <p className="whitespace-nowrap text-[16px] font-bold tracking-tight text-[#F8FAFC] lg:text-[22px]">
                    {innings.battingTeamName}
                  </p>
                  {!isCompleted && (
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: battingColor }}
                      title="Currently batting"
                      aria-label="Currently batting"
                    />
                  )}
                </div>
                <p className="text-xs font-medium text-[#A8B5C7]">{battingCode}</p>
              </div>
            </div>

            <div className="shrink-0 text-right">
              <p
                key={shouldPopScore ? `desk-score-${liveEvent.seq}` : 'desk-score-idle'}
                className={`tabular-nums inline-block origin-right text-[36px] leading-none font-extrabold tracking-tight text-[#F8FAFC] lg:text-[50px] xl:text-[54px] ${
                  shouldPopScore ? 'kb-anim-score-pop' : ''
                }`}
              >
                {innings.totalRuns}
                <span className="text-[#A8B5C7]">/{innings.wickets}</span>
              </p>
              <p className="tabular-nums mt-1.5 text-xs font-medium text-[#A8B5C7] lg:text-sm">
                {innings.oversDisplay} / {state.config.oversPerInnings}.0 ov
              </p>
            </div>
          </div>

          {/* Subtle center divider */}
          <div className="h-14 w-px bg-white/[0.08]" aria-hidden="true" />

          {/* Opponent team */}
          <div className="flex items-center justify-between gap-3 lg:gap-4">
            <div className="flex min-w-0 items-center gap-2.5 lg:gap-3.5">
              <TeamCrest
                code={bowlingCode}
                color={bowlingColor}
                size={44}
                className="h-9 w-9 lg:h-11 lg:w-11"
              />
              <div className="min-w-0">
                <p className="whitespace-nowrap text-[15px] font-semibold tracking-tight text-[#F8FAFC]/85 lg:text-[20px]">
                  {innings.bowlingTeamName}
                </p>
                <p className="text-xs font-medium text-[#A8B5C7]">
                  {firstInnings ? `${bowlingCode} · 1st Innings` : `${bowlingCode} · Bowling`}
                </p>
              </div>
            </div>

            <div className="shrink-0 text-right">
              {firstInnings ? (
                <>
                  <p className="tabular-nums text-[28px] leading-none font-bold tracking-tight text-[#F8FAFC]/90 lg:text-[40px] xl:text-[42px]">
                    {firstInnings.totalRuns}
                    <span className="text-[#A8B5C7]">/{firstInnings.wickets}</span>
                  </p>
                  <p className="tabular-nums mt-1.5 text-xs text-[#A8B5C7] lg:text-sm">
                    {firstInnings.oversDisplay} ov
                  </p>
                </>
              ) : (
                <p className="text-sm font-medium text-[#A8B5C7]">Yet to bat</p>
              )}
            </div>
          </div>
        </div>

        {/* Mobile compact two-row team layout (no truncation of team names) */}
        <div className="mt-3 space-y-2.5 md:hidden">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <TeamCrest code={battingCode} color={battingColor} size={34} />
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-[15px] leading-tight font-bold text-[#F8FAFC]">
                  <span>{innings.battingTeamName}</span>
                  {!isCompleted && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: battingColor }}
                      aria-label="Currently batting"
                    />
                  )}
                </p>
              </div>
            </div>
            <div className="shrink-0 text-right tabular-nums">
              <p
                key={shouldPopScore ? `mob-score-${liveEvent.seq}` : 'mob-score-idle'}
                className={`inline-block origin-right text-[32px] leading-none font-extrabold tracking-tight text-[#F8FAFC] ${
                  shouldPopScore ? 'kb-anim-score-pop' : ''
                }`}
              >
                {innings.totalRuns}
                <span className="text-[#A8B5C7]">/{innings.wickets}</span>
              </p>
              <p className="mt-0.5 text-[12px] font-medium text-[#A8B5C7]">
                ({innings.oversDisplay} ov)
              </p>
            </div>
          </div>

          <div className="h-px bg-white/[0.06]" aria-hidden="true" />

          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <TeamCrest code={bowlingCode} color={bowlingColor} size={30} />
              <p className="text-[14px] leading-tight font-semibold text-[#F8FAFC]/80">
                {innings.bowlingTeamName}
              </p>
            </div>
            <div className="shrink-0 text-right tabular-nums">
              {firstInnings ? (
                <p className="text-lg leading-none font-bold text-[#F8FAFC]/85">
                  {firstInnings.totalRuns}
                  <span className="text-[#A8B5C7]">/{firstInnings.wickets}</span>
                  <span className="ml-1.5 text-[12px] font-normal text-[#A8B5C7]">
                    ({firstInnings.oversDisplay})
                  </span>
                </p>
              ) : (
                <p className="text-xs font-medium text-[#A8B5C7]">Yet to bat</p>
              )}
            </div>
          </div>
        </div>

        {/* Situation line + clean inline run rates (no excessive pills) */}
        <div className="mt-3.5 flex flex-col gap-1.5 border-t border-white/[0.08] pt-3 sm:flex-row sm:items-center sm:justify-between md:mt-5 md:pt-3.5">
          <p className="flex items-center gap-2 text-sm font-semibold text-[#F8FAFC] md:text-[15px]">
            {isCompleted && <Trophy className="h-4 w-4 shrink-0 text-[#FBBF24]" aria-hidden="true" />}
            <span>{situation}</span>
          </p>

          <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs md:text-[13px]">
            <div className="flex items-baseline gap-1.5">
              <dt className="text-[#A8B5C7]">CRR</dt>
              <dd className="tabular-nums font-bold text-[#F8FAFC]">
                {innings.runRate.toFixed(2)}
              </dd>
            </div>
            {isChase && (
              <>
                <div className="flex items-baseline gap-1.5">
                  <dt className="text-[#A8B5C7]">Target</dt>
                  <dd className="tabular-nums font-bold text-[#F8FAFC]">{state.target}</dd>
                </div>
                {!isCompleted && (
                  <div className="flex items-baseline gap-1.5">
                    <dt className="text-[#A8B5C7]">RRR</dt>
                    <dd className="tabular-nums font-bold text-[#FBBF24]">
                      {innings.requiredRunRate.toFixed(2)}
                    </dd>
                  </div>
                )}
              </>
            )}
          </dl>
        </div>

        {/* Thin meaningful progress bar (overs completed / chase target — NOT win probability) */}
        <div
          role="progressbar"
          aria-label={progressLabel}
          aria-valuenow={Math.round(progressPct)}
          aria-valuemin={0}
          aria-valuemax={100}
          className="mt-3 h-1 w-full overflow-hidden rounded-full bg-white/[0.08]"
        >
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{
              width: `${progressPct}%`,
              backgroundColor: isChase && !isCompleted ? battingColor : '#10B981',
            }}
          />
        </div>
      </div>
    </section>
  );
}
