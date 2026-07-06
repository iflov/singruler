import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
} from 'typeorm';

import { Session } from '../../sessions/entities/session.entity';
import { FeedbackCitation } from './feedback-citation.entity';

export type FeedbackStatus = 'grounded' | 'no_evidence';

@Entity({ name: 'feedback' })
export class Feedback {
  @PrimaryGeneratedColumn('uuid', { name: 'id' })
  id!: string;

  @Column({ name: 'session_id', type: 'uuid' })
  sessionId!: string;

  @ManyToOne(() => Session, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'session_id' })
  session?: Session;

  @Column({ name: 'body', type: 'text' })
  body!: string;

  @Column({ length: 64, name: 'model', type: 'varchar' })
  model!: string;

  @Column({ length: 16, name: 'status', type: 'varchar' })
  status!: FeedbackStatus;

  @Column({ length: 64, name: 'flags_hash', type: 'varchar' })
  flagsHash!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @OneToMany(() => FeedbackCitation, (citation) => citation.feedback)
  citations?: FeedbackCitation[];
}
