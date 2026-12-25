import { EventEmitter } from 'node:events';
import Ball from '../../models/Ball.js';
import InningsSummary from '../../models/InningsSummary.js';
import Match from '../../models/Match.js';
import { getCloudflareConfig, runCloudflareAI } from './cloudflareClient.js';
import {
  CLOUDFLARE_FREE_NEURONS_PER_DAY,
  DELIVERIES_PER_DAY_AT_2500MS,
  calculateRawNeurons,
} from './commentaryService.js';

export const SUMMARY_MAX_TOKENS = 120;
export const SUMMARY_TEMPERATURE = 0.15;
export const SUMMARY_TIMEOUT_MS = 15_000;
export const SUMMARY_MAX_RETRIES = 1; // 2 total attempts max
export const INNINGS_PER_DAY_ESTIMATE = Math.round(DELIVERIES_PER_DAY_AT_2500MS / 30); // ~1,152 inn/day at 30 balls/inn

const SUMMARY_SYSTEM_PROMPT = [
  'You are a concise cricket innings summarizer.',
  'Return strict JSON only: {"summary":"...","highlightIds":["id1","id2","id3"]}.',
  'Rules:',
  '- "summary": copy exactly ONE supplied summary option, without its label. Prefer the outcome when available.',
  '- Use ONLY numbers and player names present in the provided facts. Add zero new facts, predictions, or shot descriptions.',
  '- "highlightIds": choose EXACTLY 3 DISTINCT ids from the provided facts list.',
].join('\n');

const SPECULATIVE_PATTERN =
  /\b(will win|going to win|likely to|next match|weather|pitch condition|crowd|stadium|history|career|momentum shifts|easy win|guaranteed|prediction|forecast)\b/i;

const sanitizeReason = (error) => {
  const raw = error?.aiReason || error?.reason || error?.name || 'generation_failed';
  return String(raw).replace(/[^a-zA-Z0-9_:-]/g, '').slice(0, 64) || 'generation_failed';
};

const plural = (n, singular, pluralForm = `${singular}s`) =>
  `${n} ${n === 1 ? singular : pluralForm}`;

/**
 * Extracts strictly authoritative completed-innings facts from Match state
 * (plus optional persisted Ball records to identify the most productive over).
 * Guarantees at least 3 distinct, factual highlight candidates even for short,
 * wicketless, or low-scoring innings.
 */
export const extractInningsFacts = (matchDoc, inningsNumber, balls = []) => {
  const state = matchDoc?.state;
  if (!state || (inningsNumber !== 1 && inningsNumber !== 2)) {
    return null;
  }

  const innings =
    (Array.isArray(state.completedInnings)
      ? state.completedInnings.find((i) => i?.inningsNumber === inningsNumber)
      : null) ||
    (state.currentInnings?.inningsNumber === inningsNumber && state.currentInnings.status === 'completed'
      ? state.currentInnings
      : null);

  if (!innings) {
    return null;
  }

  const battingName = innings.battingTeamName || 'Batting team';
  const battingCode = innings.battingTeamCode || '';
  const bowlingName = innings.bowlingTeamName || 'Bowling team';
  const totalRuns = innings.totalRuns ?? 0;
  const wickets = innings.wickets ?? 0;
  const overs = innings.oversDisplay || '0.0';
  const runRate = Number.isFinite(innings.runRate) ? innings.runRate.toFixed(2) : '0.00';
  const maxOvers = state.config?.oversPerInnings || 5;
  const maxWickets = state.config?.maxWickets || 10;

  let completionText = 'Innings completed';
  if (wickets >= maxWickets) {
    completionText = `${battingName} were bowled out for ${totalRuns} in ${overs} overs`;
  } else if (inningsNumber === 2 && state.target !== null && totalRuns >= state.target) {
    completionText = `${battingName} chased down the target of ${state.target} with ${totalRuns}/${wickets} in ${overs} overs`;
  } else {
    completionText = `${battingName} finished on ${totalRuns}/${wickets} in ${overs} overs (RR ${runRate})`;
  }

  const candidates = [];
  const participatedPlayers = new Set();

  // 1. Top batter (only if runs > 0)
  const batters = Object.values(innings.battingStats || {}).filter((b) => b && (b.ballsFaced > 0 || b.runs > 0 || b.isOut));
  for (const b of batters) {
    if (b.name) participatedPlayers.add(b.name);
  }
  const scoringBatters = batters
    .filter((b) => b.runs > 0)
    .sort((a, b) => b.runs - a.runs || a.ballsFaced - b.ballsFaced || String(a.name).localeCompare(String(b.name)));
  if (scoringBatters.length > 0) {
    const top = scoringBatters[0];
    const sr = Number.isFinite(top.strikeRate) ? top.strikeRate.toFixed(1) : '0.0';
    candidates.push({
      id: 'top_batter',
      text: `${top.name} top-scored with ${plural(top.runs, 'run')} off ${plural(top.ballsFaced, 'ball')} (SR ${sr}).`,
    });
  }

  // 2. Leading wicket-taker (only if wickets > 0)
  const bowlers = Object.values(innings.bowlingStats || {}).filter((bw) => bw && (bw.legalBalls > 0 || bw.runsConceded > 0 || bw.wickets > 0));
  for (const bw of bowlers) {
    if (bw.name) participatedPlayers.add(bw.name);
  }
  const wicketBowlers = bowlers
    .filter((bw) => bw.wickets > 0)
    .sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded || String(a.name).localeCompare(String(b.name)));
  if (wicketBowlers.length > 0) {
    const best = wicketBowlers[0];
    candidates.push({
      id: 'leading_bowler',
      text: `${best.name} led the bowling for ${bowlingName} with ${plural(best.wickets, 'wicket')} for ${plural(best.runsConceded, 'run')} in ${best.overs} overs.`,
    });
  }

  // 3. Boundaries scored (only if fours + sixes > 0)
  const totalFours = batters.reduce((acc, b) => acc + (b.fours || 0), 0);
  const totalSixes = batters.reduce((acc, b) => acc + (b.sixes || 0), 0);
  if (totalFours + totalSixes > 0) {
    candidates.push({
      id: 'boundaries',
      text: `${battingName} hit ${plural(totalFours, 'four')} and ${plural(totalSixes, 'six', 'sixes')} during the innings.`,
    });
  }

  // 4. Most productive over (from persisted balls when available)
  if (Array.isArray(balls) && balls.length > 0) {
    const runsByOver = new Map();
    for (const ball of balls) {
      if (ball?.inningsNumber !== inningsNumber) continue;
      const ov = ball.overNumber;
      if (!Number.isInteger(ov)) continue;
      runsByOver.set(ov, (runsByOver.get(ov) || 0) + (ball.totalRuns || 0));
    }
    const rankedOvers = [...runsByOver.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    if (rankedOvers.length > 0 && rankedOvers[0][1] > 0) {
      const [overNum, overRuns] = rankedOvers[0];
      candidates.push({
        id: 'best_over',
        text: `Over ${overNum} was the highest-scoring over with ${plural(overRuns, 'run')}.`,
      });
    }
  }

  // 5. Extras (only if total extras > 0)
  const extrasTotal = innings.extras?.total || 0;
  if (extrasTotal > 0) {
    const wides = innings.extras?.wides || 0;
    const noBalls = innings.extras?.noBalls || 0;
    candidates.push({
      id: 'extras',
      text: `${plural(extrasTotal, 'extra')} conceded (${plural(wides, 'wide')}, ${plural(noBalls, 'no-ball')}).`,
    });
  }

  // 6. Most economical bowler (min 6 legal balls; great for tight/low-scoring innings)
  const qualifyingBowlers = bowlers
    .filter((bw) => bw.legalBalls >= 6)
    .sort((a, b) => a.economyRate - b.economyRate || b.legalBalls - a.legalBalls || String(a.name).localeCompare(String(b.name)));
  if (qualifyingBowlers.length > 0) {
    const econ = qualifyingBowlers[0];
    candidates.push({
      id: 'economy_bowler',
      text: `${econ.name} recorded the best economy at ${econ.economyRate.toFixed(2)} (${plural(econ.runsConceded, 'run')} in ${econ.overs} overs).`,
    });
  }

  // 7. Guaranteed authoritative innings total & run rate fallback (ensures >= 3 distinct highlights)
  candidates.push({
    id: 'innings_total',
    text: `${battingCode || battingName} posted ${totalRuns}/${wickets} in ${overs} of ${maxOvers} overs (run rate ${runRate}).`,
  });

  if (candidates.length < 3) {
    candidates.push({
      id: 'innings_context',
      text:
        inningsNumber === 1
          ? `${bowlingName} will chase a target of ${totalRuns + 1} in the second innings.`
          : state.result?.summary || `${battingName} ended on ${totalRuns}/${wickets} chasing ${state.target ?? totalRuns}.`,
    });
  }

  if (candidates.length < 3) {
    candidates.push({
      id: 'bowling_summary',
      text: `${bowlingName} conceded ${plural(totalRuns, 'run')} and took ${plural(wickets, 'wicket')} in ${overs} overs.`,
    });
  }

  // Collect every squad name so validator can catch uninvolved/hallucinated players
  const allSquadNames = [];
  for (const team of Object.values(state.teams || {})) {
    for (const p of team.players || []) {
      if (p?.name) allSquadNames.push(p.name);
    }
  }

  const target = inningsNumber === 1 ? totalRuns + 1 : state.target ?? null;

  return {
    matchId: matchDoc.matchId,
    cycleId: matchDoc.cycleId,
    inningsNumber,
    battingTeamName: battingName,
    battingTeamCode: battingCode,
    bowlingTeamName: bowlingName,
    totalRuns,
    wickets,
    overs,
    runRate,
    target,
    completionText,
    resultSummary: inningsNumber === 2 ? state.result?.summary || null : null,
    candidates,
    participatedPlayers: [...participatedPlayers],
    allSquadNames,
  };
};

const extractAllowedNumbers = (facts) => {
  const allowed = new Set(['0', '1', '2', '3', '4', '5', '6', '10']);
  const sourceText = [
    facts.completionText,
    String(facts.totalRuns),
    String(facts.wickets),
    facts.overs,
    facts.runRate,
    facts.target !== null ? String(facts.target) : '',
    facts.resultSummary || '',
    ...facts.candidates.map((c) => c.text),
  ].join(' ');

  for (const match of sourceText.matchAll(/\d+(?:\.\d+)?/g)) {
    allowed.add(match[0]);
    if (match[0].includes('.')) {
      allowed.add(String(Number(match[0])));
      allowed.add(match[0].split('.')[0]);
    }
  }
  return allowed;
};

// Accept whole claims only. A team total must never become a batter's score.
export const summaryOptions = (facts) => {
  const outcome = facts.resultSummary?.replace(/[.]+$/, '');
  const score = facts.battingTeamName + ' posted ' + facts.totalRuns + '/' + facts.wickets
    + ' in ' + facts.overs + ' overs during the ' + (facts.inningsNumber === 1 ? 'first' : 'second') + ' innings.';
  return [facts.completionText + (outcome ? ' — ' + outcome : '') + '.', score];
};

const parseJsonObject = (rawText) => {
  const trimmed = String(rawText || '').trim();
  const withoutFence = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = withoutFence.indexOf('{');
  const end = withoutFence.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    return null;
  }
  try {
    return JSON.parse(withoutFence.slice(start, end + 1));
  } catch {
    return null;
  }
};

/**
 * Strictly validates LLM-returned JSON against authoritative innings facts.
 * Highlight strings are ALWAYS rendered from the server's candidate map using
 * the LLM's validated `highlightIds` — making fabricated highlight stats impossible.
 */
export const validateInningsSummaryOutput = (rawText, facts) => {
  const parsed = parseJsonObject(rawText);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, reason: 'invalid_json' };
  }

  const rawIds = parsed.highlightIds;
  if (!Array.isArray(rawIds) || rawIds.length !== 3) {
    return { valid: false, reason: 'invalid_highlight_count' };
  }

  const candidateMap = new Map(facts.candidates.map((c) => [c.id, c.text]));
  const seen = new Set();
  const highlights = [];
  for (const id of rawIds) {
    if (typeof id !== 'string' || !candidateMap.has(id) || seen.has(id)) {
      return { valid: false, reason: 'invalid_highlight_id' };
    }
    seen.add(id);
    highlights.push(candidateMap.get(id));
  }

  const summary = typeof parsed.summary === 'string'
    ? parsed.summary.replace(/\s+/g, ' ').trim()
    : '';
  if (summary.length < 18 || summary.length > 260) {
    return { valid: false, reason: 'invalid_summary_length' };
  }
  if (SPECULATIVE_PATTERN.test(summary)) {
    return { valid: false, reason: 'speculative_content' };
  }

  // Reject any number in summary not present in authoritative innings facts
  const allowedNumbers = extractAllowedNumbers(facts);
  for (const match of summary.matchAll(/\d+(?:\.\d+)?/g)) {
    const token = match[0];
    const normalized = token.includes('.') ? String(Number(token)) : token;
    if (!allowedNumbers.has(token) && !allowedNumbers.has(normalized)) {
      return { valid: false, reason: 'ungrounded_number' };
    }
  }

  // Reject any squad player who did NOT participate in this completed innings
  const participated = new Set(facts.participatedPlayers.map((n) => n.toLowerCase()));
  const summaryLower = summary.toLowerCase();
  for (const name of facts.allSquadNames || []) {
    if (!participated.has(name.toLowerCase()) && summaryLower.includes(name.toLowerCase())) {
      return { valid: false, reason: 'uninvolved_player' };
    }
  }

  const approved = summaryOptions(facts).find((option) =>
    option.replace(/[.]$/, '').toLowerCase() === summary.replace(/[.]$/, '').toLowerCase()
  );
  if (!approved) return { valid: false, reason: 'ungrounded_claim' };

  return {
    valid: true,
    summary: approved,
    highlights,
    highlightIds: [...seen],
    reason: null,
  };
};

export const estimateDailyInningsSummaryNeurons = (usage, inningsPerDay = INNINGS_PER_DAY_ESTIMATE) => {
  const perCall = calculateRawNeurons({
    promptTokens: usage?.promptTokens || 0,
    completionTokens: usage?.completionTokens || 0,
  });
  const dailyNeurons = Number((perCall * inningsPerDay).toFixed(2));
  return {
    neuronsPerInnings: Number(perCall.toFixed(6)),
    inningsPerDay,
    estimatedDailyNeurons: dailyNeurons,
    freeTierDailyNeurons: CLOUDFLARE_FREE_NEURONS_PER_DAY,
    percentOfFreeTier: Number(((dailyNeurons / CLOUDFLARE_FREE_NEURONS_PER_DAY) * 100).toFixed(2)),
  };
};

export const buildSummaryUserPrompt = (facts) => {
  const lines = [
    `Innings ${facts.inningsNumber}: ${facts.completionText}.`,
    facts.resultSummary ? `Result: ${facts.resultSummary}.` : null,
    ...summaryOptions(facts).map((line) => 'Summary option: ' + line),
    'Facts (pick EXACTLY 3 distinct ids):',
    ...facts.candidates.map((c) => `- ${c.id}: ${c.text}`),
  ].filter(Boolean);
  return lines.join('\n');
};

/**
 * Generates and validates an AI innings summary + 3 authoritative highlights.
 */
export const generateInningsSummary = async (
  facts,
  { aiRunner = runCloudflareAI, timeoutMs = SUMMARY_TIMEOUT_MS, config = undefined } = {}
) => {
  const aiResult = await aiRunner({
    messages: [
      { role: 'system', content: SUMMARY_SYSTEM_PROMPT },
      { role: 'user', content: buildSummaryUserPrompt(facts) },
    ],
    maxTokens: SUMMARY_MAX_TOKENS,
    temperature: SUMMARY_TEMPERATURE,
    timeoutMs,
    config,
  });

  const validated = validateInningsSummaryOutput(aiResult.text, facts);
  const estimatedNeurons = aiResult.usage
    ? Number(calculateRawNeurons(aiResult.usage).toFixed(6))
    : null;

  return {
    ...validated,
    model: aiResult.model || null,
    usage: aiResult.usage || null,
    estimatedNeurons,
    rawLength: aiResult.text?.length || 0,
  };
};

export const serializeInningsSummary = (doc) => {
  if (!doc) return null;
  return {
    matchId: doc.matchId,
    cycleId: doc.cycleId,
    inningsNumber: doc.inningsNumber,
    status: doc.status,
    summary: doc.status === 'ready' ? doc.summary : null,
    highlights: doc.status === 'ready' ? doc.highlights : [],
    model: doc.status === 'ready' ? doc.model : null,
    generatedAt: doc.generatedAt instanceof Date ? doc.generatedAt.toISOString() : doc.generatedAt || null,
  };
};

/**
 * Non-blocking worker that generates one persisted AI summary per completed
 * `(matchId, cycleId, inningsNumber)` and emits `innings_summary` events for
 * WebSocket broadcast. Never delays live scoring or ball fan-out.
 */
export class InningsSummaryWorker extends EventEmitter {
  constructor({
    aiRunner = runCloudflareAI,
    isConfigured = () => getCloudflareConfig().configured,
    maxRetries = SUMMARY_MAX_RETRIES,
    timeoutMs = SUMMARY_TIMEOUT_MS,
  } = {}) {
    super();
    this.aiRunner = aiRunner;
    this.isConfigured = isConfigured;
    this.maxRetries = maxRetries;
    this.timeoutMs = timeoutMs;
    this.inFlightKeys = new Set();
    this.activePromises = new Set();
    this.stopped = false;
  }

  onSummaryReady(listener) {
    this.on('summary', listener);
    return () => this.off('summary', listener);
  }

  emitSummary(payload) {
    for (const listener of this.listeners('summary')) {
      try {
        listener(payload);
      } catch (err) {
        console.warn('[InningsSummary] Listener error:', sanitizeReason(err));
      }
    }
  }

  /**
   * Fire-and-forget entry point invoked strictly AFTER a completed-innings ball
   * commits and broadcasts over WebSocket.
   */
  schedule(committed) {
    if (this.stopped) return false;
    const ball = committed?.ball;
    const matchDoc = committed?.match;
    if (!ball?.isInningsComplete || !matchDoc?.matchId || !Number.isInteger(ball.cycleId)) {
      return false;
    }

    const inningsNumber = ball.inningsNumber;
    const key = `${matchDoc.matchId}:${ball.cycleId}:${inningsNumber}`;
    if (this.inFlightKeys.has(key)) {
      return false;
    }

    this.inFlightKeys.add(key);
    const task = this.#process(matchDoc, inningsNumber)
      .catch((err) => {
        console.warn('[InningsSummary] Worker error:', sanitizeReason(err));
      })
      .finally(() => {
        this.inFlightKeys.delete(key);
        this.activePromises.delete(task);
      });
    this.activePromises.add(task);
    return true;
  }

  async generateNow(matchDoc, inningsNumber) {
    if (!matchDoc?.matchId || !Number.isInteger(matchDoc.cycleId)) {
      return null;
    }
    return this.#process(matchDoc, inningsNumber);
  }

  async #process(matchDoc, inningsNumber) {
    const matchId = matchDoc.matchId;
    const cycleId = matchDoc.cycleId;

    // 1. Idempotently reserve the unique `(matchId, cycleId, inningsNumber)` document
    let record;
    try {
      record = await InningsSummary.findOneAndUpdate(
        { matchId, cycleId, inningsNumber },
        {
          $setOnInsert: {
            matchId,
            cycleId,
            inningsNumber,
            status: this.isConfigured() ? 'pending' : 'failed',
            summary: null,
            highlights: [],
            attempts: 0,
            lastErrorReason: this.isConfigured() ? null : 'missing_credentials',
          },
        },
        { upsert: true, returnDocument: 'after' }
      ).lean();
    } catch (err) {
      if (err?.code === 11000) {
        return InningsSummary.findOne({ matchId, cycleId, inningsNumber }).lean();
      }
      throw err;
    }

    if (record.status === 'ready') {
      return record;
    }

    if (!this.isConfigured()) {
      return record;
    }

    // Notify connected clients that generation is in progress
    this.emitSummary(serializeInningsSummary({ ...record, status: 'pending' }));

    // Load persisted balls for this innings to compute the exact most productive over
    let inningsBalls = [];
    try {
      inningsBalls = await Ball.find({ matchId, cycleId, inningsNumber })
        .select('inningsNumber overNumber totalRuns')
        .sort({ seq: 1 })
        .lean();
    } catch {
      inningsBalls = [];
    }

    const facts = extractInningsFacts(matchDoc, inningsNumber, inningsBalls);
    if (!facts) {
      const failed = await InningsSummary.findOneAndUpdate(
        { matchId, cycleId, inningsNumber, status: { $ne: 'ready' } },
        { $set: { status: 'failed', lastErrorReason: 'missing_innings_data' } },
        { returnDocument: 'after' }
      ).lean();
      if (failed) this.emitSummary(serializeInningsSummary(failed));
      return failed;
    }

    let lastReason = 'generation_failed';
    let lastUsage = null;
    let lastNeurons = null;

    for (let attempt = 1; attempt <= this.maxRetries + 1; attempt += 1) {
      try {
        const result = await generateInningsSummary(facts, {
          aiRunner: this.aiRunner,
          timeoutMs: this.timeoutMs,
        });
        lastUsage = result.usage || lastUsage;
        lastNeurons = result.estimatedNeurons ?? lastNeurons;

        if (result.valid) {
          const saved = await InningsSummary.findOneAndUpdate(
            { matchId, cycleId, inningsNumber },
            {
              $set: {
                status: 'ready',
                summary: result.summary,
                highlights: result.highlights,
                model: result.model,
                usage: result.usage,
                estimatedNeurons: result.estimatedNeurons,
                attempts: attempt,
                lastErrorReason: null,
                generatedAt: new Date(),
              },
            },
            { returnDocument: 'after' }
          ).lean();

          if (saved) {
            this.emitSummary(serializeInningsSummary(saved));
          }
          return saved;
        }

        lastReason = result.reason || 'invalid_output';
      } catch (err) {
        lastReason = sanitizeReason(err);
      }

      if (attempt <= this.maxRetries) {
        await new Promise((r) => setTimeout(r, 350 * attempt));
      }
    }

    const failed = await InningsSummary.findOneAndUpdate(
      { matchId, cycleId, inningsNumber, status: { $ne: 'ready' } },
      {
        $set: {
          status: 'failed',
          attempts: this.maxRetries + 1,
          usage: lastUsage,
          estimatedNeurons: lastNeurons,
          lastErrorReason: lastReason,
        },
      },
      { returnDocument: 'after' }
    ).lean();

    if (failed) {
      this.emitSummary(serializeInningsSummary(failed));
    }
    return failed;
  }

  async waitForIdle(timeoutMs = 3000) {
    if (this.activePromises.size === 0) return;
    let timer = null;
    await Promise.race([
      Promise.allSettled([...this.activePromises]),
      new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
    if (timer) clearTimeout(timer);
  }

  async stop() {
    this.stopped = true;
    await this.waitForIdle(2000);
  }
}

export const inningsSummaryWorker = new InningsSummaryWorker();
export const onInningsSummaryReady = (listener) => inningsSummaryWorker.onSummaryReady(listener);

/**
 * Loads current-cycle summaries plus the most recent previous completed cycle's
 * 2nd-innings summary so users can still read it right after automatic looping.
 */
export const getMatchInningsSummaries = async (matchId) => {
  const matchDoc = await Match.findOne({ matchId }).select('matchId cycleId').lean();
  if (!matchDoc) {
    return null;
  }

  const currentDocs = await InningsSummary.find({
    matchId,
    cycleId: matchDoc.cycleId,
  })
    .sort({ inningsNumber: 1 })
    .lean();

  const previousInn2 = await InningsSummary.findOne({
    matchId,
    cycleId: { $lt: matchDoc.cycleId },
    inningsNumber: 2,
    status: 'ready',
  })
    .sort({ cycleId: -1 })
    .lean();

  return {
    matchId: matchDoc.matchId,
    cycleId: matchDoc.cycleId,
    summaries: currentDocs.map(serializeInningsSummary),
    previousMatchSummary: previousInn2 ? serializeInningsSummary(previousInn2) : null,
  };
};
