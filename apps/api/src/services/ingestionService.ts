import type { MongoClient } from 'mongodb';
import type { Logger } from 'pino';
import type { DocumentWarning } from '@askmydocs/shared';
import type { AppConfig } from '../config.js';
import type { JobDoc } from '../db/collections.js';
import {
  chunkDocumentPages,
  DocumentParseError,
  embedChunks,
  enrichPagesWithVision,
  parsePdfBuffer,
  splitPlainTextIntoPages,
  type ParsedDocument,
} from '../ingestion/index.js';
import type { EmbeddingProvider } from '../providers/embeddings.js';
import type { VisionProvider } from '../providers/llm.js';
import type { StorageAdapter } from '../providers/storage.js';
import { ChunkRepository } from '../repositories/chunkRepository.js';
import { DocumentRepository } from '../repositories/documentRepository.js';

export class NonRetryableIngestionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NonRetryableIngestionError';
  }
}

export interface IngestionServiceOptions {
  indexWaitTimeoutMs?: number;
  indexPollIntervalMs?: number;
  skipIndexProbe?: boolean;
}

export class IngestionService {
  private readonly documents: DocumentRepository;
  private readonly chunks: ChunkRepository;
  private readonly storage: StorageAdapter;
  private readonly embeddings: EmbeddingProvider;
  private readonly vision: VisionProvider | null;
  private readonly client: MongoClient;
  private readonly logger: Logger;
  private readonly config: Pick<AppConfig, 'MAX_PAGES' | 'MAX_VISION_PAGES'>;
  private readonly indexWaitTimeoutMs: number;
  private readonly indexPollIntervalMs: number;
  private readonly skipIndexProbe: boolean;

  constructor(deps: {
    documents: DocumentRepository;
    chunks: ChunkRepository;
    storage: StorageAdapter;
    embeddings: EmbeddingProvider;
    vision: VisionProvider | null;
    client: MongoClient;
    logger: Logger;
    config: Pick<AppConfig, 'MAX_PAGES' | 'MAX_VISION_PAGES'>;
    options?: IngestionServiceOptions;
  }) {
    this.documents = deps.documents;
    this.chunks = deps.chunks;
    this.storage = deps.storage;
    this.embeddings = deps.embeddings;
    this.vision = deps.vision;
    this.client = deps.client;
    this.logger = deps.logger;
    this.config = deps.config;
    this.indexWaitTimeoutMs = deps.options?.indexWaitTimeoutMs ?? 30_000;
    this.indexPollIntervalMs = deps.options?.indexPollIntervalMs ?? 250;
    this.skipIndexProbe = deps.options?.skipIndexProbe ?? false;
  }

  private async waitForVectorIndexConsistency(
    userId: string,
    documentId: string,
    sampleVector: number[],
  ): Promise<void> {
    if (this.skipIndexProbe) {
      return;
    }

    const deadline = Date.now() + this.indexWaitTimeoutMs;
    while (Date.now() < deadline) {
      try {
        const indexed = await this.chunks.probeVectorIndex(userId, documentId, sampleVector);
        if (indexed) {
          return;
        }
      } catch (err) {
        this.logger.warn({ err, documentId }, 'Vector index probe attempt failed');
      }
      await new Promise((resolve) => setTimeout(resolve, this.indexPollIntervalMs));
    }

    throw new Error('Timed out waiting for Atlas Vector Search index to index document chunks');
  }

  async processJob(job: JobDoc): Promise<void> {
    const { userId, documentId } = job;
    const doc = await this.documents.findById(userId, documentId);
    if (!doc) {
      this.logger.info({ documentId }, 'Skipping ingestion job for deleted document');
      return;
    }

    await this.documents.updateStatus(userId, documentId, {
      status: 'processing',
    });

    // Clean up any leftover inactive chunks from a previously interrupted attempt
    await this.chunks.deleteByDocument(userId, documentId);

    const fileBytes = await this.storage.getBuffer(doc.storageKey);

    let parsed: ParsedDocument;
    let warnings: DocumentWarning[] = [];

    if (doc.mime === 'application/pdf') {
      try {
        parsed = await parsePdfBuffer(fileBytes, this.config.MAX_PAGES);
      } catch (err) {
        const reason = err instanceof DocumentParseError ? err.message : 'Unable to parse PDF';
        throw new NonRetryableIngestionError(reason);
      }

      const enriched = await enrichPagesWithVision({
        pdfBuffer: fileBytes,
        pages: parsed.pages,
        visionProvider: this.vision,
        maxVisionPages: this.config.MAX_VISION_PAGES,
      });
      parsed = { pageCount: parsed.pageCount, pages: enriched.pages };
      warnings = enriched.warnings;
    } else {
      parsed = splitPlainTextIntoPages(fileBytes.toString('utf8'));
    }

    const totalReadableChars = parsed.pages.reduce((sum, page) => sum + page.text.trim().length, 0);
    if (totalReadableChars === 0) {
      await this.documents.updateStatus(userId, documentId, {
        status: 'failed',
        statusDetail: 'No readable text could be extracted from this document',
        warnings,
        pageCount: parsed.pageCount,
      });
      throw new NonRetryableIngestionError(
        'No readable text could be extracted from this document',
      );
    }

    const rawChunks = chunkDocumentPages(documentId, parsed.pages);
    if (rawChunks.length === 0) {
      throw new NonRetryableIngestionError('Document produced no indexable text chunks');
    }

    const embeddedChunks = await embedChunks(doc.filename, rawChunks, this.embeddings);
    await this.chunks.insertMany(userId, embeddedChunks);

    const sampleVector = embeddedChunks[0]?.embedding;
    if (!sampleVector || sampleVector.length === 0) {
      throw new Error('Missing embedding vector for index consistency check');
    }

    await this.waitForVectorIndexConsistency(userId, documentId, sampleVector);

    const pagesToStore = parsed.pages.map((p) => ({ page: p.pageNumber, text: p.text }));

    const session = this.client.startSession();
    try {
      await session.withTransaction(async () => {
        await this.chunks.activateByDocument(userId, documentId, session);
        await this.documents.updateStatus(
          userId,
          documentId,
          {
            status: 'ready',
            warnings,
            pageCount: parsed.pageCount,
            pages: pagesToStore,
          },
          session,
        );
      });
    } finally {
      await session.endSession();
    }
  }
}
