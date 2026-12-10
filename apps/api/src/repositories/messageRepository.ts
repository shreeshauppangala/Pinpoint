import type { ClientSession } from 'mongodb';
import type { MessageDoc } from '../db/collections.js';
import type { ScopedDbContext } from '../db/scopedDb.js';

export class MessageRepository {
  private readonly scoped: ScopedDbContext;

  constructor(scoped: ScopedDbContext) {
    this.scoped = scoped;
  }

  async listByConversation(userId: string, conversationId: string): Promise<MessageDoc[]> {
    const messages = this.scoped.forUser(userId).collection('messages');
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
    const messages = this.scoped.forUser(userId).collection('messages');
    const fullDocs: MessageDoc[] = docs.map((msg) => ({ ...msg, userId }));
    await messages.insertMany(fullDocs, { session });
  }

  async deleteByConversation(
    userId: string,
    conversationId: string,
    session?: ClientSession,
  ): Promise<number> {
    const messages = this.scoped.forUser(userId).collection('messages');
    const res = await messages.deleteMany({ userId, conversationId }, { session });
    return res.deletedCount;
  }

  async deleteCitingDocument(
    userId: string,
    documentId: string,
    session?: ClientSession,
  ): Promise<number> {
    const messages = this.scoped.forUser(userId).collection('messages');
    const res = await messages.deleteMany(
      { userId, 'sources.documentId': documentId },
      { session },
    );
    return res.deletedCount;
  }

  async deleteAllForUser(userId: string, session?: ClientSession): Promise<number> {
    const messages = this.scoped.forUser(userId).collection('messages');
    const res = await messages.deleteMany({ userId }, { session });
    return res.deletedCount;
  }
}
