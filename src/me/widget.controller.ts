import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, type AuthUser } from '../auth/decorators.js';
import { MyWidget } from './widget.schemas.js';
import { WidgetService } from './widget.service.js';

@ApiTags('me')
@ApiBearerAuth()
@Controller('me/widget')
export class WidgetController {
  constructor(private readonly widget: WidgetService) {}

  @Get()
  @ApiOperation({
    operationId: 'getMyWidget',
    summary: 'Home-screen widget: my groups with the state of the question of the day (no options, results or other members)',
  })
  @ApiOkResponse({ standardSchema: MyWidget })
  get(@CurrentUser() user: AuthUser): Promise<MyWidget> {
    return this.widget.get(user.userId);
  }
}
