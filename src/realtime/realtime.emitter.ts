import { Inject, Injectable, Logger } from '@nestjs/common';
import { Emitter } from '@socket.io/redis-emitter';
import type { Redis } from 'ioredis';
import { REDIS } from '../redis/redis.constants.js';
import { groupRoom, userRoom, type ServerToClientEvents } from './socket-events.js';

type EventName = keyof ServerToClientEvents;
type Payload<E extends EventName> = Parameters<ServerToClientEvents[E]>[0];

/**
 * Emits Socket.IO events through Redis, so the API and the worker emit the same way
 * and every API instance (redis adapter) delivers them. Never throws — realtime is best-effort.
 */
@Injectable()
export class RealtimeEmitter {
  private readonly logger = new Logger(RealtimeEmitter.name);
  private readonly emitter: Emitter<ServerToClientEvents>;

  constructor(@Inject(REDIS) redis: Redis) {
    this.emitter = new Emitter<ServerToClientEvents>(redis);
  }

  toGroup<E extends EventName>(groupId: string, event: E, payload: Payload<E>): void {
    this.emit(groupRoom(groupId), event, payload);
  }

  toUser<E extends EventName>(userId: string, event: E, payload: Payload<E>): void {
    this.emit(userRoom(userId), event, payload);
  }

  /** A member left or was kicked: their sockets stop receiving the group's events. */
  leaveGroup(userId: string, groupId: string): void {
    try {
      this.emitter.in(userRoom(userId)).socketsLeave(groupRoom(groupId));
    } catch (err) {
      this.logger.warn(`socketsLeave failed: ${(err as Error).message}`);
    }
  }

  private emit<E extends EventName>(room: string, event: E, payload: Payload<E>): void {
    try {
      // The emitter's typed signature is variadic; one payload object per event.
      const op = this.emitter.to(room);
      (op.emit as (ev: string, data: unknown) => boolean).call(op, event, payload);
    } catch (err) {
      this.logger.warn(`emit ${event} failed: ${(err as Error).message}`);
    }
  }
}
