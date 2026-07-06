import { Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';

import { Feedback } from './feedback.entity';
import { KbChunk } from './kb-chunk.entity';

@Entity({ name: 'feedback_citations' })
export class FeedbackCitation {
  @PrimaryColumn({ name: 'feedback_id', type: 'uuid' })
  feedbackId!: string;

  @ManyToOne(() => Feedback, (feedback) => feedback.citations, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'feedback_id' })
  feedback?: Feedback;

  @PrimaryColumn({ name: 'chunk_id', type: 'uuid' })
  chunkId!: string;

  @ManyToOne(() => KbChunk, (chunk) => chunk.feedbackCitations, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'chunk_id' })
  chunk?: KbChunk;
}
