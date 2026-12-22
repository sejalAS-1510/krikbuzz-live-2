import CommentaryCache, { MAX_CACHED_VARIATIONS } from '../../models/CommentaryCache.js';
import {
  COMMENTARY_CACHE_VERSION,
  TEMPLATE_TIMEOUT_MS,
  buildCommentarySignature,
  calculateRawNeurons,
  generateCommentaryTemplate,
  getCommentaryBaseKey,
  renderCommentaryTemplate,
} from './commentaryService.js';

const DEFAULT_TARGET_POOL_SIZE = 3;
const DEFAULT_MAX_FILL_ATTEMPTS = 6;
const FILL_BACKOFF_MS = [3_000, 10_000, 30_000, 60_000];
const DEFAULT_TRANSIENT_RECOVERY_MS = 5 * 60 * 1000;

const isTransientProviderReason = (reason) =>
  /^(timeout|network_error|rate_limited|provider_http_|auth_error|json_parse_error)/i.test(
    String(reason || '')
  );

const normalizeComparable = (str) =>
  String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const computeFillBackoffMs = (attempts) =>
  FILL_BACKOFF_MS[Math.min(Math.max(0, attempts - 1), FILL_BACKOFF_MS.length - 1)];

const sanitizeReason = (error) => {
  const raw = error?.aiReason || error?.reason || error?.name || 'generation_failed';
  return String(raw).replace(/[^a-zA-Z0-9_:-]/g, '').slice(0, 64) || 'generation_failed';
};

export const pickVariationAvoidingRepeat = (variations, lastUsedIndex = -1) => {
  if (!Array.isArray(variations) || variations.length === 0) {
    return { text: null, index: -1 };
  }
  if (variations.length === 1) {
    return { text: variations[0], index: 0 };
  }
  const safeLast =
    Number.isInteger(lastUsedIndex) && lastUsedIndex >= 0 ? lastUsedIndex : -1;
  const nextIndex = (safeLast + 1) % variations.length;
  return { text: variations[nextIndex], index: nextIndex };
};

export const createMongoCacheStore = () => ({
  async get(signature, version) {
    return CommentaryCache.findOne({ signature, version }).lean();
  },

  async recordHitAndRotate(signature, version, nextIndex) {
    await CommentaryCache.updateOne(
      { signature, version },
      {
        $set: { lastUsedIndex: nextIndex },
        $inc: { totalHits: 1 },
      }
    );
  },

  async saveVariation({
    signature,
    version,
    targetSize,
    commentary,
    promptTokens = 0,
    completionTokens = 0,
  }) {
    const existing = await CommentaryCache.findOneAndUpdate(
      { signature, version },
      {
        $setOnInsert: {
          signature,
          version,
          targetSize,
          lastUsedIndex: -1,
          totalHits: 0,
        },
        $inc: {
          generationAttempts: 1,
          totalPromptTokens: promptTokens,
          totalCompletionTokens: completionTokens,
        },
        $set: {
          lastErrorReason: null,
          nextAttemptAt: new Date(),
        },
      },
      { upsert: true, returnDocument: 'after' }
    ).lean();

    const list = Array.isArray(existing.variations) ? existing.variations : [];
    const normNew = normalizeComparable(commentary);
    const isDuplicate = list.some((v) => normalizeComparable(v) === normNew);

    if (isDuplicate || list.length >= Math.min(targetSize, MAX_CACHED_VARIATIONS)) {
      return { doc: existing, added: false, duplicate: isDuplicate };
    }

    const updated = await CommentaryCache.findOneAndUpdate(
      { _id: existing._id },
      { $push: { variations: commentary } },
      { returnDocument: 'after' }
    ).lean();

    return { doc: updated || existing, added: Boolean(updated), duplicate: false };
  },

  async recordFailure({
    signature,
    version,
    targetSize,
    reason,
    backoffMs,
    promptTokens = 0,
    completionTokens = 0,
    incrementAttempts = true,
  }) {
    return CommentaryCache.findOneAndUpdate(
      { signature, version },
      {
        $setOnInsert: {
          signature,
          version,
          targetSize,
          variations: [],
          lastUsedIndex: -1,
          totalHits: 0,
        },
        $inc: {
          ...(incrementAttempts ? { generationAttempts: 1 } : {}),
          totalPromptTokens: promptTokens,
          totalCompletionTokens: completionTokens,
        },
        $set: {
          lastErrorReason: reason,
          nextAttemptAt: new Date(Date.now() + backoffMs),
        },
      },
      { upsert: true, returnDocument: 'after' }
    ).lean();
  },
});

export const createMemoryCacheStore = () => {
  const docs = new Map();
  const keyFor = (sig, ver) => `${ver}::${sig}`;

  return {
    async get(signature, version) {
      const d = docs.get(keyFor(signature, version));
      return d ? { ...d, variations: [...d.variations] } : null;
    },

    async recordHitAndRotate(signature, version, nextIndex) {
      const d = docs.get(keyFor(signature, version));
      if (!d) return;
      d.lastUsedIndex = nextIndex;
      d.totalHits += 1;
    },

    async saveVariation({
      signature,
      version,
      targetSize,
      commentary,
      promptTokens = 0,
      completionTokens = 0,
    }) {
      const k = keyFor(signature, version);
      let d = docs.get(k);
      if (!d) {
        d = {
          signature,
          version,
          variations: [],
          targetSize,
          generationAttempts: 0,
          nextAttemptAt: new Date(),
          lastErrorReason: null,
          lastUsedIndex: -1,
          totalHits: 0,
          totalPromptTokens: 0,
          totalCompletionTokens: 0,
        };
        docs.set(k, d);
      }

      d.generationAttempts += 1;
      d.totalPromptTokens += promptTokens;
      d.totalCompletionTokens += completionTokens;
      d.lastErrorReason = null;
      d.nextAttemptAt = new Date();

      const normNew = normalizeComparable(commentary);
      const isDuplicate = d.variations.some((v) => normalizeComparable(v) === normNew);
      if (isDuplicate || d.variations.length >= Math.min(targetSize, MAX_CACHED_VARIATIONS)) {
        return { doc: { ...d, variations: [...d.variations] }, added: false, duplicate: isDuplicate };
      }

      d.variations.push(commentary);
      return { doc: { ...d, variations: [...d.variations] }, added: true, duplicate: false };
    },

    async recordFailure({
      signature,
      version,
      targetSize,
      reason,
      backoffMs,
      promptTokens = 0,
      completionTokens = 0,
      incrementAttempts = true,
    }) {
      const k = keyFor(signature, version);
      let d = docs.get(k);
      if (!d) {
        d = {
          signature,
          version,
          variations: [],
          targetSize,
          generationAttempts: 0,
          nextAttemptAt: new Date(),
          lastErrorReason: null,
          lastUsedIndex: -1,
          totalHits: 0,
          totalPromptTokens: 0,
          totalCompletionTokens: 0,
        };
        docs.set(k, d);
      }

      if (incrementAttempts) {
        d.generationAttempts += 1;
      }
      d.totalPromptTokens += promptTokens;
      d.totalCompletionTokens += completionTokens;
      d.lastErrorReason = reason;
      d.nextAttemptAt = new Date(Date.now() + backoffMs);
      return { ...d, variations: [...d.variations] };
    },

    snapshot() {
      return [...docs.values()].map((d) => ({ ...d, variations: [...d.variations] }));
    },
  };
};

/**
 * Semantic commentary cache using constrained AI-assisted composition.
 *
 * Stores short validated AI reaction phrases keyed by 11 reusable base keys
 * (shared across standard and free-hit deliveries) and deterministically
 * composes authoritative numbers, extras, dismissal type, and free-hit context
 * for every ball. Transient provider failures enter deferred recovery cooldown
 * instead of permanently abandoning uncovered signatures.
 */
export class CommentaryCacheService {
  constructor({
    store = createMongoCacheStore(),
    generator = generateCommentaryTemplate,
    version = COMMENTARY_CACHE_VERSION,
    targetSize = DEFAULT_TARGET_POOL_SIZE,
    maxFillAttempts = DEFAULT_MAX_FILL_ATTEMPTS,
    backoffFn = computeFillBackoffMs,
    transientRecoveryMs = DEFAULT_TRANSIENT_RECOVERY_MS,
    composeOutput = true,
  } = {}) {
    this.store = store;
    this.generator = generator;
    this.version = version;
    this.targetSize = Math.min(MAX_CACHED_VARIATIONS, Math.max(1, targetSize));
    this.maxFillAttempts = Math.max(this.targetSize, maxFillAttempts);
    this.backoffFn = backoffFn;
    this.transientRecoveryMs = transientRecoveryMs;
    this.composeOutput = composeOutput;

    this.inFlightFills = new Map();
    this.metrics = {
      hits: 0,
      misses: 0,
      generationCalls: 0,
      backgroundFills: 0,
      dedupedWaiters: 0,
      failedGenerations: 0,
      timeoutAttempts: 0,
      promptTokens: 0,
      completionTokens: 0,
      estimatedNeuronsRaw: 0,
    };
  }

  #keyFor(cacheKey) {
    return `${this.version}::${cacheKey}`;
  }

  #recordTokens(usage) {
    if (!usage) return;
    const p = usage.promptTokens || 0;
    const c = usage.completionTokens || 0;
    this.metrics.promptTokens += p;
    this.metrics.completionTokens += c;
    this.metrics.estimatedNeuronsRaw += calculateRawNeurons({
      promptTokens: p,
      completionTokens: c,
    });
  }

  #finalizeText(ball, storedTemplate, playerNames = {}) {
    if (!storedTemplate) return null;
    return this.composeOutput
      ? renderCommentaryTemplate(storedTemplate, ball, playerNames)
      : storedTemplate;
  }

  fillOneVariation(
    ball,
    cacheKey = getCommentaryBaseKey(ball),
    { timeoutMs = TEMPLATE_TIMEOUT_MS, retryReason = null, isBackground = false } = {}
  ) {
    const key = this.#keyFor(cacheKey);
    if (this.inFlightFills.has(key)) {
      this.metrics.dedupedWaiters += 1;
      return this.inFlightFills.get(key);
    }

    if (isBackground) {
      this.metrics.backgroundFills += 1;
    }

    const promise = this.#executeFill(ball, cacheKey, { timeoutMs, retryReason }).finally(() => {
      this.inFlightFills.delete(key);
    });

    this.inFlightFills.set(key, promise);
    return promise;
  }

  async #executeFill(ball, cacheKey, { timeoutMs, retryReason }) {
    const current = await this.store.get(cacheKey, this.version);
    const existingCount = Array.isArray(current?.variations) ? current.variations.length : 0;

    if (existingCount >= this.targetSize) {
      return {
        valid: true,
        phrase: current.variations[0],
        commentary: this.#finalizeText(ball, current.variations[0]),
        poolSize: existingCount,
        skipped: 'pool_full',
      };
    }

    const nextDueMs = current?.nextAttemptAt ? new Date(current.nextAttemptAt).getTime() : 0;
    const cooldownElapsed = nextDueMs <= Date.now();
    const attemptsSoFar = current?.generationAttempts ?? 0;

    if (attemptsSoFar >= this.maxFillAttempts) {
      // Never permanently abandon an UNCOVERED signature; allow bounded deferred recovery after cooldown
      if (existingCount > 0 || !cooldownElapsed) {
        return {
          valid: false,
          reason: existingCount === 0 ? 'deferred_recovery_backoff' : 'max_fill_attempts_reached',
          phrase: null,
          commentary: null,
          poolSize: existingCount,
        };
      }
    } else if (!cooldownElapsed) {
      return {
        valid: false,
        reason: 'backoff_active',
        phrase: null,
        commentary: null,
        poolSize: existingCount,
      };
    }

    this.metrics.generationCalls += 1;

    let outcome;
    try {
      outcome = await this.generator(ball, {
        timeoutMs,
        retryReason: retryReason || current?.lastErrorReason || null,
      });
    } catch (error) {
      this.metrics.failedGenerations += 1;
      const reason = sanitizeReason(error);
      if (reason === 'timeout') {
        this.metrics.timeoutAttempts += 1;
      }
      const isTransient = isTransientProviderReason(reason);
      // Do not permanently exhaust attempt budget on transient timeouts/rate limits
      await this.store.recordFailure({
        signature: cacheKey,
        version: this.version,
        targetSize: this.targetSize,
        reason,
        backoffMs: isTransient ? this.backoffFn(attemptsSoFar + 1) : this.transientRecoveryMs,
        incrementAttempts: !isTransient,
      });
      return { valid: false, reason, phrase: null, commentary: null, poolSize: existingCount };
    }

    const pTokens = outcome?.usage?.promptTokens || 0;
    const cTokens = outcome?.usage?.completionTokens || 0;
    this.#recordTokens(outcome?.usage);

    const candidatePhrase = outcome?.phrase ?? outcome?.commentary ?? null;

    if (!outcome?.valid || !candidatePhrase) {
      this.metrics.failedGenerations += 1;
      const reason = sanitizeReason({ reason: outcome?.reason || 'invalid_phrase' });
      const nextAttempts = attemptsSoFar + 1;
      const backoffMs =
        nextAttempts >= this.maxFillAttempts && existingCount === 0
          ? this.transientRecoveryMs
          : this.backoffFn(nextAttempts);

      await this.store.recordFailure({
        signature: cacheKey,
        version: this.version,
        targetSize: this.targetSize,
        reason,
        backoffMs,
        promptTokens: pTokens,
        completionTokens: cTokens,
        incrementAttempts: true,
      });
      return {
        valid: false,
        reason,
        rejectedTemplate: outcome?.rejectedTemplate || null,
        phrase: null,
        commentary: null,
        usage: outcome?.usage || null,
        poolSize: existingCount,
      };
    }

    const saved = await this.store.saveVariation({
      signature: cacheKey,
      version: this.version,
      targetSize: this.targetSize,
      commentary: candidatePhrase,
      promptTokens: pTokens,
      completionTokens: cTokens,
    });

    const newPoolSize = Array.isArray(saved?.doc?.variations)
      ? saved.doc.variations.length
      : existingCount;

    return {
      valid: true,
      phrase: candidatePhrase,
      commentary: this.#finalizeText(ball, candidatePhrase),
      added: Boolean(saved?.added),
      duplicate: Boolean(saved?.duplicate),
      usage: outcome?.usage || null,
      estimatedNeurons: outcome?.estimatedNeurons ?? null,
      poolSize: newPoolSize,
    };
  }

  async getOrFillVariation(
    ball,
    { timeoutMs = TEMPLATE_TIMEOUT_MS, retryReason = null, playerNames = {} } = {}
  ) {
    const signature = buildCommentarySignature(ball);
    const baseKey = getCommentaryBaseKey(ball);
    const cached = await this.store.get(baseKey, this.version);
    const variations = Array.isArray(cached?.variations) ? cached.variations : [];

    if (variations.length > 0) {
      this.metrics.hits += 1;
      const { text, index } = pickVariationAvoidingRepeat(variations, cached?.lastUsedIndex ?? -1);
      await this.store.recordHitAndRotate(baseKey, this.version, index);

      const canFillMore =
        variations.length < this.targetSize &&
        (cached?.generationAttempts ?? 0) < this.maxFillAttempts &&
        (!cached?.nextAttemptAt || new Date(cached.nextAttemptAt).getTime() <= Date.now());

      if (canFillMore && !this.inFlightFills.has(this.#keyFor(baseKey))) {
        void this.fillOneVariation(ball, baseKey, {
          timeoutMs,
          isBackground: true,
        }).catch(() => {
          // Background fill errors recorded on cache doc
        });
      }

      return {
        valid: true,
        reason: null,
        template: text,
        phrase: text,
        commentary: this.#finalizeText(ball, text, playerNames),
        cacheHit: true,
        signature,
        baseKey,
        version: this.version,
        poolSize: variations.length,
        usage: null,
        estimatedNeurons: 0,
      };
    }

    this.metrics.misses += 1;
    const filled = await this.fillOneVariation(ball, baseKey, {
      timeoutMs,
      retryReason,
      isBackground: false,
    });

    if (filled?.valid && filled?.phrase) {
      return {
        valid: true,
        reason: null,
        template: filled.phrase,
        phrase: filled.phrase,
        commentary: this.#finalizeText(ball, filled.phrase, playerNames),
        cacheHit: false,
        signature,
        baseKey,
        version: this.version,
        poolSize: filled.poolSize,
        usage: filled.usage || null,
        estimatedNeurons: filled.estimatedNeurons ?? null,
      };
    }

    return {
      valid: false,
      reason: filled?.reason || 'cache_fill_failed',
      phrase: null,
      commentary: null,
      cacheHit: false,
      signature,
      baseKey,
      version: this.version,
      poolSize: filled?.poolSize ?? 0,
      usage: filled?.usage || null,
      estimatedNeurons: filled?.estimatedNeurons ?? null,
    };
  }

  getMetrics() {
    return {
      version: this.version,
      hits: this.metrics.hits,
      misses: this.metrics.misses,
      generationCalls: this.metrics.generationCalls,
      backgroundFills: this.metrics.backgroundFills,
      dedupedWaiters: this.metrics.dedupedWaiters,
      failedGenerations: this.metrics.failedGenerations,
      timeoutAttempts: this.metrics.timeoutAttempts,
      promptTokens: this.metrics.promptTokens,
      completionTokens: this.metrics.completionTokens,
      estimatedNeurons: Number(this.metrics.estimatedNeuronsRaw.toFixed(6)),
      inFlightSignatures: this.inFlightFills.size,
    };
  }

  async waitForBackgroundFills(timeoutMs = 2000) {
    if (this.inFlightFills.size === 0) return;
    let timer = null;
    await Promise.race([
      Promise.allSettled([...this.inFlightFills.values()]),
      new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
    if (timer) clearTimeout(timer);
  }
}

export const commentaryCacheService = new CommentaryCacheService();
