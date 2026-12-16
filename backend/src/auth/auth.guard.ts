import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { verifyAccessToken } from './token';

interface AuthenticatedRequest {
  headers: { authorization?: string | string[] };
  userId?: string;
}

@Injectable()
export class AuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authorization = request.headers.authorization;
    const match = typeof authorization === 'string' ? authorization.match(/^Bearer ([^\s]+)$/) : null;
    if (!match) {
      throw new UnauthorizedException('A bearer access token is required.');
    }

    request.userId = verifyAccessToken(match[1]);
    return true;
  }
}

export const CurrentUserId = createParamDecorator((_data: unknown, context: ExecutionContext) => {
  const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
  return request.userId;
});
