import type { ClientSession } from 'mongodb';
import type { JobDoc } from '../db/collections.js';
import type { ScopedDbContext } from '../db/scopedDb.js';

export class JobRepository {
  private readonly scoped: ScopedDbContext;

  constructor(scoped: ScopedDbContext) {
    this.scoped = scoped;
  }

  async enqueue(userId: string, job: Omit<JobDoc, 'userId'>): Promise<JobDoc> {
    const jobs = this.scoped.forUser(userId).collection('jobs');
    const doc: JobDoc = { ...job, userId };
    await jobs.insertOne(doc);
    return doc;
  }

  async listByDocument(userId: string, documentId: string): Promise<JobDoc[]> {
    const jobs = this.scoped.forUser(userId).collection('jobs');
    return jobs.find({ userId, documentId }).sort({ createdAt: 1 }).toArray();
  }

  async deleteByDocument(
    userId: string,
    documentId: string,
    session?: ClientSession,
  ): Promise<number> {
    const jobs = this.scoped.forUser(userId).collection('jobs');
    const res = await jobs.deleteMany({ userId, documentId }, { session });
    return res.deletedCount;
  }

  async deleteAllForUser(userId: string, session?: ClientSession): Promise<number> {
    const jobs = this.scoped.forUser(userId).collection('jobs');
    const res = await jobs.deleteMany({ userId }, { session });
    return res.deletedCount;
  }

  async markDone(userId: string, jobId: string): Promise<void> {
    const jobs = this.scoped.forUser(userId).collection('jobs');
    await jobs.updateOne(
      { _id: jobId, userId },
      {
        $set: { state: 'done' },
        $unset: { leaseUntil: '', lastError: '' },
      },
    );
  }

  async requeueOrFail(
    userId: string,
    jobId: string,
    lastError: string,
    maxAttempts: number,
  ): Promise<'queued' | 'failed'> {
    const jobs = this.scoped.forUser(userId).collection('jobs');
    const existing = await jobs.findOne({ _id: jobId, userId });
    const nextState = existing && existing.attempts < maxAttempts ? 'queued' : 'failed';

    await jobs.updateOne(
      { _id: jobId, userId },
      {
        $set: {
          state: nextState,
          lastError,
        },
        $unset: { leaseUntil: '' },
      },
    );
    return nextState;
  }
}
