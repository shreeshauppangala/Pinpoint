import type { Logger } from 'pino';
import type { SystemQueries } from '../db/systemQueries.js';
import { DocumentRepository } from '../repositories/documentRepository.js';
import { JobRepository } from '../repositories/jobRepository.js';
import { IngestionService, NonRetryableIngestionError } from './ingestionService.js';

const DEFAULT_LEASE_MS = 120_000;
const DEFAULT_MAX_ATTEMPTS = 3;

export class IngestionWorker {
  private readonly jobs: JobRepository;
  private readonly system: SystemQueries;
  private readonly documents: DocumentRepository;
  private readonly ingestion: IngestionService;
  private readonly logger: Logger;
  private readonly leaseMs: number;
  private readonly maxAttempts: number;

  constructor(deps: {
    jobs: JobRepository;
    system: SystemQueries;
    documents: DocumentRepository;
    ingestion: IngestionService;
    logger: Logger;
    leaseMs?: number;
    maxAttempts?: number;
  }) {
    this.jobs = deps.jobs;
    this.system = deps.system;
    this.documents = deps.documents;
    this.ingestion = deps.ingestion;
    this.logger = deps.logger;
    this.leaseMs = deps.leaseMs ?? DEFAULT_LEASE_MS;
    this.maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  }

  async sweepExpiredLeases(): Promise<void> {
    const { requeuedCount, failedJobs } = await this.system.sweepExpiredLeases(
      new Date(),
      this.maxAttempts,
    );
    if (requeuedCount > 0) {
      this.logger.warn({ requeuedCount }, 'Re-queued expired ingestion jobs');
    }
    for (const job of failedJobs) {
      await this.documents.updateStatus(job.userId, job.documentId, {
        status: 'failed',
        statusDetail: 'Ingestion timed out after maximum retry attempts',
      });
    }
  }

  async runOnce(): Promise<boolean> {
    const job = await this.system.claimNextJob(this.leaseMs, this.maxAttempts);
    if (!job) {
      return false;
    }

    try {
      await this.ingestion.processJob(job);
      await this.jobs.markDone(job.userId, job._id);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Ingestion failed';
      this.logger.error(
        { err, jobId: job._id, documentId: job.documentId },
        'Ingestion job failed',
      );

      if (err instanceof NonRetryableIngestionError) {
        await this.jobs.requeueOrFail(job.userId, job._id, errorMessage, job.attempts);
        await this.documents.updateStatus(job.userId, job.documentId, {
          status: 'failed',
          statusDetail: errorMessage,
        });
      } else {
        const nextState = await this.jobs.requeueOrFail(
          job.userId,
          job._id,
          errorMessage,
          this.maxAttempts,
        );
        if (nextState === 'failed') {
          await this.documents.updateStatus(job.userId, job.documentId, {
            status: 'failed',
            statusDetail: errorMessage,
          });
        }
      }
    }

    return true;
  }
}
