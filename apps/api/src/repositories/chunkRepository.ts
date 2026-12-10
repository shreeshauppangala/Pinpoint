import type { ClientSession, Db } from 'mongodb';
import { getCollections, type ChunkDoc } from '../db/collections.js';

export class ChunkRepository {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async insertMany(
    userId: string,
    chunks: Array<Omit<ChunkDoc, 'userId'>>,
    session?: ClientSession,
  ): Promise<void> {
    if (chunks.length === 0) {
      return;
    }
    const { chunks: chunksCol } = getCollections(this.db);
    const docs: ChunkDoc[] = chunks.map((chunk) => ({ ...chunk, userId }));
    await chunksCol.insertMany(docs, { session });
  }

  async activateByDocument(
    userId: string,
    documentId: string,
    session?: ClientSession,
  ): Promise<void> {
    const { chunks } = getCollections(this.db);
    await chunks.updateMany({ userId, documentId }, { $set: { active: true } }, { session });
  }

  async deleteByDocument(
    userId: string,
    documentId: string,
    session?: ClientSession,
  ): Promise<number> {
    const { chunks } = getCollections(this.db);
    const res = await chunks.deleteMany({ userId, documentId }, { session });
    return res.deletedCount;
  }

  async listByDocument(userId: string, documentId: string): Promise<ChunkDoc[]> {
    const { chunks } = getCollections(this.db);
    return chunks.find({ userId, documentId }).sort({ ordinal: 1 }).toArray();
  }

  async countByDocument(userId: string, documentId: string): Promise<number> {
    const { chunks } = getCollections(this.db);
    return chunks.countDocuments({ userId, documentId });
  }

  async probeVectorIndex(
    userId: string,
    documentId: string,
    queryVector: number[],
  ): Promise<boolean> {
    const { chunks } = getCollections(this.db);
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
}
