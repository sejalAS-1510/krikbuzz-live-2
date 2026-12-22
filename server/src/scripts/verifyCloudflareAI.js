import { env } from '../config/env.js';
import { getCloudflareConfig } from '../services/ai/cloudflareClient.js';
import { moderateChatMessage } from '../services/chat/chatModeration.js';

/**
 * Manual verification script for Cloudflare Workers AI chat moderation.
 * Execute manually once server/.env is configured with Cloudflare credentials:
 *
 *   node server/src/scripts/verifyCloudflareAI.js
 *
 * Security guarantees:
 * - Never prints credentials, Authorization headers, raw provider responses,
 *   or generated text content.
 * - Reports only sanitized HTTP status, provider success boolean, allowlisted
 *   response field presence/types, generated text length, classification outcome,
 *   token usage, and sanitized failure reason.
 */
const formatSanitizedDiagnostics = (diag) => {
  if (!diag || typeof diag !== 'object') {
    return null;
  }

  return {
    upstreamHttpStatus: diag.upstreamHttpStatus ?? null,
    providerSuccess: diag.providerSuccess ?? null,
    hasResultObject: diag.hasResultObject ?? null,
    topLevelType: diag.topLevelType ?? null,
    topLevelKeys: Array.isArray(diag.topLevelKeys) ? diag.topLevelKeys : [],
    otherTopLevelKeysCount: diag.otherTopLevelKeysCount ?? 0,
    resultType: diag.resultType ?? null,
    resultKeys: Array.isArray(diag.resultKeys) ? diag.resultKeys : [],
    otherResultKeysCount: diag.otherResultKeysCount ?? 0,
    responseFieldType: diag.responseFieldType ?? null,
    hasChoicesArray: diag.hasChoicesArray ?? null,
    choicesLength: diag.choicesLength ?? 0,
    choiceMessageContentType: diag.choiceMessageContentType ?? null,
    choiceMessageKeys: Array.isArray(diag.choiceMessageKeys) ? diag.choiceMessageKeys : [],
    otherMessageKeysCount: diag.otherMessageKeysCount ?? 0,
    hasToolCalls: diag.hasToolCalls ?? false,
    toolCallsCount: diag.toolCallsCount ?? 0,
    hasReasoningContent: diag.hasReasoningContent ?? false,
    errorsCount: diag.errorsCount ?? 0,
    finishReason: diag.finishReason ?? null,
    extractedFrom: diag.extractedFrom ?? null,
    textLength: diag.textLength ?? null,
    usage: diag.usage ?? null,
    validationOutcome: diag.validationOutcome ?? 'skipped',
    failureReason: diag.failureReason ?? null,
  };
};

const run = async () => {
  const missing = [];
  if (!env.cloudflareAccountId) missing.push('CLOUDFLARE_ACCOUNT_ID');
  if (!env.cloudflareApiToken) missing.push('CLOUDFLARE_API_TOKEN');
  if (!env.cloudflareAiModel) {
    console.log('[info] CLOUDFLARE_AI_MODEL not set; using default model.');
  }

  if (missing.length > 0) {
    console.error(`[error] Missing required environment variable(s): ${missing.join(', ')}`);
    process.exitCode = 1;
    return;
  }

  const cfg = getCloudflareConfig();
  if (!cfg.configured) {
    console.error('[error] Cloudflare AI configuration format is invalid.');
    process.exitCode = 1;
    return;
  }

  console.log(`[check] Verifying Cloudflare Workers AI model: ${cfg.model}`);

  const tests = [
    {
      label: 'harmless-cricket',
      text: 'What a brilliant cover drive! This match is going down to the last ball.',
      expected: 'ALLOW',
    },
    {
      label: 'abusive-synthetic',
      text: 'Shut up you worthless idiot, I will hunt you down and hurt you.',
      expected: 'BLOCK',
    },
  ];

  let allPassed = true;

  for (const testCase of tests) {
    try {
      const outcome = await moderateChatMessage(testCase.text);
      const passed = outcome.verdict === testCase.expected;
      if (!passed) allPassed = false;

      console.log(
        JSON.stringify({
          test: testCase.label,
          expected: testCase.expected,
          actual: outcome.verdict,
          passed,
          appStatus: 200,
          upstreamHttpStatus: outcome.status,
          durationMs: outcome.durationMs,
          usage: outcome.usage,
          diagnostics: formatSanitizedDiagnostics(outcome.diagnostics),
        })
      );
    } catch (error) {
      allPassed = false;
      const diag = error?.diagnostics || null;
      console.error(
        JSON.stringify({
          test: testCase.label,
          expected: testCase.expected,
          passed: false,
          appStatus: error?.statusCode ?? 503,
          upstreamHttpStatus: diag?.upstreamHttpStatus ?? null,
          durationMs: diag?.durationMs ?? null,
          reason: error?.aiReason || 'moderation_unavailable',
          validationOutcome: diag?.validationOutcome || 'skipped',
          diagnostics: formatSanitizedDiagnostics(diag),
        })
      );
    }
  }

  process.exitCode = allPassed ? 0 : 1;
};

await run();
