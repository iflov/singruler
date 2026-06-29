import { Controller, Get, Query, UseGuards } from '@nestjs/common';

import type { JwtPrincipal } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { TrendsQueryDto } from './dto/trends-query.dto';
import { TrendsService } from './trends.service';

@Controller({ path: 'trends', version: '1' })
@UseGuards(JwtAuthGuard)
export class TrendsController {
  constructor(private readonly trendsService: TrendsService) {}

  @Get()
  async getTrend(@CurrentUser() user: JwtPrincipal, @Query() dto: TrendsQueryDto) {
    return this.trendsService.getTrend(user.userId, dto.metric);
  }
}
