import { fileURLToPath } from 'node:url';
import type { Db } from 'mongodb';
import type { Logger } from 'pino';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';
import { connectToDatabase } from '../db/client.js';
import { getCollections } from './collections.js';
import { migration001, type MigrationContext } from './migrations/001_initial_indexes.js';

export interface Migration {
  id: string;
  up: (ctx: MigrationContext) => Promise<void>;
}

export const MIGRATIONS: Migration[] = [migration001];

export async function runMigrations(
  db: Db,
  logger: Logger,
  embeddingDims: number,
  migrations: Migration[] = MIGRATIONS,
): Promise<string[]> {
  const { migrations: migrationsCol } = getCollections(db);
  const appliedDocs = await migrationsCol.find({}).toArray();
  const appliedIds = new Set(appliedDocs.map((doc) => doc._id));

  const newlyApplied: string[] = [];
  for (const migration of migrations) {
    if (appliedIds.has(migration.id)) {
      logger.debug({ migrationId: migration.id }, 'Migration already applied, skipping');
      continue;
    }

    logger.info({ migrationId: migration.id }, 'Applying migration');
    await migration.up({ db, logger, embeddingDims });
    await migrationsCol.insertOne({
      _id: migration.id,
      appliedAt: new Date(),
    });
    newlyApplied.push(migration.id);
    logger.info({ migrationId: migration.id }, 'Migration applied');
  }

  return newlyApplied;
}

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config);
  const conn = await connectToDatabase(config);
  try {
    const applied = await runMigrations(conn.db, logger, config.EMBEDDING_DIMS);
    logger.info({ appliedCount: applied.length, applied }, 'Database migrations complete');
  } finally {
    await conn.close();
  }
}

const isMainModule =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];

if (isMainModule) {
  main().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}
