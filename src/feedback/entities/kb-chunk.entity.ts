import {
  Column,
  type ColumnType,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
} from 'typeorm';

import { FeedbackCitation } from './feedback-citation.entity';
import { KbDocument } from './kb-document.entity';

@Entity({ name: 'kb_chunks' })
export class KbChunk {
  @PrimaryGeneratedColumn('uuid', { name: 'id' })
  id!: string;

  @Column({ name: 'doc_id', type: 'uuid' })
  docId!: string;

  @ManyToOne(() => KbDocument, (document) => document.chunks, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'doc_id' })
  document?: KbDocument;

  @Column({ name: 'chunk_index', type: 'integer' })
  chunkIndex!: number;

  @Column({ name: 'content', type: 'text' })
  content!: string;

  @Column({ length: 64, name: 'content_hash', type: 'varchar' })
  contentHash!: string;

  @Column({
    length: 1024,
    name: 'embedding',
    nullable: true,
    select: false,
    type: 'vector' as ColumnType,
  })
  embedding!: number[] | null;

  @Column({ length: 64, name: 'embedding_model', type: 'varchar' })
  embeddingModel!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @OneToMany(() => FeedbackCitation, (citation) => citation.chunk)
  feedbackCitations?: FeedbackCitation[];
}
