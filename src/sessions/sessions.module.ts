import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { SessionJobsProducer } from '../infra/queue/session-jobs.producer';
import { StorageModule } from '../storage/storage.module';
import { Session } from './entities/session.entity';
import { SessionMetric } from './entities/session-metric.entity';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';

@Module({
  controllers: [SessionsController],
  imports: [TypeOrmModule.forFeature([Session, SessionMetric]), StorageModule],
  providers: [SessionsService, SessionJobsProducer],
})
export class SessionsModule {}
