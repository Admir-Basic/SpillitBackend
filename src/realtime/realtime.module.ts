import { Global, Module } from '@nestjs/common';
import { RealtimeEmitter } from './realtime.emitter.js';

/** Emitter only — usable from the API and the worker. The gateway is registered by the API (RealtimeGatewayModule). */
@Global()
@Module({
  providers: [RealtimeEmitter],
  exports: [RealtimeEmitter],
})
export class RealtimeModule {}
