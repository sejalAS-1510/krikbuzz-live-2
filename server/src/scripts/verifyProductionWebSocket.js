import { performance } from 'node:perf_hooks';
import WebSocket from 'ws';

const parseArg = (flag, fallback) => {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
};

const parsePositiveInt = (raw, fallback, name) => {
  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid ${name}: expected positive integer, received "${raw}".`);
  }
  return value;
};

const parseNonNegativeInt = (raw, fallback, name) => {
  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid ${name}: expected non-negative integer, received "${raw}".`);
  }
  return value;
};

const percentile = (sorted, p) => {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(2));
};

const normalizeBaseUrl = (rawUrl) => {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}". Use http:// or https://.`);
  }
  const httpBase = `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
  const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsBase = `${wsProtocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
  return { httpBase, wsBase };
};

const connectClient = (url, label, handshakeTimeoutMs, onBall) =>
  new Promise((resolve, reject) => {
    const started = performance.now();
    let settled = false;
    const ws = new WebSocket(url, { handshakeTimeout: handshakeTimeoutMs });
    const state = {
      label,
      ws,
      openMs: null,
      seqs: [],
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
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        state.parseErrors += 1;
        return;
      }
      if (msg.type !== 'ball') return;

      const recvPerf = performance.now();
      const recvEpoch = Date.now();
      if (!Number.isInteger(msg.seq) || msg.seq <= 0) {
        state.invalidContract += 1;
        return;
      }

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
      onBall(state, msg, recvPerf, recvEpoch);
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
        state.openMs = Number((performance.now() - started).toFixed(2));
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

const waitForSeq = async (getSeq, target, timeoutMs, abortCheck) => {
  const deadline = Date.now() + timeoutMs;
  while (getSeq() < target) {
    if (abortCheck && abortCheck()) {
      throw new Error('Aborted due to significant unexpected disconnect rate (>10%).');
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for seq >= ${target} (current: ${getSeq()}).`);
    }
    await new Promise((r) => setTimeout(r, 150));
  }
};

/**
 * Reusable read-only production/remote WebSocket verification tool.
 * - Initializes from current GET /api/matches/:matchId lastSeq (never since=0).
 * - Never writes data or triggers admin simulation.
 * - Aborts and closes all sockets cleanly if service degradation is detected.
 *
 * Usage:
 *   node server/src/scripts/verifyProductionWebSocket.js \
 *     --url https://your-app.example.com \
 *     --match demo \
 *     --clients 50 \
 *     --deliveries 20 \
 *     --disconnect 10 \
 *     --gap 5 \
 *     --post-reconnect 3
 */
const run = async () => {
  const rawUrl = parseArg('--url', process.env.PROD_URL || '');
  if (!rawUrl) {
    console.error(
      'Usage: node server/src/scripts/verifyProductionWebSocket.js --url <https://host> [--match demo] [--clients 50] [--deliveries 20] [--disconnect 10] [--gap 5] [--post-reconnect 3] [--timeout 10000]'
    );
    process.exitCode = 1;
    return;
  }

  const { httpBase, wsBase } = normalizeBaseUrl(rawUrl);
  const matchId = parseArg('--match', 'demo');
  const clientCount = parsePositiveInt(parseArg('--clients', '50'), 50, '--clients');
  const liveDeliveries = parsePositiveInt(parseArg('--deliveries', '20'), 20, '--deliveries');
  const disconnectArg = parseNonNegativeInt(parseArg('--disconnect', '10'), 10, '--disconnect');
  const disconnectCount = Math.min(disconnectArg, Math.max(0, clientCount - 1));
  const gapDeliveries = parsePositiveInt(parseArg('--gap', '5'), 5, '--gap');
  const postReconnectDeliveries = parsePositiveInt(
    parseArg('--post-reconnect', '3'),
    3,
    '--post-reconnect'
  );
  const handshakeTimeoutMs = parsePositiveInt(parseArg('--timeout', '10000'), 10000, '--timeout');

  const maxConnectFailureRatio = 0.05;
  const maxUnexpectedDropRatio = 0.1;

  const seqFirstSeenPerf = new Map();
  const seqSpreadMs = new Map();
  const rawClockDeltas = [];
  const uniqueSeqArrivalPerf = [];
  const samplePayloads = [];

  const onBall = (_clientState, msg, recvPerf, recvEpoch) => {
    if (samplePayloads.length < 2) {
      samplePayloads.push({
        type: msg.type,
        seq: msg.seq,
        cycleId: msg.cycleId,
        inningsNumber: msg.inningsNumber,
        overNumber: msg.overNumber,
        timestamp: msg.timestamp,
        ballType: msg.ball?.type,
        hasMatchState: Boolean(msg.matchState),
      });
    }

    if (!seqFirstSeenPerf.has(msg.seq)) {
      seqFirstSeenPerf.set(msg.seq, recvPerf);
      seqSpreadMs.set(msg.seq, [0]);
      uniqueSeqArrivalPerf.push({ seq: msg.seq, perf: recvPerf });
    } else {
      seqSpreadMs.get(msg.seq).push(recvPerf - seqFirstSeenPerf.get(msg.seq));
    }

    const ts = Date.parse(msg.timestamp);
    if (Number.isFinite(ts)) {
      rawClockDeltas.push(recvEpoch - ts);
    }
  };

  const allOpened = [];
  let failed = false;

  try {
    // 1. Pre-test health & current snapshot (never start from since=0)
    const healthStart = performance.now();
    const healthRes = await fetch(`${httpBase}/api/health`);
    const healthMs = Number((performance.now() - healthStart).toFixed(2));
    const healthBody = await healthRes.text();
    if (!healthRes.ok) {
      throw new Error(`Health check failed: HTTP ${healthRes.status} (${healthBody})`);
    }

    const snapStart = performance.now();
    const snapRes = await fetch(`${httpBase}/api/matches/${encodeURIComponent(matchId)}`);
    const snapMs = Number((performance.now() - snapStart).toFixed(2));
    if (!snapRes.ok) {
      throw new Error(`Snapshot check failed: HTTP ${snapRes.status}`);
    }
    const snap = await snapRes.json();
    const startSeq = snap.match?.lastSeq ?? 0;
    const startCycle = snap.match?.cycleId;

    const wsUrl = `${wsBase}/ws?matchId=${encodeURIComponent(matchId)}&since=${startSeq}`;

    // 2. Connect simultaneous clients
    const connStart = performance.now();
    const results = await Promise.allSettled(
      Array.from({ length: clientCount }, (_, i) =>
        connectClient(wsUrl, `c${i + 1}`, handshakeTimeoutMs, onBall)
      )
    );
    const totalConnectMs = Number((performance.now() - connStart).toFixed(2));

    const clients = [];
    const connectFailures = [];
    for (const r of results) {
      if (r.status === 'fulfilled') {
        clients.push(r.value);
        allOpened.push(r.value);
      } else {
        connectFailures.push(r.reason?.message || String(r.reason));
      }
    }

    const openLatencies = clients.map((c) => c.openMs).sort((a, b) => a - b);
    const connectSummary = {
      requested: clientCount,
      connected: clients.length,
      failed: connectFailures.length,
      sampleErrors: connectFailures.slice(0, 3),
      totalConnectMs,
      openLatencyMs: {
        min: openLatencies[0] ?? 0,
        avg: openLatencies.length
          ? Number((openLatencies.reduce((a, b) => a + b, 0) / openLatencies.length).toFixed(2))
          : 0,
        p95: percentile(openLatencies, 95),
        max: openLatencies[openLatencies.length - 1] ?? 0,
      },
    };

    if (connectFailures.length / clientCount > maxConnectFailureRatio) {
      throw new Error(
        `Significant connection failure rate: ${connectFailures.length}/${clientCount}. Aborting.`
      );
    }

    // 3. Observe live deliveries
    const getMaxSeq = () => Math.max(startSeq, ...clients.map((c) => c.lastSeq));
    const checkDegradation = () =>
      clients.filter((c) => c.unexpectedClose).length >
      Math.ceil(clientCount * maxUnexpectedDropRatio);

    await new Promise((r) => setTimeout(r, 800));
    const phase1StartSeq = startSeq + 1;
    const phase1TargetSeq = Math.max(getMaxSeq(), startSeq) + liveDeliveries;
    await waitForSeq(getMaxSeq, phase1TargetSeq, liveDeliveries * 6000 + 15000, checkDegradation);
    await new Promise((r) => setTimeout(r, 600));
    const phase1EndSeq = getMaxSeq();

    const phase1Deliveries = phase1EndSeq - startSeq;
    let phase1Received = 0;
    let phase1Missing = 0;
    let phase1Duplicates = 0;
    let phase1OutOfOrder = 0;
    let phase1UnexpectedDrops = 0;
    let phase1ParseErrors = 0;
    let phase1InvalidContract = 0;

    for (const c of clients) {
      phase1Received += c.seqs.length;
      phase1Duplicates += c.duplicates;
      phase1OutOfOrder += c.outOfOrder;
      phase1ParseErrors += c.parseErrors;
      phase1InvalidContract += c.invalidContract;
      if (c.unexpectedClose) phase1UnexpectedDrops += 1;
      for (let s = phase1StartSeq; s <= phase1EndSeq; s += 1) {
        if (!c.seen.has(s)) phase1Missing += 1;
      }
    }

    const allSpreads = [];
    for (let s = phase1StartSeq; s <= phase1EndSeq; s += 1) {
      const arr = seqSpreadMs.get(s);
      if (arr) allSpreads.push(...arr);
    }
    const sortedSpreads = [...allSpreads].sort((a, b) => a - b);

    const sortedArrivals = [...uniqueSeqArrivalPerf].sort((a, b) => a.seq - b.seq);
    const intervals = [];
    for (let i = 1; i < sortedArrivals.length; i += 1) {
      if (sortedArrivals[i].seq === sortedArrivals[i - 1].seq + 1) {
        intervals.push(Number((sortedArrivals[i].perf - sortedArrivals[i - 1].perf).toFixed(2)));
      }
    }
    const sortedIntervals = [...intervals].sort((a, b) => a - b);
    const sortedClockDeltas = [...rawClockDeltas].sort((a, b) => a - b);

    // 4. Optional disconnect & reconnect replay verification
    let reconnectReport = null;
    const staying = clients.slice(disconnectCount);
    let finalSeq = phase1EndSeq;

    if (disconnectCount > 0) {
      const toDisconnect = clients.slice(0, disconnectCount);
      const reconnectMeta = toDisconnect.map((c) => ({ label: c.label, lastSeq: c.lastSeq }));
      await closeAll(toDisconnect);

      const getStayingSeq = () => Math.max(phase1EndSeq, ...staying.map((c) => c.lastSeq));
      const gapTargetSeq = getStayingSeq() + gapDeliveries;
      await waitForSeq(getStayingSeq, gapTargetSeq, gapDeliveries * 6000 + 15000);
      const reconnectBoundarySeq = getStayingSeq();

      const replayTimes = [];
      const reconnResults = await Promise.allSettled(
        reconnectMeta.map((meta) => {
          const started = performance.now();
          const rUrl = `${wsBase}/ws?matchId=${encodeURIComponent(matchId)}&since=${meta.lastSeq}`;
          const tracker = { done: false };
          return connectClient(rUrl, `${meta.label}-re`, handshakeTimeoutMs, (_s, msg, recvPerf) => {
            if (!tracker.done && msg.seq >= reconnectBoundarySeq) {
              replayTimes.push(Number((recvPerf - started).toFixed(2)));
              tracker.done = true;
            }
          }).then((c) => {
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

      const finalTargetSeq = reconnectBoundarySeq + postReconnectDeliveries;
      await waitForSeq(getStayingSeq, finalTargetSeq, postReconnectDeliveries * 6000 + 15000);
      await new Promise((r) => setTimeout(r, 800));
      finalSeq = Math.max(getStayingSeq(), ...reconnected.map((r) => r.client.lastSeq));

      let exactOrderedReplaySuccess = 0;
      let reconnectMissing = 0;
      let reconnectDuplicates = 0;
      let reconnectOutOfOrder = 0;

      for (const { client, meta } of reconnected) {
        const expected = [];
        for (let s = meta.lastSeq + 1; s <= finalSeq; s += 1) expected.push(s);
        const exactMatch =
          client.seqs.length === expected.length &&
          client.seqs.every((val, i) => val === expected[i]);
        if (exactMatch) exactOrderedReplaySuccess += 1;
        for (const s of expected) {
          if (!client.seen.has(s)) reconnectMissing += 1;
        }
        reconnectDuplicates += client.duplicates;
        reconnectOutOfOrder += client.outOfOrder;
      }

      const sortedReplay = [...replayTimes].sort((a, b) => a - b);
      reconnectReport = {
        disconnected: disconnectCount,
        reconnected: reconnected.length,
        reconnectFailures: reconnectFailures.length,
        gapDeliveries: reconnectBoundarySeq - phase1EndSeq,
        postReconnectDeliveries: finalSeq - reconnectBoundarySeq,
        finalSeq,
        exactOrderedReplaySuccess: `${exactOrderedReplaySuccess}/${disconnectCount}`,
        missing: reconnectMissing,
        duplicates: reconnectDuplicates,
        outOfOrder: reconnectOutOfOrder,
        replayCompletionMs: {
          samples: sortedReplay.length,
          min: sortedReplay[0] ?? 0,
          avg: sortedReplay.length
            ? Number((sortedReplay.reduce((a, b) => a + b, 0) / sortedReplay.length).toFixed(2))
            : 0,
          max: sortedReplay[sortedReplay.length - 1] ?? 0,
        },
      };

      if (
        reconnectFailures.length > 0 ||
        exactOrderedReplaySuccess !== disconnectCount ||
        reconnectMissing > 0 ||
        reconnectDuplicates > 0 ||
        reconnectOutOfOrder > 0
      ) {
        failed = true;
      }
    }

    // 5. Staying clients full-run continuity
    let stayingMissing = 0;
    let stayingDuplicates = 0;
    let stayingOutOfOrder = 0;
    let stayingDropped = 0;
    for (const c of staying) {
      if (c.unexpectedClose) stayingDropped += 1;
      stayingDuplicates += c.duplicates;
      stayingOutOfOrder += c.outOfOrder;
      for (let s = phase1StartSeq; s <= finalSeq; s += 1) {
        if (!c.seen.has(s)) stayingMissing += 1;
      }
    }

    // 6. Post-test health check
    const postHealthStart = performance.now();
    const postHealthRes = await fetch(`${httpBase}/api/health`);
    const postHealthMs = Number((performance.now() - postHealthStart).toFixed(2));
    const postHealthBody = await postHealthRes.text();

    const report = {
      mode: 'production-remote',
      targetUrl: httpBase,
      matchId,
      preTestHealth: { status: healthRes.status, ms: healthMs, body: healthBody },
      initialSnapshot: {
        status: snapRes.status,
        ms: snapMs,
        cycleId: startCycle,
        lastSeq: startSeq,
        matchStatus: snap.match?.status,
      },
      connect: connectSummary,
      phase1Live: {
        clients: clients.length,
        seqRange: `${phase1StartSeq}..${phase1EndSeq}`,
        deliveriesObserved: phase1Deliveries,
        expectedMessages: clients.length * phase1Deliveries,
        receivedMessages: phase1Received,
        missing: phase1Missing,
        duplicates: phase1Duplicates,
        outOfOrder: phase1OutOfOrder,
        unexpectedDrops: phase1UnexpectedDrops,
        parseErrors: phase1ParseErrors,
        invalidContract: phase1InvalidContract,
        fanoutSpreadMs: {
          note: 'Relative arrival spread across clients on a single local clock. Includes handshake/replay overlap if deliveries arrive during initial connection.',
          samples: sortedSpreads.length,
          avg: sortedSpreads.length
            ? Number((sortedSpreads.reduce((a, b) => a + b, 0) / sortedSpreads.length).toFixed(2))
            : 0,
          p95: percentile(sortedSpreads, 95),
          p99: percentile(sortedSpreads, 99),
          max: sortedSpreads.length ? Number(sortedSpreads[sortedSpreads.length - 1].toFixed(2)) : 0,
        },
        deliveryIntervalsMs: {
          samples: sortedIntervals.length,
          min: sortedIntervals[0] ?? 0,
          avg: sortedIntervals.length
            ? Number((sortedIntervals.reduce((a, b) => a + b, 0) / sortedIntervals.length).toFixed(2))
            : 0,
          max: sortedIntervals[sortedIntervals.length - 1] ?? 0,
          exceeding3000ms: sortedIntervals.filter((v) => v > 3000).length,
        },
        crossClockDeltaMs: {
          note: 'clientEpoch - msg.timestamp (NOT reliable server-side latency; includes clock skew + network latency).',
          samples: sortedClockDeltas.length,
          min: sortedClockDeltas[0] ?? 0,
          avg: sortedClockDeltas.length
            ? Number((sortedClockDeltas.reduce((a, b) => a + b, 0) / sortedClockDeltas.length).toFixed(1))
            : 0,
          p95: percentile(sortedClockDeltas, 95),
          p99: percentile(sortedClockDeltas, 99),
          max: sortedClockDeltas[sortedClockDeltas.length - 1] ?? 0,
        },
        samplePayloads,
      },
      reconnect: reconnectReport,
      stayingClientsTotal: {
        count: staying.length,
        seqRange: `${phase1StartSeq}..${finalSeq}`,
        missing: stayingMissing,
        duplicates: stayingDuplicates,
        outOfOrder: stayingOutOfOrder,
        unexpectedDrops: stayingDropped,
      },
      postTestHealth: { status: postHealthRes.status, ms: postHealthMs, body: postHealthBody },
    };

    console.log(JSON.stringify(report, null, 2));

    if (
      phase1Missing > 0 ||
      phase1Duplicates > 0 ||
      phase1OutOfOrder > 0 ||
      phase1ParseErrors > 0 ||
      phase1InvalidContract > 0 ||
      stayingMissing > 0 ||
      stayingDuplicates > 0 ||
      stayingOutOfOrder > 0 ||
      !postHealthRes.ok
    ) {
      failed = true;
    }

    if (failed) {
      process.exitCode = 1;
    }
  } finally {
    await closeAll(allOpened);
    console.error(`[cleanup] closed ${allOpened.length} sockets`);
  }
};

await run();
