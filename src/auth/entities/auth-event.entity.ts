import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';

import { TokenFamily } from './token-family.entity';
import { User } from './user.entity';

export type AuthEventType = 'login' | 'oauth_login' | 'rotate' | 'revoke' | 'register';

@Entity({ name: 'auth_events' })
export class AuthEvent {
  @PrimaryGeneratedColumn('uuid', { name: 'id' })
  id!: string;

  @Column({ name: 'user_id', nullable: true, type: 'uuid' })
  userId!: string | null;

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'user_id' })
  user?: User | null;

  @Column({ length: 16, name: 'type' })
  type!: AuthEventType;

  @Column({ length: 64, name: 'ip', nullable: true, type: 'varchar' })
  ip!: string | null;

  @Column({ name: 'user_agent', nullable: true, type: 'text' })
  userAgent!: string | null;

  @Column({ name: 'family_id', nullable: true, type: 'uuid' })
  familyId!: string | null;

  @ManyToOne(() => TokenFamily, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'family_id' })
  family?: TokenFamily | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
