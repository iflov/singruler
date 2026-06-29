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

  @Column({ name: 'pitch_stability_cents', nullable: true, type: 'double precision' })
  pitchStabilityCents!: number | null;

  @Column({ name: 'f0_min_hz', nullable: true, type: 'double precision' })
  f0MinHz!: number | null;

  @Column({ name: 'f0_max_hz', nullable: true, type: 'double precision' })
  f0MaxHz!: number | null;

  @Column({ name: 'longest_sustain_s', nullable: true, type: 'double precision' })
  longestSustainS!: number | null;

  @Column({ name: 'voiced_frame_count', nullable: true, type: 'integer' })
  voicedFrameCount!: number | null;

  @Column({ length: 16, name: 'analyzer_version', nullable: true, type: 'varchar' })
  analyzerVersion!: string | null;

  @Column({
    insert: false,
    name: 'dynamic_range_st',
    nullable: true,
    type: 'double precision',
    update: false,
  })
  dynamicRangeSt!: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
