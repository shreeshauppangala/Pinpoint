import type { ClientSession } from 'mongodb';
import type { ChunkDoc } from '../db/collections.js';
import type { ScopedDbContext } from '../db/scopedDb.js';

export interface SearchHit {
  id: string;
  score: number;
}

const KEYWORD_STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'can',
  'did',
  'do',
  'does',
  'for',
  'from',
  'how',
  'in',
  'is',
  'it',
  'of',
  'on',
  'or',
  'that',
  'the',
  'this',
  'to',
  'was',
  'were',
  'what',
  'when',
  'where',
  'which',
  'who',
  'why',
  'will',
  'with',
]);

export function extractKeywordQuery(rawQuery: string): string {
  const tokens = rawQuery
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 1 && !KEYWORD_STOP_WORDS.has(token));
  return tokens.join(' ');
}

export class ChunkRepository {
  private readonly scoped: ScopedDbContext;

  constructor(scoped: ScopedDbContext) {
    this.scoped = scoped;
  }

  async insertMany(
    userId: string,
    chunks: Array<Omit<ChunkDoc, 'userId'>>,
    session?: ClientSession,
  ): Promise<void> {
    if (chunks.length === 0) {
      return;
    }
    const chunksCol = this.scoped.forUser(userId).collection('chunks');
    const docs: ChunkDoc[] = chunks.map((chunk) => ({ ...chunk, userId }));
    await chunksCol.insertMany(docs, { session });
  }

  async activateByDocument(
    userId: string,
    documentId: string,
    session?: ClientSession,
  ): Promise<void> {
    const chunks = this.scoped.forUser(userId).collection('chunks');
    await chunks.updateMany({ userId, documentId }, { $set: { active: true } }, { session });
  }

  async deleteByDocument(
    userId: string,
    documentId: string,
    session?: ClientSession,
  ): Promise<number> {
    const chunks = this.scoped.forUser(userId).collection('chunks');
    const res = await chunks.deleteMany({ userId, documentId }, { session });
    return res.deletedCount;
  }

  async deleteAllForUser(userId: string, session?: ClientSession): Promise<number> {
    const chunks = this.scoped.forUser(userId).collection('chunks');
    const res = await chunks.deleteMany({ userId }, { session });
    return res.deletedCount;
  }

  async listByDocument(userId: string, documentId: string): Promise<ChunkDoc[]> {
    const chunks = this.scoped.forUser(userId).collection('chunks');
    return chunks.find({ userId, documentId }).sort({ ordinal: 1 }).toArray();
  }

  async countByDocument(userId: string, documentId: string): Promise<number> {
    const chunks = this.scoped.forUser(userId).collection('chunks');
    return chunks.countDocuments({ userId, documentId });
  }

  async probeVectorIndex(
    userId: string,
    documentId: string,
    queryVector: number[],
  ): Promise<boolean> {
    const chunks = this.scoped.forUser(userId).collection('chunks');
    const results = await chunks
      .aggregate<{ _id: string }>([
        {
          $vectorSearch: {
            index: 'chunks_vec',
            path: 'embedding',
            queryVector,
            numCandidates: 10,
            limit: 1,
            filter: {
              userId,
              documentId,
              active: false,
            },
          },
        },
        { $project: { _id: 1 } },
      ])
      .toArray();
    return results.length > 0;
  }

  async vectorSearch(
    userId: string,
    params: {
      queryVector: number[];
      docScope?: string[];
      limit?: number;
      numCandidates?: number;
    },
  ): Promise<SearchHit[]> {
    const chunks = this.scoped.forUser(userId).collection('chunks');
    const filter: Record<string, unknown> = {
      userId,
      active: true,
    };
    if (params.docScope && params.docScope.length > 0) {
      filter.documentId = { $in: params.docScope };
    }

    const rows = await chunks
      .aggregate<{ _id: string; score: number }>([
        {
          $vectorSearch: {
            index: 'chunks_vec',
            path: 'embedding',
            queryVector: params.queryVector,
            numCandidates: params.numCandidates ?? 200,
            limit: params.limit ?? 30,
            filter,
          },
        },
        {
          $project: {
            _id: 1,
            score: { $meta: 'vectorSearchScore' },
          },
        },
      ])
      .toArray();

    return rows.map((row) => ({ id: row._id, score: row.score }));
  }

  async keywordSearch(
    userId: string,
    params: {
      query: string;
      docScope?: string[];
      limit?: number;
    },
  ): Promise<SearchHit[]> {
    const trimmed = extractKeywordQuery(params.query);
    if (!trimmed) {
      return [];
    }

    const chunks = this.scoped.forUser(userId).collection('chunks');
    const filterClauses: Record<string, unknown>[] = [
      { equals: { path: 'userId', value: userId } },
      { equals: { path: 'active', value: true } },
    ];
    if (params.docScope && params.docScope.length > 0) {
      filterClauses.push({ in: { path: 'documentId', value: params.docScope } });
    }

    const rows = await chunks
      .aggregate<{ _id: string; score: number }>([
        {
          $search: {
            index: 'chunks_text',
            compound: {
              must: [
                {
                  text: {
                    query: trimmed,
                    path: 'content',
                  },
                },
              ],
              filter: filterClauses,
            },
          },
        },
        { $limit: params.limit ?? 30 },
        {
          $project: {
            _id: 1,
            score: { $meta: 'searchScore' },
          },
        },
      ])
      .toArray();

    return rows.map((row) => ({ id: row._id, score: row.score }));
  }

  async hydrateByIds(userId: string, chunkIds: string[]): Promise<ChunkDoc[]> {
    if (chunkIds.length === 0) {
      return [];
    }
    const chunks = this.scoped.forUser(userId).collection('chunks');
    return chunks.find({ _id: { $in: chunkIds }, userId, active: true }).toArray();
  }

  async findAdjacentTableChunks(
    userId: string,
    targets: Array<{ documentId: string; ordinal: number }>,
  ): Promise<ChunkDoc[]> {
    if (targets.length === 0) {
      return [];
    }
    const chunks = this.scoped.forUser(userId).collection('chunks');
    return chunks
      .find({
        userId,
        active: true,
        kind: 'table',
        $or: targets.map((t) => ({ documentId: t.documentId, ordinal: t.ordinal })),
      })
      .toArray();
  }
}
