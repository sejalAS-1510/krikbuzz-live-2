import net from 'node:net';
import { AppError } from '../../utils/AppError.js';

const MATCH_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+=*$/;
const MAX_ENDPOINT_LENGTH = 2048;

// Established browser Web Push service host allowlist to prevent SSRF / arbitrary URL fetching
const TRUSTED_PUSH_HOST_SUFFIXES = Object.freeze([
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'web.push.apple.com',
  'notify.windows.com',
  'push.samsung.com',
  'push.opera.com',
]);

const isPrivateOrLocalHost = (hostname) => {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  // Reject all literal IPv4 and IPv6 addresses
  const stripped = lower.replace(/^\[|\]$/g, '');
  return net.isIP(stripped) !== 0;
};

export const isTrustedPushEndpoint = (rawUrl, { allowedHosts = null } = {}) => {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > MAX_ENDPOINT_LENGTH) {
    return false;
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== '443') return false;

  const host = parsed.hostname.toLowerCase();
  if (!host || isPrivateOrLocalHost(host)) {
    return false;
  }

  const allowlist = Array.isArray(allowedHosts) && allowedHosts.length > 0
    ? allowedHosts
    : TRUSTED_PUSH_HOST_SUFFIXES;

  return allowlist.some((suffix) => {
    const clean = suffix.toLowerCase();
    return host === clean || host.endsWith(`.${clean}`);
  });
};

export const validatePushMatchId = (rawMatchId = 'demo') => {
  if (typeof rawMatchId !== 'string' || !MATCH_ID_PATTERN.test(rawMatchId.trim())) {
    throw new AppError('Invalid matchId for push notifications.', 400);
  }
  return rawMatchId.trim();
};

export const validatePushSubscribePayload = (body, options = {}) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Push subscription payload must be a JSON object.', 400);
  }

  const matchId = validatePushMatchId(body.matchId ?? 'demo');
  const sub = body.subscription;

  if (!sub || typeof sub !== 'object' || Array.isArray(sub)) {
    throw new AppError('A valid browser push subscription object is required.', 400);
  }

  const endpoint = typeof sub.endpoint === 'string' ? sub.endpoint.trim() : '';
  if (!isTrustedPushEndpoint(endpoint, options)) {
    throw new AppError(
      'Push subscription endpoint is invalid or not from a supported push service.',
      400
    );
  }

  const keys = sub.keys;
  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) {
    throw new AppError('Push subscription keys are required.', 400);
  }

  const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = typeof keys.auth === 'string' ? keys.auth.trim() : '';

  if (p256dh.length < 65 || p256dh.length > 130 || !BASE64URL_PATTERN.test(p256dh)) {
    throw new AppError('Invalid push subscription p256dh key.', 400);
  }
  if (auth.length < 16 || auth.length > 48 || !BASE64URL_PATTERN.test(auth)) {
    throw new AppError('Invalid push subscription auth key.', 400);
  }

  return {
    matchId,
    endpoint,
    keys: { p256dh, auth },
  };
};

export const validatePushUnsubscribePayload = (body, options = {}) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Unsubscribe payload must be a JSON object.', 400);
  }

  const matchId = validatePushMatchId(body.matchId ?? 'demo');
  const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';

  if (!endpoint || endpoint.length > MAX_ENDPOINT_LENGTH) {
    throw new AppError('A valid subscription endpoint is required.', 400);
  }
  if (!isTrustedPushEndpoint(endpoint, options)) {
    throw new AppError('Push subscription endpoint is invalid.', 400);
  }

  return { matchId, endpoint };
};
