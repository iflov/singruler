import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';

import { Session } from './session.entity';

export type WeaknessSeverity = 'warning' | 'critical';

@Entity({ name: 'weakness_flags' })
export class WeaknessFlag {
  @PrimaryGeneratedColumn('uuid', { name: 'id' })
  id!: string;

  @Column({ name: 'session_id', type: 'uuid' })
  sessionId!: string;

  @ManyToOne(() => Session, (session) => session.weaknessFlags, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'session_id' })
  session?: Session;

  @Column({ length: 64, name: 'tag', type: 'varchar' })
  tag!: string;

  @Column({ length: 16, name: 'severity', type: 'varchar' })
  severity!: WeaknessSeverity;

  @Column({ default: {}, name: 'evidence', type: 'jsonb' })
  evidence!: Record<string, unknown>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
