import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';

export interface AuthUser {
  userId: string;
  deviceId: string | null;
}

export const IS_PUBLIC = 'spillit:isPublic';
/** Route doesn't require an access token. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** The authenticated user (set by AuthGuard). */
export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  const req = ctx.switchToHttp().getRequest<{ user: AuthUser }>();
  return req.user;
});
