import { Module, ServiceUnavailableException } from "@nestjs/common";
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
import { isIP } from 'node:net';
import { MonitorQueueModule } from './monitor/monitor-queue.module.js';
import { createBullConnectionOptions } from './queue/bullmq-connection-options.js';
import { MonitorWorkerModule } from "./monitor/monitor-worker.module.js";
import { DashboardModule } from './dashboard/dashboard.module.js';

@Module({
  imports: [
    AuthModule,
    UserModule,
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: process.env.NODE_ENV === "test" ? ".env.test" : ".env",
    }),
    PrismaModule,
    OrganizationModule,
    MonitorModule,

    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: createBullConnectionOptions,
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

            getTracker: async (req: Record<string, any>) => {
              if (process.env.RENDER === "true") {
                const clientIp = req.headers["cf-connecting-ip"];

                if (typeof clientIp !== "string" || !isIP(clientIp.trim())) {
                  throw new ServiceUnavailableException(
                    "Unable to determine client IP.",
                  );
                }

                return clientIp.trim();
              }

              return req.ip ?? "unknown";
            },
          },
        ],
        storage,
      }),
    }),
    MonitorQueueModule,
    MonitorWorkerModule,
    DashboardModule,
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
