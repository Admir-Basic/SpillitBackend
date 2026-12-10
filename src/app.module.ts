import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { env } from './config/env.js';
import { redisConnection } from './worker/queues.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { HealthModule } from './health/health.module.js';
import { AppConfigModule } from './app-config/app-config.module.js';
import { AuthModule } from './auth/auth.module.js';
import { MeModule } from './me/me.module.js';
import { StorageModule } from './storage/storage.module.js';
import { PushModule } from './push/push.module.js';
import { GroupsModule } from './groups/groups.module.js';
import { QuestionsModule } from './questions/questions.module.js';
import { RedisModule } from './redis/redis.module.js';
import { RealtimeModule } from './realtime/realtime.module.js';
import { RealtimeGatewayModule } from './realtime/realtime-gateway.module.js';
import { ChatModule } from './chat/chat.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { EconomyModule } from './economy/economy.module.js';
import { PacksModule } from './packs/packs.module.js';
import { WebhooksModule } from './webhooks/webhooks.module.js';
import { PublicModule } from './public/public.module.js';
import { AdminModule } from './admin/admin.module.js';
import { RecapsApiModule } from './recaps/recaps-api.module.js';
import { AwardsApiModule } from './awards/awards-api.module.js';
import { QuickModule } from './quick/quick.module.js';
import { PhotoModule } from './photo/photo.module.js';
import { AiQuestionsModule } from './ai-questions/ai-questions.module.js';

const isDev = env().NODE_ENV === 'development';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: env().LOG_LEVEL,
        transport: isDev ? { target: 'pino-pretty', options: { singleLine: true } } : undefined,
        redact: ['req.headers.authorization', 'req.headers.cookie'],
      },
    }),
    BullModule.forRoot({ connection: redisConnection() }),
    PrismaModule,
    RedisModule,
    RealtimeModule,
    StorageModule,
    PushModule,
    AuthModule,
    HealthModule,
    AppConfigModule,
    MeModule,
    GroupsModule,
    QuestionsModule,
    ChatModule,
    ReportsModule,
    EconomyModule,
    PacksModule,
    WebhooksModule,
    AdminModule,
    RecapsApiModule,
    AwardsApiModule,
    QuickModule,
    PhotoModule,
    AiQuestionsModule,
    PublicModule,
    RealtimeGatewayModule,
  ],
})
export class AppModule {}
