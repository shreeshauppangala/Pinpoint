import type { ClientSession, Db } from 'mongodb';
import { getCollections, type SessionDoc } from '../db/collections.js';

export class SessionRepository {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async create(
    userId: string,
    input: { tokenHash: string; expiresAt: Date; createdAt: Date },
  ): Promise<SessionDoc> {
    const { sessions } = getCollections(this.db);
    const doc: SessionDoc = {
      _id: input.tokenHash,
      userId,
      expiresAt: input.expiresAt,
      createdAt: input.createdAt,
    };
    await sessions.insertOne(doc);
    return doc;
  }

  async findActiveByTokenHash(tokenHash: string, now: Date): Promise<SessionDoc | null> {
    const { sessions } = getCollections(this.db);
    return sessions.findOne({
      _id: tokenHash,
      expiresAt: { $gt: now },
    });
  }

  async deleteByTokenHash(userId: string, tokenHash: string): Promise<boolean> {
    const { sessions } = getCollections(this.db);
    const result = await sessions.deleteOne({ _id: tokenHash, userId });
    return result.deletedCount > 0;
  }

  async deleteAllForUser(userId: string, session?: ClientSession): Promise<number> {
    const { sessions } = getCollections(this.db);
    const result = await sessions.deleteMany({ userId }, { session });
    return result.deletedCount;
  }
}
