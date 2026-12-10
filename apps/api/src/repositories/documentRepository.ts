import type { ClientSession } from 'mongodb';
import type { DocumentStatus, DocumentWarning } from '@askmydocs/shared';
import type { DocumentDoc, DocumentPageText } from '../db/collections.js';
import type { ScopedDbContext } from '../db/scopedDb.js';

export class DocumentRepository {
  private readonly scoped: ScopedDbContext;

  constructor(scoped: ScopedDbContext) {
    this.scoped = scoped;
  }

  async findById(
    userId: string,
    documentId: string,
    session?: ClientSession,
  ): Promise<DocumentDoc | null> {
    const documents = this.scoped.forUser(userId).collection('documents');
    return documents.findOne({ _id: documentId, userId }, { session, projection: { pages: 0 } });
  }

  async findByIds(userId: string, documentIds: string[]): Promise<DocumentDoc[]> {
    if (documentIds.length === 0) {
      return [];
    }
    const documents = this.scoped.forUser(userId).collection('documents');
    return documents
      .find({ _id: { $in: documentIds }, userId }, { projection: { pages: 0 } })
      .toArray();
  }

  async findByContentHash(userId: string, contentHash: string): Promise<DocumentDoc | null> {
    const documents = this.scoped.forUser(userId).collection('documents');
    return documents.findOne({ userId, contentHash }, { projection: { pages: 0 } });
  }

  async findByFilename(userId: string, filename: string): Promise<DocumentDoc | null> {
    const documents = this.scoped.forUser(userId).collection('documents');
    return documents.findOne(
      { userId, filename },
      { sort: { createdAt: -1 }, projection: { pages: 0 } },
    );
  }

  async countByUser(userId: string): Promise<number> {
    const documents = this.scoped.forUser(userId).collection('documents');
    return documents.countDocuments({ userId });
  }

  async listByUser(userId: string): Promise<DocumentDoc[]> {
    const documents = this.scoped.forUser(userId).collection('documents');
    return documents
      .find({ userId }, { projection: { pages: 0 } })
      .sort({ createdAt: -1 })
      .toArray();
  }

  async create(userId: string, doc: Omit<DocumentDoc, 'userId'>): Promise<DocumentDoc> {
    const documents = this.scoped.forUser(userId).collection('documents');
    const fullDoc: DocumentDoc = { ...doc, userId };
    await documents.insertOne(fullDoc);
    return fullDoc;
  }

  async updateStatus(
    userId: string,
    documentId: string,
    update: {
      status: DocumentStatus;
      statusDetail?: string;
      warnings?: DocumentWarning[];
      pageCount?: number;
      pages?: DocumentPageText[];
      clearReplacesId?: boolean;
    },
    session?: ClientSession,
  ): Promise<void> {
    const documents = this.scoped.forUser(userId).collection('documents');
    const setFields: Record<string, unknown> = {
      status: update.status,
      updatedAt: new Date(),
    };
    const unsetFields: Record<string, ''> = {};

    if (update.statusDetail !== undefined) {
      setFields.statusDetail = update.statusDetail;
    } else if (update.status === 'ready' || update.status === 'processing') {
      unsetFields.statusDetail = '';
    }
    if (update.clearReplacesId) {
      unsetFields.replacesId = '';
    }
    if (update.warnings !== undefined) {
      setFields.warnings = update.warnings;
    }
    if (update.pageCount !== undefined) {
      setFields.pageCount = update.pageCount;
    }
    if (update.pages !== undefined) {
      setFields.pages = update.pages;
    }

    const updateDoc: Record<string, unknown> = { $set: setFields };
    if (Object.keys(unsetFields).length > 0) {
      updateDoc.$unset = unsetFields;
    }

    await documents.updateOne({ _id: documentId, userId }, updateDoc, { session });
  }

  async getPageText(
    userId: string,
    documentId: string,
    pageNumber: number,
  ): Promise<string | null> {
    const documents = this.scoped.forUser(userId).collection('documents');
    const doc = await documents.findOne({ _id: documentId, userId }, { projection: { pages: 1 } });
    if (!doc || !doc.pages) {
      return null;
    }
    const found = doc.pages.find((p) => p.page === pageNumber);
    return found ? found.text : null;
  }

  async deleteById(userId: string, documentId: string, session?: ClientSession): Promise<boolean> {
    const documents = this.scoped.forUser(userId).collection('documents');
    const res = await documents.deleteOne({ _id: documentId, userId }, { session });
    return res.deletedCount > 0;
  }
}
