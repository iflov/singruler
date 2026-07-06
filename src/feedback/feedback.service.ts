import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { toIsoString } from '../common/utils/date.util';
import { SessionJobsProducer } from '../infra/queue/session-jobs.producer';
import { Session } from '../sessions/entities/session.entity';
import { Feedback } from './entities/feedback.entity';
import { FeedbackCitation } from './entities/feedback-citation.entity';

export interface CitationResponse {
  chunkId: string;
  docTitle: string;
  sourcePath: string;
  snippet: string;
}

export interface FeedbackResponse {
  body: string;
  citations: CitationResponse[];
  createdAt: string;
  flagsHash: string;
  id: string;
  model: string;
  sessionId: string;
  status: Feedback['status'];
}

export interface FeedbackQueuedResponse {
  entryId: string;
  status: 'queued';
}

@Injectable()
export class FeedbackService {
  constructor(
    @InjectRepository(Session)
    private readonly sessions: Repository<Session>,
    @InjectRepository(Feedback)
    private readonly feedback: Repository<Feedback>,
    private readonly jobsProducer: SessionJobsProducer,
    private readonly configService: ConfigService,
  ) {}

  async getLatestForSession(userId: string, sessionId: string): Promise<FeedbackResponse | null> {
    await this.assertOwnedSession(userId, sessionId);

    const latest = await this.feedback.findOne({
      order: {
        createdAt: 'DESC',
      },
      relations: {
        citations: {
          chunk: {
            document: true,
          },
        },
      },
      where: {
        sessionId,
      },
    });

    return latest === null ? null : this.toFeedbackResponse(latest);
  }

  async enqueueFeedback(
    userId: string,
    sessionId: string,
    options: { force?: boolean } = {},
  ): Promise<FeedbackQueuedResponse> {
    await this.assertOwnedSession(userId, sessionId);
    const entryId = await this.jobsProducer.enqueueFeedback({
      force: options.force === true,
      sessionId,
      userId,
    });

    return {
      entryId,
      status: 'queued',
    };
  }

  async enqueueReindex(userId: string, email: string): Promise<FeedbackQueuedResponse> {
    this.assertKbAdmin(email);
    const entryId = await this.jobsProducer.enqueueReindex({ userId });

    return {
      entryId,
      status: 'queued',
    };
  }

  private async assertOwnedSession(userId: string, sessionId: string): Promise<void> {
    const exists = await this.sessions.exists({
      where: {
        id: sessionId,
        userId,
      },
    });

    if (!exists) {
      throw new NotFoundException('Session not found');
    }
  }

  private assertKbAdmin(email: string): void {
    const allowedEmails = new Set(
      (this.configService.get<string>('RAG_ADMIN_EMAILS') ?? '')
        .split(',')
        .map((value) => value.trim().toLowerCase())
        .filter((value) => value.length > 0),
    );

    if (!allowedEmails.has(email.toLowerCase())) {
      throw new ForbiddenException('KB reindex requires an administrator');
    }
  }

  private toFeedbackResponse(feedback: Feedback): FeedbackResponse {
    const citations = (feedback.citations ?? []).map((citation) =>
      this.toCitationResponse(citation),
    );

    return {
      body: feedback.body,
      citations: citations.toSorted((left, right) =>
        left.sourcePath.localeCompare(right.sourcePath),
      ),
      createdAt: toIsoString(feedback.createdAt),
      flagsHash: feedback.flagsHash,
      id: feedback.id,
      model: feedback.model,
      sessionId: feedback.sessionId,
      status: feedback.status,
    };
  }

  private toCitationResponse(citation: FeedbackCitation): CitationResponse {
    const chunk = citation.chunk;

    if (chunk === undefined || chunk.document === undefined) {
      throw new Error('Feedback citation was loaded without chunk and document relations');
    }

    return {
      chunkId: chunk.id,
      docTitle: chunk.document.title,
      sourcePath: chunk.document.sourcePath,
      snippet: this.toSnippet(chunk.content),
    };
  }

  private toSnippet(content: string): string {
    const collapsed = content.replace(/\s+/g, ' ').trim();
    if (collapsed.length <= 180) {
      return collapsed;
    }
    return `${collapsed.slice(0, 179).trimEnd()}...`;
  }
}
