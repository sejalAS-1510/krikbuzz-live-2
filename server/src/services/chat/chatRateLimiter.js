import { AppError } from '../../utils/AppError.js';

export const CHAT_RATE_LIMIT_MAX_MESSAGES = 5;
export const CHAT_RATE_LIMIT_WINDOW_MS = 10_000;
const DEFAULT_MAX_TRACKED_KEYS = 10_000;

/**
 * In-memory rolling (sliding) window rate limiter keyed per authenticated user.
 *
 * Algorithm:
 * - Stores an array of accepted message timestamps per user key in a Map.
 * - On each attempt, drops timestamps older than or equal to (now - windowMs).
 * - If active count >= maxMessages, rejects immediately with exact Retry-After.
 * - Otherwise appends `now` synchronously before any async I/O, so concurrent
 *   request bursts on the same Node.js process cannot bypass the limit.
 * - Bounds memory by evicting expired/oldest keys when tracked keys exceed maxKeys.
 *
 * Scaling note: Enforces limits per Node.js process. For multi-instance scaling,
 * replace this implementation with a Redis sorted-set Lua script behind the
 * same `consume(key)` contract.
 */
export class SlidingWindowRateLimiter {
  constructor({
    maxMessages = CHAT_RATE_LIMIT_MAX_MESSAGES,
    windowMs = CHAT_RATE_LIMIT_WINDOW_MS,
    now = () => Date.now(),
    maxKeys = DEFAULT_MAX_TRACKED_KEYS,
  } = {}) {
    this.maxMessages = maxMessages;
    this.windowMs = windowMs;
    this.now = now;
    this.maxKeys = maxKeys;
    this.buckets = new Map();
  }

  #pruneIfNeeded(cutoff) {
    if (this.buckets.size <= this.maxKeys) {
      return;
    }

    for (const [key, timestamps] of this.buckets.entries()) {
      if (timestamps.length === 0 || timestamps[timestamps.length - 1] <= cutoff) {
        this.buckets.delete(key);
      }
      if (this.buckets.size <= this.maxKeys) {
        return;
      }
    }

    // Fallback LRU eviction if all keys are currently active within the window
    while (this.buckets.size > this.maxKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) break;
      this.buckets.delete(oldestKey);
    }
  }

  consume(rawKey) {
    const key = String(rawKey);
    const currentTime = this.now();
    const cutoff = currentTime - this.windowMs;

    const existing = this.buckets.get(key) || [];
    const active = existing.filter((ts) => ts > cutoff);

    // Refresh insertion order for LRU eviction behavior
    if (this.buckets.has(key)) {
      this.buckets.delete(key);
    }

    if (active.length >= this.maxMessages) {
      this.buckets.set(key, active);
      const oldestActive = active[0];
      const retryAfterMs = Math.max(1, oldestActive + this.windowMs - currentTime);
      const retryAfterSeconds = Math.ceil(retryAfterMs / 1000);
      return {
        allowed: false,
        remaining: 0,
        retryAfterMs,
        retryAfterSeconds,
      };
    }

    active.push(currentTime);
    this.buckets.set(key, active);
    this.#pruneIfNeeded(cutoff);

    return {
      allowed: true,
      remaining: this.maxMessages - active.length,
      retryAfterMs: 0,
      retryAfterSeconds: 0,
    };
  }

  reset() {
    this.buckets.clear();
  }
}

export const chatRateLimiter = new SlidingWindowRateLimiter();

export const createRateLimitError = (retryAfterSeconds) =>
  new AppError(
    `Rate limit exceeded. Maximum ${CHAT_RATE_LIMIT_MAX_MESSAGES} messages per ${
      CHAT_RATE_LIMIT_WINDOW_MS / 1000
    } seconds. Please wait ${retryAfterSeconds}s and try again.`,
    429
  );
