import { Module } from '@nestjs/common';
import { AiClient, AnthropicAiClient } from './ai-client.js';

/** LLM provider (PLAN §3.15). Tests override `AiClient` with a fake. */
@Module({
  providers: [{ provide: AiClient, useClass: AnthropicAiClient }],
  exports: [AiClient],
})
export class AiClientModule {}
