import type { ClientSession } from 'mongodb';
import type { ConversationDoc } from '../db/collections.js';
import type { ScopedDbContext } from '../db/scopedDb.js';

export class ConversationRepository {
  private readonly scoped: ScopedDbContext;

  constructor(scoped: ScopedDbContext) {
    this.scoped = scoped;
  }

  async create(
    userId: string,
    conversation: Omit<ConversationDoc, 'userId'>,
  ): Promise<ConversationDoc> {
    const conversations = this.scoped.forUser(userId).collection('conversations');
    const doc: ConversationDoc = { ...conversation, userId };
    await conversations.insertOne(doc);
    return doc;
  }

  async listByUser(userId: string): Promise<ConversationDoc[]> {
    const conversations = this.scoped.forUser(userId).collection('conversations');
    return conversations.find({ userId }).sort({ createdAt: -1 }).toArray();
  }

  async findById(
    userId: string,
    conversationId: string,
    session?: ClientSession,
  ): Promise<ConversationDoc | null> {
    const conversations = this.scoped.forUser(userId).collection('conversations');
    return conversations.findOne({ _id: conversationId, userId }, { session });
  }

  async updateTitle(
    userId: string,
    conversationId: string,
    title: string,
    session?: ClientSession,
  ): Promise<void> {
    const conversations = this.scoped.forUser(userId).collection('conversations');
    await conversations.updateOne(
      { _id: conversationId, userId },
      { $set: { title } },
      { session },
    );
  }

  async deleteById(
    userId: string,
    conversationId: string,
    session?: ClientSession,
  ): Promise<boolean> {
    const conversations = this.scoped.forUser(userId).collection('conversations');
    const res = await conversations.deleteOne({ _id: conversationId, userId }, { session });
    return res.deletedCount > 0;
  }

  async replaceDocInScope(
    userId: string,
    oldDocId: string,
    newDocId: string,
    session?: ClientSession,
  ): Promise<void> {
    const conversations = this.scoped.forUser(userId).collection('conversations');
    await conversations.updateMany(
      { userId, docScope: oldDocId },
      { $set: { 'docScope.$[elem]': newDocId } },
      { arrayFilters: [{ elem: oldDocId }], session },
    );
  }

  async removeDocFromScope(
    userId: string,
    documentId: string,
    session?: ClientSession,
  ): Promise<void> {
    const conversations = this.scoped.forUser(userId).collection('conversations');
    await conversations.updateMany(
      { userId, docScope: documentId },
      { $pull: { docScope: documentId } },
      { session },
    );
  }

  async deleteAllForUser(userId: string, session?: ClientSession): Promise<number> {
    const conversations = this.scoped.forUser(userId).collection('conversations');
    const res = await conversations.deleteMany({ userId }, { session });
    return res.deletedCount;
  }
}
