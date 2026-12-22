import { runCloudflareAI } from './cloudflareClient.js';

// Bump version whenever template prompt, placeholders, or validator rules change
// to invalidate incompatible cached entries cleanly without manual DB wipes.
export const COMMENTARY_CACHE_VERSION = 'v7';

export const COMMENTARY_MAX_TOKENS = 28;
export const COMMENTARY_TEMPERATURE = 0.25;
export const TEMPLATE_TIMEOUT_MS = 20_000;
export const TEMPLATE_MIN_WORDS = 3;
export const TEMPLATE_MAX_WORDS = 16;
export const TEMPLATE_MAX_CHARS = 110;
export const COMMENTARY_MAX_CHARS = 180;
export const COMMENTARY_MIN_WORDS = 3;
export const COMMENTARY_MAX_WORDS = 24;

// Official free-tier math for @cf/ibm-granite/granite-4.0-h-micro
export const CLOUDFLARE_FREE_NEURONS_PER_DAY = 10_000;
export const DELIVERIES_PER_DAY_AT_2500MS = 34_560;
export const INPUT_NEURONS_PER_MILLION = 1_542;
export const OUTPUT_NEURONS_PER_MILLION = 10_158;
export const COMMENTARY_TARGET_DAILY_NEURONS = 7_500;

export const TEMPLATE_SYSTEM_PROMPT = [
  'You write one concise, natural cricket commentary sentence template (4-12 words).',
  'Use ONLY the approved placeholders listed for the event.',
  'Never invent match predictions, no-ball causes (overstep/front foot/height), physical actions, shot types, fielding positions, speed, weather, emotions, or extra facts.',
  'Output ONLY the template sentence with no quotes, labels, or explanations.',
].join(' ');

// Legacy constant kept for backwards compatibility with existing unit imports
export const COMMENTARY_SYSTEM_PROMPT =
  'Write one lively cricket commentary sentence of 4-8 words. Paraphrase the event. Preserve all facts. Add no new facts, scores, overs, names, speed, or shot types.';

const WRITTEN_NUMBER_VALUES = Object.freeze({
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
  hundred: 100,
  thousand: 1000,
  single: 1,
  double: 2,
  triple: 3,
});

const WRITTEN_NUMBER_REGEX = new RegExp(
  `\\b(${Object.keys(WRITTEN_NUMBER_VALUES).join('|')})\\b`,
  'gi'
);

// Targeted few-shot specifications for each of the 11 reusable base outcomes
export const BASE_KEY_SPECS = Object.freeze({
  dot: {
    description: 'dot ball (zero runs scored)',
    allowedPlaceholders: ['{batter}', '{bowler}'],
    requiredPlaceholders: [],
    allowedNumbers: new Set([0]),
    examples: [
      'A dot ball from {bowler}.',
      '{bowler} keeps {batter} scoreless.',
      'No runs off this dot ball from {bowler}.',
    ],
  },
  runs_1: {
    description: 'single (1 run) scored by {batter}',
    allowedPlaceholders: ['{batter}', '{bowler}'],
    requiredPlaceholders: ['{batter}'],
    allowedNumbers: new Set([1]),
    examples: [
      '{batter} picks up a single.',
      'One run added by {batter}.',
      '{batter} takes a single off {bowler}.',
    ],
  },
  runs_2: {
    description: 'two runs scored by {batter}',
    allowedPlaceholders: ['{batter}', '{bowler}'],
    requiredPlaceholders: ['{batter}'],
    allowedNumbers: new Set([2]),
    examples: [
      '{batter} adds two runs.',
      'Two runs taken by {batter}.',
      '{batter} collects two runs off {bowler}.',
    ],
  },
  runs_3: {
    description: 'three runs scored by {batter}',
    allowedPlaceholders: ['{batter}', '{bowler}'],
    requiredPlaceholders: ['{batter}'],
    allowedNumbers: new Set([3]),
    examples: [
      'Three runs for {batter}.',
      '{batter} collects three runs.',
      'Three runs added by {batter} off {bowler}.',
    ],
  },
  runs_4: {
    description: 'FOUR (4 runs, boundary) scored by {batter} off {bowler}',
    allowedPlaceholders: ['{batter}', '{bowler}'],
    requiredPlaceholders: ['{batter}'],
    allowedNumbers: new Set([4]),
    examples: [
      'FOUR! A boundary for {batter}.',
      '{batter} scores a boundary for four.',
      'Four runs for {batter} off {bowler}.',
    ],
  },
  runs_6: {
    description: 'SIX (6 runs, maximum) scored by {batter} off {bowler}',
    allowedPlaceholders: ['{batter}', '{bowler}'],
    requiredPlaceholders: ['{batter}'],
    allowedNumbers: new Set([6]),
    examples: [
      'SIX! Maximum for {batter}.',
      '{batter} hits a six off {bowler}.',
      'Six runs added by {batter}.',
    ],
  },
  wicket_bowled: {
    description: 'wicket where {bowler} bowls {batter}',
    allowedPlaceholders: ['{batter}', '{bowler}'],
    requiredPlaceholders: ['{batter}'],
    allowedNumbers: new Set([0, 1]),
    examples: [
      '{bowler} bowls {batter}!',
      '{batter} is bowled by {bowler}!',
      'OUT! {batter} is bowled!',
    ],
  },
  wicket_caught: {
    description: 'wicket where {batter} is caught by {fielder} off {bowler}',
    allowedPlaceholders: ['{batter}', '{bowler}', '{fielder}'],
    requiredPlaceholders: ['{batter}', '{fielder}'],
    allowedNumbers: new Set([0, 1]),
    examples: [
      'OUT! {batter} is caught by {fielder}.',
      'WICKET! {fielder} catches {batter} off {bowler}.',
      'Caught by {fielder}! {batter} is out.',
    ],
  },
  wide: {
    description: 'wide delivery by {bowler} adding 1 extra run',
    allowedPlaceholders: ['{batter}', '{bowler}', '{extraRuns}'],
    requiredPlaceholders: ['{bowler}'],
    allowedNumbers: new Set([1]),
    examples: [
      'A wide from {bowler} adds one extra.',
      'Wide ball by {bowler}, one extra run.',
      '{bowler} bowls a wide for one extra.',
    ],
  },
  no_ball_0: {
    description: 'no-ball delivery by {bowler} adding 1 team extra run (do not mention cause or free hit)',
    allowedPlaceholders: ['{bowler}', '{extraRuns}'],
    requiredPlaceholders: ['{bowler}'],
    allowedNumbers: new Set([1]),
    examples: [
      'No-ball from {bowler}, one extra run.',
      'A no-ball by {bowler} adds one extra.',
      '{bowler} concedes a no-ball for one extra.',
    ],
  },
  no_ball_runs: {
    description: 'no-ball with {batRuns} off the bat and {totalRuns} total (do not mention cause or free hit)',
    allowedPlaceholders: ['{batter}', '{bowler}', '{batRuns}', '{extraRuns}', '{totalRuns}'],
    requiredPlaceholders: ['{batRuns}', '{totalRuns}'],
    allowedNumbers: new Set([1]),
    examples: [
      'No-ball! {batRuns} off the bat, {totalRuns} in total.',
      '{batter} gets {batRuns} off a no-ball, {totalRuns} total.',
      'No-ball from {bowler}, {batRuns} bat and {totalRuns} total.',
    ],
  },
});

// Patterns forbidden in ALL generated commentary and templates
const FORBIDDEN_HALLUCINATION_PATTERNS = [
  // Cumulative scoreboard, overs, and match-situation claims
  /\b(overs?|innings?|target|chase|chasing|scoreboard|run\s*rate|required\s*rate|wickets?\s+down|all\s*out)\b/i,
  /\b\d+\s*\/\s*\d+\b/,
  /\b\d+\.\d+\b/,
  // Invented player counts (e.g. "3 batsmen score")
  /\b(?:two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:batsm[ae]n|batters?|players?|bowlers?|fielders?)\b/i,
  // Unsupported match predictions & unrelated emotional expressions
  /\b(victory\s+in\s+sight|game\s+over|match\s+(?:is\s+)?over|sealed\s+the\s+win|winning\s+moment|unstoppable|destiny|miracle|bliss|stale\s+silence|stunned\s+silence|pin[- ]?drop|goosebumps|thriller|heartbreak|pure\s+gold|glory|drama|electric\s+atmosphere|dominating|champion|championship)\b/i,
  // Invented no-ball causes (not present in ball data)
  /\b(overstep(?:s|ped|ping)?|front\s+foot|back\s+foot|waist[- ]?high|above\s+waist|beamer|foot\s+fault|line\s+fault|illegal\s+height|height\s+limit|crease\s+fault)\b/i,
  // Speed / physical / bowler-type descriptors
  /\b(fast\s+bowler|pacer|seamer|spinner|off[- ]?spinner|leg[- ]?spinner|express\s+pace|blistering|fiery|lightning\s+quick|slow\s+ball|slower\s+ball|rapid\s+delivery|high\s+speed|quick\s+delivery|bowler\s+speed)\b/i,
  /\b\d+(?:\.\d+)?\s*(?:kph|km\/h|kmph|mph|meters|metres|yards|m)\b/i,
  // Shot types / delivery techniques
  /\b(cover drive|straight drive|on drive|off drive|pull shot|hook shot|cut shot|square cut|late cut|upper cut|sweep|reverse sweep|slog|flick|glance|lofted|scoop|ramp|switch hit|helicopter|straight hit|big hit|pull|hook|drive|cut)\b/i,
  /\b(yorker|bouncer|full toss|googly|doosra|carrom ball|inswinger|outswinger|short ball|good length|half volley|on the pads|outside off|down leg|outside edge|inside edge|top edge|thick edge|thin edge|off stump|leg stump|middle stump|stumps? shattered|edge[ds]?|nick)\b/i,
  // Fielding positions / venue / crowd / weather
  /\b(mid-off|mid-on|mid-wicket|midwicket|long-off|long-on|fine leg|square leg|third man|deep cover|extra cover|through covers|cow corner|silly point|short leg|gully|slip|boundary rope|into the stands|into the crowd|rooftop|deep field|infield|outfield)\b/i,
  /\b(rain|wind|breeze|humidity|dew|sunny|cloudy|overcast|pitch|dusty|flat deck|floodlights|stadium|crowd|fans?\s+cheering|seam movement|swing)\b/i,
  // Unsupported history / records / superlatives
  /\b(fastest|longest|record|career|season|hat-trick|century|half-century|tournament|world cup|debut|streak|average|historic|unbeaten|legendary|impressive)\b/i,
  // Invented physical running / diving actions
  /\b(scamper\w*|sprint\w*|racing|jogging|dashing|hurrying|diving|sliding|lunging|charging|strolling|walking|quick\s+running|running\s+hard)\b/i,
  // Multiple boundaries claimed on a single delivery
  /\bboundaries\b/i,
  /\b(two|three|four|five|six|multiple|several|\d+)\s+boundaries\b/i,
  // Incorrect cricket dismissal terminology
  /\b(dismissed|out)\s+by\s+(bowled|caught)\b/i,
  /\bby\s+(bowled|caught)\b/i,
  /\bbowled\s+by\s+(the\s+)?batter\b/i,
  // Impossible stacked/multiple free-hit claims
  /\b(double|triple|twin|multiple|two|three|second|extra)\s+free[- ]?hits?\b/i,
  /\bfree[- ]?hit\s+(twice|double|triple)\b/i,
  // Swapped/invalid extras claims
  /\b([2-9]|two|three|four|five|six|seven|eight|nine)\s+(?:runs?\s+)?extras?\b/i,
  /\bextras?\s*(?:of|:)?\s*([2-9]|two|three|four|five|six|seven|eight|nine)\b/i,
  // Baseball terminology (not cricket)
  /\b(struck\s+out|strike[- ]?outs?|home\s+runs?|bases?\s+loaded|pitcher)\b/i,
];

export const calculateRawNeurons = ({ promptTokens = 0, completionTokens = 0 } = {}) => {
  const safeIn = Number.isFinite(promptTokens) && promptTokens > 0 ? promptTokens : 0;
  const safeOut =
    Number.isFinite(completionTokens) && completionTokens > 0 ? completionTokens : 0;
  return (
    (safeIn * INPUT_NEURONS_PER_MILLION + safeOut * OUTPUT_NEURONS_PER_MILLION) / 1_000_000
  );
};

export const estimateCommentaryNeurons = ({ promptTokens = 0, completionTokens = 0 } = {}) =>
  Number(calculateRawNeurons({ promptTokens, completionTokens }).toFixed(6));

export const projectDailyCommentaryUsage = ({
  totalPromptTokens = undefined,
  totalCompletionTokens = undefined,
  totalCalls = undefined,
  deliveryCount = undefined,
  avgPromptTokens = 0,
  avgCompletionTokens = 0,
  retryRate = 0,
  deliveriesPerDay = DELIVERIES_PER_DAY_AT_2500MS,
} = {}) => {
  const useTotals =
    Number.isFinite(totalPromptTokens) &&
    Number.isFinite(totalCompletionTokens) &&
    Number.isFinite(totalCalls) &&
    totalCalls > 0;

  const rawPromptPerCall = useTotals ? totalPromptTokens / totalCalls : avgPromptTokens;
  const rawCompletionPerCall = useTotals
    ? totalCompletionTokens / totalCalls
    : avgCompletionTokens;

  const rawNeuronsPerCall = calculateRawNeurons({
    promptTokens: rawPromptPerCall,
    completionTokens: rawCompletionPerCall,
  });

  const useObservedDeliveries =
    useTotals && Number.isFinite(deliveryCount) && deliveryCount > 0;

  const safeRetryRate = useObservedDeliveries
    ? Math.max(0, totalCalls / deliveryCount - 1)
    : Number.isFinite(retryRate) && retryRate >= 0
      ? retryRate
      : 0;
  const effectiveCallsPerDelivery = useObservedDeliveries
    ? totalCalls / deliveryCount
    : 1 + safeRetryRate;

  const projectedDailyNeuronsRaw = rawNeuronsPerCall * deliveriesPerDay;
  const projectedDailyNeuronsWithRetriesRaw = useObservedDeliveries
    ? calculateRawNeurons({
        promptTokens: totalPromptTokens / deliveryCount,
        completionTokens: totalCompletionTokens / deliveryCount,
      }) * deliveriesPerDay
    : projectedDailyNeuronsRaw * effectiveCallsPerDelivery;

  return {
    avgPromptTokens: Number(rawPromptPerCall.toFixed(4)),
    avgCompletionTokens: Number(rawCompletionPerCall.toFixed(4)),
    neuronsPerDelivery: Number(
      (useObservedDeliveries
        ? calculateRawNeurons({
            promptTokens: totalPromptTokens / deliveryCount,
            completionTokens: totalCompletionTokens / deliveryCount,
          })
        : rawNeuronsPerCall
      ).toFixed(6)
    ),
    deliveriesPerDay,
    retryRate: Number(safeRetryRate.toFixed(4)),
    effectiveCallsPerDelivery: Number(effectiveCallsPerDelivery.toFixed(4)),
    projectedDailyNeurons: Number(projectedDailyNeuronsRaw.toFixed(2)),
    projectedDailyNeuronsWithRetries: Number(projectedDailyNeuronsWithRetriesRaw.toFixed(2)),
    freeDailyAllowance: CLOUDFLARE_FREE_NEURONS_PER_DAY,
    remainingDailyAllowance: Number(
      (CLOUDFLARE_FREE_NEURONS_PER_DAY - projectedDailyNeuronsWithRetriesRaw).toFixed(2)
    ),
    underTargetBudget: projectedDailyNeuronsWithRetriesRaw < COMMENTARY_TARGET_DAILY_NEURONS,
  };
};

export const buildCommentarySignature = (ball) => {
  if (!ball || typeof ball !== 'object') {
    throw new Error('Valid delivery object is required to build a commentary signature.');
  }

  const isWicket = ball.type === 'wicket' || Boolean(ball.isWicket);
  const type = isWicket ? 'wicket' : String(ball.type || '').trim();
  const batRuns = Number.isInteger(ball.batRuns) && ball.batRuns >= 0 ? ball.batRuns : 0;
  const extraRuns = Number.isInteger(ball.extraRuns) && ball.extraRuns >= 0
    ? ball.extraRuns
    : type === 'wide' || type === 'no_ball'
      ? 1
      : 0;
  const dismissalType = isWicket
    ? ball.dismissal?.type === 'caught'
      ? 'caught'
      : 'bowled'
    : 'none';
  const isFreeHit = Boolean(ball.isFreeHit);
  const grantsFreeHit = Boolean(ball.grantsFreeHit || type === 'no_ball');

  return `${type}:b${batRuns}:e${extraRuns}:d${dismissalType}:fh${isFreeHit ? 1 : 0}:gfh${grantsFreeHit ? 1 : 0}`;
};

export const getCommentaryBaseKey = (ball) => {
  if (!ball || typeof ball !== 'object') {
    throw new Error('Valid delivery object is required to resolve commentary base key.');
  }

  const isWicket = ball.type === 'wicket' || Boolean(ball.isWicket);
  if (isWicket) {
    return ball.dismissal?.type === 'caught' ? 'wicket_caught' : 'wicket_bowled';
  }
  if (ball.type === 'wide') return 'wide';
  if (ball.type === 'no_ball') return ball.batRuns > 0 ? 'no_ball_runs' : 'no_ball_0';
  if (ball.type === 'dot' || ball.batRuns === 0) return 'dot';
  if (ball.batRuns === 1) return 'runs_1';
  if (ball.batRuns === 2) return 'runs_2';
  if (ball.batRuns === 3) return 'runs_3';
  if (ball.batRuns === 4) return 'runs_4';
  if (ball.batRuns === 6) return 'runs_6';
  return 'dot';
};

export const getAllBaseKeys = () => Object.keys(BASE_KEY_SPECS);

const sanitizeSingleLine = (raw) => {
  if (typeof raw !== 'string') return '';
  let text = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  const stripQuotes = (s) =>
    (s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))
      ? s.slice(1, -1).trim()
      : s;
  text = stripQuotes(text);
  text = text
    .replace(/^(?:cricket\s+)?(?:commentator|commentary|template|reaction|phrase|output|line|answer)\s*:\s*/i, '')
    .trim();
  text = stripQuotes(text);
  return text;
};

const normalizeComparable = (str) =>
  String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const normalizeRuns4Attribution = (text) =>
  text.replace(
    /^(\{batter\}\s+hits\s+a\s+four)\s+for\s+(\{bowler\}[.!?]?)$/i,
    '$1 off $2'
  );

const normalizeWicketCaughtAttribution = (text) =>
  text.replace(
    /^((?:OUT!\s+|WICKET!\s+)?\{batter\}\s+(?:is\s+)?caught)\s+(\{fielder\}[.!?]?)$/i,
    '$1 by $2'
  );

/**
 * Validates an AI-generated cricket sentence template before caching.
 * Ensures only approved placeholders are used, no hallucinations or standalone
 * reactions slip through, and outcome/dismissal wording matches the base key.
 */
export const validateCommentaryTemplate = (rawText, baseKey) => {
  const spec = BASE_KEY_SPECS[baseKey];
  if (!spec) {
    return { valid: false, reason: 'unknown_base_key', template: null };
  }

  let text = sanitizeSingleLine(rawText);
  if (!text) {
    return { valid: false, reason: 'empty_template', template: null };
  }
  // Narrow grammatical preposition fixes (never global replacements)
  if (baseKey === 'runs_4') {
    text = normalizeRuns4Attribution(text);
  } else if (baseKey === 'wicket_caught') {
    text = normalizeWicketCaughtAttribution(text);
  }
  if (text.length > TEMPLATE_MAX_CHARS) {
    return { valid: false, reason: 'too_long', template: null };
  }

  const wordCount = text.split(/\s+/).filter(Boolean).length;
  if (wordCount < TEMPLATE_MIN_WORDS || wordCount > TEMPLATE_MAX_WORDS) {
    return { valid: false, reason: 'invalid_word_count', template: null };
  }

  // Reject unbalanced braces
  const opens = (text.match(/\{/g) || []).length;
  const closes = (text.match(/\}/g) || []).length;
  if (opens !== closes) {
    return { valid: false, reason: 'malformed_placeholder', template: null };
  }

  // Validate placeholders strictly against this base key's allowlist
  const foundPlaceholders = text.match(/\{[^}]+\}/g) || [];
  if (foundPlaceholders.length === 0) {
    return { valid: false, reason: 'missing_placeholder', template: null };
  }

  const allowedSet = new Set(spec.allowedPlaceholders);
  for (const ph of foundPlaceholders) {
    if (!allowedSet.has(ph)) {
      return { valid: false, reason: 'disallowed_placeholder', template: null };
    }
  }
  for (const reqPh of spec.requiredPlaceholders) {
    if (!foundPlaceholders.includes(reqPh)) {
      return { valid: false, reason: 'missing_placeholder', template: null };
    }
  }

  // Reject incorrect attribution (e.g. "{batter} hits a four for {bowler}.")
  if (
    (baseKey === 'runs_1' ||
      baseKey === 'runs_2' ||
      baseKey === 'runs_3' ||
      baseKey === 'runs_4' ||
      baseKey === 'runs_6') &&
    /\b(?:for|by|to)\s+\{bowler\}/i.test(text)
  ) {
    return { valid: false, reason: 'incorrect_attribution', template: null };
  }
  if (baseKey === 'no_ball_runs' && /\b(?:for|to)\s+\{bowler\}/i.test(text)) {
    return { valid: false, reason: 'incorrect_attribution', template: null };
  }
  if (baseKey === 'wide' && /\b(?:for|by|to)\s+\{batter\}/i.test(text)) {
    return { valid: false, reason: 'incorrect_attribution', template: null };
  }

  // Reject reversed dismissal attribution on wickets
  if (
    baseKey === 'wicket_caught' &&
    (/\bcaught\s+by\s+\{batter\}/i.test(text) ||
      /\{fielder\}\s+(?:is\s+)?caught\b/i.test(text) ||
      /\{batter\}\s+catches\b/i.test(text))
  ) {
    return { valid: false, reason: 'incorrect_attribution', template: null };
  }
  if (
    baseKey === 'wicket_bowled' &&
    (/\{batter\}\s+bowls\b/i.test(text) || /\bbowled\s+by\s+\{batter\}/i.test(text))
  ) {
    return { valid: false, reason: 'incorrect_attribution', template: null };
  }

  // Reject malformed numeric-placeholder grammar (e.g. "granting one extra run to {extraRuns}")
  if (/\b(?:to|for|from|by|off)\s+\{(?:batRuns|extraRuns|totalRuns)\}/i.test(text)) {
    return { valid: false, reason: 'malformed_placeholder', template: null };
  }
  if (
    /\b(?:one|1)\s+extra\s+runs?\b.*\{extraRuns\}/i.test(text) ||
    /\{extraRuns\}.*\b(?:one|1)\s+extra\s+runs?\b/i.test(text)
  ) {
    return { valid: false, reason: 'malformed_placeholder', template: null };
  }

  const withoutPlaceholders = text.replace(/\{[^}]+\}/g, ' ').replace(/\s+/g, ' ').trim();

  // Reject redundant repeated run/boundary wording (e.g. "hits a four for four")
  if (
    /\b(four|4|six|6|single|one|1|two|2|double|three|3|triple|boundary|maximum)\s+(?:runs?\s+)?(?:for|of)\s+(?:a\s+)?\1\b/i.test(
      withoutPlaceholders
    )
  ) {
    return { valid: false, reason: 'redundant_wording', template: null };
  }

  // Check forbidden hallucination, prediction, emotion, and no-ball-cause patterns
  for (const pattern of FORBIDDEN_HALLUCINATION_PATTERNS) {
    if (pattern.test(withoutPlaceholders)) {
      return { valid: false, reason: 'unsupported_detail', template: null };
    }
  }

  // Free-hit context is added deterministically by the server — keep base templates reusable
  if (/\bfree[- ]?hit\b/i.test(withoutPlaceholders)) {
    return { valid: false, reason: 'contains_free_hit', template: null };
  }

  // Check digits & written numbers outside placeholders
  const digits = withoutPlaceholders.match(/\b\d+\b/g) || [];
  for (const d of digits) {
    if (!spec.allowedNumbers.has(Number(d))) {
      return { valid: false, reason: 'ungrounded_number', template: null };
    }
  }

  let numMatch;
  WRITTEN_NUMBER_REGEX.lastIndex = 0;
  while ((numMatch = WRITTEN_NUMBER_REGEX.exec(withoutPlaceholders)) !== null) {
    const val = WRITTEN_NUMBER_VALUES[numMatch[1].toLowerCase()];
    if (!spec.allowedNumbers.has(val)) {
      return { valid: false, reason: 'ungrounded_written_number', template: null };
    }
  }

  // Outcome consistency per base key
  if (baseKey === 'dot') {
    if (/\b(four|six|boundary|maximum|single|double|triple|wicket|out|bowled|caught|wide|no[- ]?ball|extra|added|collected)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'outcome_mismatch', template: null };
    }
    if (!/\b(dot|no\s+runs?|zero\s+runs?|scoreless|nothing)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'missing_outcome', template: null };
    }
  } else if (baseKey === 'runs_1') {
    if (/\b(four|six|boundary|maximum|double|triple|dot|wicket|out|wide|no[- ]?ball|extra)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'outcome_mismatch', template: null };
    }
    if (!/\b(single|one|1)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'missing_outcome', template: null };
    }
  } else if (baseKey === 'runs_2') {
    if (/\b(four|six|boundary|maximum|single|triple|dot|wicket|out|wide|no[- ]?ball|extra)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'outcome_mismatch', template: null };
    }
    if (!/\b(two|2|double|pair)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'missing_outcome', template: null };
    }
  } else if (baseKey === 'runs_3') {
    if (/\b(four|six|boundary|maximum|single|double|dot|wicket|out|wide|no[- ]?ball|extra)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'outcome_mismatch', template: null };
    }
    if (!/\b(three|3|triple)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'missing_outcome', template: null };
    }
  } else if (baseKey === 'runs_4') {
    if (/\b(six|maximum|single|double|triple|dot|wicket|out|wide|no[- ]?ball|extra)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'outcome_mismatch', template: null };
    }
    if (!/\b(four|4|boundary)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'missing_outcome', template: null };
    }
  } else if (baseKey === 'runs_6') {
    if (/\b(four|single|double|triple|dot|wicket|out|wide|no[- ]?ball|extra)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'outcome_mismatch', template: null };
    }
    if (!/\b(six|6|maximum)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'missing_outcome', template: null };
    }
  } else if (baseKey === 'wicket_bowled') {
    if (/\b(caught|catch|four|six|boundary|maximum|single|double|triple|dot|wide|no[- ]?ball|extra)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'outcome_mismatch', template: null };
    }
    if (!/\bbowl(?:s|ed)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'missing_dismissal_type', template: null };
    }
  } else if (baseKey === 'wicket_caught') {
    if (/\b(bowled|bowls|four|six|boundary|maximum|single|double|triple|dot|wide|no[- ]?ball|extra)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'outcome_mismatch', template: null };
    }
    if (!/\b(caught|catch(?:es)?)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'missing_dismissal_type', template: null };
    }
  } else if (baseKey === 'wide') {
    if (/\b(no[- ]?ball|wicket|out|bowled|caught|four|six|boundary|maximum|dot)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'outcome_mismatch', template: null };
    }
    if (!/\bwide\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'missing_outcome', template: null };
    }
  } else if (baseKey === 'no_ball_0') {
    if (/\b(wide|wicket|out|bowled|caught|four|six|boundary|maximum|dot)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'outcome_mismatch', template: null };
    }
    if (!/\bno[- ]?ball\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'missing_outcome', template: null };
    }
  } else if (baseKey === 'no_ball_runs') {
    if (/\b(wide|wicket|out|bowled|caught|dot)\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'outcome_mismatch', template: null };
    }
    if (!/\bno[- ]?ball\b/i.test(withoutPlaceholders)) {
      return { valid: false, reason: 'missing_outcome', template: null };
    }
  }

  return { valid: true, reason: null, template: text };
};

/**
 * Generates a complete AI cricket sentence template for a base outcome using
 * targeted few-shot examples. Never fabricates hardcoded fallback templates.
 */
export const generateCommentaryTemplate = async (
  ball,
  {
    aiClient = runCloudflareAI,
    timeoutMs = TEMPLATE_TIMEOUT_MS,
    maxTokens = COMMENTARY_MAX_TOKENS,
    temperature = COMMENTARY_TEMPERATURE,
    retryReason = null,
  } = {}
) => {
  const baseKey = getCommentaryBaseKey(ball);
  const spec = BASE_KEY_SPECS[baseKey];

  const retryGuidance =
    retryReason === 'missing_dismissal_type' && baseKey === 'wicket_bowled'
      ? 'Previous attempt omitted "bowled" or "bowls". Include the exact word "bowled" or "bowls".'
      : retryReason === 'missing_dismissal_type' && baseKey === 'wicket_caught'
        ? 'Previous attempt omitted "caught" or "catches". Include the exact word "caught" or "catches".'
        : retryReason === 'redundant_wording'
          ? 'Previous attempt repeated the same run word twice (e.g. "four for four"). Write a clean natural template.'
          : retryReason
            ? `Previous attempt rejected (${retryReason}). Write one natural template matching the event and placeholders exactly.`
            : 'Write one natural template sentence:';

  const promptLines = [
    `Event: ${spec.description}`,
    `Allowed placeholders: ${spec.allowedPlaceholders.join(', ')}`,
    ...(spec.requiredPlaceholders.length > 0
      ? [`Required placeholders: ${spec.requiredPlaceholders.join(', ')}`]
      : []),
    'Examples:',
    ...spec.examples.map((ex) => `- ${ex}`),
    retryGuidance,
  ];

  const result = await aiClient({
    messages: [
      { role: 'system', content: TEMPLATE_SYSTEM_PROMPT },
      { role: 'user', content: promptLines.join('\n') },
    ],
    maxTokens,
    temperature,
    timeoutMs,
  });

  const validation = validateCommentaryTemplate(result?.text, baseKey);
  const usage = result?.usage || null;
  const estimatedNeurons = usage
    ? estimateCommentaryNeurons({
        promptTokens: usage.promptTokens ?? 0,
        completionTokens: usage.completionTokens ?? 0,
      })
    : null;

  return {
    ...validation,
    rejectedTemplate: validation.valid ? null : sanitizeSingleLine(result?.text).slice(0, 140) || null,
    baseKey,
    phrase: validation.template,
    model: result?.model ?? null,
    status: result?.status ?? null,
    durationMs: result?.durationMs ?? null,
    usage,
    estimatedNeurons,
  };
};

/**
 * Substitutes ONLY authoritative player names and delivery values into a
 * validated template and appends deterministic free-hit context.
 */
export const renderCommentaryTemplate = (template, ball, playerNames = {}) => {
  const cleaned = sanitizeSingleLine(template);
  if (!cleaned) return null;

  const batter = playerNames.batter || 'the batter';
  const bowler = playerNames.bowler || 'the bowler';
  const fielder = playerNames.fielder || 'the fielder';
  const batRuns = Number.isInteger(ball.batRuns) && ball.batRuns >= 0 ? ball.batRuns : 0;
  const extraRuns = Number.isInteger(ball.extraRuns) && ball.extraRuns >= 0
    ? ball.extraRuns
    : ball.type === 'wide' || ball.type === 'no_ball'
      ? 1
      : 0;
  const totalRuns = Number.isInteger(ball.totalRuns) && ball.totalRuns >= 0
    ? ball.totalRuns
    : batRuns + extraRuns;

  const values = {
    '{batter}': batter,
    '{bowler}': bowler,
    '{fielder}': fielder,
    '{batRuns}': String(batRuns),
    '{extraRuns}': String(extraRuns),
    '{totalRuns}': String(totalRuns),
  };

  let sentence = cleaned.replace(/\{[^}]+\}/g, (token) => values[token] ?? token);
  // Capitalize first letter cleanly if sentence started with {batter}/{bowler}/{fielder}
  sentence = sentence.trim();
  if (!/[.!?]$/.test(sentence)) {
    sentence += '.';
  }

  // Deterministic free-hit context
  if (ball.type === 'no_ball') {
    sentence += ball.isFreeHit ? ' Free hit continues.' : ' Free hit next.';
  } else if (ball.type === 'wide' && ball.isFreeHit) {
    sentence += ' Free hit continues.';
  } else if (ball.isFreeHit) {
    sentence += ' (Free hit.)';
  }

  return sentence;
};

// Backwards-compatible exports for existing imports/tests
export const composeBallCommentary = (ball, templateOrPhrase, playerNames = {}) => {
  const raw = sanitizeSingleLine(templateOrPhrase);
  if (!raw) return null;
  if (/\{[^}]+\}/.test(raw)) {
    return renderCommentaryTemplate(raw, ball, playerNames);
  }
  return renderCommentaryTemplate(raw, ball, playerNames);
};

export const validateBasePhrase = (rawText, baseKey) => {
  const res = validateCommentaryTemplate(rawText, baseKey);
  return { valid: res.valid, reason: res.reason, phrase: res.template };
};

export const generateBasePhrase = generateCommentaryTemplate;

export const buildCompactBallFact = (ball) => {
  if (!ball || typeof ball !== 'object') {
    throw new Error('Valid delivery object is required for commentary generation.');
  }
  if (ball.type === 'wide') {
    return ball.isFreeHit
      ? 'wide ball on a free hit, 1 extra, free hit continues'
      : 'wide ball, 1 extra';
  }
  if (ball.type === 'no_ball') {
    const fhPrefix = ball.isFreeHit ? 'no-ball on a free hit' : 'no-ball';
    const fhSuffix = ball.isFreeHit ? 'free hit continues' : 'free hit next';
    if (ball.batRuns > 0) {
      const unit = ball.batRuns === 1 ? 'run' : 'runs';
      const total = ball.batRuns + (ball.extraRuns ?? 1);
      return `${fhPrefix}, 1 extra and ${ball.batRuns} bat ${unit} (${total} total), ${fhSuffix}`;
    }
    return `${fhPrefix}, 1 extra, ${fhSuffix}`;
  }
  if (ball.type === 'wicket' || ball.isWicket) {
    const mode = ball.dismissal?.type === 'caught' ? 'caught' : 'bowled';
    return `wicket, batter ${mode}`;
  }
  if (ball.type === 'dot' || ball.batRuns === 0) {
    return ball.isFreeHit ? 'free hit dot ball, no runs' : 'dot ball, no runs';
  }
  if (ball.batRuns === 4) {
    return ball.isFreeHit ? 'free hit boundary four, 4 runs' : 'boundary four, 4 runs';
  }
  if (ball.batRuns === 6) {
    return ball.isFreeHit ? 'free hit maximum six, 6 runs' : 'maximum six, 6 runs';
  }
  const runWord = ball.batRuns === 1 ? 'run' : 'runs';
  const label = ball.batRuns === 1 ? 'single' : ball.batRuns === 2 ? 'double' : 'triple';
  return ball.isFreeHit ? `free hit ${label}, ${ball.batRuns} ${runWord}` : `${label}, ${ball.batRuns} ${runWord}`;
};

export const buildCorrectiveInstruction = (failureReason, ball) => {
  switch (failureReason) {
    case 'invalid_word_count':
    case 'verbatim_echo':
      return 'Write a natural 4-8 word sentence paraphrasing the event, not a short label.';
    case 'missing_free_hit':
      return ball?.type === 'wide' && ball?.isFreeHit
        ? 'Write 4-8 words stating it is a wide (1 extra) and the free hit continues.'
        : 'Write 4-8 words mentioning both the free hit and the exact run outcome.';
    case 'incorrect_free_hit_rule':
      return 'Do not say a new free hit is awarded unless the ball is a no-ball.';
    case 'incorrect_extras':
      return 'State strictly 1 extra run (not multiple extras) and distinguish bat runs clearly.';
    case 'missing_dismissal_type':
    case 'dismissal_mismatch': {
      const mode = ball?.dismissal?.type === 'caught' ? 'caught/catch' : 'bowled';
      return `Write 4-8 words clearly stating the wicket was ${mode}.`;
    }
    case 'missing_outcome':
      return 'Write 4-8 words clearly naming the exact delivery outcome (do not omit it).';
    case 'unsupported_detail':
    case 'outcome_mismatch':
    case 'contradictory_runs':
    case 'ungrounded_number':
    case 'ungrounded_written_number':
      return 'Write 4-8 words using only this exact event; add no scores, overs, speed, or extra details.';
    default:
      return null;
  }
};

const getAllowedDeliveryNumbers = (ball) => {
  if (ball.type === 'wide') return new Set([1]);
  if (ball.type === 'no_ball') {
    const set = new Set([1]);
    if (Number.isInteger(ball.batRuns) && ball.batRuns > 0) {
      set.add(ball.batRuns);
      set.add(ball.batRuns + (ball.extraRuns ?? 1));
    }
    return set;
  }
  if (ball.type === 'wicket' || ball.isWicket) return new Set([0, 1]);
  if (ball.type === 'dot' || ball.batRuns === 0) return new Set([0]);
  return new Set([ball.batRuns]);
};

const validateNumbersAgainstDelivery = (text, ball) => {
  const allowed = getAllowedDeliveryNumbers(ball);
  for (const token of text.match(/\b\d+\b/g) || []) {
    if (!allowed.has(Number(token))) return { valid: false, reason: 'ungrounded_number' };
  }
  let match;
  WRITTEN_NUMBER_REGEX.lastIndex = 0;
  while ((match = WRITTEN_NUMBER_REGEX.exec(text)) !== null) {
    if (!allowed.has(WRITTEN_NUMBER_VALUES[match[1].toLowerCase()])) {
      return { valid: false, reason: 'ungrounded_written_number' };
    }
  }
  return { valid: true };
};

export const validateCommentaryLine = (rawText, ball, { forbiddenNames = [] } = {}) => {
  const text = sanitizeSingleLine(rawText);
  if (!text) return { valid: false, reason: 'empty_commentary', commentary: null };
  if (text.length > COMMENTARY_MAX_CHARS) return { valid: false, reason: 'too_long', commentary: null };

  const wordCount = text.split(/\s+/).filter(Boolean).length;
  if (wordCount < COMMENTARY_MIN_WORDS || wordCount > COMMENTARY_MAX_WORDS) {
    return { valid: false, reason: 'invalid_word_count', commentary: null };
  }
  if (normalizeComparable(text) === normalizeComparable(buildCompactBallFact(ball))) {
    return { valid: false, reason: 'verbatim_echo', commentary: null };
  }
  for (const pattern of FORBIDDEN_HALLUCINATION_PATTERNS) {
    if (pattern.test(text)) return { valid: false, reason: 'unsupported_detail', commentary: null };
  }

  const lower = text.toLowerCase();
  for (const name of forbiddenNames) {
    if (typeof name === 'string' && name.trim().length >= 3 && lower.includes(name.trim().toLowerCase())) {
      return { valid: false, reason: 'repeated_player_name', commentary: null };
    }
  }

  const isWicket = ball.type === 'wicket' || ball.isWicket;
  const isWide = ball.type === 'wide';
  const isNoBall = ball.type === 'no_ball';
  const isDot = ball.type === 'dot' || (!isWicket && !isWide && !isNoBall && ball.batRuns === 0);

  if (ball.isFreeHit && !/\bfree[- ]?hit\b/i.test(text)) {
    return { valid: false, reason: 'missing_free_hit', commentary: null };
  }
  if (!ball.isFreeHit && !isNoBall && /\bfree[- ]?hit\b/i.test(text)) {
    return { valid: false, reason: 'unexpected_free_hit', commentary: null };
  }
  if (
    !isNoBall &&
    /\b(?:free[- ]?hit\s+(?:awarded|granted|given|next|follows|coming)|(?:award|awarded|grant|granted|gives?|another|next)\s+(?:a\s+)?free[- ]?hit)\b/i.test(
      text
    )
  ) {
    return { valid: false, reason: 'incorrect_free_hit_rule', commentary: null };
  }
  if (isWide && ball.isFreeHit && !/\b(continues?|stays?|remains?|still|again|carries\s+over)\b/i.test(text)) {
    return { valid: false, reason: 'missing_free_hit', commentary: null };
  }
  if (!isWicket && /\b(wickets?|out|dismissed|bowled|caught|scalp|breakthrough)\b/i.test(text)) {
    return { valid: false, reason: 'outcome_mismatch', commentary: null };
  }
  if (!isWide && !isNoBall && /\b(wides?|no[- ]?balls?|extras?)\b/i.test(text)) {
    return { valid: false, reason: 'outcome_mismatch', commentary: null };
  }
  if (!isDot && !isWicket && /\b(0|zero|no)\s+runs?\b/i.test(text)) {
    return { valid: false, reason: 'contradictory_runs', commentary: null };
  }

  if (isDot) {
    if (/\b(four|six|boundary|maximum|single|double|triple|added|collected)\b/i.test(text)) {
      return { valid: false, reason: 'outcome_mismatch', commentary: null };
    }
    if (!/\b(dot|zero\s+runs?|no\s+runs?|scoreless|no\s+score)\b/i.test(text)) {
      return { valid: false, reason: 'missing_outcome', commentary: null };
    }
  } else if (isWide) {
    if (/\b(four|six|boundary|maximum|no[- ]?ball|dot|single|double|triple)\b/i.test(text)) {
      return { valid: false, reason: 'outcome_mismatch', commentary: null };
    }
    if (!/\bwide\b/i.test(text)) return { valid: false, reason: 'missing_outcome', commentary: null };
  } else if (isNoBall) {
    if (/\b(wide|dot)\b/i.test(text)) return { valid: false, reason: 'outcome_mismatch', commentary: null };
    if (!/\bno[- ]?ball\b/i.test(text)) return { valid: false, reason: 'missing_outcome', commentary: null };
    if (ball.batRuns === 0 && /\b(four|six|boundary|maximum|double|triple)\b/i.test(text)) {
      return { valid: false, reason: 'outcome_mismatch', commentary: null };
    }
    if (ball.batRuns === 4 && !/\b(four|4|boundary)\b/i.test(text)) {
      return { valid: false, reason: 'missing_outcome', commentary: null };
    }
    if (ball.batRuns === 4 && /\b(six|maximum)\b/i.test(text)) {
      return { valid: false, reason: 'outcome_mismatch', commentary: null };
    }
    if (ball.batRuns === 6 && !/\b(six|6|maximum)\b/i.test(text)) {
      return { valid: false, reason: 'missing_outcome', commentary: null };
    }
    if (ball.batRuns === 6 && /\bfour\b/i.test(text)) {
      return { valid: false, reason: 'outcome_mismatch', commentary: null };
    }
    if (ball.batRuns >= 1 && ball.batRuns <= 3) {
      if (/\b(four|six|boundary|maximum)\b/i.test(text)) {
        return { valid: false, reason: 'outcome_mismatch', commentary: null };
      }
      const batWords = { 1: /\b(1|one|single)\b/i, 2: /\b(2|two|double)\b/i, 3: /\b(3|three|triple)\b/i };
      if (!batWords[ball.batRuns].test(text)) return { valid: false, reason: 'missing_outcome', commentary: null };
    }
  } else if (isWicket) {
    if (/\b(four|six|boundary|maximum|single|double|triple|wide|no[- ]?ball|extra)\b/i.test(text)) {
      return { valid: false, reason: 'outcome_mismatch', commentary: null };
    }
    const mode = ball.dismissal?.type;
    if (mode === 'bowled') {
      if (/\b(caught|catch)\b/i.test(text)) return { valid: false, reason: 'dismissal_mismatch', commentary: null };
      if (!/\bbowl(?:s|ed)\b/i.test(text)) return { valid: false, reason: 'missing_dismissal_type', commentary: null };
    } else if (mode === 'caught') {
      if (/\bbowl(?:s|ed)\b/i.test(text)) return { valid: false, reason: 'dismissal_mismatch', commentary: null };
      if (!/\b(caught|catch(?:es)?)\b/i.test(text)) return { valid: false, reason: 'missing_dismissal_type', commentary: null };
    } else if (!/\b(wicket|out|dismissed)\b/i.test(text)) {
      return { valid: false, reason: 'missing_outcome', commentary: null };
    }
  } else if (ball.batRuns === 1) {
    if (/\b(four|six|boundary|maximum|double|triple|dot)\b/i.test(text)) return { valid: false, reason: 'outcome_mismatch', commentary: null };
    if (!/\b(1|one|single)\b/i.test(text)) return { valid: false, reason: 'missing_outcome', commentary: null };
  } else if (ball.batRuns === 2) {
    if (/\b(four|six|boundary|maximum|single|triple|dot)\b/i.test(text)) return { valid: false, reason: 'outcome_mismatch', commentary: null };
    if (!/\b(2|two|double|pair)\b/i.test(text)) return { valid: false, reason: 'missing_outcome', commentary: null };
  } else if (ball.batRuns === 3) {
    if (/\b(four|six|boundary|maximum|single|double|dot)\b/i.test(text)) return { valid: false, reason: 'outcome_mismatch', commentary: null };
    if (!/\b(3|three|triple)\b/i.test(text)) return { valid: false, reason: 'missing_outcome', commentary: null };
  } else if (ball.batRuns === 4) {
    if (/\b(six|maximum|single|double|triple|dot)\b/i.test(text)) return { valid: false, reason: 'outcome_mismatch', commentary: null };
    if (!/\b(four|4|boundary)\b/i.test(text)) return { valid: false, reason: 'missing_outcome', commentary: null };
  } else if (ball.batRuns === 6) {
    if (/\b(four|single|double|triple|dot)\b/i.test(text)) return { valid: false, reason: 'outcome_mismatch', commentary: null };
    if (!/\b(six|6|maximum)\b/i.test(text)) return { valid: false, reason: 'missing_outcome', commentary: null };
  }

  const numberCheck = validateNumbersAgainstDelivery(text, ball);
  if (!numberCheck.valid) return { valid: false, reason: numberCheck.reason, commentary: null };

  return { valid: true, reason: null, commentary: text };
};

export const generateBallCommentary = async (
  ball,
  {
    aiClient = runCloudflareAI,
    timeoutMs = 6000,
    maxTokens = COMMENTARY_MAX_TOKENS,
    temperature = COMMENTARY_TEMPERATURE,
    forbiddenNames = [],
    retryReason = null,
  } = {}
) => {
  const fact = buildCompactBallFact(ball);
  const corrective = retryReason ? buildCorrectiveInstruction(retryReason, ball) : null;
  const userContent = corrective ? `${fact}. ${corrective}` : fact;

  const result = await aiClient({
    messages: [
      { role: 'system', content: COMMENTARY_SYSTEM_PROMPT },
      { role: 'user', content: userContent },
    ],
    maxTokens,
    temperature,
    timeoutMs,
  });

  const validation = validateCommentaryLine(result?.text, ball, { forbiddenNames });
  const usage = result?.usage || null;
  const estimatedNeurons = usage
    ? estimateCommentaryNeurons({
        promptTokens: usage.promptTokens ?? 0,
        completionTokens: usage.completionTokens ?? 0,
      })
    : null;

  return {
    ...validation,
    fact,
    retryReason,
    model: result?.model ?? null,
    status: result?.status ?? null,
    durationMs: result?.durationMs ?? null,
    usage,
    estimatedNeurons,
  };
};

export const generateBallCommentaryWithRetry = async (
  ball,
  {
    maxRetries = 1,
    aiClient = runCloudflareAI,
    timeoutMs = 6000,
    maxTokens = COMMENTARY_MAX_TOKENS,
    temperature = COMMENTARY_TEMPERATURE,
    forbiddenNames = [],
  } = {}
) => {
  const maxAttempts = Math.max(
    1,
    1 + (Number.isInteger(maxRetries) && maxRetries > 0 ? maxRetries : 0)
  );
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalDurationMs = 0;
  let attempts = 0;
  let lastReason = null;
  let firstAttempt = null;
  let finalOutcome = null;

  for (let i = 0; i < maxAttempts; i += 1) {
    attempts += 1;
    const outcome = await generateBallCommentary(ball, {
      aiClient,
      timeoutMs,
      maxTokens,
      temperature,
      forbiddenNames,
      retryReason: lastReason,
    });

    totalPromptTokens += outcome.usage?.promptTokens || 0;
    totalCompletionTokens += outcome.usage?.completionTokens || 0;
    totalDurationMs += outcome.durationMs || 0;

    if (i === 0) firstAttempt = outcome;
    finalOutcome = outcome;

    if (outcome.valid) break;
    lastReason = outcome.reason;
  }

  return {
    ...finalOutcome,
    attempts,
    firstAttemptValid: Boolean(firstAttempt?.valid),
    firstAttemptReason: firstAttempt?.reason ?? null,
    totalPromptTokens,
    totalCompletionTokens,
    totalDurationMs: Number(totalDurationMs.toFixed(1)),
    totalEstimatedNeurons: estimateCommentaryNeurons({
      promptTokens: totalPromptTokens,
      completionTokens: totalCompletionTokens,
    }),
  };
};
