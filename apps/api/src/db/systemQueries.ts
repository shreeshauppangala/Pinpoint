import type { Db } from 'mongodb';
import { getCollections, type JobDoc, type SessionDoc, type UserDoc } from './collections.js';

/**
 * Explicitly isolated pre-authentication and global worker-queue queries.
 * These are the ONLY queries outside `ScopedDb` because they run before a user
 * session exists (login/session lookup) or across users (worker job claim/sweep).
 */
export class SystemQueries {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async findUserByEmailForAuth(email: string): Promise<UserDoc | null> {
    const { users } = getCollections(this.db);
    return users.findOne({ email: email.trim().toLowerCase() });
  }

  async findActiveSessionByTokenHash(tokenHash: string, now: Date): Promise<SessionDoc | null> {
    const { sessions } = getCollections(this.db);
    return sessions.findOne({
      _id: tokenHash,
      expiresAt: { $gt: now },
    });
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
