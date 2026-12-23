import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load server/.env regardless of whether the process starts from root or server/
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const parsePort = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : fallback;
};

const parseBoolean = (value, fallback) => {
  if (value === undefined || value === null || String(value).trim() === '') {
    return fallback;
  }
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  return null; // Sentinel so validation rejects malformed values
};

const parsePositiveIntStrict = (value, fallback) => {
  if (value === undefined || value === null || String(value).trim() === '') {
    return fallback;
  }
  const trimmed = String(value).trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
};

const parseNonNegativeIntClamped = (value, fallback, min, max) => {
  if (value === undefined || value === null || String(value).trim() === '') {
    return fallback;
  }
  const trimmed = String(value).trim();
  if (!/^\d+$/.test(trimmed)) {
    return fallback;
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, parsed));
};

export const env = Object.freeze({
  port: parsePort(process.env.PORT, 5000),
  nodeEnv: process.env.NODE_ENV || 'development',
  mongodbUri: (process.env.MONGODB_URI || '').trim(),
  clientUrl: (process.env.CLIENT_URL || 'http://localhost:5173').trim(),
  jwtSecret: (process.env.JWT_SECRET || '').trim(),
  jwtExpiresIn: (process.env.JWT_EXPIRES_IN || '7d').trim(),
  simulatorEnabled: parseBoolean(process.env.SIMULATOR_ENABLED, true),
  simulatorIntervalMs: parsePositiveIntStrict(process.env.SIMULATOR_INTERVAL_MS, 2500),
  cloudflareAccountId: (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim(),
  cloudflareApiToken: (process.env.CLOUDFLARE_API_TOKEN || '').trim(),
  cloudflareAiModel: (
    process.env.CLOUDFLARE_AI_MODEL || '@cf/ibm-granite/granite-4.0-h-micro'
  ).trim(),
  aiCommentaryEnabled: parseBoolean(process.env.AI_COMMENTARY_ENABLED, true) !== false,
  aiCommentaryConcurrency: parseNonNegativeIntClamped(process.env.AI_COMMENTARY_CONCURRENCY, 2, 1, 10),
  aiCommentaryMaxRetries: parseNonNegativeIntClamped(process.env.AI_COMMENTARY_MAX_RETRIES, 2, 0, 5),
  aiCommentaryTimeoutMs: parseNonNegativeIntClamped(process.env.AI_COMMENTARY_TIMEOUT_MS, 20000, 1000, 25000),
  vapidPublicKey: (process.env.VAPID_PUBLIC_KEY || '').trim(),
  vapidPrivateKey: (process.env.VAPID_PRIVATE_KEY || '').trim(),
  vapidSubject: (process.env.VAPID_SUBJECT || '').trim(),
});

const isValidVapidSubject = (subject) => {
  if (!subject) return false;
  if (/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(subject)) return true;
  try {
    const parsed = new URL(subject);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

export const getVapidConfig = (override = null) => {
  const publicKey = (override?.publicKey ?? env.vapidPublicKey ?? '').trim();
  const privateKey = (override?.privateKey ?? env.vapidPrivateKey ?? '').trim();
  const subject = (override?.subject ?? env.vapidSubject ?? '').trim();

  if (!publicKey || !privateKey || !subject) {
    return { configured: false, publicKey: null, subject: null, reason: 'not_configured' };
  }
  if (!isValidVapidSubject(subject)) {
    return { configured: false, publicKey: null, subject: null, reason: 'invalid_subject' };
  }
  if (publicKey.length < 40 || privateKey.length < 20) {
    return { configured: false, publicKey: null, subject: null, reason: 'invalid_keys' };
  }

  return { configured: true, publicKey, privateKey, subject, reason: null };
};

export const validateProductionEnv = () => {
  if (env.simulatorEnabled === null) {
    throw new Error('SIMULATOR_ENABLED must be either "true" or "false".');
  }

  if (env.simulatorIntervalMs === null) {
    throw new Error('SIMULATOR_INTERVAL_MS must be a positive integer.');
  }

  if (env.nodeEnv !== 'production') {
    return;
  }

  const missing = [];
  if (!env.mongodbUri) {
    missing.push('MONGODB_URI');
  }
  if (!env.jwtSecret) {
    missing.push('JWT_SECRET');
  }

  if (missing.length > 0) {
    throw new Error(
      `Missing required production environment variable(s): ${missing.join(', ')}.`
    );
  }

  if (env.simulatorIntervalMs > 3000) {
    throw new Error(
      'SIMULATOR_INTERVAL_MS must be <= 3000 in production to satisfy the live delivery requirement.'
    );
  }

  if (env.simulatorIntervalMs < 250) {
    throw new Error('SIMULATOR_INTERVAL_MS must be at least 250ms.');
  }
};
