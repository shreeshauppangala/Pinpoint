import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { getCollections } from '../db/collections.js';
import { runMigrations } from '../db/migrate.js';
import { ScopedDbContext } from '../db/scopedDb.js';
import { SystemQueries } from '../db/systemQueries.js';
import { createLogger } from '../logger.js';
import type { EmbeddingProvider } from '../providers/embeddings.js';
import type { ChatLlmProvider, ChatTurn } from '../providers/llm.js';
import { LocalStorageAdapter } from '../providers/storage.js';
import {
  ChunkRepository,
  ConversationRepository,
  DocumentRepository,
  JobRepository,
  MessageRepository,
} from '../repositories/index.js';
import { SESSION_COOKIE_NAME } from '../services/authService.js';
import { IngestionService } from '../services/ingestionService.js';
import { IngestionWorker } from '../services/ingestionWorker.js';
import { RetrievalService } from '../services/retrievalService.js';

const TEST_MONGODB_URI =
  process.env.TEST_MONGODB_URI ??
  'mongodb://localhost:27017/askmydocs_phase4_test?directConnection=true';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(__dirname, 'fixtures');

function makePolicyVector(dims = 1536): number[] {
  const vec = new Array<number>(dims).fill(0);
  vec[20] = 0.8;
  vec[21] = 0.6;
  return vec;
}

class PolicyEmbeddingProvider implements EmbeddingProvider {
  async embedBatch(texts: string[]): Promise<number[][]> {
    return texts.map(() => makePolicyVector());
  }
}

function extractCookiePair(setCookieHeader: string | string[] | undefined): string {
  const cookies = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  const sessionCookie = cookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
  if (!sessionCookie) {
    throw new Error('Missing session cookie');
  }
  return sessionCookie.split(';')[0] ?? '';
}

describe('Versions and hard deletion integration tests', () => {
  let tempStorageDir: string;
  let client: MongoClient;
  let db: Db;
  let storage: LocalStorageAdapter;
  const embeddings = new PolicyEmbeddingProvider();

  const config = loadConfig({
    NODE_ENV: 'test',
    MONGODB_URI: TEST_MONGODB_URI,
    MIN_SIMILARITY: '0.62',
  });
  const logger = createLogger(config);

  beforeAll(async () => {
    tempStorageDir = await mkdtemp(path.join(os.tmpdir(), 'askmydocs-phase4-test-'));
    client = new MongoClient(TEST_MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
      ignoreUndefined: true,
    });
    await client.connect();
    db = client.db();
    await runMigrations(db, logger, config.EMBEDDING_DIMS);
  });

  beforeEach(async () => {
    const cols = getCollections(db);
    await Promise.all([
      cols.users.deleteMany({}),
      cols.sessions.deleteMany({}),
      cols.documents.deleteMany({}),
      cols.chunks.deleteMany({}),
      cols.jobs.deleteMany({}),
      cols.conversations.deleteMany({}),
      cols.messages.deleteMany({}),
    ]);
    await rm(tempStorageDir, { recursive: true, force: true });
    storage = new LocalStorageAdapter(tempStorageDir);
  });

  afterAll(async () => {
    if (db) {
      await db.dropDatabase();
    }
    if (client) {
      await client.close();
    }
    if (tempStorageDir) {
      await rm(tempStorageDir, { recursive: true, force: true });
    }
  });

  function createWorker() {
    const scoped = new ScopedDbContext(db);
    const system = new SystemQueries(db);
    const documents = new DocumentRepository(scoped);
    const chunks = new ChunkRepository(scoped);
    const jobs = new JobRepository(scoped);
    const messages = new MessageRepository(scoped);
    const conversations = new ConversationRepository(scoped);
    const ingestion = new IngestionService({
      documents,
      chunks,
      jobs,
      messages,
      conversations,
      storage,
      embeddings,
      vision: null,
      client,
      logger,
      config,
      options: {
        indexWaitTimeoutMs: 25_000,
        indexPollIntervalMs: 300,
      },
    });
    return new IngestionWorker({ jobs, system, documents, ingestion, logger });
  }

  async function waitUntilVectorSearchFindsDoc(userId: string, docId: string) {
    const chunkRepo = new ChunkRepository(new ScopedDbContext(db));
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const hits = await chunkRepo.vectorSearch(userId, {
        queryVector: makePolicyVector(),
        docScope: [docId],
        limit: 5,
        numCandidates: 20,
      });
      if (hits.length > 0) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`Timed out waiting for chunks of ${docId} to appear in vectorSearch`);
  }

  it('serves old version during processing, swaps atomically, and keeps old version on failed replacement', async () => {
    const mockLlm: ChatLlmProvider = {
      rewriteQuery: vi.fn(async (_h: ChatTurn[], q: string) => q),
      streamAnswer: vi.fn(async ({ sources, onToken }) => {
        const text = `Answer from ${sources[0]?.documentName}: ${sources[0]?.content} [S1].`;
        onToken(text);
        return text;
      }),
    };

    const app = createApp({
      db,
      client,
      logger,
      config: { ...config, STORAGE_DIR: tempStorageDir },
      storage,
      embeddings,
      llm: mockLlm,
    });

    const signupRes = await request(app).post('/api/auth/signup').send({
      email: 'versions@example.com',
      password: 'very-secure-password-123',
    });
    const userId = signupRes.body.user.id as string;
    const cookie = extractCookiePair(signupRes.headers['set-cookie']);

    // 1. Upload and ingest v1
    const upV1 = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .attach('file', Buffer.from('Vacation policy v1: 15 paid days off.'), 'policy.txt');
    expect(upV1.status).toBe(202);
    const v1Id = upV1.body.document.id as string;
    const v1Stored = await getCollections(db).documents.findOne({ _id: v1Id, userId });

    const worker = createWorker();
    await worker.runOnce();
    await waitUntilVectorSearchFindsDoc(userId, v1Id);

    // Ask a question citing v1 (in a scoped conversation!)
    const convRes = await request(app)
      .post('/api/conversations')
      .set('Cookie', cookie)
      .send({ docScope: [v1Id] });
    const convId = convRes.body.conversation.id as string;

    await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set('Cookie', cookie)
      .send({ question: 'How many paid days off?' });

    const scoped = new ScopedDbContext(db);
    const retrieval = new RetrievalService({
      chunks: new ChunkRepository(scoped),
      documents: new DocumentRepository(scoped),
      embeddings,
      llm: mockLlm,
      logger,
      config,
    });

    // 2. Upload v2 (queued, not processed yet) -> answers must still come from v1
    const upV2 = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .field('replacesDocumentId', v1Id)
      .attach('file', Buffer.from('Vacation policy v2: 25 paid days off.'), 'policy.txt');
    expect(upV2.status).toBe(202);
    const v2Id = upV2.body.document.id as string;

    const duringProcessing = await retrieval.retrieve(userId, 'paid days off', []);
    expect(duringProcessing.passedGate).toBe(true);
    expect(duringProcessing.chunks).toHaveLength(1);
    expect(duringProcessing.chunks[0]?.chunk.documentId).toBe(v1Id);
    expect(duringProcessing.chunks[0]?.chunk.content).toContain('15 paid days off');

    // 3. Process v2 -> atomic swap removes v1, its chunks, its citing messages, and updates docScope
    await worker.runOnce();

    // Immediately search right after swap (even before index catches up) -> old v1 must NEVER appear
    const immediateAfterSwap = await retrieval.retrieve(userId, '15 paid days off', []);
    expect(immediateAfterSwap.chunks.some((c) => c.chunk.documentId === v1Id)).toBe(false);

    await waitUntilVectorSearchFindsDoc(userId, v2Id);
    const afterSwap = await retrieval.retrieve(userId, 'paid days off', []);
    expect(afterSwap.passedGate).toBe(true);
    expect(afterSwap.chunks.every((c) => c.chunk.documentId === v2Id)).toBe(true);
    expect(afterSwap.chunks[0]?.chunk.content).toContain('25 paid days off');

    const cols = getCollections(db);
    expect(await cols.documents.findOne({ _id: v1Id })).toBeNull();
    expect(await cols.chunks.countDocuments({ documentId: v1Id })).toBe(0);
    expect(await cols.messages.countDocuments({ userId, 'sources.documentId': v1Id })).toBe(0);
    await expect(storage.getBuffer(v1Stored!.storageKey)).rejects.toThrow();

    const updatedConv = await cols.conversations.findOne({ _id: convId, userId });
    expect(updatedConv?.docScope).toEqual([v2Id]);

    // 4. Failed replacement leaves v2 live and untouched
    const upCorrupt = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .field('replacesDocumentId', v2Id)
      .attach('file', path.join(FIXTURES_DIR, 'corrupt.pdf'), 'policy.pdf');
    expect(upCorrupt.status).toBe(202);
    const v3Id = upCorrupt.body.document.id as string;

    await worker.runOnce();

    const v3Detail = await request(app).get(`/api/documents/${v3Id}`).set('Cookie', cookie);
    expect(v3Detail.body.document.status).toBe('failed');

    const v2Detail = await request(app).get(`/api/documents/${v2Id}`).set('Cookie', cookie);
    expect(v2Detail.body.document.status).toBe('ready');

    const stillLive = await retrieval.retrieve(userId, 'paid days off', []);
    expect(stillLive.passedGate).toBe(true);
    expect(stillLive.chunks[0]?.chunk.documentId).toBe(v2Id);
  }, 45_000);

  it('hard deletes document, chunks, files, citing messages, and scope refs immediately', async () => {
    const mockLlm: ChatLlmProvider = {
      rewriteQuery: vi.fn(async (_h: ChatTurn[], q: string) => q),
      streamAnswer: vi.fn(async ({ onToken }) => {
        const text = 'Retention period is 7 years [S1].';
        onToken(text);
        return text;
      }),
    };

    const app = createApp({
      db,
      client,
      logger,
      config: { ...config, STORAGE_DIR: tempStorageDir },
      storage,
      embeddings,
      llm: mockLlm,
    });

    const signupRes = await request(app).post('/api/auth/signup').send({
      email: 'delete@example.com',
      password: 'very-secure-password-123',
    });
    const userId = signupRes.body.user.id as string;
    const cookie = extractCookiePair(signupRes.headers['set-cookie']);

    const up = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .attach('file', Buffer.from('Retention period is 7 years.'), 'retention.txt');
    const docId = up.body.document.id as string;
    const storedDoc = await getCollections(db).documents.findOne({ _id: docId, userId });

    const worker = createWorker();
    await worker.runOnce();
    await waitUntilVectorSearchFindsDoc(userId, docId);

    const convRes = await request(app)
      .post('/api/conversations')
      .set('Cookie', cookie)
      .send({ docScope: [docId] });
    const convId = convRes.body.conversation.id as string;

    await request(app)
      .post(`/api/conversations/${convId}/messages`)
      .set('Cookie', cookie)
      .send({ question: 'What is the retention period?' });

    const delRes = await request(app).delete(`/api/documents/${docId}`).set('Cookie', cookie);
    expect(delRes.status).toBe(200);

    // Search issued immediately after delete must never surface the deleted chunks
    const scoped = new ScopedDbContext(db);
    const retrieval = new RetrievalService({
      chunks: new ChunkRepository(scoped),
      documents: new DocumentRepository(scoped),
      embeddings,
      llm: mockLlm,
      logger,
      config,
    });
    const immediate = await retrieval.retrieve(userId, 'Retention period 7 years', []);
    expect(immediate.passedGate).toBe(false);
    expect(immediate.chunks).toEqual([]);

    const cols = getCollections(db);
    expect(await cols.documents.findOne({ _id: docId })).toBeNull();
    expect(await cols.chunks.countDocuments({ documentId: docId })).toBe(0);
    expect(await cols.jobs.countDocuments({ documentId: docId })).toBe(0);
    expect(await cols.messages.countDocuments({ userId, 'sources.documentId': docId })).toBe(0);
    const conv = await cols.conversations.findOne({ _id: convId, userId });
    expect(conv?.docScope).toEqual([]);
    await expect(storage.getBuffer(storedDoc!.storageKey)).rejects.toThrow();
  }, 35_000);

  it('hard deletes the user account and leaves zero rows or files', async () => {
    const mockLlm: ChatLlmProvider = {
      rewriteQuery: vi.fn(async (_h: ChatTurn[], q: string) => q),
      streamAnswer: vi.fn(async ({ onToken }) => {
        const text = 'Confirmed [S1].';
        onToken(text);
        return text;
      }),
    };

    const app = createApp({
      db,
      client,
      logger,
      config: { ...config, STORAGE_DIR: tempStorageDir },
      storage,
      embeddings,
      llm: mockLlm,
    });

    const signupRes = await request(app).post('/api/auth/signup').send({
      email: 'wipe@example.com',
      password: 'very-secure-password-123',
    });
    const userId = signupRes.body.user.id as string;
    const cookie = extractCookiePair(signupRes.headers['set-cookie']);

    const up = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .attach('file', Buffer.from('Confidential contract terms.'), 'secret.txt');
    expect(up.status).toBe(202);

    const worker = createWorker();
    await worker.runOnce();
    await waitUntilVectorSearchFindsDoc(userId, up.body.document.id as string);

    const convRes = await request(app).post('/api/conversations').set('Cookie', cookie).send({});
    await request(app)
      .post(`/api/conversations/${convRes.body.conversation.id}/messages`)
      .set('Cookie', cookie)
      .send({ question: 'Confidential contract terms?' });

    // Wrong password rejected
    const badDelete = await request(app)
      .delete('/api/auth/account')
      .set('Cookie', cookie)
      .send({ password: 'wrong-password' });
    expect(badDelete.status).toBe(401);

    // Correct password deletes everything
    const delAccount = await request(app)
      .delete('/api/auth/account')
      .set('Cookie', cookie)
      .send({ password: 'very-secure-password-123' });
    expect(delAccount.status).toBe(200);

    const meAfter = await request(app).get('/api/auth/me').set('Cookie', cookie);
    expect(meAfter.status).toBe(401);

    const cols = getCollections(db);
    expect(await cols.users.countDocuments({ _id: userId })).toBe(0);
    expect(await cols.sessions.countDocuments({ userId })).toBe(0);
    expect(await cols.documents.countDocuments({ userId })).toBe(0);
    expect(await cols.chunks.countDocuments({ userId })).toBe(0);
    expect(await cols.conversations.countDocuments({ userId })).toBe(0);
    expect(await cols.messages.countDocuments({ userId })).toBe(0);
    expect(await cols.jobs.countDocuments({ userId })).toBe(0);

    const remainingFiles = (await readdir(tempStorageDir)).filter((f) => f !== '_tmp');
    expect(remainingFiles).toEqual([]);
  }, 35_000);
});
