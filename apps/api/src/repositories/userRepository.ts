import type { ClientSession, Db } from 'mongodb';
import { getCollections, type UserDoc } from '../db/collections.js';

export class UserRepository {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async findById(userId: string): Promise<UserDoc | null> {
    const { users } = getCollections(this.db);
    return users.findOne({ _id: userId });
  }

  async findByEmailForAuth(email: string): Promise<UserDoc | null> {
    const { users } = getCollections(this.db);
    return users.findOne({ email: email.trim().toLowerCase() });
  }

  async create(
    userId: string,
    input: { email: string; passwordHash: string; createdAt: Date },
  ): Promise<UserDoc> {
    const { users } = getCollections(this.db);
    const doc: UserDoc = {
      _id: userId,
      email: input.email.trim().toLowerCase(),
      passwordHash: input.passwordHash,
      createdAt: input.createdAt,
    };
    await users.insertOne(doc);
    return doc;
  }

  async deleteById(userId: string, session?: ClientSession): Promise<boolean> {
    const { users } = getCollections(this.db);
    const res = await users.deleteOne({ _id: userId }, { session });
    return res.deletedCount > 0;
  }
}
