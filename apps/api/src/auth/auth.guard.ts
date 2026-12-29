import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { AuthService, type AuthUser } from './auth.service.js';

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
}

export const SESSION_COOKIE_NAME = 'appsentinel_session';

export function extractSessionToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookies = (req as Request & { cookies?: Record<string, string> }).cookies;
  if (cookies && cookies[SESSION_COOKIE_NAME]) {
    return cookies[SESSION_COOKIE_NAME];
  }
  return undefined;
}

@Injectable()
export class SessionAuthGuard implements CanActivate {
  constructor(private readonly authService: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = extractSessionToken(req);
    const user = await this.authService.resolveSession(token);
    if (!user) {
      throw new UnauthorizedException({
        dimension: 'identity_role',
        code: 'UNAUTHENTICATED',
        message: 'Valid authentication session required.',
        recommendedAction: 'Sign in or supply a valid scoped Bearer token.',
      });
    }
    req.user = user;
    return true;
  }
}
