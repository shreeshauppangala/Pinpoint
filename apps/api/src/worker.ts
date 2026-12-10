import { mkdir } from 'node:fs/promises';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { connectToDatabase } from './db/client.js';

const POLL_INTERVAL_MS = 2000;

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config);

  await mkdir(config.STORAGE_DIR, { recursive: true });
  const conn = await connectToDatabase(config);
  logger.info('Ingestion worker connected to MongoDB and ready');

  let stopping = false;
  const timer = setInterval(() => {
    if (!stopping) {
      logger.trace('Worker poll tick (no job handlers registered in scaffold)');
    }
  }, POLL_INTERVAL_MS);

  const shutdown = async (signal: string): Promise<void> => {
    stopping = true;
    logger.info({ signal }, 'Shutting down worker');
    clearInterval(timer);
    await conn.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Failed to start worker:', err);
  process.exit(1);
});
