import type { ClientSession, Db } from 'mongodb';
import { getCollections, type JobDoc } from '../db/collections.js';

export class JobRepository {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async enqueue(userId: string, job: Omit<JobDoc, 'userId'>): Promise<JobDoc> {
    const { jobs } = getCollections(this.db);
    const doc: JobDoc = { ...job, userId };
    await jobs.insertOne(doc);
    return doc;
  }

  async listByDocument(userId: string, documentId: string): Promise<JobDoc[]> {
    const { jobs } = getCollections(this.db);
    return jobs.find({ userId, documentId }).sort({ createdAt: 1 }).toArray();
  }

  async deleteByDocument(
    userId: string,
    documentId: string,
    session?: ClientSession,
  ): Promise<number> {
    const { jobs } = getCollections(this.db);
    const res = await jobs.deleteMany({ userId, documentId }, { session });
    return res.deletedCount;
  }

  async deleteAllForUser(userId: string, session?: ClientSession): Promise<number> {
    const { jobs } = getCollections(this.db);
    const res = await jobs.deleteMany({ userId }, { session });
    return res.deletedCount;
  }

  async claimNextJob(leaseMs: number, maxAttempts: number): Promise<JobDoc | null> {
    const { jobs } = getCollections(this.db);
    const now = new Date();
    const leaseUntil = new Date(now.getTime() + leaseMs);
    return jobs.findOneAndUpdate(
      {
        state: 'queued',
        attempts: { $lt: maxAttempts },
      },
      {
        $set: {
          state: 'running',
          leaseUntil,
        },
        $inc: { attempts: 1 },
      },
      {
        sort: { createdAt: 1 },
        returnDocument: 'after',
      },
    );
  }

  async markDone(userId: string, jobId: string): Promise<void> {
    const { jobs } = getCollections(this.db);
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
    const { jobs } = getCollections(this.db);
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

  async sweepExpiredLeases(
    now: Date,
    maxAttempts: number,
  ): Promise<{ requeuedCount: number; failedJobs: JobDoc[] }> {
    const { jobs } = getCollections(this.db);
    const expired = await jobs
      .find({
        state: 'running',
        leaseUntil: { $lt: now },
      })
      .toArray();

    let requeuedCount = 0;
    const failedJobs: JobDoc[] = [];

    for (const job of expired) {
      if (job.attempts < maxAttempts) {
        await jobs.updateOne(
          { _id: job._id, userId: job.userId, state: 'running' },
          {
            $set: {
              state: 'queued',
              lastError: 'Worker lease expired; re-queued on sweep',
            },
            $unset: { leaseUntil: '' },
          },
        );
        requeuedCount += 1;
      } else {
        await jobs.updateOne(
          { _id: job._id, userId: job.userId, state: 'running' },
          {
            $set: {
              state: 'failed',
              lastError: 'Worker lease expired after max attempts',
            },
            $unset: { leaseUntil: '' },
          },
        );
        failedJobs.push(job);
      }
    }

    return { requeuedCount, failedJobs };
  }
}
