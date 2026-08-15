import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import type { JwtPrincipal } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ConfirmSessionDto } from './dto/confirm-session.dto';
import { CreateUploadUrlDto } from './dto/create-upload-url.dto';
import { ListSessionsQueryDto } from './dto/list-sessions-query.dto';
import { SessionsService } from './sessions.service';

@Controller({ path: 'sessions', version: '1' })
@UseGuards(JwtAuthGuard)
export class SessionsController {
  constructor(private readonly sessionsService: SessionsService) {}

  @Post('upload-url')
  @Throttle({ upload: {} })
  async createUploadUrl(@CurrentUser() user: JwtPrincipal, @Body() dto: CreateUploadUrlDto) {
    return this.sessionsService.createPending(user.userId, dto);
  }

  @Post()
  @HttpCode(200)
  async confirmUploaded(@CurrentUser() user: JwtPrincipal, @Body() dto: ConfirmSessionDto) {
    return this.sessionsService.confirmUploaded(user.userId, dto.sessionId);
  }

  @Get()
  async listSessions(@CurrentUser() user: JwtPrincipal, @Query() query: ListSessionsQueryDto) {
    return this.sessionsService.listOwnedPage(user.userId, query);
  }

  @Get(':id')
  async getSession(
    @CurrentUser() user: JwtPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) sessionId: string,
  ) {
    return this.sessionsService.getOwnedSession(user.userId, sessionId);
  }
}
