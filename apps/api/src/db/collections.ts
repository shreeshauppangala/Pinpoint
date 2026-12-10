import type { Collection, Db } from 'mongodb';
import type { DocumentStatus, DocumentWarning, MessageSource } from '@askmydocs/shared';

export interface UserDoc {
  _id: string;
  email: string;
  passwordHash: string;
  createdAt: Date;
}

export interface SessionDoc {
  _id: string; // SHA-256 hash of opaque session token
  userId: string;
  expiresAt: Date;
  createdAt: Date;
}

export interface DocumentPageText {
  page: number;
  text: string;
}

export interface DocumentDoc {
  _id: string;
  userId: string;
  filename: string;
  mime: string;
  sizeBytes: number;
  contentHash: string;
  storageKey: string;
  status: DocumentStatus;
  statusDetail?: string;
  warnings: DocumentWarning[];
  pageCount?: number;
  pages?: DocumentPageText[];
  replacesId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ChunkDoc {
  _id: string;
  documentId: string;
  userId: string;
  active: boolean;
  ordinal: number;
  pageStart: number;
  pageEnd: number;
  section?: string;
  kind: 'text' | 'table';
  content: string;
  tokenCount: number;
  embedding: number[];
}

export interface ConversationDoc {
  _id: string;
  userId: string;
  title: string;
  docScope?: string[];
  createdAt: Date;
}

export interface MessageDoc {
  _id: string;
  conversationId: string;
  userId: string;
  role: 'user' | 'assistant';
  content: string;
  grounded?: boolean;
  createdAt: Date;
  sources: MessageSource[];
}

export interface JobDoc {
  _id: string;
  type: 'ingest_document';
  documentId: string;
  userId: string;
  state: 'queued' | 'running' | 'done' | 'failed';
  attempts: number;
  leaseUntil?: Date;
  lastError?: string;
  createdAt: Date;
}

export interface MigrationDoc {
  _id: string;
  appliedAt: Date;
}

export const COLLECTION_NAMES = {
  users: 'users',
  sessions: 'sessions',
  documents: 'documents',
  chunks: 'chunks',
  conversations: 'conversations',
  messages: 'messages',
  jobs: 'jobs',
  migrations: 'migrations',
} as const;

export interface Collections {
  users: Collection<UserDoc>;
  sessions: Collection<SessionDoc>;
  documents: Collection<DocumentDoc>;
  chunks: Collection<ChunkDoc>;
  conversations: Collection<ConversationDoc>;
  messages: Collection<MessageDoc>;
  jobs: Collection<JobDoc>;
  migrations: Collection<MigrationDoc>;
}

export function getCollections(db: Db): Collections {
  return {
    users: db.collection<UserDoc>(COLLECTION_NAMES.users),
    sessions: db.collection<SessionDoc>(COLLECTION_NAMES.sessions),
    documents: db.collection<DocumentDoc>(COLLECTION_NAMES.documents),
    chunks: db.collection<ChunkDoc>(COLLECTION_NAMES.chunks),
    conversations: db.collection<ConversationDoc>(COLLECTION_NAMES.conversations),
    messages: db.collection<MessageDoc>(COLLECTION_NAMES.messages),
    jobs: db.collection<JobDoc>(COLLECTION_NAMES.jobs),
    migrations: db.collection<MigrationDoc>(COLLECTION_NAMES.migrations),
  };
}
