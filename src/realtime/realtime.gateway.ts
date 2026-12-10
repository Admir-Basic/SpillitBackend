import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  type OnGatewayConnection,
} from '@nestjs/websockets';
import type { Socket } from 'socket.io';
import { TokensService } from '../auth/tokens.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { groupRoom, userRoom, type ClientToServerEvents, type ServerToClientEvents } from './socket-events.js';

type ClientSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, { userId?: string }>;

/** Socket.IO entry point (path /socket.io). Auth: `io(url, { auth: { token } })` with the access token. */
@WebSocketGateway({ cors: { origin: true, credentials: true } })
export class RealtimeGateway implements OnGatewayConnection {
  constructor(
    private readonly tokens: TokensService,
    private readonly prisma: PrismaService,
  ) {}

  async handleConnection(client: ClientSocket): Promise<void> {
    const token = (client.handshake.auth as { token?: unknown } | undefined)?.token;
    try {
      if (typeof token !== 'string') throw new Error('no token');
      const { userId } = await this.tokens.verifyAccess(token);
      client.data.userId = userId;
      await client.join(userRoom(userId));
    } catch {
      client.disconnect(true);
    }
  }

  /** Join the group's room — members only. Ack: true on success. */
  @SubscribeMessage('group:subscribe')
  async subscribe(@ConnectedSocket() client: ClientSocket, @MessageBody() groupId: unknown): Promise<boolean> {
    const userId = client.data.userId;
    if (!userId || typeof groupId !== 'string' || !/^[0-9a-f-]{36}$/i.test(groupId)) return false;
    const member = await this.prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId } },
      select: { leftAt: true, group: { select: { deletedAt: true } } },
    });
    if (!member || member.leftAt || member.group.deletedAt) return false;
    await client.join(groupRoom(groupId));
    return true;
  }

  @SubscribeMessage('group:unsubscribe')
  async unsubscribe(@ConnectedSocket() client: ClientSocket, @MessageBody() groupId: unknown): Promise<void> {
    if (typeof groupId === 'string') await client.leave(groupRoom(groupId));
  }

}
