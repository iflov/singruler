import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, type EntityManager } from 'typeorm';

import { isFeatureEnabled } from '../../config/redis.config';
import { SessionJobsProducer } from '../queue/session-jobs.producer';
import { OutboxEvent } from './entities/outbox-event.entity';

const BATCH_SIZE = 10;
const POLL_INTERVAL_MS = 1_000;
const MAX_RETRY_DELAY_MS = 60_000;
const PUBLISH_TIMEOUT_MS = 5_000;

@Injectable()
export class AnalysisOutboxPublisher implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly enabled: boolean;
  private readonly logger = new Logger(AnalysisOutboxPublisher.name);
  private publishing = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly dataSource: DataSource,
    private readonly jobsProducer: SessionJobsProducer,
    configService: ConfigService,
  ) {
    this.enabled = isFeatureEnabled(configService.get<string | boolean>('REDIS_ENABLED'));
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) {
      return;
    }

    this.timer = setInterval(() => {
      void this.publishPending().catch((error: unknown) => this.logBatchFailure(error));
    }, POLL_INTERVAL_MS);
    this.timer.unref();
    void this.publishPending().catch((error: unknown) => this.logBatchFailure(error));
  }

  onApplicationShutdown(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async publishPending(): Promise<number> {
    if (this.publishing) {
      return 0;
    }

    this.publishing = true;
    try {
      return await this.dataSource.transaction((manager) => this.publishBatch(manager));
    } finally {
      this.publishing = false;
    }
  }

  private async publishBatch(manager: EntityManager): Promise<number> {
    const events = await manager
      .getRepository(OutboxEvent)
      .createQueryBuilder('event')
      .setLock('pessimistic_write')
      .setOnLocked('skip_locked')
      .where('event.dispatched_at IS NULL')
      .andWhere('event.available_at <= :now', { now: new Date() })
      .orderBy('event.created_at', 'ASC')
      .limit(BATCH_SIZE)
      .getMany();

    let dispatched = 0;
    for (const event of events) {
      try {
        await this.publishEvent(event);
        event.dispatchedAt = new Date();
        event.lastError = null;
        dispatched += 1;
      } catch (error) {
        event.attemptCount += 1;
        event.availableAt = new Date(Date.now() + this.retryDelayMs(event.attemptCount));
        event.lastError = this.errorMessage(error).slice(0, 2_000);
        this.logger.warn(
          { attemptCount: event.attemptCount, err: error, outboxId: event.id },
          'Analysis outbox delivery failed; scheduled retry',
        );
      }
      await manager.save(event);
    }

    return dispatched;
  }

  private async publishEvent(event: OutboxEvent): Promise<void> {
    const eventType: string = event.eventType;
    if (eventType !== 'analysis.requested') {
      throw new Error(`Unsupported outbox event type: ${eventType}`);
    }

    // The enqueue runs inside the batch transaction while holding
    // FOR UPDATE SKIP LOCKED rows. ioredis buffers commands indefinitely when
    // the queue is unreachable, so without a deadline the transaction would stay
    // idle-in-transaction and publishing would stall instead of backing off.
    await this.withTimeout(
      this.jobsProducer.enqueueAnalysis({
        ...event.payload,
        outboxId: event.id,
      }),
      `Analysis enqueue timed out after ${PUBLISH_TIMEOUT_MS}ms`,
    );
  }

  private async withTimeout<T>(work: Promise<T>, message: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), PUBLISH_TIMEOUT_MS);
    });

    try {
      return await Promise.race([work, deadline]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  private retryDelayMs(attemptCount: number): number {
    return Math.min(2 ** Math.min(attemptCount - 1, 10) * 1_000, MAX_RETRY_DELAY_MS);
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private logBatchFailure(error: unknown): void {
    this.logger.error({ err: error }, 'Failed to publish analysis outbox batch');
  }
}
