import { createHash } from 'node:crypto';
import { MongoClient, type Db } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { getCollections } from '../db/collections.js';
import { createLogger } from '../logger.js';
import { SESSION_COOKIE_NAME } from '../services/authService.js';

const TEST_MONGODB_URI =
  process.env.TEST_MONGODB_URI ??
  'mongodb://localhost:27017/askmydocs_auth_test?directConnection=true';

function extractCookiePair(setCookieHeader: string | string[] | undefined): string {
  const cookies = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  const sessionCookie = cookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
  if (!sessionCookie) {
    throw new Error('Missing session cookie in Set-Cookie header');
  }
  return sessionCookie.split(';')[0] ?? '';
}

describe('Auth integration tests', () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    MONGODB_URI: TEST_MONGODB_URI,
    WEB_ORIGIN: 'http://localhost:3000',
  });
  const logger = createLogger(config);

  let client: MongoClient;
  let db: Db;

  beforeAll(async () => {
    client = new MongoClient(TEST_MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
      ignoreUndefined: true,
    });
    await client.connect();
    db = client.db();
    const { users, sessions } = getCollections(db);
    await users.createIndex({ email: 1 }, { unique: true });
    await sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  });

  beforeEach(async () => {
    const { users, sessions } = getCollections(db);
    await Promise.all([users.deleteMany({}), sessions.deleteMany({})]);
  });

  afterAll(async () => {
    if (db) {
      await db.dropDatabase();
    }
    if (client) {
      await client.close();
    }
  });

  it('signs up a user with Argon2id hash, hashed session token, and httpOnly cookie', async () => {
    const app = createApp({ db, logger, config });

    const signupRes = await request(app).post('/api/auth/signup').send({
      email: 'Alice@Example.com',
      password: 'correct-horse-battery',
    });

    expect(signupRes.status).toBe(201);
    expect(signupRes.body.user.email).toBe('alice@example.com');
    expect(typeof signupRes.body.user.id).toBe('string');

    const rawSetCookie = signupRes.headers['set-cookie'];
    const cookieList = Array.isArray(rawSetCookie) ? rawSetCookie : [String(rawSetCookie)];
    const sessionHeader = cookieList.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
    expect(sessionHeader).toContain('HttpOnly');
    expect(sessionHeader).toContain('SameSite=Lax');

    const cookiePair = extractCookiePair(rawSetCookie);
    const rawToken = cookiePair.slice(`${SESSION_COOKIE_NAME}=`.length);
    const expectedHash = createHash('sha256').update(rawToken).digest('hex');

    const { users, sessions } = getCollections(db);
    const storedUser = await users.findOne({ _id: signupRes.body.user.id });
    expect(storedUser).not.toBeNull();
    expect(storedUser?.passwordHash.startsWith('$argon2id$')).toBe(true);

    const storedSession = await sessions.findOne({ _id: expectedHash });
    expect(storedSession).not.toBeNull();
    expect(storedSession?.userId).toBe(signupRes.body.user.id);

    const meRes = await request(app).get('/api/auth/me').set('Cookie', cookiePair);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.email).toBe('alice@example.com');
  });

  it('enforces password min length, duplicate email 409, and rejects NoSQL operators', async () => {
    const app = createApp({ db, logger, config });

    const shortRes = await request(app).post('/api/auth/signup').send({
      email: 'bob@example.com',
      password: 'short',
    });
    expect(shortRes.status).toBe(400);

    const nosqlRes = await request(app)
      .post('/api/auth/login')
      .send({
        email: { $ne: '' },
        password: 'some-password-123',
      });
    expect(nosqlRes.status).toBe(400);

    const first = await request(app).post('/api/auth/signup').send({
      email: 'bob@example.com',
      password: 'strong-password-123',
    });
    expect(first.status).toBe(201);

    const duplicate = await request(app).post('/api/auth/signup').send({
      email: 'BOB@example.com',
      password: 'another-strong-password',
    });
    expect(duplicate.status).toBe(409);
  });

  it('returns identical generic error messages on wrong password and unknown email', async () => {
    const app = createApp({ db, logger, config });

    await request(app).post('/api/auth/signup').send({
      email: 'carol@example.com',
      password: 'valid-password-123',
    });

    const wrongPass = await request(app).post('/api/auth/login').send({
      email: 'carol@example.com',
      password: 'wrong-password-123',
    });
    const unknownEmail = await request(app).post('/api/auth/login').send({
      email: 'nobody@example.com',
      password: 'wrong-password-123',
    });

    expect(wrongPass.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPass.body).toEqual({ error: 'Invalid email or password' });
    expect(unknownEmail.body).toEqual({ error: 'Invalid email or password' });
  });

  it('invalidates the session on logout and ignores query/body userId', async () => {
    const app = createApp({ db, logger, config });

    const signupRes = await request(app).post('/api/auth/signup').send({
      email: 'dave@example.com',
      password: 'valid-password-123',
    });
    const cookiePair = extractCookiePair(signupRes.headers['set-cookie']);

    // Supplying userId in query string does not grant access without a valid session
    const unauthWithUserId = await request(app).get(
      `/api/auth/me?userId=${signupRes.body.user.id}`,
    );
    expect(unauthWithUserId.status).toBe(401);

    const logoutRes = await request(app).post('/api/auth/logout').set('Cookie', cookiePair);
    expect(logoutRes.status).toBe(200);

    const afterLogout = await request(app).get('/api/auth/me').set('Cookie', cookiePair);
    expect(afterLogout.status).toBe(401);
  });

  it('enforces Origin check on non-GET requests', async () => {
    const app = createApp({ db, logger, config });

    const badOrigin = await request(app)
      .post('/api/auth/login')
      .set('Origin', 'https://evil.example')
      .send({ email: 'a@example.com', password: 'password-1234' });
    expect(badOrigin.status).toBe(403);

    const badReferer = await request(app)
      .post('/api/auth/login')
      .set('Referer', 'https://evil.example/form')
      .send({ email: 'a@example.com', password: 'password-1234' });
    expect(badReferer.status).toBe(403);

    const goodOrigin = await request(app)
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .send({ email: 'a@example.com', password: 'password-1234' });
    expect(goodOrigin.status).toBe(401);

    const prodApp = createApp({
      db,
      logger,
      config: { ...config, NODE_ENV: 'production' },
    });
    const missingOriginProd = await request(prodApp)
      .post('/api/auth/logout')
      .set('Cookie', `${SESSION_COOKIE_NAME}=some-token`);
    expect(missingOriginProd.status).toBe(403);
  });

  it('rate limits auth attempts per IP and per email (5 per minute)', async () => {
    const app = createApp({
      db,
      logger,
      config,
      authRateLimit: { windowMs: 60_000, maxAttempts: 5 },
    });

    // 5 failed attempts from same IP + email -> 401, 6th -> 429
    for (let i = 0; i < 5; i += 1) {
      const res = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.10')
        .send({ email: `user${i}@example.com`, password: 'wrong-password' });
      expect(res.status).toBe(401);
    }

    const ipBlocked = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '203.0.113.10')
      .send({ email: 'fresh@example.com', password: 'wrong-password' });
    expect(ipBlocked.status).toBe(429);

    // Per-email limit across rotating IPs
    for (let i = 0; i < 5; i += 1) {
      const res = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', `198.51.100.${i + 1}`)
        .send({ email: 'target@example.com', password: 'wrong-password' });
      expect(res.status).toBe(401);
    }

    const emailBlocked = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '198.51.100.99')
      .send({ email: 'TARGET@example.com', password: 'wrong-password' });
    expect(emailBlocked.status).toBe(429);
  });
});
