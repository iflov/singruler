import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

import { Session } from '../../sessions/entities/session.entity';

export type FeedbackRequestStatus = 'queued' | 'retrying' | 'succeeded' | 'failed';

@Entity({ name: 'feedback_requests' })
@Index('feedback_requests_session_created_at_idx', ['sessionId', 'createdAt'])
export class FeedbackRequest {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'session_id', type: 'uuid' })
  sessionId!: string;

  @ManyToOne(() => Session, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'session_id' })
  session?: Session;

  @Column({ length: 16, type: 'varchar' })
  status!: FeedbackRequestStatus;

  @Column({ length: 32, name: 'failure_reason', nullable: true, type: 'varchar' })
  failureReason!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
