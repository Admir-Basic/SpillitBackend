import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators.js';
import { AppConfigService } from './app-config.service.js';
import { AppConfigResponse } from './app-config.schemas.js';

@ApiTags('config')
@Public()
@Controller('config')
export class AppConfigController {
  constructor(private readonly config: AppConfigService) {}

  @Get()
  @ApiOperation({ operationId: 'getConfig', summary: 'Public runtime config (prices, rewards, limits)' })
  @ApiOkResponse({ standardSchema: AppConfigResponse })
  get(): Promise<AppConfigResponse> {
    return this.config.getPublicConfig();
  }
}
