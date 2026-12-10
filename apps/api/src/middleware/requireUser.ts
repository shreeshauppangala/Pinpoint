import type { NextFunction, Request, Response } from 'express';
import { AuthService, SESSION_COOKIE_NAME } from '../services/authService.js';

export function createRequireUser(authService: AuthService) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const rawCookies: unknown = req.cookies;
    if (typeof rawCookies !== 'object' || rawCookies === null) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    const token: unknown = (rawCookies as Record<string, unknown>)[SESSION_COOKIE_NAME];
    if (typeof token !== 'string' || token.length === 0) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    const auth = await authService.authenticateSession(token);
    if (!auth) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    req.userId = auth.user.id;
    req.user = auth.user;
    req.sessionTokenHash = auth.tokenHash;
    next();
  };
}
