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

export const env = Object.freeze({
  port: parsePort(process.env.PORT, 5000),
  nodeEnv: process.env.NODE_ENV || 'development',
  mongodbUri: (process.env.MONGODB_URI || '').trim(),
  clientUrl: (process.env.CLIENT_URL || 'http://localhost:5173').trim(),
  jwtSecret: (process.env.JWT_SECRET || '').trim(),
  jwtExpiresIn: (process.env.JWT_EXPIRES_IN || '7d').trim(),
});

export const validateProductionEnv = () => {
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
};
