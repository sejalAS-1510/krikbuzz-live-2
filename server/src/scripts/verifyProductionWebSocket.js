import path from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const parseArg = (args, flag, fallback) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
};

const parsePositiveInt = (raw, name) => {
  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid ${name}: expected positive integer, received "${raw}".`);
  }
  return value;
};

const parseNonNegativeInt = (raw, name) => {
  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid ${name}: expected non-negative integer, received "${raw}".`);
  }
  return value;
};

export const percentile = (sorted, p) => {
  if (!Array.isArray(sorted) || sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(2));
};

export const computeStats = (values) => {
  if (!Array.isArray(values) || values.length === 0) {
    return {
      samples: 0,
      min: null,
      avg: null,
      p50: null,
      p95: null,
      p99: null,
      max: null,
    };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    samples: sorted.length,
    min: Number(sorted[0].toFixed(2)),
    avg: Number((sum / sorted.length).toFixed(2)),
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: Number(sorted[sorted.length - 1].toFixed(2)),
  };
};

export const normalizeBaseUrl = (rawUrl) => {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}". Use http:// or https://.`);
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const httpBase = `${parsed.protocol}//${parsed.host}${cleanPath}`;
  const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsBase = `${wsProtocol}//${parsed.host}${cleanPath}`;
  return { httpBase, wsBase };
};

const summarizeEventLoop = (histogram) => {
  if (!histogram || histogram.count === 0) {
    return { minMs: null, meanMs: null, p50Ms: null, p95Ms: null, p99Ms: null, maxMs: null };
  }
  const toMs = (ns) => Number((ns / 1e6).toFixed(2));
  return {
    minMs: toMs(histogram.min),
    meanMs: toMs(histogram.mean),
    p50Ms: toMs(histogram.percentile(50)),
    p95Ms: toMs(histogram.percentile(95)),
    p99Ms: toMs(histogram.percentile(99)),
    maxMs: toMs(histogram.max),
  };
};

export const resolveStateScope = (msg) => {
  if (!msg || typeof msg !== 'object') return 'unknown';
  if (
    msg.stateScope === 'full' ||
    msg.stateScope === 'partial' ||
    msg.stateScope === 'transition'
  ) {
    return msg.stateScope;
  }
  if (msg.matchState) return 'legacy_full';
  if (msg.currentInnings) return 'partial';
  return 'replay';
};

/**
 * Computes pure first-to-last fan-out spread, per-client receipt offsets,
 * anonymous slowest-client diagnostics, and burst-flush detection.
 * No synthetic samples are added; the earliest receiver naturally has offset 0.00 ms.
 *
 * Excludes any delivery containing historical replay frames or missing receipts.
 */
export const buildLiveSpreadMetrics = (
  recordsBySeq,
  {
    startSeq,
    endSeq,
    expectedClients,
    outlierThresholdMs = 1000,
    burstGapThresholdMs = 250,
    roleByClientLabel = null,
  } = {}
) => {
  const deliveries = [];
  const outlierDeliveries = [];
  const spreads = [];
  const perClientOffsets = [];
  const firstArrivalPoints = [];
  const crossClockDeltas = [];
  const clientOffsetHistory = new Map(); // clientLabel -> { clientIndex, role, offsets: [], delayedEvents: [] }
  let replayExcludedCount = 0;
  let mixedFrameDeliveries = 0;
  let incompleteClientDeliveries = 0;
  let deliveriesExceeding1000msSpread = 0;

  for (let seq = startSeq; seq <= endSeq; seq += 1) {
    const entries = recordsBySeq.get(seq) || [];
    if (entries.length === 0) {
      incompleteClientDeliveries += 1;
      continue;
    }

    const replayCount = entries.filter((e) => e.isReplay).length;
    const liveEntries = entries.filter((e) => !e.isReplay);

    if (replayCount > 0 && liveEntries.length === 0) {
      replayExcludedCount += 1;
      continue;
    }
    if (replayCount > 0 && liveEntries.length > 0) {
      mixedFrameDeliveries += 1;
      replayExcludedCount += 1;
      continue;
    }

    if (expectedClients !== undefined && liveEntries.length !== expectedClients) {
      incompleteClientDeliveries += 1;
    }

    // Deduplicate by client label if a duplicate frame ever arrived (duplicates tracked separately)
    const uniqueByClient = new Map();
    for (const e of liveEntries) {
      const existing = uniqueByClient.get(e.clientLabel);
      if (existing === undefined || e.recvPerf < existing.recvPerf) {
        uniqueByClient.set(e.clientLabel, e);
      }
    }

    const deduped = [...uniqueByClient.values()];
    if (deduped.length === 0) {
      incompleteClientDeliveries += 1;
      continue;
    }

    const firstPerf = Math.min(...deduped.map((e) => e.recvPerf));
    const lastPerf = Math.max(...deduped.map((e) => e.recvPerf));
    const spreadMs = Number((lastPerf - firstPerf).toFixed(2));
    const sampleBytes = deduped[0].byteLength ?? null;
    const sampleScope = deduped[0].stateScope || (deduped[0].isReplay ? 'replay' : 'unknown');

    const withOffsets = deduped.map((e) => {
      const offsetMs = Number((e.recvPerf - firstPerf).toFixed(2));
      const role =
        (roleByClientLabel && roleByClientLabel.get(e.clientLabel)) || e.clientRole || 'initial';
      const clientIndex = e.clientIndex ?? null;
      return {
        clientLabel: e.clientLabel,
        clientIndex,
        role,
        recvPerf: e.recvPerf,
        offsetMs,
        byteLength: e.byteLength ?? null,
        stateScope: e.stateScope || sampleScope,
      };
    });

    const sortedOffsets = withOffsets.map((x) => x.offsetMs).sort((a, b) => a - b);
    const exceeds = spreadMs > outlierThresholdMs;

    if (exceeds) {
      deliveriesExceeding1000msSpread += 1;
    }

    spreads.push(spreadMs);
    perClientOffsets.push(...sortedOffsets);
    firstArrivalPoints.push({ seq, firstPerf });

    for (const e of deduped) {
      if (Number.isFinite(e.clockDeltaMs)) {
        crossClockDeltas.push(e.clockDeltaMs);
      }
    }

    for (const item of withOffsets) {
      let bucket = clientOffsetHistory.get(item.clientLabel);
      if (!bucket) {
        bucket = {
          clientIndex: item.clientIndex,
          role: item.role,
          offsets: [],
          delayedEvents: [],
        };
        clientOffsetHistory.set(item.clientLabel, bucket);
      }
      bucket.offsets.push(item.offsetMs);
      if (item.offsetMs > outlierThresholdMs) {
        bucket.delayedEvents.push({
          seq,
          offsetMs: item.offsetMs,
          recvPerf: item.recvPerf,
          bytes: item.byteLength,
          stateScope: item.stateScope,
        });
      }
    }

    const deliverySummary = {
      seq,
      clientsReceived: deduped.length,
      bytes: sampleBytes,
      stateScope: sampleScope,
      spreadMs,
      exceeds1000ms: exceeds,
      firstReceiverOffsetMs: sortedOffsets[0], // Legitimate 0 for earliest receiver
      p50OffsetMs: percentile(sortedOffsets, 50),
      p95OffsetMs: percentile(sortedOffsets, 95),
      maxOffsetMs: sortedOffsets[sortedOffsets.length - 1],
    };
    deliveries.push(deliverySummary);

    if (exceeds) {
      const slowestClients = [...withOffsets]
        .sort((a, b) => b.offsetMs - a.offsetMs)
        .slice(0, 5)
        .map((s) => ({
          clientIndex: s.clientIndex,
          role: s.role,
          offsetMs: s.offsetMs,
        }));
      outlierDeliveries.push({
        seq,
        spreadMs,
        bytes: sampleBytes,
        stateScope: sampleScope,
        clientsReceived: deduped.length,
        clientsOver1000ms: withOffsets.filter((x) => x.offsetMs > outlierThresholdMs).length,
        slowestClients,
      });
    }
  }

  // Consecutive delivery intervals using earliest receipt of each pure live delivery
  const intervals = [];
  for (let i = 1; i < firstArrivalPoints.length; i += 1) {
    if (firstArrivalPoints[i].seq === firstArrivalPoints[i - 1].seq + 1) {
      intervals.push(
        Number((firstArrivalPoints[i].firstPerf - firstArrivalPoints[i - 1].firstPerf).toFixed(2))
      );
    }
  }

  // Per-client latency outlier summary & burst arrival analysis
  const perClientSummary = [];
  const burstEvents = [];
  for (const bucket of clientOffsetHistory.values()) {
    const sorted = [...bucket.offsets].sort((a, b) => a - b);
    const overCount = bucket.delayedEvents.length;
    perClientSummary.push({
      clientIndex: bucket.clientIndex,
      role: bucket.role,
      samples: sorted.length,
      p95OffsetMs: percentile(sorted, 95),
      maxOffsetMs: sorted[sorted.length - 1] ?? 0,
      offsetsOver1000ms: overCount,
    });

    if (bucket.delayedEvents.length >= 2) {
      const ordered = [...bucket.delayedEvents].sort((a, b) => a.seq - b.seq);
      const gaps = [];
      let arrivedInBurst = false;
      for (let i = 1; i < ordered.length; i += 1) {
        if (ordered[i].seq === ordered[i - 1].seq + 1) {
          const gapMs = Number((ordered[i].recvPerf - ordered[i - 1].recvPerf).toFixed(2));
          gaps.push(gapMs);
          if (gapMs <= burstGapThresholdMs) {
            arrivedInBurst = true;
          }
        }
      }
      if (gaps.length > 0) {
        const spanMs = Number(
          (ordered[ordered.length - 1].recvPerf - ordered[0].recvPerf).toFixed(2)
        );
        burstEvents.push({
          clientIndex: bucket.clientIndex,
          role: bucket.role,
          seqs: ordered.map((d) => d.seq),
          offsetsMs: ordered.map((d) => d.offsetMs),
          interArrivalGapsMs: gaps,
          totalBurstSpanMs: spanMs,
          arrivedInBurst,
        });
      }
    }
  }

  const delayedClients = perClientSummary
    .filter((c) => c.offsetsOver1000ms > 0)
    .sort((a, b) => b.maxOffsetMs - a.maxOffsetMs || b.offsetsOver1000ms - a.offsetsOver1000ms)
    .slice(0, 15);

  const clientMaxOffsets = perClientSummary.map((c) => c.maxOffsetMs);

  return {
    qualifyingDeliveries: deliveries.length,
    replayExcludedCount,
    mixedFrameDeliveries,
    incompleteClientDeliveries,
    deliveriesExceeding1000msSpread,
    deliverySpreadMs: computeStats(spreads),
    perClientOffsetMs: computeStats(perClientOffsets),
    perClientMaxOffsetMs: computeStats(clientMaxOffsets),
    delayedClientsCount: perClientSummary.filter((c) => c.offsetsOver1000ms > 0).length,
    delayedClients,
    outlierDeliveries,
    burstAnalysis: {
      burstGapThresholdMs,
      anyBurstDetected: burstEvents.some((b) => b.arrivedInBurst),
      events: burstEvents.sort((a, b) => (b.offsetsMs[0] ?? 0) - (a.offsetsMs[0] ?? 0)),
    },
    deliveryIntervalsMs: {
      ...computeStats(intervals),
      exceeding3000ms: intervals.filter((v) => v > 3000).length,
    },
    crossClockDeltaMs: {
      reliableForM3: false,
      note: 'clientEpoch - msg.timestamp includes unsynchronized clock skew, pre-commit timestamp creation, and network transit. NEVER use this alone to claim M3 server-to-client latency.',
      ...computeStats(crossClockDeltas),
    },
    deliveries,
  };
};

const validateSequenceRange = (clients, fromInclusive, toInclusive) => {
  let received = 0;
  let missing = 0;
  let duplicates = 0;
  let outOfOrder = 0;
  let parseErrors = 0;
  let invalidContract = 0;
  let unexpectedDrops = 0;
  let replayFrames = 0;
  let liveFrames = 0;

  for (const c of clients) {
    parseErrors += c.parseErrors;
    invalidContract += c.invalidContract;
    if (c.unexpectedClose) unexpectedDrops += 1;

    const rangeEntries = [];
    for (const entry of c.ballLog) {
      if (entry.seq >= fromInclusive && entry.seq <= toInclusive) {
        rangeEntries.push(entry);
        if (entry.isReplay) replayFrames += 1;
        else liveFrames += 1;
      }
    }

    const seenInRange = new Set();
    let prevSeq = 0;
    for (const entry of rangeEntries) {
      received += 1;
      if (seenInRange.has(entry.seq)) duplicates += 1;
      else seenInRange.add(entry.seq);
      if (prevSeq > 0 && entry.seq <= prevSeq) outOfOrder += 1;
      prevSeq = entry.seq;
    }

    for (let s = fromInclusive; s <= toInclusive; s += 1) {
      if (!seenInRange.has(s)) missing += 1;
    }
  }

  return {
    seqRange: fromInclusive <= toInclusive ? `${fromInclusive}..${toInclusive}` : 'none',
    expectedPerClient: Math.max(0, toInclusive - fromInclusive + 1),
    expectedTotal: clients.length * Math.max(0, toInclusive - fromInclusive + 1),
    received,
    liveFrames,
    replayFrames,
    missing,
    duplicates,
    outOfOrder,
    parseErrors,
    invalidContract,
    unexpectedDrops,
  };
};

const recordPayloadSize = (buckets, msgType, byteLen) => {
  if (!buckets.has(msgType)) {
    buckets.set(msgType, []);
  }
  buckets.get(msgType).push(byteLen);
};

const summarizePayloadBytes = (buckets) => {
  const out = {};
  for (const [msgType, values] of buckets.entries()) {
    out[msgType] = computeStats(values);
  }
  return out;
};

const connectClient = (url, label, handshakeTimeoutMs, onEvent, meta = {}) =>
  new Promise((resolve, reject) => {
    const startedPerf = performance.now();
    let settled = false;
    const ws = new WebSocket(url, { handshakeTimeout: handshakeTimeoutMs });
    const state = {
      label,
      clientIndex: meta.clientIndex ?? null,
      clientRole: meta.clientRole || 'initial',
      ws,
      startedPerf,
      openedPerf: null,
      openMs: null,
      seqs: [],
      ballLog: [],
      seen: new Set(),
      lastSeq: 0,
      duplicates: 0,
      outOfOrder: 0,
      parseErrors: 0,
      invalidContract: 0,
      unexpectedClose: false,
      intentionalClose: false,
      closeCode: null,
      closeReason: '',
      errors: [],
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        ws.terminate();
        reject(new Error(`Handshake timeout (${handshakeTimeoutMs}ms)`));
      }
    }, handshakeTimeoutMs + 1000);

    ws.on('message', (raw) => {
      const recvPerf = performance.now();
      const recvEpoch = Date.now();
      const byteLength = Buffer.isBuffer(raw) ? raw.length : Buffer.byteLength(String(raw), 'utf8');

      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        state.parseErrors += 1;
        return;
      }

      const msgType = typeof msg?.type === 'string' && msg.type ? msg.type : 'unknown';

      if (msgType !== 'ball') {
        onEvent({ kind: 'other', client: state, msg, msgType, byteLength, recvPerf, recvEpoch });
        return;
      }

      if (
        !Number.isInteger(msg.seq) ||
        msg.seq <= 0 ||
        !Number.isInteger(msg.cycleId) ||
        !msg.ball ||
        typeof msg.ball !== 'object'
      ) {
        state.invalidContract += 1;
        return;
      }

      const stateScope = resolveStateScope(msg);
      const isReplay = stateScope === 'replay';
      const ts = Date.parse(msg.timestamp);
      const clockDeltaMs = Number.isFinite(ts) ? recvEpoch - ts : Number.NaN;

      if (state.seen.has(msg.seq)) {
        state.duplicates += 1;
      } else {
        state.seen.add(msg.seq);
      }
      if (state.seqs.length > 0 && msg.seq <= state.seqs[state.seqs.length - 1]) {
        state.outOfOrder += 1;
      }
      state.seqs.push(msg.seq);
      state.lastSeq = Math.max(state.lastSeq, msg.seq);
      state.ballLog.push({
        seq: msg.seq,
        isReplay,
        stateScope,
        byteLength,
        recvPerf,
        clockDeltaMs,
      });

      onEvent({
        kind: 'ball',
        client: state,
        msg,
        msgType,
        isReplay,
        stateScope,
        byteLength,
        recvPerf,
        clockDeltaMs,
      });
    });

    ws.on('error', (err) => {
      state.errors.push(err.message || String(err));
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });

    ws.on('close', (code, reason) => {
      state.closeCode = code;
      state.closeReason = reason ? reason.toString('utf8') : '';
      if (!state.intentionalClose) {
        state.unexpectedClose = true;
      }
    });

    ws.once('open', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        state.openedPerf = performance.now();
        state.openMs = Number((state.openedPerf - startedPerf).toFixed(2));
        resolve(state);
      }
    });
  });

const closeAll = async (clients) => {
  await Promise.all(
    clients.map(
      (c) =>
        new Promise((resolve) => {
          if (!c || !c.ws) return resolve();
          c.intentionalClose = true;
          if (c.ws.readyState === WebSocket.CLOSED) return resolve();
          const t = setTimeout(() => {
            try {
              c.ws.terminate();
            } catch {
              // Ignore termination errors
            }
            resolve();
          }, 2000);
          c.ws.once('close', () => {
            clearTimeout(t);
            resolve();
          });
          try {
            c.ws.close(1000, 'Verification complete');
          } catch {
            clearTimeout(t);
            try {
              c.ws.terminate();
            } catch {
              // Ignore termination errors
            }
            resolve();
          }
        })
    )
  );
};

const waitUntil = async (predicate, timeoutMs, abortCheck, label) => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (abortCheck && abortCheck()) {
      throw new Error(`Aborted during ${label}: unexpected disconnect rate exceeded threshold.`);
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${label} (${timeoutMs}ms).`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
};

/**
 * Reusable read-only production/remote WebSocket verification runner for M3.
 * Cleanly separates:
 *   1. Connection handshake
 *   2. Initial replay & catch-up to common sequence boundary
 *   3. Steady-state live deliveries (replay frames excluded; >=30 default)
 *   4. Intentional disconnect
 *   5. Reconnect handshake
 *   6. Missed-delivery replay (strictly separated from handshake & live)
 *   7. Post-reconnect live deliveries
 *
 * Never claims M3's 1-second requirement is proven solely by fan-out spread
 * or unsynchronized cross-clock timestamps.
 */
export const runProductionVerification = async ({
  url,
  matchId = 'demo',
  clientCount = 50,
  liveDeliveries = 30,
  disconnectCount = 10,
  gapDeliveries = 5,
  postReconnectDeliveries = 3,
  handshakeTimeoutMs = 10000,
  intervalBudgetMs = 6000,
  quietCatchUpMs = 350,
  mode = 'production-remote',
} = {}) => {
  if (!url) {
    throw new Error('Target URL is required.');
  }
  const { httpBase, wsBase } = normalizeBaseUrl(url);
  const effectiveDisconnect = Math.min(disconnectCount, Math.max(0, clientCount - 1));
  const maxUnexpectedDropRatio = 0.1;

  const payloadBytesByType = new Map();
  const ballRecordsBySeq = new Map();
  const samplePayloads = [];
  const allOpened = [];
  const reasons = [];

  const onEvent = (evt) => {
    const bucketKey =
      evt.kind === 'ball'
        ? evt.isReplay
          ? 'ball_replay'
          : 'ball_live'
        : evt.msgType;
    recordPayloadSize(payloadBytesByType, bucketKey, evt.byteLength);

    if (evt.kind !== 'ball') return;

    if (samplePayloads.length < 3) {
      samplePayloads.push({
        type: evt.msg.type,
        seq: evt.msg.seq,
        cycleId: evt.msg.cycleId,
        inningsNumber: evt.msg.inningsNumber,
        overNumber: evt.msg.overNumber,
        isReplay: evt.isReplay,
        stateScope: evt.stateScope || null,
        bytes: evt.byteLength,
        ballType: evt.msg.ball?.type,
        hasMatchState: Boolean(evt.msg.matchState),
        hasCurrentInnings: Boolean(evt.msg.currentInnings),
      });
    }

    if (!ballRecordsBySeq.has(evt.msg.seq)) {
      ballRecordsBySeq.set(evt.msg.seq, []);
    }
    ballRecordsBySeq.get(evt.msg.seq).push({
      clientLabel: evt.client.label,
      clientIndex: evt.client.clientIndex,
      clientRole: evt.client.clientRole,
      isReplay: evt.isReplay,
      stateScope: evt.stateScope,
      recvPerf: evt.recvPerf,
      clockDeltaMs: evt.clockDeltaMs,
      byteLength: evt.byteLength,
    });
  };

  const overallEventLoop = monitorEventLoopDelay({ resolution: 10 });
  const steadyEventLoop = monitorEventLoopDelay({ resolution: 10 });
  const postReconnEventLoop = monitorEventLoopDelay({ resolution: 10 });
  overallEventLoop.enable();

  try {
    // 0. Pre-test health & initial snapshot (never start from since=0)
    const healthStart = performance.now();
    const healthRes = await fetch(`${httpBase}/api/health`);
    const healthMs = Number((performance.now() - healthStart).toFixed(2));
    const healthBody = await healthRes.text();
    if (!healthRes.ok) {
      throw new Error(`Pre-test health check failed: HTTP ${healthRes.status} (${healthBody})`);
    }

    const snapStart = performance.now();
    const snapRes = await fetch(`${httpBase}/api/matches/${encodeURIComponent(matchId)}`);
    const snapMs = Number((performance.now() - snapStart).toFixed(2));
    if (!snapRes.ok) {
      throw new Error(`Initial snapshot check failed: HTTP ${snapRes.status}`);
    }
    const snap = await snapRes.json();
    const startSeq = snap.match?.lastSeq ?? 0;
    const startCycle = snap.match?.cycleId;

    // 1. PHASE: Connection handshake
    const wsUrl = `${wsBase}/ws?matchId=${encodeURIComponent(matchId)}&since=${startSeq}`;
    const connStart = performance.now();
    const connResults = await Promise.allSettled(
      Array.from({ length: clientCount }, (_, i) =>
        connectClient(wsUrl, `c${i + 1}`, handshakeTimeoutMs, onEvent, {
          clientIndex: i + 1,
          clientRole: 'initial',
        })
      )
    );
    const totalConnectMs = Number((performance.now() - connStart).toFixed(2));

    const clients = [];
    const connectFailures = [];
    for (const r of connResults) {
      if (r.status === 'fulfilled') {
        clients.push(r.value);
        allOpened.push(r.value);
      } else {
        connectFailures.push(r.reason?.message || String(r.reason));
      }
    }

    const connectionHandshake = {
      requested: clientCount,
      connected: clients.length,
      failed: connectFailures.length,
      sampleErrors: connectFailures.slice(0, 5),
      totalConnectMs,
      openMs: computeStats(clients.map((c) => c.openMs)),
    };

    if (clients.length === 0) {
      throw new Error('Zero clients connected successfully. Aborting.');
    }
    if (clients.length !== clientCount) {
      reasons.push(`Incomplete initial connections: ${clients.length}/${clientCount}`);
    }

    const checkDegradation = () =>
      clients.filter((c) => c.unexpectedClose).length >
      Math.ceil(clientCount * maxUnexpectedDropRatio);

    // 2. PHASE: Initial replay & catch-up to a common sequence boundary
    const catchUpStart = performance.now();
    await new Promise((r) => setTimeout(r, quietCatchUpMs));

    const postConnSnapRes = await fetch(`${httpBase}/api/matches/${encodeURIComponent(matchId)}`);
    const postConnSnap = postConnSnapRes.ok ? await postConnSnapRes.json() : null;
    const snapshotAfterConnectSeq = postConnSnap?.match?.lastSeq ?? startSeq;

    const getActiveClients = (list) => list.filter((c) => !c.unexpectedClose);
    const getMaxSeq = (list, floor) =>
      Math.max(floor, ...list.map((c) => c.lastSeq));
    const getMinActiveSeq = (list) => {
      const active = getActiveClients(list);
      return active.length > 0 ? Math.min(...active.map((c) => c.lastSeq)) : 0;
    };

    // Wait until every active client is caught up to the same highest sequence
    await waitUntil(
      () => {
        const active = getActiveClients(clients);
        if (active.length === 0) return false;
        const maxS = getMaxSeq(active, snapshotAfterConnectSeq);
        return active.every((c) => c.lastSeq >= maxS);
      },
      15000,
      checkDegradation,
      'initial catch-up to common sequence boundary'
    );

    const steadyBoundarySeq = getMaxSeq(clients, snapshotAfterConnectSeq);
    const catchUpDurationMs = Number((performance.now() - catchUpStart).toFixed(2));
    const initialIntegrity =
      steadyBoundarySeq > startSeq
        ? validateSequenceRange(clients, startSeq + 1, steadyBoundarySeq)
        : {
            seqRange: 'none',
            expectedPerClient: 0,
            expectedTotal: 0,
            received: 0,
            liveFrames: 0,
            replayFrames: 0,
            missing: 0,
            duplicates: 0,
            outOfOrder: 0,
            parseErrors: 0,
            invalidContract: 0,
            unexpectedDrops: clients.filter((c) => c.unexpectedClose).length,
          };

    const initialReplayAndCatchUp = {
      startSeq,
      snapshotAfterConnectSeq,
      commonBoundarySeq: steadyBoundarySeq,
      durationMs: catchUpDurationMs,
      ...initialIntegrity,
      note: 'Frames received before commonBoundarySeq (and any replay frame without stateScope/matchState/currentInnings) are validated for sequence integrity but excluded from steady-state live metrics.',
    };

    // 3. PHASE: Steady-state live deliveries (strictly after commonBoundarySeq)
    steadyEventLoop.enable();
    const steadyStartSeq = steadyBoundarySeq + 1;
    const steadyTargetSeq = steadyBoundarySeq + liveDeliveries;
    await waitUntil(
      () => getMinActiveSeq(clients) >= steadyTargetSeq,
      liveDeliveries * intervalBudgetMs + 20000,
      checkDegradation,
      `steady-state live deliveries (${liveDeliveries} balls, seq ${steadyStartSeq}..${steadyTargetSeq})`
    );
    const steadyEndSeq = steadyTargetSeq;
    // Give any trailing client a brief window for late duplicate checks on steadyStartSeq..steadyEndSeq
    await new Promise((r) => setTimeout(r, 150));
    steadyEventLoop.disable();

    const steadyIntegrity = validateSequenceRange(clients, steadyStartSeq, steadyEndSeq);
    const steadySpread = buildLiveSpreadMetrics(ballRecordsBySeq, {
      startSeq: steadyStartSeq,
      endSeq: steadyEndSeq,
      expectedClients: clientCount,
    });

    const steadyStateLive = {
      requiredDeliveries: liveDeliveries,
      clientsRequested: clientCount,
      clientsActiveAtEnd: getActiveClients(clients).length,
      ...steadyIntegrity,
      ...steadySpread,
      m3EvaluationNote:
        'Fan-out spread measures client-to-client arrival delta on one machine. It does NOT measure true server post-commit-to-client latency and cannot by itself prove M3 (<1s server-to-client).',
    };

    // 4. PHASE: Intentional disconnect
    let intentionalDisconnect = null;
    let reconnectHandshake = null;
    let missedDeliveryReplay = null;
    let postReconnectLive = null;
    const staying = clients.slice(effectiveDisconnect);
    let finalSeq = steadyEndSeq;

    if (effectiveDisconnect > 0) {
      const toDisconnect = clients.slice(0, effectiveDisconnect);
      const disconnectMeta = toDisconnect.map((c) => ({
        label: c.label,
        clientIndex: c.clientIndex,
        lastSeqAtDisconnect: c.lastSeq,
      }));
      const roleByClientLabel = new Map();
      for (const s of staying) {
        s.clientRole = 'staying';
        roleByClientLabel.set(s.label, 'staying');
      }
      const discStart = performance.now();
      await closeAll(toDisconnect);
      const discDurationMs = Number((performance.now() - discStart).toFixed(2));
      const disconnectBoundarySeq = Math.max(
        steadyEndSeq,
        ...disconnectMeta.map((m) => m.lastSeqAtDisconnect)
      );

      intentionalDisconnect = {
        disconnected: toDisconnect.length,
        staying: staying.length,
        durationMs: discDurationMs,
        disconnectBoundarySeq,
        minLastSeq: Math.min(...disconnectMeta.map((m) => m.lastSeqAtDisconnect)),
        maxLastSeq: Math.max(...disconnectMeta.map((m) => m.lastSeqAtDisconnect)),
      };

      // Wait for gap deliveries on staying clients
      const gapTargetSeq = disconnectBoundarySeq + gapDeliveries;
      await waitUntil(
        () => getMinActiveSeq(staying) >= gapTargetSeq,
        gapDeliveries * intervalBudgetMs + 20000,
        () =>
          staying.filter((c) => c.unexpectedClose).length >
          Math.ceil(staying.length * maxUnexpectedDropRatio),
        `gap deliveries (${gapDeliveries} balls)`
      );
      const reconnectBoundarySeq = getMaxSeq(staying, gapTargetSeq);

      // 5. PHASE: Reconnect handshake + 6. PHASE: Missed-delivery replay (tracked separately!)
      const reconnResults = await Promise.allSettled(
        disconnectMeta.map((meta) => {
          const rUrl = `${wsBase}/ws?matchId=${encodeURIComponent(matchId)}&since=${meta.lastSeqAtDisconnect}`;
          return connectClient(rUrl, `${meta.label}-re`, handshakeTimeoutMs, onEvent, {
            clientIndex: meta.clientIndex,
            clientRole: 'reconnected',
          }).then((c) => {
            roleByClientLabel.set(c.label, 'reconnected');
            allOpened.push(c);
            return { client: c, meta };
          });
        })
      );

      const reconnected = [];
      const reconnectFailures = [];
      for (const r of reconnResults) {
        if (r.status === 'fulfilled') reconnected.push(r.value);
        else reconnectFailures.push(r.reason?.message || String(r.reason));
      }

      reconnectHandshake = {
        requested: effectiveDisconnect,
        connected: reconnected.length,
        failed: reconnectFailures.length,
        sampleErrors: reconnectFailures.slice(0, 5),
        openMs: computeStats(reconnected.map((r) => r.client.openMs)),
      };

      // Wait until every reconnected client finishes catching up to reconnectBoundarySeq
      const activeReconnected = reconnected.filter((r) => !r.client.unexpectedClose);
      if (activeReconnected.length > 0) {
        await waitUntil(
          () => activeReconnected.every((r) => r.client.lastSeq >= reconnectBoundarySeq),
          15000,
          null,
          'missed-delivery replay catch-up'
        );
      }

      // Compute exact replay duration strictly AFTER open (excludes TLS/WS handshake!)
      const replayAfterOpenMs = [];
      const totalRecoveryFromStartMs = [];
      let replayFramesTotal = 0;
      let exactMissedOrdered = 0;
      let missedMissing = 0;
      let missedDuplicates = 0;
      let missedOutOfOrder = 0;

      for (const { client, meta } of reconnected) {
        const expectedGap = [];
        for (let s = meta.lastSeqAtDisconnect + 1; s <= reconnectBoundarySeq; s += 1) {
          expectedGap.push(s);
        }

        const gapEntries = client.ballLog.filter(
          (e) => e.seq > meta.lastSeqAtDisconnect && e.seq <= reconnectBoundarySeq
        );
        replayFramesTotal += gapEntries.filter((e) => e.isReplay).length;

        const lastGapEntry = gapEntries.find((e) => e.seq === reconnectBoundarySeq);
        if (lastGapEntry && client.openedPerf !== null) {
          replayAfterOpenMs.push(Math.max(0, lastGapEntry.recvPerf - client.openedPerf));
          totalRecoveryFromStartMs.push(Math.max(0, lastGapEntry.recvPerf - client.startedPerf));
        }

        const seenGap = new Set();
        let prev = 0;
        let ordered = true;
        for (const e of gapEntries) {
          if (seenGap.has(e.seq)) {
            missedDuplicates += 1;
            ordered = false;
          } else {
            seenGap.add(e.seq);
          }
          if (prev > 0 && e.seq <= prev) {
            missedOutOfOrder += 1;
            ordered = false;
          }
          prev = e.seq;
        }
        for (const s of expectedGap) {
          if (!seenGap.has(s)) {
            missedMissing += 1;
            ordered = false;
          }
        }
        if (ordered && gapEntries.length === expectedGap.length) {
          exactMissedOrdered += 1;
        }
      }

      missedDeliveryReplay = {
        clientsReconnected: reconnected.length,
        gapSeqRange: `${disconnectBoundarySeq + 1}..${reconnectBoundarySeq}`,
        gapDeliveriesObserved: reconnectBoundarySeq - disconnectBoundarySeq,
        replayFramesObserved: replayFramesTotal,
        exactOrderedSuccess: `${exactMissedOrdered}/${effectiveDisconnect}`,
        exactOrderedCount: exactMissedOrdered,
        missing: missedMissing,
        duplicates: missedDuplicates,
        outOfOrder: missedOutOfOrder,
        replayAfterOpenMs: computeStats(replayAfterOpenMs),
        totalRecoveryIncludingHandshakeMs: computeStats(totalRecoveryFromStartMs),
      };

      // 7. PHASE: Post-reconnect live deliveries across staying + reconnected clients
      postReconnEventLoop.enable();
      const allActiveAfterReconnect = [...staying, ...reconnected.map((r) => r.client)];
      const postLiveStartSeq = reconnectBoundarySeq + 1;
      const postLiveTargetSeq = reconnectBoundarySeq + postReconnectDeliveries;

      await waitUntil(
        () => getMinActiveSeq(allActiveAfterReconnect) >= postLiveTargetSeq,
        postReconnectDeliveries * intervalBudgetMs + 20000,
        null,
        'post-reconnect live deliveries'
      );
      await new Promise((r) => setTimeout(r, 150));
      postReconnEventLoop.disable();
      finalSeq = postLiveTargetSeq;

      const postLiveIntegrity = validateSequenceRange(
        allActiveAfterReconnect,
        postLiveStartSeq,
        finalSeq
      );
      const postLiveSpread = buildLiveSpreadMetrics(ballRecordsBySeq, {
        startSeq: postLiveStartSeq,
        endSeq: finalSeq,
        expectedClients: clientCount,
        roleByClientLabel,
      });

      // Full continuity check on reconnected clients: missed + post-reconnect strictly in order
      let fullReconnExact = 0;
      for (const { client, meta } of reconnected) {
        const expected = [];
        for (let s = meta.lastSeqAtDisconnect + 1; s <= finalSeq; s += 1) expected.push(s);
        const boundedSeqs = client.seqs.filter((val) => val <= finalSeq);
        if (
          boundedSeqs.length === expected.length &&
          boundedSeqs.every((val, idx) => val === expected[idx])
        ) {
          fullReconnExact += 1;
        }
      }

      postReconnectLive = {
        clients: allActiveAfterReconnect.length,
        requiredDeliveries: postReconnectDeliveries,
        fullSequenceRecoverySuccess: `${fullReconnExact}/${effectiveDisconnect}`,
        fullSequenceRecoveryCount: fullReconnExact,
        ...postLiveIntegrity,
        ...postLiveSpread,
      };

      if (reconnectHandshake.connected !== effectiveDisconnect) {
        reasons.push(
          `Incomplete reconnect handshakes: ${reconnectHandshake.connected}/${effectiveDisconnect}`
        );
      }
      if (exactMissedOrdered !== effectiveDisconnect) {
        reasons.push(
          `Missed-delivery replay incomplete/unordered: ${exactMissedOrdered}/${effectiveDisconnect}`
        );
      }
      if (fullReconnExact !== effectiveDisconnect) {
        reasons.push(
          `Full post-reconnect sequence recovery mismatch: ${fullReconnExact}/${effectiveDisconnect}`
        );
      }
      if (
        postLiveIntegrity.missing > 0 ||
        postLiveIntegrity.duplicates > 0 ||
        postLiveIntegrity.outOfOrder > 0 ||
        postLiveIntegrity.parseErrors > 0 ||
        postLiveIntegrity.invalidContract > 0
      ) {
        reasons.push('Integrity failure during post-reconnect live deliveries');
      }
    }

    // Staying clients end-to-end continuity
    const stayingIntegrity = validateSequenceRange(staying, startSeq + 1, finalSeq);

    // Post-test health check
    const postHealthStart = performance.now();
    const postHealthRes = await fetch(`${httpBase}/api/health`);
    const postHealthMs = Number((performance.now() - postHealthStart).toFixed(2));
    const postHealthBody = await postHealthRes.text();

      // Note: replay frames omit stateScope/matchState/currentInnings; partial live sends currentInnings; full live sends matchState.
    if (
      initialIntegrity.missing > 0 ||
      initialIntegrity.duplicates > 0 ||
      initialIntegrity.outOfOrder > 0 ||
      initialIntegrity.parseErrors > 0 ||
      initialIntegrity.invalidContract > 0
    ) {
      reasons.push('Integrity failure during initial replay/catch-up');
    }
    if (steadySpread.qualifyingDeliveries < liveDeliveries) {
      reasons.push(
        `Insufficient pure steady-state live deliveries: ${steadySpread.qualifyingDeliveries}/${liveDeliveries}`
      );
    }
    if (steadySpread.incompleteClientDeliveries > 0) {
      reasons.push(
        `Steady-state deliveries with incomplete client receipt: ${steadySpread.incompleteClientDeliveries}`
      );
    }
    if (
      steadyIntegrity.missing > 0 ||
      steadyIntegrity.duplicates > 0 ||
      steadyIntegrity.outOfOrder > 0 ||
      steadyIntegrity.parseErrors > 0 ||
      steadyIntegrity.invalidContract > 0 ||
      steadyIntegrity.unexpectedDrops > 0
    ) {
      reasons.push('Integrity or disconnect failure during steady-state live deliveries');
    }
    if (
      stayingIntegrity.missing > 0 ||
      stayingIntegrity.duplicates > 0 ||
      stayingIntegrity.outOfOrder > 0 ||
      stayingIntegrity.unexpectedDrops > 0
    ) {
      reasons.push('Integrity or disconnect failure on staying clients');
    }
    if (!postHealthRes.ok) {
      reasons.push(`Post-test health check failed: HTTP ${postHealthRes.status}`);
    }

    const integrityStatus = reasons.length === 0 ? 'PASS' : 'FAIL';

    const latencyViolations = [
      ...steadySpread.outlierDeliveries.map((d) => ({ phase: 'steadyStateLive', ...d })),
      ...((postReconnectLive?.outlierDeliveries || []).map((d) => ({
        phase: 'postReconnectLive',
        ...d,
      }))),
    ];
    const latencyStatus = latencyViolations.length === 0 ? 'PASS' : 'VIOLATION';
    const overallStatus =
      integrityStatus === 'FAIL'
        ? 'FAIL'
        : latencyStatus === 'VIOLATION'
          ? 'PASS_WITH_LATENCY_VIOLATIONS'
          : 'PASS';

    overallEventLoop.disable();

    const report = {
      status: overallStatus,
      integrityStatus,
      latencyStatus,
      mode,
      targetUrl: httpBase,
      matchId,
      failureReasons: reasons,
      latencyViolationsCount: latencyViolations.length,
      latencyViolations,
      testClientEventLoopMs: {
        note: 'Local test-client Node.js event loop lag (monitorEventLoopDelay, resolution 10ms; Windows OS timer floor is ~15.6ms).',
        overall: summarizeEventLoop(overallEventLoop),
        steadyState: summarizeEventLoop(steadyEventLoop),
        postReconnect: summarizeEventLoop(postReconnEventLoop),
      },
      m3ClaimsDisclaimer:
        'Remote verification measures relative fan-out spread across clients on one machine and delivery intervals. It does NOT directly prove server-side post-commit-to-client latency (<1000ms) without synchronized clocks or server-side broadcast timing instrumentation.',
      preTestHealth: { status: healthRes.status, ms: healthMs, body: healthBody },
      initialSnapshot: {
        status: snapRes.status,
        ms: snapMs,
        cycleId: startCycle,
        lastSeq: startSeq,
        matchStatus: snap.match?.status,
      },
      phases: {
        connectionHandshake,
        initialReplayAndCatchUp,
        steadyStateLive,
        intentionalDisconnect,
        reconnectHandshake,
        missedDeliveryReplay,
        postReconnectLive,
      },
      stayingClientsTotal: {
        count: staying.length,
        ...stayingIntegrity,
      },
      payloadBytesByType: summarizePayloadBytes(payloadBytesByType),
      samplePayloads,
      postTestHealth: { status: postHealthRes.status, ms: postHealthMs, body: postHealthBody },
    };

    return {
      report,
      passed: overallStatus === 'PASS',
      integrityPassed: integrityStatus === 'PASS',
      latencyPassed: latencyStatus === 'PASS',
    };
  } finally {
    overallEventLoop.disable();
    steadyEventLoop.disable();
    postReconnEventLoop.disable();
    await closeAll(allOpened);
  }
};

const runCli = async () => {
  const args = process.argv.slice(2);
  const rawUrl = parseArg(args, '--url', process.env.PROD_URL || '');
  if (!rawUrl) {
    console.error(
      'Usage: node server/src/scripts/verifyProductionWebSocket.js --url <https://host> [--match demo] [--clients 50] [--deliveries 30] [--disconnect 10] [--gap 5] [--post-reconnect 3] [--timeout 10000]'
    );
    process.exitCode = 1;
    return;
  }

  const { report, integrityPassed, latencyPassed } = await runProductionVerification({
    url: rawUrl,
    matchId: parseArg(args, '--match', 'demo'),
    clientCount: parsePositiveInt(parseArg(args, '--clients', '50'), '--clients'),
    liveDeliveries: parsePositiveInt(parseArg(args, '--deliveries', '30'), '--deliveries'),
    disconnectCount: parseNonNegativeInt(parseArg(args, '--disconnect', '10'), '--disconnect'),
    gapDeliveries: parsePositiveInt(parseArg(args, '--gap', '5'), '--gap'),
    postReconnectDeliveries: parsePositiveInt(
      parseArg(args, '--post-reconnect', '3'),
      '--post-reconnect'
    ),
    handshakeTimeoutMs: parsePositiveInt(parseArg(args, '--timeout', '10000'), '--timeout'),
    mode: 'production-remote',
  });

  console.log(JSON.stringify(report, null, 2));
  if (!integrityPassed) {
    process.exitCode = 1;
  } else if (!latencyPassed) {
    // Non-zero exit code 2 ensures latency violations are never hidden behind exit 0
    process.exitCode = 2;
  }
};

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  runCli().catch((err) => {
    console.error(
      JSON.stringify({ status: 'INCOMPLETE', error: err?.message || String(err) }, null, 2)
    );
    process.exitCode = 1;
  });
}
