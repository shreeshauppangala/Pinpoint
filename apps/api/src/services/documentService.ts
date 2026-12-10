import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { MongoClient } from 'mongodb';
import type { DocumentPageResponse, DocumentPublic } from '@askmydocs/shared';
import type { AppConfig } from '../config.js';
import type { DocumentDoc } from '../db/collections.js';
import { AppError, ConflictError, NotFoundError, ValidationError } from '../errors.js';
import type { StorageAdapter } from '../providers/storage.js';
import { ChunkRepository } from '../repositories/chunkRepository.js';
import { ConversationRepository } from '../repositories/conversationRepository.js';
import { DocumentRepository } from '../repositories/documentRepository.js';
import { JobRepository } from '../repositories/jobRepository.js';
import { MessageRepository } from '../repositories/messageRepository.js';

const ALLOWED_EXTENSIONS = new Map<string, string>([
  ['.pdf', 'application/pdf'],
  ['.txt', 'text/plain'],
  ['.md', 'text/markdown'],
]);

const PDF_MAGIC = Buffer.from('%PDF-', 'ascii');

export function sanitizeFilename(rawName: string): string {
  const base = path.basename(rawName);
  let cleaned = '';
  for (let i = 0; i < base.length; i += 1) {
    const code = base.charCodeAt(i);
    const ch = base[i] ?? '';
    if (code < 32 || code === 127 || ch === '"' || ch === '\\') {
      cleaned += '_';
    } else {
      cleaned += ch;
    }
  }
  const truncated = cleaned.trim().slice(0, 255);
  return truncated || 'document';
}

export function toDocumentPublic(doc: DocumentDoc): DocumentPublic {
  return {
    id: doc._id,
    filename: doc.filename,
    mime: doc.mime,
    sizeBytes: doc.sizeBytes,
    status: doc.status,
    statusDetail: doc.statusDetail ?? undefined,
    warnings: doc.warnings ?? [],
    pageCount: doc.pageCount ?? undefined,
    replacesId: doc.replacesId ?? undefined,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function validateFileMagicBytes(filePath: string, ext: string): Promise<void> {
  const buf = await readFile(filePath);
  if (buf.length === 0) {
    throw new ValidationError('Uploaded file is empty');
  }

  if (ext === '.pdf') {
    if (buf.length < PDF_MAGIC.length || !buf.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) {
      throw new ValidationError('File content does not match PDF signature (%PDF-)');
    }
    return;
  }

  // For .txt / .md, reject binary files containing NUL bytes
  const probe = buf.subarray(0, Math.min(buf.length, 8192));
  if (probe.includes(0)) {
    throw new ValidationError('Text or Markdown file contains binary data');
  }
}

export class DocumentUploadConflictError extends ConflictError {
  readonly candidate: DocumentPublic;

  constructor(candidate: DocumentPublic) {
    super(`A document named "${candidate.filename}" already exists`);
    this.candidate = candidate;
  }
}

export interface UploadDocumentResult {
  document: DocumentPublic;
  deduplicated: boolean;
}

export class DocumentService {
  private readonly documents: DocumentRepository;
  private readonly chunks: ChunkRepository;
  private readonly jobs: JobRepository;
  private readonly messages: MessageRepository;
  private readonly conversations: ConversationRepository;
  private readonly storage: StorageAdapter;
  private readonly client: MongoClient;
  private readonly config: Pick<AppConfig, 'MAX_FILE_MB' | 'MAX_DOCS_PER_USER'>;

  constructor(deps: {
    documents: DocumentRepository;
    chunks: ChunkRepository;
    jobs: JobRepository;
    messages: MessageRepository;
    conversations: ConversationRepository;
    storage: StorageAdapter;
    client: MongoClient;
    config: Pick<AppConfig, 'MAX_FILE_MB' | 'MAX_DOCS_PER_USER'>;
  }) {
    this.documents = deps.documents;
    this.chunks = deps.chunks;
    this.jobs = deps.jobs;
    this.messages = deps.messages;
    this.conversations = deps.conversations;
    this.storage = deps.storage;
    this.client = deps.client;
    this.config = deps.config;
  }

  async uploadDocument(
    userId: string,
    input: {
      tempFilePath: string;
      originalFilename: string;
      sizeBytes: number;
      replacesDocumentId?: string;
    },
  ): Promise<UploadDocumentResult> {
    let tempMoved = false;

    try {
      const safeName = sanitizeFilename(input.originalFilename);
      const ext = path.extname(safeName).toLowerCase();
      const canonicalMime = ALLOWED_EXTENSIONS.get(ext);
      if (!canonicalMime) {
        throw new ValidationError('Only PDF, TXT, and MD files are allowed');
      }

      const maxBytes = this.config.MAX_FILE_MB * 1024 * 1024;
      if (input.sizeBytes <= 0 || input.sizeBytes > maxBytes) {
        throw new AppError(
          input.sizeBytes > maxBytes ? 413 : 400,
          `File size must be between 1 byte and ${this.config.MAX_FILE_MB} MB`,
        );
      }

      await validateFileMagicBytes(input.tempFilePath, ext);
      const contentHash = await computeFileSha256(input.tempFilePath);

      // VER-4: identical content hash for the same user returns existing document
      const existingByHash = await this.documents.findByContentHash(userId, contentHash);
      if (existingByHash) {
        return { document: toDocumentPublic(existingByHash), deduplicated: true };
      }

      if (input.replacesDocumentId) {
        const target = await this.documents.findById(userId, input.replacesDocumentId);
        if (!target) {
          throw new NotFoundError('Document to replace was not found');
        }
      } else {
        const existingCount = await this.documents.countByUser(userId);
        if (existingCount >= this.config.MAX_DOCS_PER_USER) {
          throw new AppError(
            429,
            `Document limit of ${this.config.MAX_DOCS_PER_USER} documents per user reached`,
          );
        }

        const existingByName = await this.documents.findByFilename(userId, safeName);
        if (existingByName) {
          throw new DocumentUploadConflictError(toDocumentPublic(existingByName));
        }
      }

      const documentId = randomUUID();
      const storageKey = `${randomUUID()}${ext}`;
      await this.storage.putFromFile(storageKey, input.tempFilePath);
      tempMoved = true;

      const now = new Date();
      const doc = await this.documents.create(userId, {
        _id: documentId,
        filename: safeName,
        mime: canonicalMime,
        sizeBytes: input.sizeBytes,
        contentHash,
        storageKey,
        status: 'queued',
        warnings: [],
        replacesId: input.replacesDocumentId,
        createdAt: now,
        updatedAt: now,
      });

      await this.jobs.enqueue(userId, {
        _id: randomUUID(),
        type: 'ingest_document',
        documentId,
        state: 'queued',
        attempts: 0,
        createdAt: now,
      });

      return { document: toDocumentPublic(doc), deduplicated: false };
    } finally {
      if (!tempMoved) {
        await unlink(input.tempFilePath).catch(() => undefined);
      }
    }
  }

  async listDocuments(userId: string): Promise<DocumentPublic[]> {
    const docs = await this.documents.listByUser(userId);
    return docs.map(toDocumentPublic);
  }

  async getDocument(userId: string, documentId: string): Promise<DocumentPublic> {
    const doc = await this.documents.findById(userId, documentId);
    if (!doc) {
      throw new NotFoundError('Document not found');
    }
    return toDocumentPublic(doc);
  }

  async getDocumentFile(
    userId: string,
    documentId: string,
  ): Promise<{ filename: string; mime: string; stream: NodeJS.ReadableStream }> {
    const doc = await this.documents.findById(userId, documentId);
    if (!doc) {
      throw new NotFoundError('Document not found');
    }
    return {
      filename: doc.filename,
      mime: doc.mime,
      stream: this.storage.getReadStream(doc.storageKey),
    };
  }

  async getDocumentPage(
    userId: string,
    documentId: string,
    pageNumber: number,
  ): Promise<DocumentPageResponse> {
    const doc = await this.documents.findById(userId, documentId);
    if (!doc) {
      throw new NotFoundError('Document not found');
    }
    const text = await this.documents.getPageText(userId, documentId, pageNumber);
    if (text === null) {
      throw new NotFoundError('Document page not found');
    }
    return {
      documentId,
      page: pageNumber,
      text,
    };
  }

  async deleteDocument(userId: string, documentId: string): Promise<void> {
    const existing = await this.documents.findById(userId, documentId);
    if (!existing) {
      throw new NotFoundError('Document not found');
    }

    const session = this.client.startSession();
    try {
      await session.withTransaction(async () => {
        await this.chunks.deleteByDocument(userId, documentId, session);
        await this.jobs.deleteByDocument(userId, documentId, session);
        await this.messages.deleteCitingDocument(userId, documentId, session);
        await this.conversations.removeDocFromScope(userId, documentId, session);
        await this.documents.deleteById(userId, documentId, session);
      });
    } finally {
      await session.endSession();
    }

    await this.storage.delete(existing.storageKey);
  }
}
