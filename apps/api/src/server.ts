import { mkdir } from 'node:fs/promises';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { connectToDatabase } from './db/client.js';
import { createApp } from './app.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config);

  await mkdir(config.STORAGE_DIR, { recursive: true });
  const conn = await connectToDatabase(config);
  const app = createApp({ db: conn.db, client: conn.client, logger, config });

  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT }, 'API server listening');
  });

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'Shutting down API server');
    server.close(async () => {
      await conn.close();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Failed to start API server:', err);
  process.exit(1);
});
