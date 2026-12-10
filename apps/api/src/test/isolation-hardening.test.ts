import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient, type Db } from 'mongodb';
import { PDFDocument, StandardFonts } from 'pdf-lib';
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
  'mongodb://localhost:27017/askmydocs_isolation_test?directConnection=true';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPOS_DIR = path.resolve(__dirname, '../repositories');

function makeSharedVector(dims = 1536): number[] {
  const vec = new Array<number>(dims).fill(0);
  vec[30] = 0.8;
  vec[31] = 0.6;
  return vec;
}

class SharedVectorEmbeddingProvider implements EmbeddingProvider {
  async embedBatch(texts: string[]): Promise<number[][]> {
    return texts.map(() => makeSharedVector());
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

async function createMultiPagePdf(pageCount: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pageCount; i += 1) {
    const page = doc.addPage([600, 800]);
    page.drawText(`Page ${i} confidential project clause number ${i}.`, {
      x: 50,
      y: 720,
      size: 12,
      font,
    });
  }
  return Buffer.from(await doc.save());
}

describe('Isolation & hardening tests (Phase 5)', () => {
  let tempStorageDir: string;
  let client: MongoClient;
  let db: Db;
  let storage: LocalStorageAdapter;
  const embeddings = new SharedVectorEmbeddingProvider();

  const config = loadConfig({
    NODE_ENV: 'test',
    MONGODB_URI: TEST_MONGODB_URI,
    MIN_SIMILARITY: '0.62',
    MAX_PAGES: '2',
  });
  const logger = createLogger(config);

  beforeAll(async () => {
    tempStorageDir = await mkdtemp(path.join(os.tmpdir(), 'askmydocs-phase5-test-'));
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

  it('audits all user-owned repository files for userId scoping', async () => {
    const files = (await readdir(REPOS_DIR)).filter((f) => f.endsWith('.ts') && f !== 'index.ts');
    const userOwnedRepos = [
      'documentRepository.ts',
      'chunkRepository.ts',
      'conversationRepository.ts',
      'messageRepository.ts',
    ];

    for (const file of userOwnedRepos) {
      expect(files).toContain(file);
      const src = await readFile(path.join(REPOS_DIR, file), 'utf8');
      const asyncMethods = [...src.matchAll(/async\s+([a-zA-Z0-9_]+)\s*\(([^)]*)\)/gs)];
      expect(asyncMethods.length).toBeGreaterThan(0);

      for (const match of asyncMethods) {
        const methodName = match[1];
        const params = (match[2] ?? '').trim();
        expect(
          params.startsWith('userId: string'),
          `${file}:${methodName} must take userId: string as its first argument`,
        ).toBe(true);
      }
    }
  });

  it('enforces cross-tenant 404 isolation across every route and empty retrieval', async () => {
    const mockLlm: ChatLlmProvider = {
      rewriteQuery: vi.fn(async (_h: ChatTurn[], q: string) => q),
      streamAnswer: vi.fn(async ({ onToken }) => {
        const text = 'Secret merger code is APOLLO-99 [S1].';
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

    // Sign up User A and User B
    const signupA = await request(app).post('/api/auth/signup').send({
      email: 'alice-isolation@example.com',
      password: 'very-secure-password-123',
    });
    const userAId = signupA.body.user.id as string;
    const cookieA = extractCookiePair(signupA.headers['set-cookie']);

    const signupB = await request(app).post('/api/auth/signup').send({
      email: 'bob-isolation@example.com',
      password: 'very-secure-password-123',
    });
    const userBId = signupB.body.user.id as string;
    const cookieB = extractCookiePair(signupB.headers['set-cookie']);

    // User A uploads & ingests a document + creates a conversation with a cited answer
    const upA = await request(app)
      .post('/api/documents')
      .set('Cookie', cookieA)
      .attach('file', Buffer.from('Secret merger code is APOLLO-99.'), 'merger.txt');
    expect(upA.status).toBe(202);
    const docAId = upA.body.document.id as string;

    const scoped = new ScopedDbContext(db);
    const system = new SystemQueries(db);
    const worker = new IngestionWorker({
      jobs: new JobRepository(scoped),
      system,
      documents: new DocumentRepository(scoped),
      ingestion: new IngestionService({
        documents: new DocumentRepository(scoped),
        chunks: new ChunkRepository(scoped),
        jobs: new JobRepository(scoped),
        messages: new MessageRepository(scoped),
        conversations: new ConversationRepository(scoped),
        storage,
        embeddings,
        vision: null,
        client,
        logger,
        config,
        options: { indexWaitTimeoutMs: 25_000, indexPollIntervalMs: 300 },
      }),
      logger,
    });
    await worker.runOnce();

    const chunkRepo = new ChunkRepository(scoped);
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const hits = await chunkRepo.vectorSearch(userAId, {
        queryVector: makeSharedVector(),
        limit: 1,
        numCandidates: 10,
      });
      if (hits.length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    const convARes = await request(app).post('/api/conversations').set('Cookie', cookieA).send({});
    const convAId = convARes.body.conversation.id as string;
    await request(app)
      .post(`/api/conversations/${convAId}/messages`)
      .set('Cookie', cookieA)
      .send({ question: 'What is the merger code?' });

    // Probe every endpoint as User B
    const listDocsB = await request(app).get('/api/documents').set('Cookie', cookieB);
    expect(listDocsB.status).toBe(200);
    expect(listDocsB.body.documents).toEqual([]);

    expect((await request(app).get(`/api/documents/${docAId}`).set('Cookie', cookieB)).status).toBe(
      404,
    );
    expect(
      (await request(app).get(`/api/documents/${docAId}/file`).set('Cookie', cookieB)).status,
    ).toBe(404);
    expect(
      (await request(app).get(`/api/documents/${docAId}/pages/1`).set('Cookie', cookieB)).status,
    ).toBe(404);
    expect(
      (await request(app).delete(`/api/documents/${docAId}`).set('Cookie', cookieB)).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .post('/api/documents')
          .set('Cookie', cookieB)
          .field('replacesDocumentId', docAId)
          .attach('file', Buffer.from('hijack attempt'), 'hijack.txt')
      ).status,
    ).toBe(404);

    expect(
      (
        await request(app)
          .post('/api/conversations')
          .set('Cookie', cookieB)
          .send({ docScope: [docAId] })
      ).status,
    ).toBe(404);

    const listConvsB = await request(app).get('/api/conversations').set('Cookie', cookieB);
    expect(listConvsB.status).toBe(200);
    expect(listConvsB.body.conversations).toEqual([]);

    expect(
      (await request(app).get(`/api/conversations/${convAId}`).set('Cookie', cookieB)).status,
    ).toBe(404);
    expect(
      (await request(app).delete(`/api/conversations/${convAId}`).set('Cookie', cookieB)).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .post(`/api/conversations/${convAId}/messages`)
          .set('Cookie', cookieB)
          .send({ question: 'Tell me APOLLO-99' })
      ).status,
    ).toBe(404);

    // Probe RetrievalService directly as User B (unscoped and scoped to User A's docId)
    const retrieval = new RetrievalService({
      chunks: chunkRepo,
      documents: new DocumentRepository(scoped),
      embeddings,
      llm: mockLlm,
      logger,
      config,
    });
    const unscopedB = await retrieval.retrieve(userBId, 'APOLLO-99 merger code', []);
    expect(unscopedB.passedGate).toBe(false);
    expect(unscopedB.chunks).toEqual([]);

    const scopedB = await retrieval.retrieve(userBId, 'APOLLO-99 merger code', [], [docAId]);
    expect(scopedB.passedGate).toBe(false);
    expect(scopedB.chunks).toEqual([]);

    // Confirm User A's document and conversation were untouched
    expect((await request(app).get(`/api/documents/${docAId}`).set('Cookie', cookieA)).status).toBe(
      200,
    );
    expect(
      (await request(app).get(`/api/conversations/${convAId}`).set('Cookie', cookieA)).status,
    ).toBe(200);
  }, 40_000);

  it('enforces per-user upload and chat rate limits, Helmet CSP headers, and MAX_PAGES limit', async () => {
    const mockLlm: ChatLlmProvider = {
      rewriteQuery: vi.fn(async (_h: ChatTurn[], q: string) => q),
      streamAnswer: vi.fn(async () => 'NOT_FOUND'),
    };

    const app = createApp({
      db,
      client,
      logger,
      config: { ...config, STORAGE_DIR: tempStorageDir },
      storage,
      embeddings,
      llm: mockLlm,
      uploadRateLimit: { windowMs: 60_000, maxRequests: 2 },
      chatRateLimit: { windowMs: 60_000, maxRequests: 2 },
    });

    const signupA = await request(app).post('/api/auth/signup').send({
      email: 'ratelimit-a@example.com',
      password: 'very-secure-password-123',
    });
    const cookieA = extractCookiePair(signupA.headers['set-cookie']);

    const signupB = await request(app).post('/api/auth/signup').send({
      email: 'ratelimit-b@example.com',
      password: 'very-secure-password-123',
    });
    const cookieB = extractCookiePair(signupB.headers['set-cookie']);

    // Verify Helmet security headers
    const healthRes = await request(app).get('/api/health');
    expect(healthRes.headers['content-security-policy']).toContain("default-src 'none'");
    expect(healthRes.headers['x-content-type-options']).toBe('nosniff');
    expect(healthRes.headers['x-frame-options']).toBe('SAMEORIGIN');

    // Upload rate limit: 2 per user allowed, 3rd returns 429 for User A; User B unaffected
    const u1 = await request(app)
      .post('/api/documents')
      .set('Cookie', cookieA)
      .attach('file', Buffer.from('file 1'), 'f1.txt');
    const u2 = await request(app)
      .post('/api/documents')
      .set('Cookie', cookieA)
      .attach('file', Buffer.from('file 2'), 'f2.txt');
    const u3 = await request(app)
      .post('/api/documents')
      .set('Cookie', cookieA)
      .attach('file', Buffer.from('file 3'), 'f3.txt');
    expect(u1.status).toBe(202);
    expect(u2.status).toBe(202);
    expect(u3.status).toBe(429);

    // User B uploads a 3-page PDF exceeding MAX_PAGES=2 -> worker marks it failed
    const overPagePdf = await createMultiPagePdf(3);
    const uB = await request(app)
      .post('/api/documents')
      .set('Cookie', cookieB)
      .attach('file', overPagePdf, 'three-pages.pdf');
    expect(uB.status).toBe(202);

    const scoped = new ScopedDbContext(db);
    const system = new SystemQueries(db);
    const worker = new IngestionWorker({
      jobs: new JobRepository(scoped),
      system,
      documents: new DocumentRepository(scoped),
      ingestion: new IngestionService({
        documents: new DocumentRepository(scoped),
        chunks: new ChunkRepository(scoped),
        jobs: new JobRepository(scoped),
        messages: new MessageRepository(scoped),
        conversations: new ConversationRepository(scoped),
        storage,
        embeddings,
        vision: null,
        client,
        logger,
        config,
        options: { skipIndexProbe: true },
      }),
      logger,
    });
    // Process u1, u2, uB
    while (await worker.runOnce()) {
      // drain queue
    }

    const overPageDetail = await request(app)
      .get(`/api/documents/${uB.body.document.id}`)
      .set('Cookie', cookieB);
    expect(overPageDetail.body.document.status).toBe('failed');
    expect(overPageDetail.body.document.statusDetail).toMatch(/exceeding the limit of 2 pages/i);

    // Chat rate limit: 2 per user allowed, 3rd returns 429
    const convA = await request(app).post('/api/conversations').set('Cookie', cookieA).send({});
    const convAId = convA.body.conversation.id as string;

    const c1 = await request(app)
      .post(`/api/conversations/${convAId}/messages`)
      .set('Cookie', cookieA)
      .send({ question: 'q1' });
    const c2 = await request(app)
      .post(`/api/conversations/${convAId}/messages`)
      .set('Cookie', cookieA)
      .send({ question: 'q2' });
    const c3 = await request(app)
      .post(`/api/conversations/${convAId}/messages`)
      .set('Cookie', cookieA)
      .send({ question: 'q3' });
    expect(c1.status).toBe(200);
    expect(c2.status).toBe(200);
    expect(c3.status).toBe(429);

    const convB = await request(app).post('/api/conversations').set('Cookie', cookieB).send({});
    const cB = await request(app)
      .post(`/api/conversations/${convB.body.conversation.id}/messages`)
      .set('Cookie', cookieB)
      .send({ question: 'q1' });
    expect(cB.status).toBe(200);
  }, 35_000);
});
