import { Router } from 'express';
import type { Db } from 'mongodb';
import { HealthResponseSchema } from '@askmydocs/shared';

export function createHealthRouter(db: Db): Router {
  const router = Router();

  router.get('/health', async (_req, res) => {
    let dbConnected = false;
    try {
      await db.command({ ping: 1 });
      dbConnected = true;
    } catch {
      dbConnected = false;
    }

    const payload = HealthResponseSchema.parse({
      status: dbConnected ? 'ok' : 'degraded',
      db: dbConnected ? 'connected' : 'disconnected',
      timestamp: new Date().toISOString(),
    });

    res.status(dbConnected ? 200 : 503).json(payload);
  });

  return router;
}
