import http from 'node:http';
import { performance } from 'node:perf_hooks';
import mongoose from 'mongoose';
import WebSocket from 'ws';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import app from '../app.js';
import Match from '../models/Match.js';
import Ball from '../models/Ball.js';
import BallArchive from '../models/BallArchive.js';
import SimulatorLease from '../models/SimulatorLease.js';
import { getOrCreateDemoMatch } from '../services/matchPersistence.js';
import { MatchSimulator } from '../services/matchSimulator.js';
import { createWebSocketGateway } from '../websocket/wsServer.js';

const parseArg = (flag, fallback) => {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
};

const percentile = (sorted, p) => {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(2));
};

const connectWsClient = (url, onBall) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const state = {
      ws,
      seqs: [],
      lastSeq: 0,
      duplicates: 0,
      outOfOrder: 0,
      seen: new Set(),
      closed: false,
    };

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type !== 'ball') return;

      const receiptPerf = performance.now();
      const receiptEpoch = Date.now();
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
      onBall(msg, receiptPerf, receiptEpoch);
    });

    ws.on('close', () => {
      state.closed = true;
    });
    ws.once('open', () => resolve(state));
    ws.once('error', reject);
  });

const runIsolatedLocalVerification = async ({
  clientCount = 50,
  liveDeliveries = 20,
  disconnectCount = 10,
  gapDeliveries = 5,
  postReconnectDeliveries = 3,
  intervalMs = 2500,
} = {}) => {
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    binary: { version: '8.0.15' },
  });

  await mongoose.connect(replSet.getUri(), { dbName: 'krikbuzz_live_ws_load' });
  await Match.syncIndexes();
  await Ball.syncIndexes();
  await BallArchive.syncIndexes();
  await SimulatorLease.syncIndexes();
  await getOrCreateDemoMatch();

  const server = http.createServer(app);
  const sim = new MatchSimulator({ matchId: 'demo', intervalMs });
  const wsGateway = createWebSocketGateway({ server, simulator: sim });

  const postCommitTimes = new Map();
  let latestSeq = 0;
  sim.onDelivery((evt) => {
    latestSeq = evt.ball.seq;
    postCommitTimes.set(evt.ball.seq, performance.now());
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const wsUrl = `ws://127.0.0.1:${server.address().port}/ws?matchId=demo&since=0`;

  const memBefore = process.memoryUsage();
  const liveLatencies = [];
  const replayLatencies = [];
  const liveSeqTargets = new Set();

  let clients = [];
  try {
    // 1. Connect all 50 simultaneous clients BEFORE starting simulator
    clients = await Promise.all(
      Array.from({ length: clientCount }, (_, idx) =>
        connectWsClient(wsUrl, (msg, receiptPerf) => {
          const commitPerf = postCommitTimes.get(msg.seq);
          if (commitPerf !== undefined && liveSeqTargets.has(msg.seq)) {
            liveLatencies.push(receiptPerf - commitPerf);
          }
        })
      )
    );

    const connectedCount = wsGateway.getStats().totalClients;

    // 2. Start simulator and observe at least `liveDeliveries` live deliveries
    sim.start();
    while (latestSeq < liveDeliveries) {
      liveSeqTargets.add(latestSeq + 1);
      await new Promise((r) => setTimeout(r, 50));
    }
    await new Promise((r) => setTimeout(r, 250));
    const phase1EndSeq = latestSeq;

    // Check phase 1 stats for all 50 clients
    let missingPhase1 = 0;
    let duplicatesPhase1 = 0;
    let outOfOrderPhase1 = 0;
    let receivedPhase1 = 0;

    for (const c of clients) {
      receivedPhase1 += c.seqs.length;
      duplicatesPhase1 += c.duplicates;
      outOfOrderPhase1 += c.outOfOrder;
      for (let s = 1; s <= phase1EndSeq; s += 1) {
        if (!c.seen.has(s)) missingPhase1 += 1;
      }
    }

    // 3. Intentionally disconnect 10 clients
    const disconnected = clients.slice(0, disconnectCount);
    const staying = clients.slice(disconnectCount);
    const reconnectMeta = disconnected.map((c) => ({ lastSeq: c.lastSeq }));

    await Promise.all(
      disconnected.map(
        (c) =>
          new Promise((resolve) => {
            if (c.closed) return resolve();
            c.ws.once('close', resolve);
            c.ws.close(1000, 'Intentional test disconnect');
          })
      )
    );

    // 4. Wait for at least `gapDeliveries` additional deliveries
    const targetGapSeq = phase1EndSeq + gapDeliveries;
    while (latestSeq < targetGapSeq) {
      liveSeqTargets.add(latestSeq + 1);
      await new Promise((r) => setTimeout(r, 50));
    }
    const reconnectBoundarySeq = latestSeq;

    // 5. Reconnect the 10 clients using their last received seq
    const reconnected = await Promise.all(
      reconnectMeta.map((meta) => {
        const startedAt = performance.now();
        const url = `ws://127.0.0.1:${server.address().port}/ws?matchId=demo&since=${meta.lastSeq}`;
        const stateRef = { expectedEnd: reconnectBoundarySeq, replayDone: false };
        return connectWsClient(url, (msg, receiptPerf) => {
          if (msg.seq <= stateRef.expectedEnd) {
            if (!stateRef.replayDone && msg.seq === stateRef.expectedEnd) {
              replayLatencies.push(receiptPerf - startedAt);
              stateRef.replayDone = true;
            }
          } else {
            const commitPerf = postCommitTimes.get(msg.seq);
            if (commitPerf !== undefined) {
              liveLatencies.push(receiptPerf - commitPerf);
            }
          }
        }).then((c) => ({ ...c, meta, stateRef }));
      })
    );

    // 6. Observe `postReconnectDeliveries` more live deliveries
    const finalTargetSeq = reconnectBoundarySeq + postReconnectDeliveries;
    while (latestSeq < finalTargetSeq) {
      liveSeqTargets.add(latestSeq + 1);
      await new Promise((r) => setTimeout(r, 50));
    }
    await new Promise((r) => setTimeout(r, 300));
    const finalSeq = latestSeq;

    // Verify reconnected clients received every missed + live seq in order
    let reconnectSuccess = 0;
    let reconnectMissing = 0;
    let reconnectDuplicates = 0;
    let reconnectOutOfOrder = 0;

    for (const rc of reconnected) {
      const expected = [];
      for (let s = rc.meta.lastSeq + 1; s <= finalSeq; s += 1) {
        expected.push(s);
      }
      const exactMatch =
        rc.seqs.length === expected.length &&
        rc.seqs.every((val, i) => val === expected[i]);
      if (exactMatch) reconnectSuccess += 1;
      for (const s of expected) {
        if (!rc.seen.has(s)) reconnectMissing += 1;
      }
      reconnectDuplicates += rc.duplicates;
      reconnectOutOfOrder += rc.outOfOrder;
    }

    // Close all sockets cleanly
    for (const c of [...staying, ...reconnected]) {
      try {
        c.ws.close(1000, 'Done');
      } catch {
        c.ws.terminate();
      }
    }
    await new Promise((r) => setTimeout(r, 200));
    await sim.stop();
    await wsGateway.close();
    await new Promise((resolve) => server.close(resolve));
    const memAfter = process.memoryUsage();

    const sortedLive = [...liveLatencies].sort((a, b) => a - b);
    const sortedReplay = [...replayLatencies].sort((a, b) => a - b);
    const avgLive =
      sortedLive.length > 0
        ? Number((sortedLive.reduce((a, b) => a + b, 0) / sortedLive.length).toFixed(2))
        : 0;

    const report = {
      mode: 'isolated-local',
      connectedClients: connectedCount,
      phase1Deliveries: phase1EndSeq,
      expectedPhase1Messages: clientCount * phase1EndSeq,
      receivedPhase1Messages: receivedPhase1,
      missingPhase1,
      duplicatesPhase1,
      outOfOrderPhase1,
      liveLatencyMs: {
        samples: sortedLive.length,
        min: sortedLive.length ? Number(sortedLive[0].toFixed(2)) : 0,
        avg: avgLive,
        p95: percentile(sortedLive, 95),
        p99: percentile(sortedLive, 99),
        max: sortedLive.length ? Number(sortedLive[sortedLive.length - 1].toFixed(2)) : 0,
        exceeding1000ms: sortedLive.filter((v) => v > 1000).length,
      },
      reconnect: {
        clients: disconnectCount,
        gapDeliveriesObserved: reconnectBoundarySeq - phase1EndSeq,
        postReconnectDeliveries: finalSeq - reconnectBoundarySeq,
        successCount: reconnectSuccess,
        successRate: `${((reconnectSuccess / disconnectCount) * 100).toFixed(1)}%`,
        missing: reconnectMissing,
        duplicates: reconnectDuplicates,
        outOfOrder: reconnectOutOfOrder,
        replayCompletionMs: {
          samples: sortedReplay.length,
          min: sortedReplay.length ? Number(sortedReplay[0].toFixed(2)) : 0,
          avg: sortedReplay.length
            ? Number((sortedReplay.reduce((a, b) => a + b, 0) / sortedReplay.length).toFixed(2))
            : 0,
          max: sortedReplay.length ? Number(sortedReplay[sortedReplay.length - 1].toFixed(2)) : 0,
        },
      },
      memoryMB: {
        beforeRss: Number((memBefore.rss / 1024 / 1024).toFixed(1)),
        afterRss: Number((memAfter.rss / 1024 / 1024).toFixed(1)),
        beforeHeapUsed: Number((memBefore.heapUsed / 1024 / 1024).toFixed(1)),
        afterHeapUsed: Number((memAfter.heapUsed / 1024 / 1024).toFixed(1)),
      },
      remainingRoomsAfterCleanup: wsGateway.getStats().totalClients,
    };

    console.log(JSON.stringify(report, null, 2));

    if (
      missingPhase1 > 0 ||
      duplicatesPhase1 > 0 ||
      outOfOrderPhase1 > 0 ||
      reconnectSuccess !== disconnectCount ||
      reconnectMissing > 0 ||
      reconnectDuplicates > 0 ||
      reconnectOutOfOrder > 0
    ) {
      process.exitCode = 1;
    }
  } finally {
    await sim.stop();
    await wsGateway.close();
    if (server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
    await mongoose.disconnect();
    await replSet.stop();
  }
};

const runExternalUrlVerification = async (targetUrl, clientCount, observeMs) => {
  const latencies = [];
  const clients = await Promise.all(
    Array.from({ length: clientCount }, () =>
      connectWsClient(targetUrl, (msg, _perf, epoch) => {
        const ts = Date.parse(msg.timestamp);
        if (Number.isFinite(ts)) {
          latencies.push(epoch - ts);
        }
      })
    )
  );
  await new Promise((r) => setTimeout(r, observeMs));
  for (const c of clients) c.ws.close(1000, 'Done');
  const sorted = [...latencies].sort((a, b) => a - b);
  console.log(
    JSON.stringify(
      {
        mode: 'external',
        targetUrl,
        connectedClients: clients.length,
        receivedMessages: clients.reduce((a, c) => a + c.seqs.length, 0),
        duplicates: clients.reduce((a, c) => a + c.duplicates, 0),
        outOfOrder: clients.reduce((a, c) => a + c.outOfOrder, 0),
        approxLatencyMs: {
          min: sorted[0] ?? 0,
          avg: sorted.length ? Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length) : 0,
          p95: percentile(sorted, 95),
          p99: percentile(sorted, 99),
          max: sorted[sorted.length - 1] ?? 0,
        },
      },
      null,
      2
    )
  );
};

const targetUrl = parseArg('--url', process.env.WS_TARGET_URL || '');
const clientsArg = Number.parseInt(parseArg('--clients', '50'), 10);
const intervalArg = Number.parseInt(parseArg('--interval', '2500'), 10);
const liveArg = Number.parseInt(parseArg('--deliveries', '20'), 10);

if (targetUrl && !process.argv.includes('--local')) {
  const observeMs = Number.parseInt(parseArg('--duration', '60000'), 10);
  await runExternalUrlVerification(targetUrl, clientsArg, observeMs);
} else {
  await runIsolatedLocalVerification({
    clientCount: clientsArg,
    liveDeliveries: liveArg,
    intervalMs: intervalArg,
  });
}
