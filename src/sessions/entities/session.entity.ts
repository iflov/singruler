import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

import { User } from '../../auth/entities/user.entity';
import { SessionMetric } from './session-metric.entity';
import { WeaknessFlag } from './weakness-flag.entity';

export type SessionStatus = 'pending' | 'uploaded' | 'processing' | 'analyzed' | 'failed';

@Entity({ name: 'sessions' })
export class Session {
  @PrimaryGeneratedColumn('uuid', { name: 'id' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user?: User;

  @Column({ name: 'object_key', type: 'text' })
  objectKey!: string;

  @Column({ length: 255, name: 'original_filename', nullable: true, type: 'varchar' })
  originalFilename!: string | null;

  @Column({ length: 128, name: 'content_type', nullable: true, type: 'varchar' })
  contentType!: string | null;

  @Column({ length: 100, name: 'song_title', nullable: true, type: 'varchar' })
  songTitle!: string | null;

  @Column({ length: 200, name: 'memo', nullable: true, type: 'varchar' })
  memo!: string | null;

  @Column({ length: 32, name: 'failure_reason', nullable: true, type: 'varchar' })
  failureReason!: string | null;

  @Column({ default: 'pending', length: 16, name: 'status', type: 'varchar' })
  status!: SessionStatus;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @OneToOne(() => SessionMetric, (metric) => metric.session)
  metric?: SessionMetric | null;

  @OneToMany(() => WeaknessFlag, (flag) => flag.session)
  weaknessFlags?: WeaknessFlag[];
}
