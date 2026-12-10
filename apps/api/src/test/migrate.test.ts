import { describe, expect, it, vi } from 'vitest';
import type { Db } from 'mongodb';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';
import { runMigrations } from '../db/migrate.js';

function createMockDb() {
  const createdCollections: string[] = [];
  const createdIndexes: Array<{ collection: string; spec: unknown; options?: unknown }> = [];
  const createdSearchIndexes: Array<{ collection: string; index: unknown }> = [];
  const appliedMigrations: Array<{ _id: string; appliedAt: Date }> = [];

  const makeCollection = (name: string) => {
    const searchIndexesForCol: Array<{ name: string; status: string; queryable: boolean }> = [];
    return {
      createIndex: vi.fn(async (spec: unknown, options?: unknown) => {
        createdIndexes.push({ collection: name, spec, options });
        return `${name}_idx`;
      }),
      listSearchIndexes: vi.fn(() => ({
        toArray: vi.fn(async () => [...searchIndexesForCol]),
      })),
      createSearchIndex: vi.fn(async (index: unknown) => {
        createdSearchIndexes.push({ collection: name, index });
        const indexName = (index as { name?: string }).name ?? 'search_idx';
        searchIndexesForCol.push({ name: indexName, status: 'READY', queryable: true });
        return 'search_idx';
      }),
      find: vi.fn(() => ({
        toArray: vi.fn(async () => [...appliedMigrations]),
      })),
      insertOne: vi.fn(async (doc: { _id: string; appliedAt: Date }) => {
        appliedMigrations.push(doc);
        return { acknowledged: true };
      }),
    };
  };

  const collections = new Map<string, ReturnType<typeof makeCollection>>();

  const db = {
    listCollections: vi.fn(() => ({
      toArray: vi.fn(async () => createdCollections.map((name) => ({ name }))),
    })),
    createCollection: vi.fn(async (name: string) => {
      createdCollections.push(name);
    }),
    collection: vi.fn((name: string) => {
      let col = collections.get(name);
      if (!col) {
        col = makeCollection(name);
        collections.set(name, col);
      }
      return col;
    }),
  } as unknown as Db;

  return {
    db,
    createdCollections,
    createdIndexes,
    createdSearchIndexes,
    appliedMigrations,
  };
}

describe('runMigrations', () => {
  const config = loadConfig({ NODE_ENV: 'test' });
  const logger = createLogger(config);

  it('creates collections, standard indexes, and both Atlas search indexes idempotently', async () => {
    const mock = createMockDb();

    const firstRun = await runMigrations(mock.db, logger, 1536);
    expect(firstRun).toEqual(['001_initial_indexes']);
    expect(mock.createdCollections).toEqual(
      expect.arrayContaining([
        'users',
        'sessions',
        'documents',
        'chunks',
        'conversations',
        'messages',
        'jobs',
        'migrations',
      ]),
    );
    expect(mock.createdIndexes).toHaveLength(10);
    expect(mock.createdSearchIndexes).toHaveLength(2);

    const searchNames = mock.createdSearchIndexes.map(
      (entry) => (entry.index as { name: string }).name,
    );
    expect(searchNames).toEqual(['chunks_vec', 'chunks_text']);

    const secondRun = await runMigrations(mock.db, logger, 1536);
    expect(secondRun).toEqual([]);
  });
});
