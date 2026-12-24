import http from 'node:http';
import app from './app.js';
import { env, validateProductionEnv } from './config/env.js';
import { connectDB, disconnectDB } from './config/db.js';
import { getOrCreateDemoMatch } from './services/matchPersistence.js';
import { demoSimulator } from './services/matchSimulator.js';
import { commentaryWorker } from './services/ai/commentaryWorker.js';
import { inningsSummaryWorker } from './services/ai/inningsSummaryService.js';
import { wicketPushService } from './services/push/wicketPushService.js';
import { recoverPendingPredictions } from './services/predictions/predictionSettlement.js';
import { createWebSocketGateway } from './websocket/wsServer.js';

const server = http.createServer(app);
const wsGateway = createWebSocketGateway({ server, simulator: demoSimulator });
let isShuttingDown = false;

const closeDatabaseAndExit = async (exitCode, forceExitTimer) => {
  try {
    await demoSimulator.stop();
  } catch (simError) {
    console.error('[Simulator] Error during stop:', simError.message);
  }

  try {
    await commentaryWorker.stop();
  } catch (commentaryError) {
    console.error('[Commentary] Error during stop:', commentaryError.message);
  }

  try {
    await inningsSummaryWorker.stop();
  } catch (summaryError) {
    console.error('[InningsSummary] Error during stop:', summaryError.message);
  }

  try {
    await wicketPushService.waitForIdle();
  } catch (pushError) {
    console.error('[Push] Error during drain:', pushError.message);
  }

  try {
    await wsGateway.close();
  } catch (wsError) {
    console.error('[WS] Error during close:', wsError.message);
  }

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
    const onListening = async () => {
      console.log(
        `[Server] Krikbuzz Live API listening on http://${host || 'localhost'}:${env.port} (${env.nodeEnv})`
      );

      if (env.simulatorEnabled && env.mongodbUri) {
        try {
          await getOrCreateDemoMatch();
          try {
            await recoverPendingPredictions();
          } catch (recoveryError) {
            console.warn('[Predictions] Startup recovery warning:', recoveryError.message);
          }
          demoSimulator.intervalMs = env.simulatorIntervalMs;
          demoSimulator.leaseDurationMs = Math.max(env.simulatorIntervalMs * 4, 10000);
          demoSimulator.start();
          console.log(
            `[Simulator] Continuous demo simulator started (interval: ${env.simulatorIntervalMs}ms).`
          );

          if (commentaryWorker.start()) {
            void commentaryWorker.recoverPendingJobs({ limit: 20 });
            console.log(
              `[Commentary] Async AI commentary worker enabled (concurrency: ${commentaryWorker.maxConcurrency}).`
            );
          } else {
            console.log('[Commentary] Async AI commentary disabled (missing config or flag).');
          }
        } catch (simError) {
          console.error('[Simulator] Startup warning:', simError.message);
        }
      } else {
        console.log('[Simulator] Disabled for this process.');
      }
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
