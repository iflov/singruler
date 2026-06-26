import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';

import { Session } from './session.entity';

@Entity({ name: 'session_metrics' })
export class SessionMetric {
  @PrimaryGeneratedColumn('uuid', { name: 'id' })
  id!: string;

  @Column({ name: 'session_id', type: 'uuid' })
  sessionId!: string;

  @OneToOne(() => Session, (session) => session.metric, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'session_id' })
  session?: Session;

  @Column({ name: 'duration_s', nullable: true, type: 'double precision' })
  durationS!: number | null;

  @Column({ name: 'voiced_ratio', nullable: true, type: 'double precision' })
  voicedRatio!: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
