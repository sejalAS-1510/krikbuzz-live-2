import { WebSocket, WebSocketServer } from 'ws';
import Match from '../models/Match.js';
import { iterateBallsSince } from '../services/matchPersistence.js';
import { onChatMessageCreated } from '../services/chat/chatService.js';
import { onCommentaryCreated } from '../services/ai/commentaryWorker.js';
import { onInningsSummaryReady } from '../services/ai/inningsSummaryService.js';
import { getMatchLeaderboard } from '../services/predictions/leaderboardService.js';
import { onPredictionsSettled } from '../services/predictions/predictionSettlement.js';
import { parseSinceParam } from '../utils/matchSerializers.js';
import { buildBallMessage, buildRoomEvent, compactCurrentInnings } from './messages.js';

const WS_PATH = '/ws';
const MATCH_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 25000;
const DEFAULT_MAX_PAYLOAD_BYTES = 16 * 1024;
const DEFAULT_MAX_PENDING_BUFFER = 500;
const DEFAULT_MAX_BUFFERED_AMOUNT_BYTES = 1024 * 1024;
const DEFAULT_REPLAY_BATCH_SIZE = 100;

const CLOSE_TRY_AGAIN_LATER = 1013;
const CLOSE_GOING_AWAY = 1001;

const writeUpgradeError = (socket, statusCode, reason) => {
  if (socket.destroyed) return;
  socket.write(
    `HTTP/1.1 ${statusCode} ${reason}\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${reason}`
  );
  socket.destroy();
};

const parseUpgradeRequest = (req) => {
  let url;
  try {
    url = new URL(req.url || '', 'http://localhost');
  } catch {
    return { error: { status: 400, reason: 'Bad Request' } };
  }

  if (url.pathname !== WS_PATH) {
    return { error: { status: 404, reason: 'Not Found' } };
  }

  const matchIds = url.searchParams.getAll('matchId');
  if (matchIds.length !== 1 || !MATCH_ID_PATTERN.test(matchIds[0].trim())) {
    return { error: { status: 400, reason: 'Invalid matchId parameter' } };
  }

  const sinceValues = url.searchParams.getAll('since');
  let since = 0;
  if (sinceValues.length > 1) {
    return { error: { status: 400, reason: 'Duplicate since parameter' } };
  }
  if (sinceValues.length === 1) {
    try {
      since = parseSinceParam(sinceValues[0]);
    } catch {
      return { error: { status: 400, reason: 'Invalid since parameter' } };
    }
  }

  return {
    matchId: matchIds[0].trim(),
    since,
  };
};

/**
 * Attaches a native `ws` WebSocket server at `/ws` onto an existing HTTP server.
 * Supports race-free reconnect replay across hot and archived deliveries,
 * single-serialization room fan-out, slow-client isolation, ping/pong heartbeats,
 * and clean extensibility hooks for future Redis Pub/Sub and match features.
 */
export const createWebSocketGateway = ({
  server,
  simulator = null,
  heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS,
  maxPayload = DEFAULT_MAX_PAYLOAD_BYTES,
  maxPendingBuffer = DEFAULT_MAX_PENDING_BUFFER,
  maxBufferedAmountBytes = DEFAULT_MAX_BUFFERED_AMOUNT_BYTES,
  replayBatchSize = DEFAULT_REPLAY_BATCH_SIZE,
  diagnostics = null,
} = {}) => {
  if (!server) {
    throw new Error('HTTP server instance is required to attach WebSocket gateway.');
  }

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload,
  });

  // Map<matchId, Set<clientState>>
  const rooms = new Map();
  const unsubscribers = [];
  // Monotonic generation guards prevent stale async leaderboard queries from overwriting newer broadcasts
  const leaderboardGen = new Map();
  let closed = false;

  const getOrCreateRoom = (matchId) => {
    let room = rooms.get(matchId);
    if (!room) {
      room = new Set();
      rooms.set(matchId, room);
    }
    return room;
  };

  const removeClient = (clientState) => {
    const room = rooms.get(clientState.matchId);
    if (!room) return;
    room.delete(clientState);
    if (room.size === 0) {
      rooms.delete(clientState.matchId);
    }
  };

  const closeSlowClient = (clientState, reason = 'Client too slow; reconnect with last seq') => {
    if (clientState.mode === 'closing') return;
    clientState.mode = 'closing';
    clientState.pendingBuffer.length = 0;
    removeClient(clientState);
    try {
      clientState.ws.close(CLOSE_TRY_AGAIN_LATER, reason);
    } catch {
      clientState.ws.terminate();
    }
  };

  const safeSend = (clientState, serializedJson, onComplete = null) => {
    const { ws } = clientState;
    if (clientState.mode === 'closing' || ws.readyState !== WebSocket.OPEN) {
      return false;
    }

    if (ws.bufferedAmount > maxBufferedAmountBytes) {
      closeSlowClient(clientState);
      return false;
    }

    try {
      ws.send(serializedJson, (err) => {
        if (err && clientState.mode !== 'closing') {
          removeClient(clientState);
          clientState.mode = 'closing';
        }
        if (onComplete) {
          onComplete(err);
        }
      });
      return true;
    } catch {
      removeClient(clientState);
      clientState.mode = 'closing';
      return false;
    }
  };

  const sendReplayRange = async (clientState, fromExclusive, toInclusive) => {
    for await (const batch of iterateBallsSince(clientState.matchId, fromExclusive, {
      maxSeq: toInclusive,
      batchSize: replayBatchSize,
    })) {
      if (closed || clientState.mode === 'closing' || clientState.ws.readyState !== WebSocket.OPEN) {
        return false;
      }

      for (const ball of batch) {
        if (ball.seq <= clientState.lastSentSeq) {
          continue;
        }
        const json = JSON.stringify(buildBallMessage({ ball }));
        if (!safeSend(clientState, json)) {
          return false;
        }
        clientState.lastSentSeq = ball.seq;
      }
    }
    return true;
  };

  const runReplayAndHandoff = async (clientState, initialSince) => {
    if (clientState.replayingTask) {
      return;
    }
    clientState.replayingTask = true;

    try {
      // Initial replay up to the authoritative upperSeq captured AFTER registering in room
      if (initialSince !== null) {
        const matchDoc = await Match.findOne({ matchId: clientState.matchId })
          .select('lastSeq')
          .lean();

        if (!matchDoc) {
          if (clientState.ws.readyState === WebSocket.OPEN) {
            clientState.ws.close(CLOSE_TRY_AGAIN_LATER, 'Match unavailable');
          }
          removeClient(clientState);
          return;
        }

        const upperSeq = matchDoc.lastSeq;
        if (clientState.lastSentSeq < upperSeq) {
          const ok = await sendReplayRange(clientState, clientState.lastSentSeq, upperSeq);
          if (!ok) return;
        }
      }

      // Drain buffered live deliveries, recovering any detected sequence gaps before proceeding
      while (clientState.mode === 'replaying' && !closed) {
        if (clientState.pendingBuffer.length === 0) {
          // Synchronous handoff to live mode with empty buffer -> zero race window
          clientState.mode = 'live';
          return;
        }

        clientState.pendingBuffer.sort((a, b) => a.seq - b.seq);
        const nextEntry = clientState.pendingBuffer[0];

        if (nextEntry.seq <= clientState.lastSentSeq) {
          clientState.pendingBuffer.shift();
          continue;
        }

        if (nextEntry.seq > clientState.lastSentSeq + 1) {
          // Gap detected between lastSentSeq and buffered live delivery: backfill from DB
          const ok = await sendReplayRange(
            clientState,
            clientState.lastSentSeq,
            nextEntry.seq - 1
          );
          if (!ok) return;
          continue;
        }

        clientState.pendingBuffer.shift();
        if (!safeSend(clientState, nextEntry.json)) {
          return;
        }
        clientState.lastSentSeq = nextEntry.seq;
      }
    } catch (error) {
      if (clientState.mode !== 'closing') {
        console.warn('[WS] Replay handoff error:', error?.message || 'Unknown error');
        closeSlowClient(clientState, 'Replay interrupted; reconnect with last seq');
      }
    } finally {
      clientState.replayingTask = false;
    }
  };

  const enqueuePending = (clientState, entry) => {
    if (clientState.pendingBuffer.length >= maxPendingBuffer) {
      closeSlowClient(clientState, 'Pending replay buffer full; reconnect with last seq');
      return false;
    }
    clientState.pendingBuffer.push(entry);
    return true;
  };

  /**
   * Broadcasts a committed ball event to all clients in the match room.
   * Serializes the payload once and performs zero DB queries per client.
   */
  const broadcastBall = ({ ball, match }) => {
    if (closed || !ball || !ball.matchId) return;
    const room = rooms.get(ball.matchId);
    if (!room || room.size === 0) return;

    const broadcastStartMs = diagnostics ? diagnostics.now() : 0;
    const message = buildBallMessage({ ball, matchDoc: match || null });
    const json = JSON.stringify(message);
    const seq = message.seq;

    if (diagnostics) {
      diagnostics.recordBroadcastStart(seq, broadcastStartMs);
    }

    let peakBufferedAmountBytes = 0;
    let queuedSends = 0;
    let completedSends = 0;
    let failedSends = 0;
    let loopDone = false;
    const maybeFlushSendDiag = () => {
      if (loopDone && queuedSends > 0 && completedSends === queuedSends) {
        diagnostics.recordSendCallbackBatch({
          durationMs: diagnostics.now() - broadcastStartMs,
          failedCount: failedSends,
        });
      }
    };
    const onSendDone = diagnostics
      ? (err) => {
          completedSends += 1;
          if (err) failedSends += 1;
          maybeFlushSendDiag();
        }
      : null;

    // Iterate Set directly without shallow cloning (only deletions occur during loop)
    for (const clientState of room) {
      if (clientState.mode === 'closing') continue;

      if (clientState.mode === 'replaying') {
        enqueuePending(clientState, { seq, json });
        continue;
      }

      if (seq <= clientState.lastSentSeq) {
        continue;
      }

      if (seq > clientState.lastSentSeq + 1) {
        // Recover unexpected live gap via persisted history
        clientState.mode = 'replaying';
        if (enqueuePending(clientState, { seq, json })) {
          void runReplayAndHandoff(clientState, null);
        }
        continue;
      }

      if (diagnostics && clientState.ws.bufferedAmount > peakBufferedAmountBytes) {
        peakBufferedAmountBytes = clientState.ws.bufferedAmount;
      }

      if (safeSend(clientState, json, onSendDone)) {
        clientState.lastSentSeq = seq;
        queuedSends += 1;
      }
    }

    loopDone = true;
    if (diagnostics) {
      diagnostics.recordBroadcastLoop({
        durationMs: diagnostics.now() - broadcastStartMs,
        payloadBytes: Buffer.byteLength(json, 'utf8'),
        peakBufferedAmountBytes,
      });
      maybeFlushSendDiag();
    }
  };

  /**
   * Reusable room fan-out helper for future non-ball events (commentary updates,
   * chat messages, leaderboard updates, prediction results, cycle transitions).
   */
  const broadcastToMatch = (matchId, eventType, payload = {}) => {
    if (closed || !matchId) return 0;
    const room = rooms.get(matchId);
    if (!room || room.size === 0) return 0;

    const json = JSON.stringify(buildRoomEvent(eventType, matchId, payload));
    let sent = 0;

    for (const clientState of room) {
      if (clientState.mode === 'live' && safeSend(clientState, json)) {
        sent += 1;
      }
    }
    return sent;
  };

  const attachSimulator = (sim) => {
    if (!sim) return () => {};
    const offDelivery = sim.onDelivery((event) => {
      broadcastBall(event);
    });
    const offCycle = sim.onCycleStarted((matchDoc) => {
      broadcastToMatch(matchDoc.matchId, 'cycle_started', {
        cycleId: matchDoc.cycleId,
        lastSeq: matchDoc.lastSeq,
        status: matchDoc.status,
        stateScope: 'transition',
        currentInningsNumber: matchDoc.state.currentInningsNumber,
        target: null,
        result: null,
        currentInnings: compactCurrentInnings(matchDoc.state.currentInnings),
      });
    });
    const unsubscribe = () => {
      offDelivery();
      offCycle();
    };
    unsubscribers.push(unsubscribe);
    return unsubscribe;
  };

  if (simulator) {
    attachSimulator(simulator);
  }

  // Subscribe to post-settlement notifications (covers simulator, admin simulate, and recovery)
  const offSettlement = onPredictionsSettled((evt) => {
    if (closed || !evt?.matchId) return;

    // Only emit when predictions actually changed state
    if (!evt.settledCount && !evt.voidedCount) return;

    const room = rooms.get(evt.matchId);
    if (!room || room.size === 0) return;

    // Lightweight public room event — never broadcasts individual private prediction records
    broadcastToMatch(evt.matchId, 'predictions_settled', {
      cycleId: evt.cycleId,
      innings: evt.innings,
      over: evt.over,
    });

    // Recompute and broadcast leaderboard ONCE per match batch only when points changed
    if (evt.settledCount > 0) {
      const gen = (leaderboardGen.get(evt.matchId) || 0) + 1;
      leaderboardGen.set(evt.matchId, gen);

      void getMatchLeaderboard(evt.matchId, { verifyMatchExists: false })
        .then((snapshot) => {
          if (closed || leaderboardGen.get(evt.matchId) !== gen) {
            return;
          }
          broadcastToMatch(evt.matchId, 'leaderboard_update', {
            version: snapshot.version,
            generatedAt: snapshot.generatedAt,
            leaderboard: snapshot.leaderboard,
          });
        })
        .catch((err) => {
          console.warn(
            '[WS] Leaderboard broadcast error:',
            err?.message || 'Unknown error'
          );
        });
    }
  });
  unsubscribers.push(offSettlement);

  // Subscribe to approved persisted chat messages (single serialization per match room)
  const offChat = onChatMessageCreated((message) => {
    if (closed || !message?.matchId) return;
    const room = rooms.get(message.matchId);
    if (!room || room.size === 0) return;

    broadcastToMatch(message.matchId, 'chat_message', {
      message: {
        id: message.id,
        userId: message.userId,
        name: message.name,
        text: message.text,
        createdAt: message.createdAt,
      },
    });
  });
  unsubscribers.push(offChat);

  // Subscribe to persisted AI commentary updates (exact contract; never touches lastSentSeq)
  const offCommentary = onCommentaryCreated((payload) => {
    if (closed || !payload?.matchId || !Number.isInteger(payload.seq) || !payload.commentary) {
      return;
    }
    const room = rooms.get(payload.matchId);
    if (!room || room.size === 0) return;

    const json = JSON.stringify({
      type: 'commentary',
      matchId: payload.matchId,
      cycleId: payload.cycleId,
      seq: payload.seq,
      commentary: payload.commentary,
    });

    for (const clientState of room) {
      if (clientState.mode === 'live') {
        safeSend(clientState, json);
      }
    }
  });
  unsubscribers.push(offCommentary);

  // Subscribe to AI innings summary updates (never affects ball seq or payload size)
  const offSummary = onInningsSummaryReady((payload) => {
    if (closed || !payload?.matchId || !Number.isInteger(payload.inningsNumber)) {
      return;
    }
    const room = rooms.get(payload.matchId);
    if (!room || room.size === 0) return;

    broadcastToMatch(payload.matchId, 'innings_summary', {
      cycleId: payload.cycleId,
      inningsNumber: payload.inningsNumber,
      status: payload.status,
      summary: payload.summary,
      highlights: payload.highlights,
      model: payload.model,
      generatedAt: payload.generatedAt,
    });
  });
  unsubscribers.push(offSummary);

  const handleConnection = (ws, { matchId, since }) => {
    const clientState = {
      ws,
      matchId,
      mode: 'replaying',
      lastSentSeq: since,
      isAlive: true,
      pendingBuffer: [],
      replayingTask: false,
    };

    // Register BEFORE capturing replay upper boundary (prevents race window)
    getOrCreateRoom(matchId).add(clientState);

    ws.on('pong', () => {
      clientState.isAlive = true;
    });

    ws.on('close', () => {
      clientState.mode = 'closing';
      clientState.pendingBuffer.length = 0;
      removeClient(clientState);
    });

    ws.on('error', () => {
      clientState.mode = 'closing';
      clientState.pendingBuffer.length = 0;
      removeClient(clientState);
    });

    // No incoming client messages are processed for public viewing in this milestone
    ws.on('message', () => {
      // Intentionally ignored (maxPayload bounds memory usage)
    });

    void runReplayAndHandoff(clientState, since);
  };

  const onUpgrade = (req, socket, head) => {
    if (closed) {
      writeUpgradeError(socket, 503, 'Service Unavailable');
      return;
    }

    const parsed = parseUpgradeRequest(req);
    if (parsed.error) {
      writeUpgradeError(socket, parsed.error.status, parsed.error.reason);
      return;
    }

    Match.findOne({ matchId: parsed.matchId })
      .select('matchId')
      .lean()
      .then((exists) => {
        if (!exists) {
          writeUpgradeError(socket, 404, 'Match Not Found');
          return;
        }
        if (socket.destroyed || closed) {
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          handleConnection(ws, parsed);
        });
      })
      .catch(() => {
        writeUpgradeError(socket, 500, 'Internal Server Error');
      });
  };

  server.on('upgrade', onUpgrade);

  const heartbeatTimer = setInterval(() => {
    for (const room of [...rooms.values()]) {
      for (const clientState of [...room]) {
        if (!clientState.isAlive) {
          clientState.mode = 'closing';
          clientState.pendingBuffer.length = 0;
          removeClient(clientState);
          clientState.ws.terminate();
          continue;
        }
        clientState.isAlive = false;
        if (clientState.ws.readyState === WebSocket.OPEN) {
          try {
            clientState.ws.ping();
          } catch {
            removeClient(clientState);
            clientState.ws.terminate();
          }
        }
      }
    }
  }, heartbeatIntervalMs);

  if (typeof heartbeatTimer.unref === 'function') {
    heartbeatTimer.unref();
  }

  const getStats = () => {
    let totalClients = 0;
    const roomSizes = {};
    for (const [matchId, room] of rooms.entries()) {
      roomSizes[matchId] = room.size;
      totalClients += room.size;
    }
    return { totalClients, rooms: roomSizes };
  };

  const close = () =>
    new Promise((resolve) => {
      if (closed) {
        resolve();
        return;
      }
      closed = true;

      clearInterval(heartbeatTimer);
      server.off('upgrade', onUpgrade);

      while (unsubscribers.length > 0) {
        const unsub = unsubscribers.pop();
        unsub();
      }

      for (const room of [...rooms.values()]) {
        for (const clientState of [...room]) {
          clientState.mode = 'closing';
          clientState.pendingBuffer.length = 0;
          try {
            clientState.ws.close(CLOSE_GOING_AWAY, 'Server shutting down');
          } catch {
            clientState.ws.terminate();
          }
        }
      }
      rooms.clear();

      wss.close(() => resolve());
    });

  return {
    wss,
    broadcastBall,
    broadcastToMatch,
    attachSimulator,
    getStats,
    close,
  };
};
