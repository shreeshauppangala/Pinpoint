import { mkdir } from 'node:fs/promises';
import { loadConfig } from './config.js';
import { connectToDatabase } from './db/client.js';
import { ScopedDbContext } from './db/scopedDb.js';
import { SystemQueries } from './db/systemQueries.js';
import { createLogger } from './logger.js';
import {
  AnthropicLlmProvider,
  LocalStorageAdapter,
  OpenAIEmbeddingProvider,
} from './providers/index.js';
import {
  ChunkRepository,
  ConversationRepository,
  DocumentRepository,
  JobRepository,
  MessageRepository,
} from './repositories/index.js';
import { IngestionService } from './services/ingestionService.js';
import { IngestionWorker } from './services/ingestionWorker.js';

const POLL_INTERVAL_MS = 2000;
const SWEEP_INTERVAL_MS = 60_000;

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config);

  await mkdir(config.STORAGE_DIR, { recursive: true });
  const conn = await connectToDatabase(config);

  const scoped = new ScopedDbContext(conn.db);
  const system = new SystemQueries(conn.db);
  const documents = new DocumentRepository(scoped);
  const chunks = new ChunkRepository(scoped);
  const jobs = new JobRepository(scoped);
  const messages = new MessageRepository(scoped);
  const conversations = new ConversationRepository(scoped);
  const storage = new LocalStorageAdapter(config.STORAGE_DIR);
  const embeddings = new OpenAIEmbeddingProvider({
    apiKey: config.OPENAI_API_KEY,
    model: config.EMBEDDING_MODEL,
    dimensions: config.EMBEDDING_DIMS,
  });
  const vision = config.ANTHROPIC_API_KEY
    ? new AnthropicLlmProvider({
        apiKey: config.ANTHROPIC_API_KEY,
        visionModel: config.VISION_MODEL,
      })
    : null;

  const ingestion = new IngestionService({
    documents,
    chunks,
    jobs,
    messages,
    conversations,
    storage,
    embeddings,
    vision,
    client: conn.client,
    logger,
    config,
  });

  const worker = new IngestionWorker({
    jobs,
    system,
    documents,
    ingestion,
    logger,
  });

  await worker.sweepExpiredLeases();
  logger.info('Ingestion worker connected to MongoDB and ready');

  let stopping = false;
  let lastSweepAt = Date.now();

  const shutdown = async (signal: string): Promise<void> => {
    stopping = true;
    logger.info({ signal }, 'Shutting down worker');
    await conn.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  while (!stopping) {
    try {
      if (Date.now() - lastSweepAt >= SWEEP_INTERVAL_MS) {
        await worker.sweepExpiredLeases();
        lastSweepAt = Date.now();
      }
      const processed = await worker.runOnce();
      if (!processed) {
        await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
      }
    } catch (err) {
      logger.error({ err }, 'Worker loop error');
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  }
}

main().catch((err) => {
  console.error('Failed to start worker:', err);
  process.exit(1);
});
