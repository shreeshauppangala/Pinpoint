import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Db } from 'mongodb';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';

describe('GET /api/health', () => {
  const config = loadConfig({ NODE_ENV: 'test' });
  const logger = createLogger(config);

  it('returns 200 ok when MongoDB ping succeeds', async () => {
    const db = {
      command: vi.fn().mockResolvedValue({ ok: 1 }),
    } as unknown as Db;

    const app = createApp({ db, logger, config });
    const res = await request(app).get('/api/health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.db).toBe('connected');
    expect(typeof res.body.timestamp).toBe('string');
  });

  it('returns 503 degraded when MongoDB ping fails', async () => {
    const db = {
      command: vi.fn().mockRejectedValue(new Error('connection failed')),
    } as unknown as Db;

    const app = createApp({ db, logger, config });
    const res = await request(app).get('/api/health');

    expect(res.status).toBe(503);
    expect(res.body.status).toBe('degraded');
    expect(res.body.db).toBe('disconnected');
  });

  it('returns 404 JSON for unknown routes', async () => {
    const db = {
      command: vi.fn().mockResolvedValue({ ok: 1 }),
    } as unknown as Db;

    const app = createApp({ db, logger, config });
    const res = await request(app).get('/api/nonexistent');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Not found' });
  });
});
