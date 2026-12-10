import type { RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';

export interface AuthRateLimitOptions {
  windowMs?: number;
  maxAttempts?: number;
}

export interface UserRateLimitOptions {
  windowMs?: number;
  maxRequests?: number;
  message?: string;
}

export function createUserRateLimiter(options: UserRateLimitOptions = {}): RequestHandler {
  const windowMs = options.windowMs ?? 60_000;
  const maxRequests = options.maxRequests ?? 20;
  const message = options.message ?? 'Rate limit exceeded. Please slow down and try again.';

  return rateLimit({
    windowMs,
    limit: maxRequests,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => {
      if (req.userId) {
        return `user:${req.userId}`;
      }
      return 'anonymous';
    },
    message: { error: message },
  });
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
