import { Controller, Get, Headers, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { normalizeLocale } from '../common/i18n.js';
import { GifSearchQuery, GifSearchResponse, GifsService } from './gifs.service.js';

@ApiTags('chat')
@ApiBearerAuth()
@Controller('gifs')
export class GifsController {
  constructor(private readonly gifs: GifsService) {}

  @Get('search')
  @ApiOperation({ operationId: 'searchGifs', summary: 'GIF search (empty q = trending)' })
  @ApiOkResponse({ standardSchema: GifSearchResponse })
  search(
    @Query({ schema: GifSearchQuery }) query: GifSearchQuery,
    @Headers('accept-language') lang?: string,
  ): Promise<GifSearchResponse> {
    return this.gifs.search(query, normalizeLocale(lang));
  }
}
