import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';

import { User } from './user.entity';

@Entity({ name: 'oauth_identities' })
@Unique('oauth_identities_provider_user_unique', ['provider', 'providerUserId'])
export class OAuthIdentity {
  @PrimaryGeneratedColumn('uuid', { name: 'id' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user?: User;

  @Column({ length: 32, name: 'provider' })
  provider!: string;

  @Column({ length: 255, name: 'provider_user_id' })
  providerUserId!: string;

  @Column({ length: 320, name: 'email', nullable: true, type: 'varchar' })
  email!: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
