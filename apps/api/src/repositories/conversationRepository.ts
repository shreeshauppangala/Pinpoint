import type { ClientSession, Db } from 'mongodb';
import { getCollections, type ConversationDoc } from '../db/collections.js';

export class ConversationRepository {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async create(
    userId: string,
    conversation: Omit<ConversationDoc, 'userId'>,
  ): Promise<ConversationDoc> {
    const { conversations } = getCollections(this.db);
    const doc: ConversationDoc = { ...conversation, userId };
    await conversations.insertOne(doc);
    return doc;
  }

  async listByUser(userId: string): Promise<ConversationDoc[]> {
    const { conversations } = getCollections(this.db);
    return conversations.find({ userId }).sort({ createdAt: -1 }).toArray();
  }

  async findById(
    userId: string,
    conversationId: string,
    session?: ClientSession,
  ): Promise<ConversationDoc | null> {
    const { conversations } = getCollections(this.db);
    return conversations.findOne({ _id: conversationId, userId }, { session });
  }

  async updateTitle(
    userId: string,
    conversationId: string,
    title: string,
    session?: ClientSession,
  ): Promise<void> {
    const { conversations } = getCollections(this.db);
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
    const { conversations } = getCollections(this.db);
    const res = await conversations.deleteOne({ _id: conversationId, userId }, { session });
    return res.deletedCount > 0;
  }

  async replaceDocInScope(
    userId: string,
    oldDocId: string,
    newDocId: string,
    session?: ClientSession,
  ): Promise<void> {
    const { conversations } = getCollections(this.db);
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
    const { conversations } = getCollections(this.db);
    await conversations.updateMany(
      { userId, docScope: documentId },
      { $pull: { docScope: documentId } },
      { session },
    );
  }

  async deleteAllForUser(userId: string, session?: ClientSession): Promise<number> {
    const { conversations } = getCollections(this.db);
    const res = await conversations.deleteMany({ userId }, { session });
    return res.deletedCount;
  }
}
