import type { ClientSession, Db } from 'mongodb';
import { getCollections, type MessageDoc } from '../db/collections.js';

export class MessageRepository {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async listByConversation(userId: string, conversationId: string): Promise<MessageDoc[]> {
    const { messages } = getCollections(this.db);
    return messages.find({ userId, conversationId }).sort({ createdAt: 1 }).toArray();
  }

  async insertMany(
    userId: string,
    docs: Array<Omit<MessageDoc, 'userId'>>,
    session?: ClientSession,
  ): Promise<void> {
    if (docs.length === 0) {
      return;
    }
    const { messages } = getCollections(this.db);
    const fullDocs: MessageDoc[] = docs.map((msg) => ({ ...msg, userId }));
    await messages.insertMany(fullDocs, { session });
  }

  async deleteByConversation(
    userId: string,
    conversationId: string,
    session?: ClientSession,
  ): Promise<number> {
    const { messages } = getCollections(this.db);
    const res = await messages.deleteMany({ userId, conversationId }, { session });
    return res.deletedCount;
  }

  async deleteCitingDocument(
    userId: string,
    documentId: string,
    session?: ClientSession,
  ): Promise<number> {
    const { messages } = getCollections(this.db);
    const res = await messages.deleteMany(
      { userId, 'sources.documentId': documentId },
      { session },
    );
    return res.deletedCount;
  }

  async deleteAllForUser(userId: string, session?: ClientSession): Promise<number> {
    const { messages } = getCollections(this.db);
    const res = await messages.deleteMany({ userId }, { session });
    return res.deletedCount;
  }
}
