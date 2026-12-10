import type { Db } from 'mongodb';
import type { Logger } from 'pino';
import { COLLECTION_NAMES, getCollections } from '../collections.js';

export interface MigrationContext {
  db: Db;
  logger: Logger;
  embeddingDims: number;
}

async function ensureCollectionsExist(db: Db): Promise<void> {
  const existing = await db.listCollections({}, { nameOnly: true }).toArray();
  const existingNames = new Set(existing.map((c) => c.name));

  for (const name of Object.values(COLLECTION_NAMES)) {
    if (!existingNames.has(name)) {
      await db.createCollection(name);
    }
  }
}

async function withRetry<T>(
  fn: () => Promise<T>,
  logger: Logger,
  label: string,
  maxAttempts = 5,
  delayMs = 2000,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      logger.warn({ err, attempt, maxAttempts, label }, 'Retrying migration step');
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

export async function up({ db, logger, embeddingDims }: MigrationContext): Promise<void> {
  await ensureCollectionsExist(db);
  const cols = getCollections(db);

  await cols.users.createIndex({ email: 1 }, { unique: true });
  await cols.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await cols.documents.createIndex({ userId: 1, contentHash: 1 }, { unique: true });
  await cols.documents.createIndex({ userId: 1, status: 1 });
  await cols.chunks.createIndex({ documentId: 1, ordinal: 1 });
  await cols.chunks.createIndex({ userId: 1 });
  await cols.conversations.createIndex({ userId: 1, createdAt: -1 });
  await cols.messages.createIndex({ conversationId: 1, createdAt: 1 });
  await cols.messages.createIndex({ userId: 1, 'sources.documentId': 1 });
  await cols.jobs.createIndex({ state: 1, leaseUntil: 1 });

  logger.info('Created standard MongoDB indexes');

  const existingSearchIndexes = await withRetry(
    () => cols.chunks.listSearchIndexes().toArray(),
    logger,
    'listSearchIndexes',
  );
  const existingSearchNames = new Set(existingSearchIndexes.map((idx) => idx.name));

  if (!existingSearchNames.has('chunks_vec')) {
    await withRetry(
      () =>
        cols.chunks.createSearchIndex({
          name: 'chunks_vec',
          type: 'vectorSearch',
          definition: {
            fields: [
              {
                type: 'vector',
                path: 'embedding',
                numDimensions: embeddingDims,
                similarity: 'cosine',
              },
              { type: 'filter', path: 'userId' },
              { type: 'filter', path: 'active' },
              { type: 'filter', path: 'documentId' },
            ],
          },
        }),
      logger,
      'createSearchIndex:chunks_vec',
    );
    logger.info('Created Atlas Vector Search index chunks_vec');
  }

  if (!existingSearchNames.has('chunks_text')) {
    await withRetry(
      () =>
        cols.chunks.createSearchIndex({
          name: 'chunks_text',
          type: 'search',
          definition: {
            mappings: {
              dynamic: false,
              fields: {
                content: { type: 'string' },
                userId: { type: 'token' },
                active: { type: 'boolean' },
                documentId: { type: 'token' },
              },
            },
          },
        }),
      logger,
      'createSearchIndex:chunks_text',
    );
    logger.info('Created Atlas Search index chunks_text');
  }
}

export const migration001 = {
  id: '001_initial_indexes',
  up,
};
