import http from 'node:http';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import app from '../src/app.js';
import Ball from '../src/models/Ball.js';
import BallArchive from '../src/models/BallArchive.js';
import Match from '../src/models/Match.js';
import SimulatorLease from '../src/models/SimulatorLease.js';
import { getOrCreateDemoMatch, persistDelivery } from '../src/services/matchPersistence.js';
import { MatchSimulator } from '../src/services/matchSimulator.js';
import { createWebSocketGateway } from '../src/websocket/wsServer.js';
import {
  buildLiveSpreadMetrics,
  computeStats,
  runProductionVerification,
} from '../src/scripts/verifyProductionWebSocket.js';

describe('verifyProductionWebSocket — pure metric helpers (Task 18.2)', () => {
  it('computes stats accurately without injecting synthetic samples', () => {
    expect(computeStats([])).toEqual({
      samples: 0,
      min: null,
      avg: null,
      p50: null,
      p95: null,
      p99: null,
      max: null,
    });

    const stats = computeStats([0, 10, 20, 30, 100]);
    expect(stats.samples).toBe(5);
    expect(stats.min).toBe(0);
    expect(stats.avg).toBe(32);
    expect(stats.p50).toBe(20);
    expect(stats.p95).toBe(100);
    expect(stats.p99).toBe(100);
    expect(stats.max).toBe(100);
  });

  it('excludes replay and mixed deliveries, preserves legitimate zero offset, and flags >1000ms spread & >3000ms intervals', () => {
    const records = new Map();

    // seq 1: pure replay delivery (must be excluded from live metrics)
    records.set(1, [
      { clientLabel: 'c1', isReplay: true, recvPerf: 100, clockDeltaMs: 1500 },
      { clientLabel: 'c2', isReplay: true, recvPerf: 2500, clockDeltaMs: 3900 },
    ]);

    // seq 2: mixed replay + live (must be excluded from live metrics)
    records.set(2, [
      { clientLabel: 'c1', isReplay: true, recvPerf: 3000, clockDeltaMs: 1200 },
      { clientLabel: 'c2', isReplay: false, recvPerf: 3020, clockDeltaMs: 1220 },
    ]);

    // seq 3: pure live delivery received by both clients (spread 20ms)
    records.set(3, [
      { clientLabel: 'c1', isReplay: false, recvPerf: 5000, clockDeltaMs: 1000 },
      { clientLabel: 'c2', isReplay: false, recvPerf: 5020, clockDeltaMs: 1020 },
    ]);

    // seq 4: pure live delivery exceeding 1000ms spread and >3000ms interval from seq 3
    records.set(4, [
      { clientLabel: 'c1', isReplay: false, recvPerf: 8500, clockDeltaMs: 1000 },
      { clientLabel: 'c2', isReplay: false, recvPerf: 9700, clockDeltaMs: 2200 },
    ]);

    // seq 5: incomplete live delivery (only 1 of 2 expected clients received)
    records.set(5, [
      { clientLabel: 'c1', isReplay: false, recvPerf: 10500, clockDeltaMs: 1000 },
    ]);

    const metrics = buildLiveSpreadMetrics(records, {
      startSeq: 1,
      endSeq: 5,
      expectedClients: 2,
    });

    expect(metrics.replayExcludedCount).toBe(2);
    expect(metrics.mixedFrameDeliveries).toBe(1);
    expect(metrics.qualifyingDeliveries).toBe(3);
    expect(metrics.incompleteClientDeliveries).toBe(1);
    expect(metrics.deliveriesExceeding1000msSpread).toBe(1);

    // Exact spreads for seq 3, 4, 5: 20ms, 1200ms, 0ms (single receiver)
    expect(metrics.deliverySpreadMs.min).toBe(0);
    expect(metrics.deliverySpreadMs.max).toBe(1200);
    expect(metrics.deliverySpreadMs.samples).toBe(3);

    // Per-client offsets: seq 3 -> [0, 20], seq 4 -> [0, 1200], seq 5 -> [0] (5 real samples, no synthetic values)
    expect(metrics.perClientOffsetMs.samples).toBe(5);
    expect(metrics.perClientOffsetMs.min).toBe(0);
    expect(metrics.perClientOffsetMs.max).toBe(1200);

    // Consecutive intervals: seq 3->4 (3500ms > 3000ms), seq 4->5 (2000ms)
    expect(metrics.deliveryIntervalsMs.samples).toBe(2);
    expect(metrics.deliveryIntervalsMs.max).toBe(3500);
    expect(metrics.deliveryIntervalsMs.exceeding3000ms).toBe(1);

    // Unsynchronized clock warning always present
    expect(metrics.crossClockDeltaMs.reliableForM3).toBe(false);
  });

  it('pinpoints a delayed reconnected client, records bytes/stateScope, and detects burst-flush arrivals (Task 18.4)', () => {
    const records = new Map();
    const roleMap = new Map();
    roleMap.set('c5-re', 'reconnected');

    // Mirror Task 18.3 production anomaly: seq 15258..15260 delayed ~13.07s -> 10.81s -> 8.33s on ONE client
    const fastBase = [10000, 12280, 14780];
    const delayedOffsets = [13070, 10810, 8330]; // arrives in tight 20ms burst at ~23070, 23090, 23110
    const seqs = [15258, 15259, 15260];

    for (let sIdx = 0; sIdx < seqs.length; sIdx += 1) {
      const seq = seqs[sIdx];
      const base = fastBase[sIdx];
      const list = [];
      for (let i = 1; i <= 5; i += 1) {
        if (i === 5) {
          list.push({
            clientLabel: 'c5-re',
            clientIndex: 5,
            clientRole: 'reconnected',
            isReplay: false,
            stateScope: sIdx === 1 ? 'full' : 'partial',
            byteLength: sIdx === 1 ? 12400 : 3900,
            recvPerf: base + delayedOffsets[sIdx],
            clockDeltaMs: 1500 + delayedOffsets[sIdx],
          });
        } else {
          roleMap.set(`c${i}`, 'staying');
          list.push({
            clientLabel: `c${i}`,
            clientIndex: i,
            clientRole: 'staying',
            isReplay: false,
            stateScope: sIdx === 1 ? 'full' : 'partial',
            byteLength: sIdx === 1 ? 12400 : 3900,
            recvPerf: base + (i - 1) * 5,
            clockDeltaMs: 1500,
          });
        }
      }
      records.set(seq, list);
    }

    const metrics = buildLiveSpreadMetrics(records, {
      startSeq: 15258,
      endSeq: 15260,
      expectedClients: 5,
      roleByClientLabel: roleMap,
    });

    expect(metrics.deliveriesExceeding1000msSpread).toBe(3);
    expect(metrics.outlierDeliveries).toHaveLength(3);
    expect(metrics.outlierDeliveries[0]).toMatchObject({
      seq: 15258,
      spreadMs: 13070,
      bytes: 3900,
      stateScope: 'partial',
      clientsOver1000ms: 1,
    });
    expect(metrics.outlierDeliveries[1]).toMatchObject({
      seq: 15259,
      spreadMs: 10810,
      bytes: 12400,
      stateScope: 'full',
      clientsOver1000ms: 1,
    });
    expect(metrics.outlierDeliveries[0].slowestClients[0]).toEqual({
      clientIndex: 5,
      role: 'reconnected',
      offsetMs: 13070,
    });

    expect(metrics.delayedClientsCount).toBe(1);
    expect(metrics.delayedClients[0]).toEqual({
      clientIndex: 5,
      role: 'reconnected',
      samples: 3,
      p95OffsetMs: 13070,
      maxOffsetMs: 13070,
      offsetsOver1000ms: 3,
    });

    expect(metrics.burstAnalysis.anyBurstDetected).toBe(true);
    expect(metrics.burstAnalysis.events[0]).toEqual({
      clientIndex: 5,
      role: 'reconnected',
      seqs: [15258, 15259, 15260],
      offsetsMs: [13070, 10810, 8330],
      interArrivalGapsMs: [20, 20],
      totalBurstSpanMs: 40,
      arrivedInBurst: true,
    });
  });
});

describe('verifyProductionWebSocket — isolated 50-client integration (Task 18.2)', () => {
  let replSet;
  let server;
  let sim;
  let wsGateway;
  let baseUrl;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
      binary: { version: '8.0.15' },
    });
    await mongoose.connect(replSet.getUri(), { dbName: 'krikbuzz_verify_script_test' });
    await Promise.all([
      Match.syncIndexes(),
      Ball.syncIndexes(),
      BallArchive.syncIndexes(),
      SimulatorLease.syncIndexes(),
    ]);
    await getOrCreateDemoMatch();
    await persistDelivery('demo', { type: 'runs', runs: 4 });
    await persistDelivery('demo', { type: 'dot' });

    server = http.createServer(app);
    // 300ms interval keeps 30 steady + 5 gap + 3 post-reconnect balls well inside test timeout
    sim = new MatchSimulator({ matchId: 'demo', intervalMs: 300 });
    wsGateway = createWebSocketGateway({ server, simulator: sim });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    sim.start();
  }, 60000);

  afterAll(async () => {
    if (sim) await sim.stop();
    if (wsGateway) await wsGateway.close();
    if (server && server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    if (replSet) await replSet.stop();
  }, 60000);

  it(
    'separates handshake, catch-up, 30 steady-state live deliveries, disconnect, reconnect handshake, replay, and post-reconnect live across 50 clients',
    async () => {
      const { report, passed } = await runProductionVerification({
        url: baseUrl,
        matchId: 'demo',
        clientCount: 50,
        liveDeliveries: 30,
        disconnectCount: 10,
        gapDeliveries: 5,
        postReconnectDeliveries: 3,
        handshakeTimeoutMs: 10000,
        intervalBudgetMs: 2500,
        quietCatchUpMs: 250,
        mode: 'isolated-local-test',
      });

      expect(passed).toBe(true);
      expect(report.status).toBe('PASS');
      expect(report.integrityStatus).toBe('PASS');
      expect(report.latencyStatus).toBe('PASS');
      expect(report.latencyViolationsCount).toBe(0);
      expect(report.testClientEventLoopMs.overall.maxMs).toBeGreaterThanOrEqual(0);
      expect(report.failureReasons).toEqual([]);
      expect(report.m3ClaimsDisclaimer).toMatch(/does NOT directly prove/i);

      // Phase 1: Handshake
      expect(report.phases.connectionHandshake.connected).toBe(50);
      expect(report.phases.connectionHandshake.failed).toBe(0);

      // Phase 2: Catch-up integrity
      expect(report.phases.initialReplayAndCatchUp.missing).toBe(0);
      expect(report.phases.initialReplayAndCatchUp.duplicates).toBe(0);
      expect(report.phases.initialReplayAndCatchUp.outOfOrder).toBe(0);

      // Phase 3: 30 pure steady-state live deliveries across all 50 clients
      const steady = report.phases.steadyStateLive;
      expect(steady.qualifyingDeliveries).toBe(30);
      expect(steady.incompleteClientDeliveries).toBe(0);
      expect(steady.mixedFrameDeliveries).toBe(0);
      expect(steady.missing).toBe(0);
      expect(steady.duplicates).toBe(0);
      expect(steady.outOfOrder).toBe(0);
      expect(steady.unexpectedDrops).toBe(0);
      expect(steady.deliverySpreadMs.samples).toBe(30);
      expect(steady.perClientOffsetMs.samples).toBe(1500);
      expect(steady.perClientOffsetMs.min).toBe(0);
      expect(steady.delayedClientsCount).toBe(0);
      expect(steady.deliveries[0].bytes).toBeGreaterThan(1000);
      expect(['partial', 'transition', 'full']).toContain(steady.deliveries[0].stateScope);
      expect(steady.crossClockDeltaMs.reliableForM3).toBe(false);

      // Phase 4: Intentional disconnect
      expect(report.phases.intentionalDisconnect.disconnected).toBe(10);
      expect(report.phases.intentionalDisconnect.staying).toBe(40);

      // Phase 5 & 6: Reconnect handshake + missed-delivery replay (strictly separated)
      expect(report.phases.reconnectHandshake.connected).toBe(10);
      expect(report.phases.reconnectHandshake.failed).toBe(0);
      expect(report.phases.missedDeliveryReplay.exactOrderedSuccess).toBe('10/10');
      expect(report.phases.missedDeliveryReplay.gapDeliveriesObserved).toBeGreaterThanOrEqual(5);
      expect(report.phases.missedDeliveryReplay.missing).toBe(0);
      expect(report.phases.missedDeliveryReplay.duplicates).toBe(0);
      expect(report.phases.missedDeliveryReplay.outOfOrder).toBe(0);

      // Phase 7: Post-reconnect live
      expect(report.phases.postReconnectLive.fullSequenceRecoverySuccess).toBe('10/10');
      expect(report.phases.postReconnectLive.missing).toBe(0);
      expect(report.phases.postReconnectLive.duplicates).toBe(0);
      expect(report.phases.postReconnectLive.outOfOrder).toBe(0);

      // Payload bytes tracked by message type
      expect(report.payloadBytesByType.ball_live.samples).toBeGreaterThanOrEqual(1500);
      expect(report.payloadBytesByType.ball_live.avg).toBeGreaterThan(1000);

      // Staying clients complete continuity & clean shutdown
      expect(report.stayingClientsTotal.missing).toBe(0);
      expect(report.stayingClientsTotal.duplicates).toBe(0);
      expect(report.stayingClientsTotal.outOfOrder).toBe(0);

      // Allow server-side close handlers one tick to prune empty rooms
      const deadline = Date.now() + 1000;
      while (wsGateway.getStats().totalClients > 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(wsGateway.getStats().totalClients).toBe(0);
    },
    60000
  );
});
