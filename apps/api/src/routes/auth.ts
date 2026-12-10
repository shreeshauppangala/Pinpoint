import { Router, type RequestHandler, type Response } from 'express';
import {
  AuthResponseSchema,
  DeleteAccountInputSchema,
  LoginInputSchema,
  SignupInputSchema,
} from '@askmydocs/shared';
import type { AppConfig } from '../config.js';
import { ValidationError } from '../errors.js';
import { AuthService, SESSION_COOKIE_NAME } from '../services/authService.js';

export interface AuthRouterDeps {
  authService: AuthService;
  config: Pick<AppConfig, 'NODE_ENV'>;
  requireUser: RequestHandler;
  authRateLimiters: RequestHandler[];
}

function setSessionCookie(res: Response, token: string, expiresAt: Date, isProd: boolean): void {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  });
}

function clearSessionCookie(res: Response, isProd: boolean): void {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/',
  });
}

export function createAuthRouter({
  authService,
  config,
  requireUser,
  authRateLimiters,
}: AuthRouterDeps): Router {
  const router = Router();
  const isProd = config.NODE_ENV === 'production';

  router.post('/signup', ...authRateLimiters, async (req, res) => {
    const parsed = SignupInputSchema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message ?? 'Invalid signup input';
      throw new ValidationError(firstIssue);
    }

    const { user, sessionToken, expiresAt } = await authService.signup(
      parsed.data.email,
      parsed.data.password,
    );
    setSessionCookie(res, sessionToken, expiresAt, isProd);
    res.status(201).json(AuthResponseSchema.parse({ user }));
  });

  router.post('/login', ...authRateLimiters, async (req, res) => {
    const parsed = LoginInputSchema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message ?? 'Invalid login input';
      throw new ValidationError(firstIssue);
    }

    const { user, sessionToken, expiresAt } = await authService.login(
      parsed.data.email,
      parsed.data.password,
    );
    setSessionCookie(res, sessionToken, expiresAt, isProd);
    res.status(200).json(AuthResponseSchema.parse({ user }));
  });

  router.post('/logout', requireUser, async (req, res) => {
    if (req.userId && req.sessionTokenHash) {
      await authService.logout(req.userId, req.sessionTokenHash);
    }
    clearSessionCookie(res, isProd);
    res.status(200).json({ ok: true });
  });

  router.get('/me', requireUser, (req, res) => {
    res.status(200).json(AuthResponseSchema.parse({ user: req.user }));
  });

  router.delete('/account', requireUser, async (req, res) => {
    const parsed = DeleteAccountInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message ?? 'Password is required';
      throw new ValidationError(firstIssue);
    }

    await authService.deleteAccount(req.userId!, parsed.data.password);
    clearSessionCookie(res, isProd);
    res.status(200).json({ ok: true });
  });

  return router;
}
