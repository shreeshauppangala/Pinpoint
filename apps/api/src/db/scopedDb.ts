import type {
  AggregateOptions,
  Collection,
  CountDocumentsOptions,
  Db,
  DeleteOptions,
  DeleteResult,
  Document,
  Filter,
  FindCursor,
  FindOptions,
  InsertManyResult,
  InsertOneOptions,
  InsertOneResult,
  OptionalUnlessRequiredId,
  UpdateFilter,
  UpdateOptions,
  UpdateResult,
  WithId,
} from 'mongodb';
import {
  COLLECTION_NAMES,
  type ChunkDoc,
  type ConversationDoc,
  type DocumentDoc,
  type JobDoc,
  type MessageDoc,
  type SessionDoc,
  type UserDoc,
} from './collections.js';

export type UserOwnedCollectionName =
  'sessions' | 'documents' | 'chunks' | 'conversations' | 'messages' | 'jobs';

export interface UserOwnedCollectionDocMap {
  sessions: SessionDoc;
  documents: DocumentDoc;
  chunks: ChunkDoc;
  conversations: ConversationDoc;
  messages: MessageDoc;
  jobs: JobDoc;
}

export function assertValidUserId(userId: string): string {
  if (typeof userId !== 'string' || userId.trim().length === 0) {
    throw new Error('ScopedDb requires a non-empty userId');
  }
  return userId;
}

export function injectUserFilter<T extends { userId: string }>(
  filter: Filter<T>,
  userId: string,
): Filter<T> {
  assertValidUserId(userId);
  const raw = filter as Record<string, unknown>;
  if ('userId' in raw && raw.userId !== undefined && raw.userId !== userId) {
    throw new Error('ScopedDb filter userId mismatch');
  }
  return {
    ...filter,
    userId,
  } as Filter<T>;
}

export function scopeAggregationPipeline(pipeline: Document[], userId: string): Document[] {
  assertValidUserId(userId);

  if (pipeline.length === 0) {
    return [{ $match: { userId } }];
  }

  const scoped = pipeline.map((stage) => {
    if (
      '$vectorSearch' in stage &&
      typeof stage.$vectorSearch === 'object' &&
      stage.$vectorSearch
    ) {
      const vs = stage.$vectorSearch as Record<string, unknown>;
      const existingFilter =
        typeof vs.filter === 'object' && vs.filter !== null
          ? (vs.filter as Record<string, unknown>)
          : {};

      if (
        'userId' in existingFilter &&
        existingFilter.userId !== undefined &&
        existingFilter.userId !== userId
      ) {
        throw new Error('ScopedDb $vectorSearch filter userId mismatch');
      }

      return {
        ...stage,
        $vectorSearch: {
          ...vs,
          filter: {
            ...existingFilter,
            userId,
          },
        },
      };
    }

    if ('$search' in stage && typeof stage.$search === 'object' && stage.$search) {
      const searchStage = stage.$search as Record<string, unknown>;
      const existingCompound =
        typeof searchStage.compound === 'object' && searchStage.compound !== null
          ? (searchStage.compound as Record<string, unknown>)
          : null;

      if (existingCompound) {
        const existingFilters = Array.isArray(existingCompound.filter)
          ? (existingCompound.filter as Record<string, unknown>[])
          : [];
        const hasSameUserFilter = existingFilters.some((clause) => {
          const eq = clause.equals as Record<string, unknown> | undefined;
          return eq?.path === 'userId' && eq?.value === userId;
        });

        const nextFilters = hasSameUserFilter
          ? existingFilters
          : [...existingFilters, { equals: { path: 'userId', value: userId } }];

        return {
          ...stage,
          $search: {
            ...searchStage,
            compound: {
              ...existingCompound,
              filter: nextFilters,
            },
          },
        };
      }

      const { index, ...restSearch } = searchStage;
      return {
        ...stage,
        $search: {
          ...(index !== undefined ? { index } : {}),
          compound: {
            must: [restSearch],
            filter: [{ equals: { path: 'userId', value: userId } }],
          },
        },
      };
    }

    if ('$match' in stage && typeof stage.$match === 'object' && stage.$match) {
      const matchObj = stage.$match as Record<string, unknown>;
      if ('userId' in matchObj && matchObj.userId !== undefined && matchObj.userId !== userId) {
        throw new Error('ScopedDb $match userId mismatch');
      }
      return {
        ...stage,
        $match: {
          ...matchObj,
          userId,
        },
      };
    }

    return stage;
  });

  const first = scoped[0];
  const startsWithSearch =
    first !== undefined && ('$vectorSearch' in first || '$search' in first || '$match' in first);

  return startsWithSearch ? scoped : [{ $match: { userId } }, ...scoped];
}

export class ScopedCollection<T extends { userId: string }> {
  private readonly col: Collection<T>;
  private readonly userId: string;

  constructor(col: Collection<T>, userId: string) {
    this.userId = assertValidUserId(userId);
    this.col = col;
  }

  async findOne(filter: Filter<T> = {}, options?: FindOptions): Promise<WithId<T> | null> {
    return this.col.findOne(injectUserFilter(filter, this.userId), options);
  }

  find(filter: Filter<T> = {}, options?: FindOptions): FindCursor<WithId<T>> {
    return this.col.find(injectUserFilter(filter, this.userId), options);
  }

  async countDocuments(filter: Filter<T> = {}, options?: CountDocumentsOptions): Promise<number> {
    return this.col.countDocuments(injectUserFilter(filter, this.userId), options);
  }

  async insertOne(
    doc: OptionalUnlessRequiredId<T>,
    options?: InsertOneOptions,
  ): Promise<InsertOneResult<T>> {
    const record = doc as Record<string, unknown>;
    if ('userId' in record && record.userId !== undefined && record.userId !== this.userId) {
      throw new Error('ScopedDb insertOne userId mismatch');
    }
    const scopedDoc = { ...doc, userId: this.userId } as OptionalUnlessRequiredId<T>;
    return this.col.insertOne(scopedDoc, options);
  }

  async insertMany(
    docs: OptionalUnlessRequiredId<T>[],
    options?: InsertOneOptions,
  ): Promise<InsertManyResult<T>> {
    const scopedDocs = docs.map((doc) => {
      const record = doc as Record<string, unknown>;
      if ('userId' in record && record.userId !== undefined && record.userId !== this.userId) {
        throw new Error('ScopedDb insertMany userId mismatch');
      }
      return { ...doc, userId: this.userId } as OptionalUnlessRequiredId<T>;
    });
    return this.col.insertMany(scopedDocs, options);
  }

  async updateOne(
    filter: Filter<T>,
    update: UpdateFilter<T> | Document[],
    options?: UpdateOptions,
  ): Promise<UpdateResult<T>> {
    return this.col.updateOne(injectUserFilter(filter, this.userId), update, options);
  }

  async updateMany(
    filter: Filter<T>,
    update: UpdateFilter<T> | Document[],
    options?: UpdateOptions,
  ): Promise<UpdateResult<T>> {
    return this.col.updateMany(injectUserFilter(filter, this.userId), update, options);
  }

  async deleteOne(filter: Filter<T>, options?: DeleteOptions): Promise<DeleteResult> {
    return this.col.deleteOne(injectUserFilter(filter, this.userId), options);
  }

  async deleteMany(filter: Filter<T>, options?: DeleteOptions): Promise<DeleteResult> {
    return this.col.deleteMany(injectUserFilter(filter, this.userId), options);
  }

  aggregate<R extends Document = Document>(pipeline: Document[], options?: AggregateOptions) {
    const scopedPipeline = scopeAggregationPipeline(pipeline, this.userId);
    return this.col.aggregate<R>(scopedPipeline, options);
  }
}

export class ScopedUserCollection {
  private readonly col: Collection<UserDoc>;
  private readonly userId: string;

  constructor(col: Collection<UserDoc>, userId: string) {
    this.userId = assertValidUserId(userId);
    this.col = col;
  }

  async findSelf(): Promise<UserDoc | null> {
    return this.col.findOne({ _id: this.userId });
  }

  async insertSelf(doc: Omit<UserDoc, '_id'>): Promise<UserDoc> {
    const fullDoc: UserDoc = { _id: this.userId, ...doc };
    await this.col.insertOne(fullDoc);
    return fullDoc;
  }

  async deleteSelf(session?: Parameters<Collection<UserDoc>['deleteOne']>[1]): Promise<boolean> {
    const res = await this.col.deleteOne({ _id: this.userId }, session);
    return res.deletedCount > 0;
  }
}

export class ScopedDb {
  readonly userId: string;
  private readonly db: Db;

  constructor(db: Db, userId: string) {
    this.userId = assertValidUserId(userId);
    this.db = db;
  }

  collection<K extends UserOwnedCollectionName>(
    name: K,
  ): ScopedCollection<UserOwnedCollectionDocMap[K]> {
    return new ScopedCollection<UserOwnedCollectionDocMap[K]>(
      this.db.collection<UserOwnedCollectionDocMap[K]>(COLLECTION_NAMES[name]),
      this.userId,
    );
  }

  users(): ScopedUserCollection {
    return new ScopedUserCollection(
      this.db.collection<UserDoc>(COLLECTION_NAMES.users),
      this.userId,
    );
  }
}

export class ScopedDbContext {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  forUser(userId: string): ScopedDb {
    return new ScopedDb(this.db, userId);
  }
}
