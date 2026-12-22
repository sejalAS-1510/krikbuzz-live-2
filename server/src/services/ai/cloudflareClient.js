import { performance } from 'node:perf_hooks';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';

export const DEFAULT_CLOUDFLARE_AI_MODEL = '@cf/ibm-granite/granite-4.0-h-micro';
const DEFAULT_TIMEOUT_MS = 8000;
const ACCOUNT_ID_PATTERN = /^[a-zA-Z0-9_-]{8,128}$/;
const MODEL_PATTERN = /^@[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/;

const ALLOWED_TOP_LEVEL_KEYS = new Set([
  'result',
  'success',
  'errors',
  'messages',
  'choices',
  'usage',
  'id',
  'object',
  'model',
  'created',
]);

const ALLOWED_RESULT_KEYS = new Set([
  'response',
  'choices',
  'usage',
  'tool_calls',
  'finish_reason',
  'logprobs',
  'p',
  'reasoning_content',
  'output',
  'output_text',
]);

const ALLOWED_MESSAGE_KEYS = new Set([
  'role',
  'content',
  'reasoning_content',
  'tool_calls',
  'refusal',
]);

const ALLOWED_FINISH_REASONS = new Set([
  'stop',
  'length',
  'tool_calls',
  'content_filter',
  'function_call',
  'eos',
]);

const describeType = (value) => {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
};

const isPlainObject = (value) =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const pickAllowedKeys = (obj, allowlist) => {
  if (!isPlainObject(obj)) {
    return { knownKeys: [], otherKeysCount: 0 };
  }
  const knownKeys = [];
  let otherKeysCount = 0;
  for (const key of Object.keys(obj)) {
    if (allowlist.has(key)) {
      knownKeys.push(key);
    } else {
      otherKeysCount += 1;
    }
  }
  return { knownKeys: knownKeys.sort(), otherKeysCount };
};

const sanitizeFinishReason = (rawReason) => {
  if (typeof rawReason !== 'string') return null;
  const normalized = rawReason.trim().toLowerCase();
  return ALLOWED_FINISH_REASONS.has(normalized) ? normalized : 'other';
};

/**
 * Builds strictly sanitized structural diagnostics for troubleshooting.
 * Never includes generated text, raw bodies, error messages, headers, or credentials.
 */
const buildResponseDiagnostics = ({
  upstreamHttpStatus = null,
  durationMs = null,
  data = undefined,
  extractedFrom = null,
  textLength = null,
  usage = null,
  failureReason = null,
  finishReason = null,
} = {}) => {
  const hasTopObj = isPlainObject(data);
  const topKeys = hasTopObj ? pickAllowedKeys(data, ALLOWED_TOP_LEVEL_KEYS) : null;
  const providerSuccess =
    hasTopObj && typeof data.success === 'boolean' ? data.success : null;
  const errorsCount =
    hasTopObj && Array.isArray(data.errors) ? data.errors.length : 0;

  const hasResultObject = hasTopObj && isPlainObject(data.result);
  const result = hasResultObject ? data.result : null;
  const resultKeys = result ? pickAllowedKeys(result, ALLOWED_RESULT_KEYS) : null;

  const hasChoicesArray = Boolean(result && Array.isArray(result.choices));
  const firstChoice =
    hasChoicesArray && result.choices.length > 0 && isPlainObject(result.choices[0])
      ? result.choices[0]
      : null;
  const firstMessage =
    firstChoice && isPlainObject(firstChoice.message) ? firstChoice.message : null;
  const messageKeys = firstMessage
    ? pickAllowedKeys(firstMessage, ALLOWED_MESSAGE_KEYS)
    : null;

  const resolvedFinishReason =
    finishReason ??
    sanitizeFinishReason(result?.finish_reason ?? firstChoice?.finish_reason ?? null);

  return {
    upstreamHttpStatus,
    durationMs,
    providerSuccess,
    errorsCount,
    hasResultObject,
    topLevelType: data === undefined ? 'unavailable' : describeType(data),
    topLevelKeys: topKeys?.knownKeys || [],
    otherTopLevelKeysCount: topKeys?.otherKeysCount || 0,
    resultType: hasTopObj && 'result' in data ? describeType(data.result) : 'missing',
    resultKeys: resultKeys?.knownKeys || [],
    otherResultKeysCount: resultKeys?.otherKeysCount || 0,
    responseFieldType:
      result && 'response' in result ? describeType(result.response) : 'missing',
    hasChoicesArray,
    choicesLength: hasChoicesArray ? result.choices.length : 0,
    choiceMessageContentType:
      firstMessage && 'content' in firstMessage
        ? describeType(firstMessage.content)
        : 'missing',
    choiceMessageKeys: messageKeys?.knownKeys || [],
    otherMessageKeysCount: messageKeys?.otherKeysCount || 0,
    hasToolCalls: Boolean(
      (result && Array.isArray(result.tool_calls) && result.tool_calls.length > 0) ||
        (firstMessage &&
          Array.isArray(firstMessage.tool_calls) &&
          firstMessage.tool_calls.length > 0)
    ),
    toolCallsCount:
      result && Array.isArray(result.tool_calls)
        ? result.tool_calls.length
        : firstMessage && Array.isArray(firstMessage.tool_calls)
          ? firstMessage.tool_calls.length
          : 0,
    hasReasoningContent: Boolean(
      (result && typeof result.reasoning_content === 'string' && result.reasoning_content.length > 0) ||
        (firstMessage &&
          typeof firstMessage.reasoning_content === 'string' &&
          firstMessage.reasoning_content.length > 0)
    ),
    finishReason: resolvedFinishReason,
    extractedFrom,
    textLength,
    usage,
    failureReason,
  };
};

const createAiUnavailableError = (reason, diagnostics = null) => {
  const err = new AppError('AI service is temporarily unavailable. Please try again.', 503);
  err.aiReason = reason;
  if (diagnostics) {
    err.diagnostics = diagnostics;
  }
  return err;
};

/**
 * Resolves Cloudflare Workers AI configuration strictly from runtime env.
 * Never logs or exposes credentials. Missing config does not crash server startup.
 */
export const getCloudflareConfig = (overrides = {}) => {
  const accountId = (overrides.accountId ?? env.cloudflareAccountId ?? '').trim();
  const apiToken = (overrides.apiToken ?? env.cloudflareApiToken ?? '').trim();
  const model = (
    overrides.model ??
    env.cloudflareAiModel ??
    DEFAULT_CLOUDFLARE_AI_MODEL
  ).trim();

  if (!accountId || !apiToken || !model) {
    return { configured: false, accountId: '', apiToken: '', model };
  }

  if (!ACCOUNT_ID_PATTERN.test(accountId) || !MODEL_PATTERN.test(model)) {
    return { configured: false, accountId: '', apiToken: '', model, invalidFormat: true };
  }

  return {
    configured: true,
    accountId,
    apiToken,
    model,
  };
};

const normalizeUsage = (rawUsage) => {
  if (!isPlainObject(rawUsage)) {
    return null;
  }

  const promptTokens = Number.isFinite(rawUsage.prompt_tokens) ? rawUsage.prompt_tokens : null;
  const completionTokens = Number.isFinite(rawUsage.completion_tokens)
    ? rawUsage.completion_tokens
    : null;
  const totalTokens = Number.isFinite(rawUsage.total_tokens) ? rawUsage.total_tokens : null;

  if (promptTokens === null && completionTokens === null && totalTokens === null) {
    return null;
  }

  return { promptTokens, completionTokens, totalTokens };
};

/**
 * Extracts generated text from documented Cloudflare Workers AI `/ai/run/` formats:
 * 1. Native Workers AI envelope: `result.response` (string)
 * 2. Chat-completions shape nested under `result`: `result.choices[0].message.content` (string)
 *
 * Returns null when no documented string output field is present.
 */
const extractGeneratedText = (result) => {
  if (typeof result.response === 'string') {
    return { text: result.response, extractedFrom: 'result.response' };
  }

  if (Array.isArray(result.choices) && result.choices.length > 0) {
    const first = result.choices[0];
    if (isPlainObject(first) && isPlainObject(first.message)) {
      if (typeof first.message.content === 'string') {
        return {
          text: first.message.content,
          extractedFrom: 'result.choices[0].message.content',
        };
      }
    }
  }

  return null;
};

/**
 * Shared server-side Cloudflare Workers AI REST client using native Node.js fetch.
 * Reusable for chat moderation and future AI commentary / Ask the Match features.
 *
 * Security guarantees:
 * - Never logs API tokens, Authorization headers, or raw provider error bodies.
 * - Uses bounded AbortController timeouts.
 * - Never falls back silently to paid APIs or bypasses callers on failure.
 */
export const runCloudflareAI = async ({
  messages,
  maxTokens = 128,
  temperature = 0,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
  config = undefined,
} = {}) => {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new AppError('AI messages array is required.', 400);
  }

  const resolved = getCloudflareConfig(config);
  if (!resolved.configured) {
    const reason = resolved.invalidFormat ? 'invalid_credentials_format' : 'missing_credentials';
    throw createAiUnavailableError(reason, buildResponseDiagnostics({ failureReason: reason }));
  }

  const safeMaxTokens =
    Number.isInteger(maxTokens) && maxTokens >= 1 && maxTokens <= 2048 ? maxTokens : 128;
  const safeTimeoutMs =
    Number.isInteger(timeoutMs) && timeoutMs >= 100 && timeoutMs <= 30000
      ? timeoutMs
      : DEFAULT_TIMEOUT_MS;

  // Keep slashes in `@cf/vendor/model` verbatim per Cloudflare REST API spec
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${resolved.accountId}/ai/run/${resolved.model}`;
  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => controller.abort(), safeTimeoutMs);
  const startedAt = performance.now();

  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resolved.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages,
        max_tokens: safeMaxTokens,
        temperature,
        stream: false,
      }),
      signal: controller.signal,
    });
  } catch (error) {
    const durationMs = Number((performance.now() - startedAt).toFixed(1));
    const reason = error?.name === 'AbortError' ? 'timeout' : 'network_error';
    throw createAiUnavailableError(
      reason,
      buildResponseDiagnostics({ durationMs, failureReason: reason })
    );
  } finally {
    clearTimeout(timeoutTimer);
  }

  const durationMs = Number((performance.now() - startedAt).toFixed(1));
  const upstreamHttpStatus = response.status;

  if (!response.ok) {
    let reason = `provider_http_${upstreamHttpStatus}`;
    if (upstreamHttpStatus === 401 || upstreamHttpStatus === 403) {
      reason = 'auth_error';
    } else if (upstreamHttpStatus === 429) {
      reason = 'rate_limited';
    }
    throw createAiUnavailableError(
      reason,
      buildResponseDiagnostics({ upstreamHttpStatus, durationMs, failureReason: reason })
    );
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw createAiUnavailableError(
      'json_parse_error',
      buildResponseDiagnostics({
        upstreamHttpStatus,
        durationMs,
        failureReason: 'json_parse_error',
      })
    );
  }

  if (!isPlainObject(data)) {
    throw createAiUnavailableError(
      'invalid_json_envelope',
      buildResponseDiagnostics({
        upstreamHttpStatus,
        durationMs,
        data,
        failureReason: 'invalid_json_envelope',
      })
    );
  }

  if (data.success !== true) {
    throw createAiUnavailableError(
      'provider_success_false',
      buildResponseDiagnostics({
        upstreamHttpStatus,
        durationMs,
        data,
        failureReason: 'provider_success_false',
      })
    );
  }

  if (!isPlainObject(data.result)) {
    throw createAiUnavailableError(
      'missing_result_object',
      buildResponseDiagnostics({
        upstreamHttpStatus,
        durationMs,
        data,
        failureReason: 'missing_result_object',
      })
    );
  }

  const usage = normalizeUsage(data.result.usage ?? data.usage);
  const extracted = extractGeneratedText(data.result);

  if (!extracted) {
    throw createAiUnavailableError(
      'missing_response_text',
      buildResponseDiagnostics({
        upstreamHttpStatus,
        durationMs,
        data,
        usage,
        failureReason: 'missing_response_text',
      })
    );
  }

  const finishReason = sanitizeFinishReason(
    data.result.finish_reason ?? data.result.choices?.[0]?.finish_reason ?? null
  );
  const textLength = extracted.text.length;

  if (extracted.text.trim().length === 0) {
    const reason = finishReason === 'length' ? 'truncated_output' : 'empty_response_text';
    throw createAiUnavailableError(
      reason,
      buildResponseDiagnostics({
        upstreamHttpStatus,
        durationMs,
        data,
        extractedFrom: extracted.extractedFrom,
        textLength,
        usage,
        finishReason,
        failureReason: reason,
      })
    );
  }

  const diagnostics = buildResponseDiagnostics({
    upstreamHttpStatus,
    durationMs,
    data,
    extractedFrom: extracted.extractedFrom,
    textLength,
    usage,
    finishReason,
    failureReason: null,
  });

  return {
    text: extracted.text,
    usage,
    model: resolved.model,
    status: upstreamHttpStatus,
    durationMs,
    extractedFrom: extracted.extractedFrom,
    finishReason,
    diagnostics,
  };
};
