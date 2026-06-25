import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

import type { JwtPrincipal } from '../auth.types';

interface AuthenticatedRequest extends Request {
  user?: JwtPrincipal;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): JwtPrincipal => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    if (request.user === undefined) {
      throw new Error('Authenticated user is missing from request');
    }

    return request.user;
  },
);
