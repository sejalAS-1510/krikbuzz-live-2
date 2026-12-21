import mongoose from 'mongoose';
import { env } from './env.js';

const DB_NAME = 'krikbuzz_live';
let listenersRegistered = false;

const sanitizeErrorMessage = (error) => {
  const raw = error?.message || 'Unknown database error';
  return raw.replace(/mongodb(?:\+srv)?:\/\/\S+/gi, '[REDACTED_MONGODB_URI]');
};

const registerConnectionListeners = () => {
  if (listenersRegistered) {
    return;
  }

  mongoose.connection.on('connected', () => {
    const activeDb = mongoose.connection.name || DB_NAME;
    console.log(`[DB] Mongoose connected to database: ${activeDb}`);
  });

  mongoose.connection.on('reconnected', () => {
    const activeDb = mongoose.connection.name || DB_NAME;
    console.log(`[DB] Mongoose reconnected to database: ${activeDb}`);
  });

  mongoose.connection.on('disconnected', () => {
    console.log('[DB] Mongoose disconnected.');
  });

  mongoose.connection.on('error', (error) => {
    console.error('[DB] Connection error:', sanitizeErrorMessage(error));
  });

  listenersRegistered = true;
};

export const pingDB = async () => {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
    throw new Error('Cannot ping MongoDB: database is not connected.');
  }

  const result = await mongoose.connection.db.admin().ping();
  return {
    ok: result?.ok === 1,
    dbName: mongoose.connection.name,
  };
};

export const connectDB = async () => {
  if (!env.mongodbUri) {
    if (env.nodeEnv === 'production') {
      throw new Error('MONGODB_URI is required in production.');
    }

    console.warn(
      '[DB] MONGODB_URI is not configured. Running in development without a database connection.'
    );
    return false;
  }

  registerConnectionListeners();

  // Reuse an active connection rather than opening duplicate pools
  if (mongoose.connection.readyState === 1) {
    return true;
  }

  try {
    await mongoose.connect(env.mongodbUri, {
      dbName: DB_NAME,
      serverSelectionTimeoutMS: 10000,
      connectTimeoutMS: 10000,
      socketTimeoutMS: 45000,
    });

    const ping = await pingDB();
    if (!ping.ok) {
      throw new Error('MongoDB ping did not return ok.');
    }

    console.log(`[DB] Verified connection to database "${ping.dbName}" (ping ok).`);
    return true;
  } catch (error) {
    console.error('[DB] Failed to connect to MongoDB:', sanitizeErrorMessage(error));
    throw error;
  }
};

export const disconnectDB = async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
};
