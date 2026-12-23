import { monitorEventLoopDelay, performance } from 'node:perf_hooks';

const DEFAULT_MAX_SAMPLES = 200;

const pushBounded = (arr, value, maxSamples) => {
  if (!Number.isFinite(value) || value < 0) {
    return;
  }
  if (arr.length >= maxSamples) {
    arr.shift();
  }
  arr.push(value);
};

const summarize = (arr) => {
  if (arr.length === 0) {
    return { count: 0, avg: null, p95: null, max: null };
  }
  const sorted = [...arr].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const p95Idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.95 * sorted.length) - 1));
  return {
    count: sorted.length,
    avg: Number((sum / sorted.length).toFixed(3)),
    p95: Number(sorted[p95Idx].toFixed(3)),
    max: Number(sorted[sorted.length - 1].toFixed(3)),
  };
};

/**
 * Lightweight, opt-in, bounded monotonic diagnostics collector for the
 * delivery persistence and WebSocket broadcast critical path.
 *
 * Disabled by default (never instantiated unless explicitly passed to
 * `MatchSimulator` or `createWebSocketGateway`). Stores numeric timings only —
 * zero payloads, user identifiers, or secrets.
 */
export const createDeliveryDiagnostics = ({
  maxSamples = DEFAULT_MAX_SAMPLES,
  monitorEventLoop = true,
} = {}) => {
  const safeMax = Number.isInteger(maxSamples) && maxSamples > 0 ? maxSamples : DEFAULT_MAX_SAMPLES;
  const samples = {
    tickPrepMs: [],
    persistenceMs: [],
    postCommitToBroadcastStartMs: [],
    broadcastLoopMs: [],
    sendCallbackMs: [],
    peakBufferedAmountBytes: [],
    payloadBytes: [],
  };

  // Bounded map of seq -> monotonic commit timestamp for post-commit gap tracking
  const commitTimestamps = new Map();
  let sendCallbackErrors = 0;

  let eventLoopMonitor = null;
  if (monitorEventLoop) {
    eventLoopMonitor = monitorEventLoopDelay({ resolution: 10 });
    eventLoopMonitor.enable();
  }

  return {
    now: () => performance.now(),

    recordTickPrep(ms) {
      pushBounded(samples.tickPrepMs, ms, safeMax);
    },

    recordPersistence(ms) {
      pushBounded(samples.persistenceMs, ms, safeMax);
    },

    markCommitted(seq, timestampMs = performance.now()) {
      if (!Number.isInteger(seq)) return;
      if (commitTimestamps.size >= safeMax) {
        const oldestKey = commitTimestamps.keys().next().value;
        commitTimestamps.delete(oldestKey);
      }
      commitTimestamps.set(seq, timestampMs);
    },

    recordBroadcastStart(seq, timestampMs = performance.now()) {
      const committedAt = commitTimestamps.get(seq);
      if (committedAt !== undefined) {
        commitTimestamps.delete(seq);
        pushBounded(samples.postCommitToBroadcastStartMs, timestampMs - committedAt, safeMax);
      }
    },

    recordBroadcastLoop({ durationMs, payloadBytes, peakBufferedAmountBytes }) {
      pushBounded(samples.broadcastLoopMs, durationMs, safeMax);
      if (Number.isFinite(payloadBytes)) {
        pushBounded(samples.payloadBytes, payloadBytes, safeMax);
      }
      if (Number.isFinite(peakBufferedAmountBytes)) {
        pushBounded(samples.peakBufferedAmountBytes, peakBufferedAmountBytes, safeMax);
      }
    },

    recordSendCallbackBatch({ durationMs, failedCount = 0 }) {
      pushBounded(samples.sendCallbackMs, durationMs, safeMax);
      sendCallbackErrors += failedCount;
    },

    getSummary() {
      return {
        tickPrepMs: summarize(samples.tickPrepMs),
        persistenceMs: summarize(samples.persistenceMs),
        postCommitToBroadcastStartMs: summarize(samples.postCommitToBroadcastStartMs),
        broadcastLoopMs: summarize(samples.broadcastLoopMs),
        sendCallbackMs: summarize(samples.sendCallbackMs),
        sendCallbackErrors,
        peakBufferedAmountBytes: summarize(samples.peakBufferedAmountBytes),
        payloadBytes: summarize(samples.payloadBytes),
        eventLoopDelayMs: eventLoopMonitor
          ? {
              mean: Number((eventLoopMonitor.mean / 1e6).toFixed(3)),
              p95: Number((eventLoopMonitor.percentile(95) / 1e6).toFixed(3)),
              max: Number((eventLoopMonitor.max / 1e6).toFixed(3)),
            }
          : null,
        note:
          'All timings are server-side monotonic (performance.now / monitorEventLoopDelay). ' +
          'sendCallbackMs reflects Node.js socket write callback completion, NOT remote client receipt.',
      };
    },

    reset() {
      for (const list of Object.values(samples)) {
        list.length = 0;
      }
      commitTimestamps.clear();
      sendCallbackErrors = 0;
      if (eventLoopMonitor) {
        eventLoopMonitor.reset();
      }
    },

    stop() {
      if (eventLoopMonitor) {
        eventLoopMonitor.disable();
      }
    },
  };
};
