import {
  Column,
  CreateDateColumn,
  Entity,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

import { KbChunk } from './kb-chunk.entity';

export type KbDocumentType = 'technique' | 'journal';

@Entity({ name: 'kb_documents' })
export class KbDocument {
  @PrimaryGeneratedColumn('uuid', { name: 'id' })
  id!: string;

  @Column({ name: 'source_path', type: 'text', unique: true })
  sourcePath!: string;

  @Column({ name: 'title', type: 'text' })
  title!: string;

  @Column({ length: 16, name: 'type', type: 'varchar' })
  type!: KbDocumentType;

  @Column({ length: 64, name: 'content_hash', type: 'varchar' })
  contentHash!: string;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @OneToMany(() => KbChunk, (chunk) => chunk.document)
  chunks?: KbChunk[];
}
