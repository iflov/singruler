import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

export interface AnalysisOutboxPayload {
  objectKey: string;
  sessionId: string;
  userId: string;
}

export type OutboxEventType = 'analysis.requested';

@Entity({ name: 'outbox_events' })
export class OutboxEvent {
  @PrimaryGeneratedColumn('uuid', { name: 'id' })
  id!: string;

  @Column({ name: 'aggregate_id', type: 'uuid' })
  aggregateId!: string;

  @Column({ length: 64, name: 'event_type', type: 'varchar' })
  eventType!: OutboxEventType;

  @Column({ name: 'payload', type: 'jsonb' })
  payload!: AnalysisOutboxPayload;

  @Column({ default: 0, name: 'attempt_count', type: 'integer' })
  attemptCount!: number;

  @Column({ name: 'available_at', type: 'timestamptz' })
  availableAt!: Date;

  @Column({ name: 'dispatched_at', nullable: true, type: 'timestamptz' })
  dispatchedAt!: Date | null;

  @Column({ name: 'last_error', nullable: true, type: 'text' })
  lastError!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
