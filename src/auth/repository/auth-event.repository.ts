import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { AuthEvent, type AuthEventType } from '../entities/auth-event.entity';

interface AuthEventRecordInput {
  familyId: string | null;
  ip: string | null;
  type: AuthEventType;
  userAgent: string | null;
  userId: string | null;
}

@Injectable()
export class AuthEventRepository {
  private readonly logger = new Logger(AuthEventRepository.name);

  constructor(
    @InjectRepository(AuthEvent)
    private readonly authEvents: Repository<AuthEvent>,
  ) {}

  async record(values: AuthEventRecordInput): Promise<void> {
    await this.authEvents.insert(
      this.authEvents.create({
        familyId: values.familyId,
        ip: values.ip,
        type: values.type,
        userAgent: values.userAgent,
        userId: values.userId,
      }),
    );
  }

  async recordBestEffort(values: AuthEventRecordInput): Promise<void> {
    try {
      await this.record(values);
    } catch (error) {
      this.logger.warn(
        { err: error, type: values.type, userId: values.userId },
        'Auth audit write failed',
      );
    }
  }
}
