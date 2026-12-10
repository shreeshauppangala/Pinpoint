import cookieParser from 'cookie-parser';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import type { Db } from 'mongodb';
import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import type { AppConfig } from './config.js';
import { AppError } from './errors.js';
import { createOriginCheck } from './middleware/originCheck.js';
import { createAuthRateLimiters, type AuthRateLimitOptions } from './middleware/rateLimit.js';
import { createRequireUser } from './middleware/requireUser.js';
import { SessionRepository } from './repositories/sessionRepository.js';
import { UserRepository } from './repositories/userRepository.js';
import { createAuthRouter } from './routes/auth.js';
import { createHealthRouter } from './routes/health.js';
import { AuthService } from './services/authService.js';

export interface AppDependencies {
  db: Db;
  logger: Logger;
  config: AppConfig;
  authRateLimit?: AuthRateLimitOptions;
}

export function createApp({ db, logger, config, authRateLimit }: AppDependencies): Express {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use(
    pinoHttp({
      logger,
      autoLogging: {
        ignore: (req) => req.url === '/api/health',
      },
    }),
  );

  app.use('/api', createOriginCheck(config.WEB_ORIGIN, config.NODE_ENV));

  const userRepo = new UserRepository(db);
  const sessionRepo = new SessionRepository(db);
  const authService = new AuthService(userRepo, sessionRepo);
  const requireUser = createRequireUser(authService);
  const authRateLimiters = createAuthRateLimiters(authRateLimit);

  app.use('/api', createHealthRouter(db));
  app.use(
    '/api/auth',
    createAuthRouter({
      authService,
      config,
      requireUser,
      authRateLimiters,
    }),
  );

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }

    req.log?.error({ err }, 'Unhandled request error');
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
