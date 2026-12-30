import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Repository } from 'typeorm';

import type { SessionJobsProducer } from '../infra/queue/session-jobs.producer';
import type { Session } from '../sessions/entities/session.entity';
import type { Feedback } from './entities/feedback.entity';
import type { FeedbackRequest } from './entities/feedback-request.entity';
import { FeedbackService } from './feedback.service';

function createHarness(adminEmails = 'Admin@Example.com, second@example.com') {
  const sessions = {
    exists: jest.fn().mockResolvedValue(true),
  };
  const feedback = {
    findOne: jest.fn(),
  };
  const requests = {
    save: jest.fn().mockResolvedValue({ id: 'request-1' }),
  };
  const jobsProducer = {
    enqueueFeedback: jest.fn().mockResolvedValue('feedback-entry'),
    enqueueReindex: jest.fn().mockResolvedValue('reindex-entry'),
  };
  const configService = {
    get: jest.fn((key: string) => (key === 'RAG_ADMIN_EMAILS' ? adminEmails : undefined)),
  };
  const service = new FeedbackService(
    sessions as unknown as Repository<Session>,
    feedback as unknown as Repository<Feedback>,
    requests as unknown as Repository<FeedbackRequest>,
    jobsProducer as unknown as SessionJobsProducer,
    configService as unknown as ConfigService,
  );

  return { feedback, jobsProducer, service, sessions };
}

describe('FeedbackService', () => {
  it('hides foreign session existence and does not query feedback', async () => {
    const { feedback, service, sessions } = createHarness();
    sessions.exists.mockResolvedValue(false);

    await expect(service.getLatestForSession('user-1', 'foreign-session')).rejects.toThrow(
      NotFoundException,
    );
    expect(sessions.exists).toHaveBeenCalledWith({
      where: { id: 'foreign-session', userId: 'user-1' },
    });
    expect(feedback.findOne).not.toHaveBeenCalled();
  });

  it('returns null when an owned session has no generated feedback', async () => {
    const { feedback, service } = createHarness();
    feedback.findOne.mockResolvedValue(null);

    await expect(service.getLatestForSession('user-1', 'session-1')).resolves.toBeNull();
    expect(feedback.findOne).toHaveBeenCalledWith({
      order: { createdAt: 'DESC' },
      relations: { citations: { chunk: { document: true } } },
      where: { sessionId: 'session-1' },
    });
  });

  it('normalizes snippets and sorts citations by source path', async () => {
    const { feedback, service } = createHarness();
    const longContent = `  ${'voice '.repeat(40)}  `;
    feedback.findOne.mockResolvedValue({
      body: 'Practice slowly.',
      citations: [
        {
          chunk: {
            content: longContent,
            document: { sourcePath: 'z-last.md', title: 'Last' },
            id: 'chunk-z',
          },
        },
        {
          chunk: {
            content: '  Short\n\tgrounded   evidence. ',
            document: { sourcePath: 'a-first.md', title: 'First' },
            id: 'chunk-a',
          },
        },
      ],
      createdAt: new Date('2026-07-01T00:00:00.000Z'),
      flagsHash: 'hash-1',
      id: 'feedback-1',
      model: 'gemini-flash',
      sessionId: 'session-1',
      status: 'grounded',
    });

    const result = await service.getLatestForSession('user-1', 'session-1');

    expect(result?.citations.map((citation) => citation.sourcePath)).toEqual([
      'a-first.md',
      'z-last.md',
    ]);
    expect(result?.citations[0]?.snippet).toBe('Short grounded evidence.');
    expect(result?.citations[1]?.snippet).toHaveLength(182);
    expect(result?.citations[1]?.snippet.endsWith('...')).toBe(true);
  });

  it('fails closed when citation relations were not loaded', async () => {
    const { feedback, service } = createHarness();
    feedback.findOne.mockResolvedValue({
      body: 'body',
      citations: [{ chunkId: 'chunk-1' }],
      createdAt: new Date('2026-07-01T00:00:00.000Z'),
      flagsHash: 'hash-1',
      id: 'feedback-1',
      model: 'model',
      sessionId: 'session-1',
      status: 'grounded',
    });

    await expect(service.getLatestForSession('user-1', 'session-1')).rejects.toThrow(
      'Feedback citation was loaded without chunk and document relations',
    );
  });

  it('enqueues owner-scoped feedback with an explicit force flag', async () => {
    const { jobsProducer, service } = createHarness();

    await expect(service.enqueueFeedback('user-1', 'session-1', { force: true })).resolves.toEqual({
      entryId: 'feedback-entry',
      requestId: 'request-1',
      status: 'queued',
    });
    expect(jobsProducer.enqueueFeedback).toHaveBeenCalledWith({
      force: true,
      requestId: 'request-1',
      sessionId: 'session-1',
      userId: 'user-1',
    });
  });

  it('allows configured administrators case-insensitively and rejects everyone else', async () => {
    const { jobsProducer, service } = createHarness();

    await expect(service.enqueueReindex('user-1', 'ADMIN@example.com')).resolves.toEqual({
      entryId: 'reindex-entry',
      status: 'queued',
    });
    expect(jobsProducer.enqueueReindex).toHaveBeenCalledWith({ userId: 'user-1' });

    await expect(service.enqueueReindex('user-2', 'attacker@example.com')).rejects.toThrow(
      ForbiddenException,
    );
    expect(jobsProducer.enqueueReindex).toHaveBeenCalledTimes(1);
  });
});
