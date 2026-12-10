import type { ClientSession } from 'mongodb';
import type { SessionDoc } from '../db/collections.js';
import type { ScopedDbContext } from '../db/scopedDb.js';

export class SessionRepository {
  private readonly scoped: ScopedDbContext;

  constructor(scoped: ScopedDbContext) {
    this.scoped = scoped;
  }

  async create(
    userId: string,
    input: { tokenHash: string; expiresAt: Date; createdAt: Date },
  ): Promise<SessionDoc> {
    const sessions = this.scoped.forUser(userId).collection('sessions');
    const doc: SessionDoc = {
      _id: input.tokenHash,
      userId,
      expiresAt: input.expiresAt,
      createdAt: input.createdAt,
    };
    await sessions.insertOne(doc);
    return doc;
  }

  async deleteByTokenHash(userId: string, tokenHash: string): Promise<boolean> {
    const sessions = this.scoped.forUser(userId).collection('sessions');
    const result = await sessions.deleteOne({ _id: tokenHash, userId });
    return result.deletedCount > 0;
  }

  async deleteAllForUser(userId: string, session?: ClientSession): Promise<number> {
    const sessions = this.scoped.forUser(userId).collection('sessions');
    const result = await sessions.deleteMany({ userId }, { session });
    return result.deletedCount;
  }
}
