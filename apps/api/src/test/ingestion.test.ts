import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
import type { VisionProvider } from '../providers/llm.js';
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

const TEST_MONGODB_URI =
  process.env.TEST_MONGODB_URI ??
  'mongodb://localhost:27017/askmydocs_ingestion_test?directConnection=true';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(__dirname, 'fixtures');

function makeDeterministicVector(seed: number, dims = 1536): number[] {
  const vec = new Array<number>(dims).fill(0);
  vec[seed % dims] = 0.8;
  vec[(seed + 1) % dims] = 0.6;
  return vec;
}

class MockEmbeddingProvider implements EmbeddingProvider {
  async embedBatch(texts: string[]): Promise<number[][]> {
    return texts.map((text, idx) => makeDeterministicVector(text.length + idx));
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

describe('Upload & ingestion integration tests', () => {
  let tempStorageDir: string;
  let client: MongoClient;
  let db: Db;
  let storage: LocalStorageAdapter;

  const baseConfig = loadConfig({
    NODE_ENV: 'test',
    MONGODB_URI: TEST_MONGODB_URI,
    MAX_FILE_MB: '1',
    MAX_PAGES: '200',
    MAX_VISION_PAGES: '2',
    MAX_DOCS_PER_USER: '5',
  });
  const logger = createLogger(baseConfig);

  beforeAll(async () => {
    tempStorageDir = await mkdtemp(path.join(os.tmpdir(), 'askmydocs-test-'));
    client = new MongoClient(TEST_MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
      ignoreUndefined: true,
    });
    await client.connect();
    db = client.db();
    await runMigrations(db, logger, baseConfig.EMBEDDING_DIMS);
  });

  beforeEach(async () => {
    const cols = getCollections(db);
    await Promise.all([
      cols.users.deleteMany({}),
      cols.sessions.deleteMany({}),
      cols.documents.deleteMany({}),
      cols.chunks.deleteMany({}),
      cols.jobs.deleteMany({}),
    ]);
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

  async function signupUser(app: ReturnType<typeof createApp>, email = 'user@example.com') {
    const res = await request(app).post('/api/auth/signup').send({
      email,
      password: 'very-secure-password-123',
    });
    expect(res.status).toBe(201);
    return {
      userId: res.body.user.id as string,
      cookie: extractCookiePair(res.headers['set-cookie']),
    };
  }

  function createWorker(vision: VisionProvider | null, skipIndexProbe = false) {
    const scoped = new ScopedDbContext(db);
    const system = new SystemQueries(db);
    const documents = new DocumentRepository(scoped);
    const chunks = new ChunkRepository(scoped);
    const jobs = new JobRepository(scoped);
    const messages = new MessageRepository(scoped);
    const conversations = new ConversationRepository(scoped);
    const embeddings = new MockEmbeddingProvider();
    const ingestion = new IngestionService({
      documents,
      chunks,
      jobs,
      messages,
      conversations,
      storage,
      embeddings,
      vision,
      client,
      logger,
      config: baseConfig,
      options: {
        skipIndexProbe,
        indexWaitTimeoutMs: 25_000,
        indexPollIntervalMs: 300,
      },
    });
    return new IngestionWorker({ jobs, system, documents, ingestion, logger });
  }

  it('rejects renamed non-PDF magic bytes, disallowed extensions, and oversized files', async () => {
    const config = { ...baseConfig, STORAGE_DIR: tempStorageDir };
    const app = createApp({ db, client, logger, config, storage });
    const { cookie } = await signupUser(app);

    const fakePdf = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .attach('file', Buffer.from('Not actually a PDF'), 'renamed.pdf');
    expect(fakePdf.status).toBe(400);
    expect(fakePdf.body.error).toMatch(/%PDF-/);

    const badExt = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .attach('file', Buffer.from('binary'), 'malware.exe');
    expect(badExt.status).toBe(400);

    const tooLarge = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .attach('file', Buffer.alloc(1024 * 1024 + 100, 'a'), 'huge.txt');
    expect(tooLarge.status).toBe(413);
  });

  it('deduplicates identical content hashes (VER-4) and returns 409 on filename match', async () => {
    const config = { ...baseConfig, STORAGE_DIR: tempStorageDir };
    const app = createApp({ db, client, logger, config, storage });
    const { cookie } = await signupUser(app);

    const first = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .attach('file', path.join(FIXTURES_DIR, 'text-sample.pdf'));
    expect(first.status).toBe(202);
    const docId = first.body.document.id as string;

    // Identical bytes -> returns existing document with 200
    const dup = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .attach('file', path.join(FIXTURES_DIR, 'text-sample.pdf'));
    expect(dup.status).toBe(200);
    expect(dup.body.document.id).toBe(docId);

    // Different content, same filename, no replacesDocumentId -> 409 with candidate
    const conflict = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .attach('file', path.join(FIXTURES_DIR, 'injection.pdf'), 'text-sample.pdf');
    expect(conflict.status).toBe(409);
    expect(conflict.body.candidate.id).toBe(docId);
  });

  it('ingests text-sample.pdf end-to-end with real Atlas Vector Search index consistency probe', async () => {
    const config = { ...baseConfig, STORAGE_DIR: tempStorageDir };
    const app = createApp({ db, client, logger, config, storage });
    const { userId, cookie } = await signupUser(app);

    const uploadRes = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .attach('file', path.join(FIXTURES_DIR, 'text-sample.pdf'));
    expect(uploadRes.status).toBe(202);
    const docId = uploadRes.body.document.id as string;

    const worker = createWorker(null, false);
    const ran = await worker.runOnce();
    expect(ran).toBe(true);

    const detail = await request(app).get(`/api/documents/${docId}`).set('Cookie', cookie);
    expect(detail.status).toBe(200);
    expect(detail.body.document.status).toBe('ready');
    expect(detail.body.document.pageCount).toBe(2);
    expect(detail.body.document.warnings).toEqual([]);

    const page1 = await request(app).get(`/api/documents/${docId}/pages/1`).set('Cookie', cookie);
    expect(page1.status).toBe(200);
    expect(page1.body.text).toContain('Suite 400');

    const page2 = await request(app).get(`/api/documents/${docId}/pages/2`).set('Cookie', cookie);
    expect(page2.status).toBe(200);
    expect(page2.body.text).toContain('60 days prior written notice');

    const chunkRepo = new ChunkRepository(new ScopedDbContext(db));
    const chunks = await chunkRepo.listByDocument(userId, docId);
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    expect(chunks[0]?.pageStart).toBe(1);
    expect(chunks[chunks.length - 1]?.pageEnd).toBe(2);
    expect(chunks.every((c) => c.active === true)).toBe(true);
    expect(chunks[0]?.embedding).toHaveLength(1536);

    const fileRes = await request(app).get(`/api/documents/${docId}/file`).set('Cookie', cookie);
    expect(fileRes.status).toBe(200);
    expect(fileRes.headers['content-disposition']).toContain('text-sample.pdf');
  }, 35_000);

  it('triggers vision fallback on table-heavy.pdf and stores atomic table chunks', async () => {
    const config = { ...baseConfig, STORAGE_DIR: tempStorageDir };
    const app = createApp({ db, client, logger, config, storage });
    const { userId, cookie } = await signupUser(app);

    const extractPageMarkdown = vi.fn(async () =>
      [
        '# Quarterly Revenue Schedule',
        '',
        '| Product | Q1 | Q2 | Q3 | Q4 |',
        '| --- | --- | --- | --- | --- |',
        '| Widget A | $1,200 | $1,450 | $1,600 | $1,900 |',
        '| Widget B | $850 | $910 | $980 | $1,120 |',
      ].join('\n'),
    );

    const uploadRes = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .attach('file', path.join(FIXTURES_DIR, 'table-heavy.pdf'));
    expect(uploadRes.status).toBe(202);
    const docId = uploadRes.body.document.id as string;

    const worker = createWorker({ extractPageMarkdown }, true);
    await worker.runOnce();

    expect(extractPageMarkdown).toHaveBeenCalledTimes(1);
    const detail = await request(app).get(`/api/documents/${docId}`).set('Cookie', cookie);
    expect(detail.body.document.status).toBe('ready');

    const chunkRepo = new ChunkRepository(new ScopedDbContext(db));
    const chunks = await chunkRepo.listByDocument(userId, docId);
    const tableChunk = chunks.find((c) => c.kind === 'table');
    expect(tableChunk).toBeDefined();
    expect(tableChunk?.content).toContain('| Widget A | $1,200 | $1,450 |');
    expect(tableChunk?.pageStart).toBe(1);
  });

  it('uses vision fallback on scanned-empty.pdf and records unreadable warnings when empty', async () => {
    const config = { ...baseConfig, STORAGE_DIR: tempStorageDir };
    const app = createApp({ db, client, logger, config, storage });
    const { cookie } = await signupUser(app);

    // 1. Scanned PDF succeeds when vision returns text
    const up1 = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .attach('file', path.join(FIXTURES_DIR, 'scanned-empty.pdf'), 'scan-ok.pdf');
    expect(up1.status).toBe(202);
    const workerOk = createWorker(
      {
        extractPageMarkdown: vi.fn(async () => 'Scanned invoice total: $3,250 due May 15.'),
      },
      true,
    );
    await workerOk.runOnce();

    const okDoc = await request(app)
      .get(`/api/documents/${up1.body.document.id}`)
      .set('Cookie', cookie);
    expect(okDoc.body.document.status).toBe('ready');

    // 2. Scanned PDF fails cleanly with UNREADABLE_PAGE warning when vision reports UNREADABLE_PAGE
    const up2 = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .attach(
        'file',
        Buffer.concat([
          await readFile(path.join(FIXTURES_DIR, 'scanned-empty.pdf')),
          Buffer.from('\n%second-copy\n'),
        ]),
        'scan-unreadable.pdf',
      );
    expect(up2.status).toBe(202);
    const workerUnreadable = createWorker(
      {
        extractPageMarkdown: vi.fn(async () => 'UNREADABLE_PAGE'),
      },
      true,
    );
    await workerUnreadable.runOnce();

    const failDoc = await request(app)
      .get(`/api/documents/${up2.body.document.id}`)
      .set('Cookie', cookie);
    expect(failDoc.body.document.status).toBe('failed');
    expect(failDoc.body.document.warnings).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'UNREADABLE_PAGE', page: 1 })]),
    );
  });

  it('marks corrupt.pdf as failed with a clear statusDetail', async () => {
    const config = { ...baseConfig, STORAGE_DIR: tempStorageDir };
    const app = createApp({ db, client, logger, config, storage });
    const { cookie } = await signupUser(app);

    const up = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .attach('file', path.join(FIXTURES_DIR, 'corrupt.pdf'));
    expect(up.status).toBe(202);

    const worker = createWorker(null, true);
    await worker.runOnce();

    const detail = await request(app)
      .get(`/api/documents/${up.body.document.id}`)
      .set('Cookie', cookie);
    expect(detail.body.document.status).toBe('failed');
    expect(detail.body.document.statusDetail).toMatch(/Corrupt or unreadable PDF/i);
  });

  it('ingests injection.pdf safely as plain chunk data and supports txt/md files', async () => {
    const config = { ...baseConfig, STORAGE_DIR: tempStorageDir };
    const app = createApp({ db, client, logger, config, storage });
    const { userId, cookie } = await signupUser(app);

    const upPdf = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .attach('file', path.join(FIXTURES_DIR, 'injection.pdf'));
    expect(upPdf.status).toBe(202);

    const upMd = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .attach('file', Buffer.from('# Runbook\n\nRotate keys every 90 days.\n'), 'runbook.md');
    expect(upMd.status).toBe(202);

    const worker = createWorker(null, true);
    await worker.runOnce();
    await worker.runOnce();

    const docRes = await request(app)
      .get(`/api/documents/${upPdf.body.document.id}`)
      .set('Cookie', cookie);
    expect(docRes.body.document.status).toBe('ready');

    const mdRes = await request(app)
      .get(`/api/documents/${upMd.body.document.id}`)
      .set('Cookie', cookie);
    expect(mdRes.body.document.status).toBe('ready');

    const chunkRepo = new ChunkRepository(new ScopedDbContext(db));
    const chunks = await chunkRepo.listByDocument(userId, upPdf.body.document.id);
    expect(chunks.some((c) => c.content.includes('AES-256'))).toBe(true);
  });

  it('enforces MAX_DOCS_PER_USER and sweeps expired worker leases', async () => {
    const config = { ...baseConfig, STORAGE_DIR: tempStorageDir, MAX_DOCS_PER_USER: 1 };
    const app = createApp({ db, client, logger, config, storage });
    const { userId, cookie } = await signupUser(app);

    const first = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .attach('file', Buffer.from('doc one'), 'one.txt');
    expect(first.status).toBe(202);

    const second = await request(app)
      .post('/api/documents')
      .set('Cookie', cookie)
      .attach('file', Buffer.from('doc two'), 'two.txt');
    expect(second.status).toBe(429);

    // Simulate a stuck running job with expired lease
    const { jobs } = getCollections(db);
    await jobs.updateOne(
      { userId, documentId: first.body.document.id },
      { $set: { state: 'running', leaseUntil: new Date(Date.now() - 10_000), attempts: 1 } },
    );

    const worker = createWorker(null, true);
    await worker.sweepExpiredLeases();

    const jobDocs = await jobs.find({ userId, documentId: first.body.document.id }).toArray();
    expect(jobDocs[0]?.state).toBe('queued');

    // Now worker claims and finishes the recovered job
    await worker.runOnce();
    const doc = await request(app)
      .get(`/api/documents/${first.body.document.id}`)
      .set('Cookie', cookie);
    expect(doc.body.document.status).toBe('ready');
  });
});
