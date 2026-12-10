import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import {
  injectUserFilter,
  scopeAggregationPipeline,
  ScopedCollection,
  ScopedDb,
} from '../db/scopedDb.js';
import type { DocumentDoc } from '../db/collections.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPOS_DIR = path.resolve(__dirname, '../repositories');

describe('ScopedDb guard & enforcement tests (Phase 6)', () => {
  it('ensures no repository imports raw Db, MongoClient, Collection, or getCollections', async () => {
    const files = (await readdir(REPOS_DIR)).filter((f) => f.endsWith('.ts') && f !== 'index.ts');
    expect(files.length).toBeGreaterThanOrEqual(7);

    for (const file of files) {
      const content = await readFile(path.join(REPOS_DIR, file), 'utf8');
      expect(content).not.toMatch(/from\s+['"]mongodb['"][^;]*\b(Db|MongoClient|Collection)\b/);
      expect(content).not.toMatch(/\bgetCollections\b/);
      expect(content).not.toMatch(/\bdb\.collection\b/);
      expect(content).toMatch(/ScopedDbContext/);
    }
  });

  it('throws when ScopedDb or pipeline is built without a userId', () => {
    const fakeDb = {} as Db;

    expect(() => new ScopedDb(fakeDb, '')).toThrow(/userId/i);
    expect(() => new ScopedDb(fakeDb, '   ')).toThrow(/userId/i);
    expect(() => new ScopedDb(fakeDb, undefined as unknown as string)).toThrow(/userId/i);

    expect(() => scopeAggregationPipeline([{ $match: { active: true } }], '')).toThrow(/userId/i);
    expect(() => scopeAggregationPipeline([{ $vectorSearch: { filter: {} } }], '   ')).toThrow(
      /userId/i,
    );
  });

  it('throws when a filter or search stage specifies a mismatched userId', () => {
    expect(() => injectUserFilter({ userId: 'user-b' } as { userId: string }, 'user-a')).toThrow(
      /mismatch/i,
    );

    expect(() =>
      scopeAggregationPipeline(
        [
          {
            $vectorSearch: {
              index: 'chunks_vec',
              filter: { userId: 'user-b', active: true },
            },
          },
        ],
        'user-a',
      ),
    ).toThrow(/mismatch/i);
  });

  it('injects userId into $vectorSearch, $search, $match, and non-search pipelines', () => {
    const vecScoped = scopeAggregationPipeline(
      [{ $vectorSearch: { index: 'chunks_vec', filter: { active: true } } }],
      'user-1',
    );
    expect(vecScoped[0]).toEqual({
      $vectorSearch: {
        index: 'chunks_vec',
        filter: { active: true, userId: 'user-1' },
      },
    });

    const searchScoped = scopeAggregationPipeline(
      [
        {
          $search: {
            index: 'chunks_text',
            compound: {
              must: [{ text: { query: 'rent', path: 'content' } }],
              filter: [{ equals: { path: 'active', value: true } }],
            },
          },
        },
      ],
      'user-1',
    );
    const searchStage = searchScoped[0]?.$search as {
      compound: { filter: unknown[] };
    };
    expect(searchStage.compound.filter).toContainEqual({
      equals: { path: 'userId', value: 'user-1' },
    });

    const nonMatchScoped = scopeAggregationPipeline([{ $project: { _id: 1 } }], 'user-1');
    expect(nonMatchScoped[0]).toEqual({ $match: { userId: 'user-1' } });
  });

  it('injects userId into ScopedCollection queries even when empty filter is passed', async () => {
    const findOne = vi.fn(async () => null);
    const deleteMany = vi.fn(async () => ({ acknowledged: true, deletedCount: 0 }));
    const aggregate = vi.fn(() => ({ toArray: async () => [] }));

    const fakeCollection = {
      findOne,
      deleteMany,
      aggregate,
    } as unknown as ConstructorParameters<typeof ScopedCollection<DocumentDoc>>[0];

    const scopedCol = new ScopedCollection<DocumentDoc>(fakeCollection, 'user-xyz');
    await scopedCol.findOne({});
    expect(findOne).toHaveBeenCalledWith({ userId: 'user-xyz' }, undefined);

    await scopedCol.deleteMany({ status: 'failed' });
    expect(deleteMany).toHaveBeenCalledWith({ status: 'failed', userId: 'user-xyz' }, undefined);

    scopedCol.aggregate([{ $limit: 5 }]);
    expect(aggregate).toHaveBeenCalledWith(
      [{ $match: { userId: 'user-xyz' } }, { $limit: 5 }],
      undefined,
    );
  });
});
