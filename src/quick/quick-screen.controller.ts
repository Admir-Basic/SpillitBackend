import { Controller, Get, Header, Ip, Param } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Public } from '../auth/decorators.js';
import { RateLimitService } from '../redis/rate-limit.service.js';
import { QuickScreenState } from './quick.schemas.js';
import { QuickGameService } from './quick-game.service.js';

/**
 * TV screen of a quick game (PLAN §3.17) — the web page `/tv/<code>`. No auth, limited per IP; lives beside the other
 * public website endpoints (`/v1/public/*`) but in this module, where the game views are built.
 */
@ApiTags('public')
@Public()
@Controller('public/quick')
export class QuickScreenController {
  constructor(
    private readonly games: QuickGameService,
    private readonly rateLimit: RateLimitService,
  ) {}

  @Get(':code/screen')
  // Polled every ~2 s: the client revalidates with the automatic ETag (unchanged state → 304 without a body).
  @Header('Cache-Control', 'no-cache')
  @ApiOperation({
    operationId: 'getPublicQuickScreen',
    summary: 'Spectator (TV) screen of a quick game with the guest link on: players, current question, results once closed, summary',
  })
  @ApiOkResponse({ standardSchema: QuickScreenState })
  async screen(@Param('code', { schema: z.string().min(4).max(16) }) code: string, @Ip() ip: string): Promise<QuickScreenState> {
    // The page polls from the browser every 2 s (30/min per screen); the code is short, so keep enumeration slow.
    await this.rateLimit.hit(`public:quick-screen:${ip}`, 300, 60);
    return this.games.screenState(code);
  }
}
