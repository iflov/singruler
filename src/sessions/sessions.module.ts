import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AnalysisOutboxPublisher } from '../infra/outbox/analysis-outbox.publisher';
import { OutboxEvent } from '../infra/outbox/entities/outbox-event.entity';
import { SessionJobsProducer } from '../infra/queue/session-jobs.producer';
import { StorageModule } from '../storage/storage.module';
import { Session } from './entities/session.entity';
import { SessionMetric } from './entities/session-metric.entity';
import { WeaknessFlag } from './entities/weakness-flag.entity';
import { SessionRepository } from './repository/session.repository';
import { SessionMetricRepository } from './repository/session-metric.repository';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';
import { TrendsController } from './trends.controller';
import { TrendsService } from './trends.service';

@Module({
  controllers: [SessionsController, TrendsController],
  imports: [
    TypeOrmModule.forFeature([Session, SessionMetric, WeaknessFlag, OutboxEvent]),
    StorageModule,
  ],
  providers: [
    AnalysisOutboxPublisher,
    SessionMetricRepository,
    SessionRepository,
    SessionsService,
    TrendsService,
    SessionJobsProducer,
  ],
})
export class SessionsModule {}
