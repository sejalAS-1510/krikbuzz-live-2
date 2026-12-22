export const TEAM_COLORS = Object.freeze({
  MUM: '#3B82F6',
  DEL: '#EF4444',
});

export const getTeamColor = (teamCode) => TEAM_COLORS[teamCode] || '#10B981';

export const buildPlayerMap = (matchState) => {
  const map = {};
  if (!matchState?.teams) {
    return map;
  }
  for (const team of Object.values(matchState.teams)) {
    for (const player of team.players || []) {
      map[player.id] = { ...player, teamCode: team.code, teamName: team.name };
    }
  }
  return map;
};

export const getDeliveryDisplay = (ball) => {
  if (!ball) {
    return {
      label: '',
      textLabel: 'Upcoming legal delivery',
      className: 'border-dashed border-white/[0.16] bg-transparent text-[#A8B5C7]',
      category: 'empty',
    };
  }

  if (ball.type === 'wicket' || ball.isWicket) {
    return {
      label: 'W',
      textLabel: 'Wicket',
      className: 'border-[#F43F5E]/60 bg-[#F43F5E]/22 text-[#FDA4AF]',
      category: 'wicket',
    };
  }

  if (ball.type === 'wide') {
    return {
      label: 'WD',
      textLabel: 'Wide, 1 extra run',
      className: 'border-[#FBBF24]/55 bg-[#FBBF24]/18 text-[#FDE68A]',
      category: 'extra',
    };
  }

  if (ball.type === 'no_ball') {
    const label = ball.batRuns > 0 ? `NB+${ball.batRuns}` : 'NB';
    return {
      label,
      textLabel: ball.batRuns > 0 ? `No-ball plus ${ball.batRuns} bat run(s)` : 'No-ball, 1 extra run',
      className: 'border-[#FBBF24]/55 bg-[#FBBF24]/18 text-[#FDE68A]',
      category: 'extra',
    };
  }

  if (ball.batRuns === 6) {
    return {
      label: '6',
      textLabel: 'Six runs',
      className: 'border-[#A78BFA]/60 bg-[#A78BFA]/22 text-[#DDD6FE]',
      category: 'boundary',
    };
  }

  if (ball.batRuns === 4) {
    return {
      label: '4',
      textLabel: 'Four runs',
      className: 'border-[#38BDF8]/60 bg-[#38BDF8]/20 text-[#7DD3FC]',
      category: 'boundary',
    };
  }

  if (ball.type === 'dot' || ball.batRuns === 0) {
    return {
      label: '•',
      textLabel: 'Dot ball',
      className: 'border-white/[0.12] bg-[#172235] text-[#A8B5C7]',
      category: 'dot',
    };
  }

  return {
    label: String(ball.batRuns),
    textLabel: `${ball.batRuns} ${ball.batRuns === 1 ? 'run' : 'runs'}`,
    className: 'border-[#10B981]/50 bg-[#10B981]/18 text-[#6EE7B7]',
    category: 'runs',
  };
};

export const formatDismissalText = (dismissal, playerMap) => {
  if (!dismissal) {
    return 'not out';
  }
  const bowlerName = playerMap[dismissal.bowlerId]?.name || dismissal.bowlerId;
  if (dismissal.type === 'caught') {
    const fielderName = dismissal.fielderId ? playerMap[dismissal.fielderId]?.name : null;
    return fielderName ? `c ${fielderName} b ${bowlerName}` : `c & b ${bowlerName}`;
  }
  return `b ${bowlerName}`;
};

export const getMatchSituation = (match) => {
  const state = match?.state;
  const innings = state?.currentInnings;
  if (!state || !innings) {
    return 'Match data is not available yet.';
  }

  if (state.status === 'completed' && state.result?.summary) {
    return state.result.summary;
  }

  if (innings.totalDeliveries === 0 && innings.inningsNumber === 1) {
    return `${innings.battingTeamName} to bat first against ${innings.bowlingTeamName}.`;
  }

  if (innings.inningsNumber === 2 && innings.remainingRuns !== null) {
    const runWord = innings.remainingRuns === 1 ? 'run' : 'runs';
    const ballWord = innings.remainingLegalBalls === 1 ? 'ball' : 'balls';
    return `${innings.battingTeamName} need ${innings.remainingRuns} ${runWord} from ${innings.remainingLegalBalls} ${ballWord}.`;
  }

  const maxLegalBalls = state.config.oversPerInnings * state.config.ballsPerOver;
  const ballsLeft = Math.max(0, maxLegalBalls - innings.legalBalls);
  return `1st innings in progress — ${ballsLeft} legal ${ballsLeft === 1 ? 'ball' : 'balls'} remaining.`;
};

/**
 * Generates deterministic sample answers strictly from the current match state.
 * Never calls an external LLM or invents facts outside the scorecard.
 */
export const buildSampleAskAnswer = (question, match) => {
  const q = (question || '').trim().toLowerCase();
  const state = match?.state;
  const innings = state?.currentInnings;

  if (!state || !innings) {
    return {
      text: 'No scorecard data is loaded yet to answer that question.',
      source: 'No match state available',
    };
  }

  const allInnings = [
    ...(state.completedInnings || []),
    ...(state.status !== 'completed' ? [innings] : []),
  ];

  // Top scorer across available innings
  if (q.includes('top scorer') || q.includes('most runs') || q.includes('highest')) {
    let best = null;
    for (const inn of allInnings) {
      for (const b of Object.values(inn.battingStats || {})) {
        if (b.ballsFaced === 0 && b.runs === 0) continue;
        if (!best || b.runs > best.runs || (b.runs === best.runs && b.ballsFaced < best.ballsFaced)) {
          best = { ...b, teamCode: inn.battingTeamCode };
        }
      }
    }
    if (!best) {
      return {
        text: 'No batter has scored any runs yet in this match.',
        source: 'Sample answer from preview scorecard',
      };
    }
    return {
      text: `${best.name} (${best.teamCode}) is the top scorer with ${best.runs} runs off ${best.ballsFaced} balls (${best.fours} fours, ${best.sixes} sixes, SR ${best.strikeRate.toFixed(2)}).`,
      source: 'Sample answer from preview scorecard',
    };
  }

  // Runs needed / chase equation
  if (q.includes('needed') || q.includes('need') || q.includes('target') || q.includes('win')) {
    if (state.status === 'completed' && state.result?.summary) {
      return {
        text: `The match is complete: ${state.result.summary}.`,
        source: 'Sample answer from preview scorecard',
      };
    }
    if (innings.inningsNumber === 2 && state.target !== null) {
      return {
        text: `${innings.battingTeamName} need ${innings.remainingRuns} runs from ${innings.remainingLegalBalls} legal balls to reach the target of ${state.target} (required run rate ${innings.requiredRunRate.toFixed(2)}).`,
        source: 'Sample answer from preview scorecard',
      };
    }
    return {
      text: `The target has not been set yet. ${innings.battingTeamName} are on ${innings.totalRuns}/${innings.wickets} after ${innings.oversDisplay} overs in the 1st innings.`,
      source: 'Sample answer from preview scorecard',
    };
  }

  // Most wickets
  if (q.includes('wicket')) {
    let best = null;
    for (const inn of allInnings) {
      for (const bw of Object.values(inn.bowlingStats || {})) {
        if (bw.wickets === 0) continue;
        if (!best || bw.wickets > best.wickets || (bw.wickets === best.wickets && bw.runsConceded < best.runsConceded)) {
          best = { ...bw, teamCode: inn.bowlingTeamCode };
        }
      }
    }
    if (!best) {
      return {
        text: 'No wickets have fallen yet in this match.',
        source: 'Sample answer from preview scorecard',
      };
    }
    return {
      text: `${best.name} (${best.teamCode}) leads the wicket chart with ${best.wickets} ${best.wickets === 1 ? 'wicket' : 'wickets'} for ${best.runsConceded} runs in ${best.overs} overs (econ ${best.economyRate.toFixed(2)}).`,
      source: 'Sample answer from preview scorecard',
    };
  }

  // Default concise scorecard summary
  return {
    text: `${getMatchSituation(match)} Current score: ${innings.battingTeamCode} ${innings.totalRuns}/${innings.wickets} (${innings.oversDisplay} overs, RR ${innings.runRate.toFixed(2)}). Try asking who is the top scorer, how many runs are needed, or who took the most wickets.`,
    source: 'Sample answer from preview scorecard',
  };
};

/**
 * Generates concise, deterministic factual ball-by-ball text strictly from
 * persisted delivery fields. Avoids repeating the bowler-to-batter header
 * and never invents facts or poses as AI commentary.
 */
export const formatBallCommentary = (ball, playerMap = {}) => {
  if (!ball) {
    return '';
  }

  const freeHitTag = ball.isFreeHit ? ' (Free hit)' : '';

  if (ball.type === 'wide') {
    return `Wide — 1 extra.${freeHitTag}`;
  }

  if (ball.type === 'no_ball') {
    const batPart =
      ball.batRuns > 0
        ? ` + ${ball.batRuns} off the bat`
        : '';
    return `No-ball — 1 extra${batPart}. Free hit next.`;
  }

  if (ball.type === 'wicket' || ball.isWicket) {
    const fielderName = ball.dismissal?.fielderId
      ? playerMap[ball.dismissal.fielderId]?.name || ball.dismissal.fielderId
      : null;
    if (ball.dismissal?.type === 'caught') {
      return `OUT! Caught${fielderName ? ` by ${fielderName}` : ''}.`;
    }
    return 'OUT! Bowled.';
  }

  if (ball.type === 'dot' || ball.batRuns === 0) {
    return `Dot ball, no run.${freeHitTag}`;
  }

  if (ball.batRuns === 4) {
    return `FOUR — 4 runs.${freeHitTag}`;
  }

  if (ball.batRuns === 6) {
    return `SIX — 6 runs.${freeHitTag}`;
  }

  if (ball.batRuns === 1) {
    return `Single — 1 run.${freeHitTag}`;
  }

  return `${ball.batRuns} runs.${freeHitTag}`;
};
