import { getVapidConfig } from '../../config/env.js';
import PushSubscription from '../../models/PushSubscription.js';

const DEFAULT_CONCURRENCY = 5;
const DEFAULT_TTL_SECONDS = 60;
const MAX_DEDUP_EVENTS = 500;

const findPlayerName = (matchState, playerId) => {
  if (!matchState?.teams || !playerId) {
    return null;
  }
  for (const team of Object.values(matchState.teams)) {
    const found = (team.players || []).find((p) => p.id === playerId);
    if (found?.name) return found.name;
  }
  return null;
};

const findTeamInfo = (matchState, ball) => {
  const inningsNumber = ball?.inningsNumber;
  const current = matchState?.currentInnings;
  if (current && current.inningsNumber === inningsNumber) {
    return {
      name: current.battingTeamName || 'Batting team',
      code: current.battingTeamCode || '',
    };
  }
  const completed = Array.isArray(matchState?.completedInnings)
    ? matchState.completedInnings.find((i) => i?.inningsNumber === inningsNumber)
    : null;
  if (completed) {
    return {
      name: completed.battingTeamName || 'Batting team',
      code: completed.battingTeamCode || '',
    };
  }
  return { name: 'Batting team', code: '' };
};

/**
 * Builds an authoritative, privacy-safe wicket Web Push notification payload
 * strictly from committed ball and match state. Never invents dismissal details
 * and never includes user credentials or subscription data.
 */
export const buildWicketNotificationPayload = (committed) => {
  const ball = committed?.ball;
  const matchState = committed?.match?.state || null;
  if (!ball || !ball.isWicket) {
    return null;
  }

  const battingTeam = findTeamInfo(matchState, ball);
  const batterName = findPlayerName(matchState, ball.batterId) || 'Batter';
  const scorePart = battingTeam.code
    ? `${battingTeam.code} ${ball.scoreAfter}/${ball.wicketsAfter}`
    : `${ball.scoreAfter}/${ball.wicketsAfter}`;

  return {
    title: `WICKET! ${battingTeam.name}`,
    body: `${batterName} is out! ${scorePart} (${ball.oversAfter} overs).`,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: `wicket-${ball.matchId}-${ball.cycleId}-${ball.seq}`,
    matchId: ball.matchId,
    cycleId: ball.cycleId,
    seq: ball.seq,
    url: '/',
  };
};

/**
 * Bounded, deduplicated, non-blocking Web Push dispatcher for wicket deliveries.
 * Missing VAPID configuration or push provider errors never disrupt live scoring.
 */
export class WicketPushService {
  constructor({
    webPushClient = null,
    vapidOverride = null,
    concurrency = DEFAULT_CONCURRENCY,
    ttlSeconds = DEFAULT_TTL_SECONDS,
    subscriptionModel = PushSubscription,
  } = {}) {
    this.webPushClient = webPushClient;
    this.vapidOverride = vapidOverride;
    this.concurrency = concurrency;
    this.ttlSeconds = ttlSeconds;
    this.subscriptionModel = subscriptionModel;

    this.dispatchedEvents = new Set();
    this.vapidReady = false;
    this.vapidInitFailed = false;
    this.activePromises = new Set();
    this.loadingLibPromise = null;
  }

  getPublicKeyInfo() {
    const cfg = getVapidConfig(this.vapidOverride);
    if (!cfg.configured) {
      return { enabled: false, publicKey: null };
    }
    return { enabled: true, publicKey: cfg.publicKey };
  }

  async #getClient() {
    const cfg = getVapidConfig(this.vapidOverride);
    if (!cfg.configured || this.vapidInitFailed) {
      return null;
    }

    if (!this.webPushClient) {
      if (!this.loadingLibPromise) {
        this.loadingLibPromise = import('web-push')
          .then((mod) => mod.default || mod)
          .catch(() => null);
      }
      this.webPushClient = await this.loadingLibPromise;
      if (!this.webPushClient) {
        this.vapidInitFailed = true;
        return null;
      }
    }

    if (!this.vapidReady) {
      try {
        this.webPushClient.setVapidDetails(cfg.subject, cfg.publicKey, cfg.privateKey);
        this.vapidReady = true;
      } catch {
        this.vapidInitFailed = true;
        console.warn('[Push] Invalid VAPID configuration; wicket push notifications disabled.');
        return null;
      }
    }

    return this.webPushClient;
  }

  #markEventSeen(eventKey) {
    if (this.dispatchedEvents.has(eventKey)) {
      return false;
    }
    if (this.dispatchedEvents.size >= MAX_DEDUP_EVENTS) {
      const oldest = this.dispatchedEvents.values().next().value;
      this.dispatchedEvents.delete(oldest);
    }
    this.dispatchedEvents.add(eventKey);
    return true;
  }

  /**
   * Fire-and-forget entry point invoked strictly AFTER a delivery commits
   * and the ball WebSocket event has already been emitted.
   */
  schedule(committed) {
    const ball = committed?.ball;
    if (!ball || !ball.isWicket || !ball.matchId || !Number.isInteger(ball.seq)) {
      return false;
    }

    const cfg = getVapidConfig(this.vapidOverride);
    if (!cfg.configured) {
      return false;
    }

    const eventKey = `${ball.matchId}:${ball.cycleId}:${ball.seq}`;
    if (!this.#markEventSeen(eventKey)) {
      return false;
    }

    const task = this.#sendBatch(committed).finally(() => {
      this.activePromises.delete(task);
    });
    this.activePromises.add(task);
    return true;
  }

  async dispatchNow(committed) {
    const ball = committed?.ball;
    if (!ball || !ball.isWicket || !ball.matchId || !Number.isInteger(ball.seq)) {
      return { skipped: true, reason: 'not_wicket', sent: 0, failed: 0, cleaned: 0 };
    }

    const cfg = getVapidConfig(this.vapidOverride);
    if (!cfg.configured) {
      return { skipped: true, reason: 'not_configured', sent: 0, failed: 0, cleaned: 0 };
    }

    const eventKey = `${ball.matchId}:${ball.cycleId}:${ball.seq}`;
    if (!this.#markEventSeen(eventKey)) {
      return { skipped: true, reason: 'duplicate_event', sent: 0, failed: 0, cleaned: 0 };
    }

    return this.#sendBatch(committed);
  }

  async #sendBatch(committed) {
    const summary = { skipped: false, sent: 0, failed: 0, cleaned: 0 };
    const client = await this.#getClient();
    if (!client) {
      return { ...summary, skipped: true, reason: 'client_unavailable' };
    }

    const payloadObj = buildWicketNotificationPayload(committed);
    if (!payloadObj) {
      return { ...summary, skipped: true, reason: 'empty_payload' };
    }
    const serialized = JSON.stringify(payloadObj);

    let records;
    try {
      records = await this.subscriptionModel
        .find({ matchId: payloadObj.matchId })
        .select('endpoint keys')
        .lean();
    } catch {
      console.warn('[Push] Failed to load wicket push subscriptions.');
      return { ...summary, failed: 1 };
    }

    if (!Array.isArray(records) || records.length === 0) {
      return summary;
    }

    // Deduplicate identical endpoints within one wicket batch (never double-push one device)
    const uniqueByEndpoint = new Map();
    for (const rec of records) {
      if (rec?.endpoint && rec?.keys?.p256dh && rec?.keys?.auth && !uniqueByEndpoint.has(rec.endpoint)) {
        uniqueByEndpoint.set(rec.endpoint, {
          endpoint: rec.endpoint,
          keys: { p256dh: rec.keys.p256dh, auth: rec.keys.auth },
        });
      }
    }

    const targets = [...uniqueByEndpoint.values()];
    const expiredEndpoints = [];
    let cursor = 0;

    const worker = async () => {
      while (cursor < targets.length) {
        const idx = cursor;
        cursor += 1;
        const subscription = targets[idx];
        try {
          await client.sendNotification(subscription, serialized, {
            TTL: this.ttlSeconds,
            urgency: 'high',
          });
          summary.sent += 1;
        } catch (error) {
          const status = error?.statusCode;
          if (status === 404 || status === 410) {
            expiredEndpoints.push(subscription.endpoint);
          } else {
            summary.failed += 1;
          }
        }
      }
    };

    const workerCount = Math.min(this.concurrency, targets.length);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    if (expiredEndpoints.length > 0) {
      try {
        const del = await this.subscriptionModel.deleteMany({
          endpoint: { $in: expiredEndpoints },
        });
        summary.cleaned = del?.deletedCount || expiredEndpoints.length;
      } catch {
        console.warn('[Push] Failed to clean expired push subscriptions.');
      }
    }

    return summary;
  }

  async waitForIdle(timeoutMs = 2000) {
    if (this.activePromises.size === 0) return;
    let timer = null;
    await Promise.race([
      Promise.allSettled([...this.activePromises]),
      new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
    if (timer) clearTimeout(timer);
  }
}

export const wicketPushService = new WicketPushService();
