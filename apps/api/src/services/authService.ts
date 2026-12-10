import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import { MongoServerError, type MongoClient } from 'mongodb';
import type { UserPublic } from '@askmydocs/shared';
import type { UserDoc } from '../db/collections.js';
import type { SystemQueries } from '../db/systemQueries.js';
import { ConflictError, UnauthorizedError } from '../errors.js';
import { ChunkRepository } from '../repositories/chunkRepository.js';
import { ConversationRepository } from '../repositories/conversationRepository.js';
import { DocumentRepository } from '../repositories/documentRepository.js';
import { JobRepository } from '../repositories/jobRepository.js';
import { MessageRepository } from '../repositories/messageRepository.js';
import { SessionRepository } from '../repositories/sessionRepository.js';
import { UserRepository } from '../repositories/userRepository.js';
import type { DocumentService } from './documentService.js';

const ARGON2ID_ALGORITHM = 2; // Algorithm.Argon2id in @node-rs/argon2
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const SESSION_COOKIE_NAME = 'askmydocs_session';

export interface AuthSessionResult {
  user: UserPublic;
  sessionToken: string;
  expiresAt: Date;
}

export interface AuthenticatedContext {
  user: UserPublic;
  tokenHash: string;
}

function toPublicUser(doc: UserDoc): UserPublic {
  return {
    id: doc._id,
    email: doc.email,
    createdAt: doc.createdAt.toISOString(),
  };
}

export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

export interface AccountCleanupDeps {
  documents: DocumentRepository;
  chunks: ChunkRepository;
  jobs: JobRepository;
  conversations: ConversationRepository;
  messages: MessageRepository;
  documentService: DocumentService;
  client: MongoClient;
}

export class AuthService {
  private readonly users: UserRepository;
  private readonly sessions: SessionRepository;
  private readonly system: SystemQueries;
  private readonly cleanup?: AccountCleanupDeps;
  private dummyHashPromise: Promise<string> | null = null;

  constructor(
    users: UserRepository,
    sessions: SessionRepository,
    system: SystemQueries,
    cleanup?: AccountCleanupDeps,
  ) {
    this.users = users;
    this.sessions = sessions;
    this.system = system;
    this.cleanup = cleanup;
  }

  private getDummyHash(): Promise<string> {
    if (!this.dummyHashPromise) {
      this.dummyHashPromise = argon2Hash('dummy-password-for-timing-equalization', {
        algorithm: ARGON2ID_ALGORITHM,
      });
    }
    return this.dummyHashPromise;
  }

  private async issueSession(user: UserDoc): Promise<AuthSessionResult> {
    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = hashSessionToken(rawToken);
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + SESSION_TTL_MS);

    await this.sessions.create(user._id, {
      tokenHash,
      expiresAt,
      createdAt,
    });

    return {
      user: toPublicUser(user),
      sessionToken: rawToken,
      expiresAt,
    };
  }

  async signup(email: string, password: string): Promise<AuthSessionResult> {
    const normalizedEmail = email.trim().toLowerCase();
    const existing = await this.system.findUserByEmailForAuth(normalizedEmail);
    if (existing) {
      throw new ConflictError('An account with this email already exists');
    }

    const passwordHash = await argon2Hash(password, {
      algorithm: ARGON2ID_ALGORITHM,
    });

    const userId = randomUUID();
    let user: UserDoc;
    try {
      user = await this.users.create(userId, {
        email: normalizedEmail,
        passwordHash,
        createdAt: new Date(),
      });
    } catch (err) {
      if (err instanceof MongoServerError && err.code === 11000) {
        throw new ConflictError('An account with this email already exists');
      }
      throw err;
    }

    return this.issueSession(user);
  }

  async login(email: string, password: string): Promise<AuthSessionResult> {
    const normalizedEmail = email.trim().toLowerCase();
    const user = await this.system.findUserByEmailForAuth(normalizedEmail);

    if (!user) {
      const dummyHash = await this.getDummyHash();
      await argon2Verify(dummyHash, password);
      throw new UnauthorizedError('Invalid email or password');
    }

    const valid = await argon2Verify(user.passwordHash, password);
    if (!valid) {
      throw new UnauthorizedError('Invalid email or password');
    }

    return this.issueSession(user);
  }

  async authenticateSession(rawToken: string): Promise<AuthenticatedContext | null> {
    if (!rawToken || rawToken.length < 16) {
      return null;
    }

    const tokenHash = hashSessionToken(rawToken);
    const session = await this.system.findActiveSessionByTokenHash(tokenHash, new Date());
    if (!session) {
      return null;
    }

    const user = await this.users.findById(session.userId);
    if (!user) {
      return null;
    }

    return {
      user: toPublicUser(user),
      tokenHash,
    };
  }

  async logout(userId: string, tokenHash: string): Promise<void> {
    await this.sessions.deleteByTokenHash(userId, tokenHash);
  }

  async deleteAccount(userId: string, password: string): Promise<void> {
    if (!this.cleanup) {
      throw new Error('Account deletion dependencies are not configured');
    }

    const user = await this.users.findById(userId);
    if (!user) {
      throw new UnauthorizedError('Authentication required');
    }

    const valid = await argon2Verify(user.passwordHash, password);
    if (!valid) {
      throw new UnauthorizedError('Invalid password');
    }

    const userDocs = await this.cleanup.documents.listByUser(userId);
    for (const doc of userDocs) {
      await this.cleanup.documentService.deleteDocument(userId, doc._id);
    }

    const session = this.cleanup.client.startSession();
    try {
      await session.withTransaction(async () => {
        await this.cleanup!.messages.deleteAllForUser(userId, session);
        await this.cleanup!.conversations.deleteAllForUser(userId, session);
        await this.cleanup!.jobs.deleteAllForUser(userId, session);
        await this.cleanup!.chunks.deleteAllForUser(userId, session);
        await this.sessions.deleteAllForUser(userId, session);
        await this.users.deleteById(userId, session);
      });
    } finally {
      await session.endSession();
    }
  }
}
