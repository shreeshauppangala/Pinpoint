import type { NextFunction, Request, Response } from 'express';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function createOriginCheck(webOrigin: string, nodeEnv: string) {
  const allowedOrigin = new URL(webOrigin).origin;

  return (req: Request, res: Response, next: NextFunction): void => {
    if (SAFE_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }

    const originHeader = req.get('origin');
    if (originHeader !== undefined) {
      if (originHeader !== allowedOrigin) {
        res.status(403).json({ error: 'Invalid request origin' });
        return;
      }
      next();
      return;
    }

    const refererHeader = req.get('referer');
    if (refererHeader !== undefined) {
      try {
        const refererOrigin = new URL(refererHeader).origin;
        if (refererOrigin !== allowedOrigin) {
          res.status(403).json({ error: 'Invalid request origin' });
          return;
        }
        next();
        return;
      } catch {
        res.status(403).json({ error: 'Invalid request origin' });
        return;
      }
    }

    // Browsers always send Origin on state-changing requests. In production, reject cookie-bearing
    // mutations that omit both Origin and Referer.
    if (nodeEnv === 'production' && req.headers.cookie) {
      res.status(403).json({ error: 'Origin header required' });
      return;
    }

    next();
  };
}
