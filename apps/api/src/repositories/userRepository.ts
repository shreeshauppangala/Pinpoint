import type { ClientSession } from 'mongodb';
import type { UserDoc } from '../db/collections.js';
import type { ScopedDbContext } from '../db/scopedDb.js';

export class UserRepository {
  private readonly scoped: ScopedDbContext;

  constructor(scoped: ScopedDbContext) {
    this.scoped = scoped;
  }

  async findById(userId: string): Promise<UserDoc | null> {
    return this.scoped.forUser(userId).users().findSelf();
  }

  async create(
    userId: string,
    input: { email: string; passwordHash: string; createdAt: Date },
  ): Promise<UserDoc> {
    return this.scoped.forUser(userId).users().insertSelf({
      email: input.email.trim().toLowerCase(),
      passwordHash: input.passwordHash,
      createdAt: input.createdAt,
    });
  }

  async deleteById(userId: string, session?: ClientSession): Promise<boolean> {
    return this.scoped.forUser(userId).users().deleteSelf({ session });
  }
}
