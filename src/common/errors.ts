import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { z } from 'zod';

/**
 * Machine-readable error codes. Clients map `code` to an i18n string; `message` is for logs/devs only.
 * Body shape: { statusCode, code, message }.
 */
export const ErrorCode = z
  .enum([
    'UNAUTHORIZED',
    'INVALID_REFRESH_TOKEN',
    'SESSION_ENDED',
    'NOT_FOUND',
    'NOT_A_MEMBER',
    'ADMIN_ONLY',
    'GROUP_FULL',
    'ALREADY_MEMBER',
    'REQUEST_PENDING',
    'INVALID_INVITE',
    'INVALID_TIMEZONE',
    'DAILY_TIME_COOLDOWN',
    'ADULT_NOT_ALLOWED',
    'CANNOT_KICK_SELF',
    'QUESTION_NOT_OPEN',
    'QUESTION_CLOSED',
    'ALREADY_ANSWERED',
    'INVALID_CHOICE',
    'INVALID_FILE',
    'STORAGE_DISABLED',
    'RATE_LIMITED',
    'ALREADY_NUDGED',
    'NOTHING_TO_NUDGE',
    'CHAT_LOCKED',
    'MESSAGE_EMPTY',
    'INVALID_GIF',
    'NOT_YOURS',
    'INVALID_REPORT_TARGET',
    'INSUFFICIENT_COINS',
    'GROUP_INACTIVE',
    'PACK_NOT_AVAILABLE',
    'PACK_ACTIVE',
    'PACK_ALREADY_CLAIMED',
    'PACK_AGE_LOCKED',
    'PACK_NEEDS_MEMBERS',
    'TEXT_NOT_ALLOWED',
    'STREAK_NOT_SAVABLE',
    'PROMO_INVALID',
    'PROMO_USED',
    'PROMO_NEEDS_GROUP',
    'AD_LIMIT_REACHED',
    'FEATURE_DISABLED',
    'INVALID_CREDENTIALS',
    'TOTP_REQUIRED',
    'TOTP_INVALID',
    'FORBIDDEN_ROLE',
    'USER_BANNED',
    'ALREADY_EXISTS',
    'INVALID_STATE',
    'IMPORT_INVALID',
    'PACK_ALREADY_OWNED',
    'QUICK_GAME_ACTIVE',
    'QUICK_NOT_PLAYABLE',
    'QUICK_NOT_ENOUGH_PLAYERS',
    'QUICK_QUESTION_OPEN',
    'QUICK_HOT_SEAT_UNAVAILABLE',
    'QUICK_GUESTS_OFF',
    'QUICK_GAME_FULL',
    'NICKNAME_TAKEN',
    'PHOTO_CLOSED',
    'PHOTO_SUBMIT_FIRST',
    'PHOTO_OWN_VOTE',
    'AI_LIMIT_REACHED',
    'AI_GENERATION_FAILED',
    'AI_GENERATION_REJECTED',
    'AI_DRAFT_EXPIRED',
  ])
  .meta({ id: 'ErrorCode' });
export type ErrorCode = z.infer<typeof ErrorCode>;

export const ApiError = z
  .object({ statusCode: z.number().int(), code: ErrorCode, message: z.string() })
  .meta({ id: 'ApiError' });

const body = (code: ErrorCode, message: string) => ({ code, message });

export const badRequest = (code: ErrorCode, message: string) =>
  new BadRequestException(body(code, message));
export const unauthorized = (code: ErrorCode, message: string) =>
  new UnauthorizedException(body(code, message));
export const forbidden = (code: ErrorCode, message: string) =>
  new ForbiddenException(body(code, message));
export const notFound = (message = 'Not found') => new NotFoundException(body('NOT_FOUND', message));
export const conflict = (code: ErrorCode, message: string) =>
  new ConflictException(body(code, message));
