import type { RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';

export interface AuthRateLimitOptions {
  windowMs?: number;
  maxAttempts?: number;
}

export function createAuthRateLimiters(options: AuthRateLimitOptions = {}): RequestHandler[] {
  const windowMs = options.windowMs ?? 60_000;
  const maxAttempts = options.maxAttempts ?? 5;

  const byIp = rateLimit({
    windowMs,
    limit: maxAttempts,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many authentication attempts. Please try again later.' },
  });

  const byEmail = rateLimit({
    windowMs,
    limit: maxAttempts,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: (req) => {
      if (typeof req.body !== 'object' || req.body === null) {
        return true;
      }
      const email: unknown = (req.body as Record<string, unknown>).email;
      return typeof email !== 'string' || email.trim().length === 0;
    },
    keyGenerator: (req) => {
      const email = (req.body as Record<string, unknown>).email as string;
      return email.trim().toLowerCase();
    },
    message: { error: 'Too many authentication attempts. Please try again later.' },
  });

  return [byIp, byEmail];
}
