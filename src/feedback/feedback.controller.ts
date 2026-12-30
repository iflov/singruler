import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';

import type { JwtPrincipal } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RegenerateFeedbackDto } from './dto/regenerate-feedback.dto';
import { FeedbackService } from './feedback.service';

@Controller({ path: 'sessions/:id/feedback', version: '1' })
@UseGuards(JwtAuthGuard)
export class SessionFeedbackController {
  constructor(private readonly feedbackService: FeedbackService) {}

  @Get()
  async getLatest(
    @CurrentUser() user: JwtPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) sessionId: string,
  ) {
    return this.feedbackService.getLatestForSession(user.userId, sessionId);
  }

  @Get('request')
  async getLatestRequest(
    @CurrentUser() user: JwtPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) sessionId: string,
  ) {
    return this.feedbackService.getLatestRequest(user.userId, sessionId);
  }

  @Post()
  @HttpCode(202)
  async enqueue(
    @CurrentUser() user: JwtPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) sessionId: string,
    @Body() dto: RegenerateFeedbackDto,
  ) {
    return this.feedbackService.enqueueFeedback(user.userId, sessionId, {
      force: dto.force === true,
    });
  }
}

@Controller({ path: 'kb', version: '1' })
@UseGuards(JwtAuthGuard)
export class KbController {
  constructor(private readonly feedbackService: FeedbackService) {}

  @Post('reindex')
  @HttpCode(202)
  async enqueueReindex(@CurrentUser() user: JwtPrincipal) {
    return this.feedbackService.enqueueReindex(user.userId, user.email);
  }
}
