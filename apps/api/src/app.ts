import cookieParser from 'cookie-parser';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import type { Db, MongoClient } from 'mongodb';
import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import type { AppConfig } from './config.js';
import { ScopedDbContext } from './db/scopedDb.js';
import { SystemQueries } from './db/systemQueries.js';
import { AppError } from './errors.js';
import { createOriginCheck } from './middleware/originCheck.js';
import {
  createAuthRateLimiters,
  createUserRateLimiter,
  type AuthRateLimitOptions,
  type UserRateLimitOptions,
} from './middleware/rateLimit.js';
import { createRequireUser } from './middleware/requireUser.js';
import { OpenAIEmbeddingProvider, type EmbeddingProvider } from './providers/embeddings.js';
import { AnthropicLlmProvider, type ChatLlmProvider } from './providers/llm.js';
import { LocalStorageAdapter, type StorageAdapter } from './providers/storage.js';
import { ChunkRepository } from './repositories/chunkRepository.js';
import { ConversationRepository } from './repositories/conversationRepository.js';
import { DocumentRepository } from './repositories/documentRepository.js';
import { JobRepository } from './repositories/jobRepository.js';
import { MessageRepository } from './repositories/messageRepository.js';
import { SessionRepository } from './repositories/sessionRepository.js';
import { UserRepository } from './repositories/userRepository.js';
import { createAuthRouter } from './routes/auth.js';
import { createConversationsRouter } from './routes/conversations.js';
import { createDocumentsRouter } from './routes/documents.js';
import { createHealthRouter } from './routes/health.js';
import { AuthService } from './services/authService.js';
import { ChatService } from './services/chatService.js';
import { DocumentService } from './services/documentService.js';
import { RetrievalService } from './services/retrievalService.js';

export interface AppDependencies {
  db: Db;
  client?: MongoClient;
  logger: Logger;
  config: AppConfig;
  storage?: StorageAdapter;
  embeddings?: EmbeddingProvider;
  llm?: ChatLlmProvider;
  authRateLimit?: AuthRateLimitOptions;
  uploadRateLimit?: UserRateLimitOptions;
  chatRateLimit?: UserRateLimitOptions;
}

export function createApp({
  db,
  client,
  logger,
  config,
  storage,
  embeddings,
  llm,
  authRateLimit,
  uploadRateLimit,
  chatRateLimit,
}: AppDependencies): Express {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      referrerPolicy: { policy: 'no-referrer' },
    }),
  );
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

  const scoped = new ScopedDbContext(db);
  const systemQueries = new SystemQueries(db);
  const userRepo = new UserRepository(scoped);
  const sessionRepo = new SessionRepository(scoped);
  const documentRepo = new DocumentRepository(scoped);
  const chunkRepo = new ChunkRepository(scoped);
  const jobRepo = new JobRepository(scoped);
  const conversationRepo = new ConversationRepository(scoped);
  const messageRepo = new MessageRepository(scoped);

  const storageAdapter = storage ?? new LocalStorageAdapter(config.STORAGE_DIR);
  const embeddingProvider =
    embeddings ??
    new OpenAIEmbeddingProvider({
      apiKey: config.OPENAI_API_KEY,
      model: config.EMBEDDING_MODEL,
      dimensions: config.EMBEDDING_DIMS,
    });
  const llmProvider =
    llm ??
    new AnthropicLlmProvider({
      apiKey: config.ANTHROPIC_API_KEY,
      visionModel: config.VISION_MODEL,
      answerModel: config.ANSWER_MODEL,
      rewriteModel: config.REWRITE_MODEL,
    });

  const documentService = new DocumentService({
    documents: documentRepo,
    chunks: chunkRepo,
    jobs: jobRepo,
    messages: messageRepo,
    conversations: conversationRepo,
    storage: storageAdapter,
    client: client as MongoClient,
    config,
  });
  const authService = new AuthService(userRepo, sessionRepo, systemQueries, {
    documents: documentRepo,
    chunks: chunkRepo,
    jobs: jobRepo,
    conversations: conversationRepo,
    messages: messageRepo,
    documentService,
    client: client as MongoClient,
  });
  const retrievalService = new RetrievalService({
    chunks: chunkRepo,
    documents: documentRepo,
    embeddings: embeddingProvider,
    llm: llmProvider,
    logger,
    config,
  });
  const chatService = new ChatService({
    conversations: conversationRepo,
    messages: messageRepo,
    documents: documentRepo,
    retrieval: retrievalService,
    llm: llmProvider,
    client: client as MongoClient,
  });

  const requireUser = createRequireUser(authService);
  const authRateLimiters = createAuthRateLimiters(authRateLimit);
  const uploadRateLimiter = createUserRateLimiter({
    windowMs: 60_000,
    maxRequests: 20,
    message: 'Too many document uploads. Please wait a minute and try again.',
    ...uploadRateLimit,
  });
  const chatRateLimiter = createUserRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    message: 'Too many chat requests. Please wait a minute and try again.',
    ...chatRateLimit,
  });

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
  app.use(
    '/api/documents',
    createDocumentsRouter({
      documentService,
      requireUser,
      uploadRateLimiter,
      config,
    }),
  );
  app.use(
    '/api/conversations',
    createConversationsRouter({
      chatService,
      requireUser,
      chatRateLimiter,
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
