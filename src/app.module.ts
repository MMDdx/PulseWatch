import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuthModule } from './auth/auth.module.js';
import { UserModule } from "./user/user.module.js";
import { ConfigModule, ConfigService } from "@nestjs/config";
import {PrismaModule} from "./prisma/prisma.module.js";
import { OrganizationModule } from './organization/organization.module.js';
import { MonitorModule } from './monitor/monitor.module.js';
import {BullModule} from "@nestjs/bullmq";
import { createConnection } from "net";
import { NotificationsModule } from './notifications/notifications.module.js';
import { IncidentModule } from './incident/incident.module.js';
import { CommonModule } from "./common/common.module.js";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { RedisThrottlerStorage } from "./rate-limiting/redis-throttler-storage.js";
import { RateLimitStorageModule } from "./rate-limiting/rate-limit-storage.module.js";

@Module({
  imports: [
    AuthModule,
    UserModule,
    ConfigModule.forRoot({
      envFilePath: [".env"],
      isGlobal: true,
    }),
    PrismaModule,
    OrganizationModule,
    MonitorModule,
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        connection: {
          host: configService.get<string>("REDIS_HOST", "127.0.0.1"),
          port: configService.get<string>("REDIS_PORT", "6379"),
        },
      }),
    }),
    NotificationsModule,
    IncidentModule,
    CommonModule,
    ThrottlerModule.forRootAsync({
      imports: [RateLimitStorageModule],
      inject: [RedisThrottlerStorage],
      useFactory: (storage: RedisThrottlerStorage) => ({
        throttlers: [
          {
            ttl: 60_000,
            limit: 100,
          },
        ],
        storage,
      }),
    }),
  ],

  controllers: [AppController],
  providers: [
    AppService,
    ThrottlerGuard,
    {
      provide: APP_GUARD,
      useExisting: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
