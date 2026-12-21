import http from 'node:http';
import app from './app.js';
import { env, validateProductionEnv } from './config/env.js';
import { connectDB, disconnectDB } from './config/db.js';

const server = http.createServer(app);
let isShuttingDown = false;

const closeDatabaseAndExit = async (exitCode, forceExitTimer) => {
  try {
    await disconnectDB();
    clearTimeout(forceExitTimer);
    process.exit(exitCode);
  } catch (dbError) {
    console.error('[DB] Error during disconnect:', dbError.message);
    clearTimeout(forceExitTimer);
    process.exit(1);
  }
};

const shutdown = async (signal) => {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  console.log(`\n[Server] Received ${signal}. Shutting down gracefully...`);

  const forceExitTimer = setTimeout(() => {
    console.error('[Server] Forced shutdown after timeout.');
    process.exit(1);
  }, 10000);
  forceExitTimer.unref();

  if (!server.listening) {
    await closeDatabaseAndExit(0, forceExitTimer);
    return;
  }

  server.close(async (closeError) => {
    if (closeError) {
      console.error('[Server] Error closing HTTP server:', closeError.message);
    } else {
      console.log('[Server] HTTP server closed.');
    }

    await closeDatabaseAndExit(closeError ? 1 : 0, forceExitTimer);
  });
};

const startServer = async () => {
  try {
    validateProductionEnv();
    await connectDB();

    server.on('error', (error) => {
      console.error('[Server] HTTP server error:', error.message);
      process.exit(1);
    });

    const isProduction = env.nodeEnv === 'production';
    const host = isProduction ? '0.0.0.0' : undefined;
    const onListening = () => {
      console.log(
        `[Server] Krikbuzz Live API listening on http://${host || 'localhost'}:${env.port} (${env.nodeEnv})`
      );
    };

    if (host) {
      server.listen(env.port, host, onListening);
    } else {
      server.listen(env.port, onListening);
    }
  } catch (error) {
    console.error('[Server] Startup aborted:', error.message.replace(/mongodb(?:\+srv)?:\/\/\S+/gi, '[REDACTED_MONGODB_URI]'));
    process.exit(1);
  }
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

startServer();
