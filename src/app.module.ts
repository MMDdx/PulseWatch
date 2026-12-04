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
      useFactory: (configService: ConfigService) => {
        const redisUrl = configService.get<string>("REDIS_URL");

        if (redisUrl) {
          const url = new URL(redisUrl);

          const database =
            url.pathname.length > 1 ? Number(url.pathname.slice(1)) : undefined;

          if (database !== undefined && !Number.isInteger(database)) {
            throw new Error("Invalid Redis database in REDIS_URL");
          }

          return {
            connection: {
              host: url.hostname,
              port: url.port ? Number(url.port) : 6379,
              ...(url.username
                ? { username: decodeURIComponent(url.username) }
                : {}),
              ...(url.password
                ? { password: decodeURIComponent(url.password) }
                : {}),
              ...(url.protocol === "rediss:" ? { tls: {} } : {}),
              ...(database !== undefined ? { db: database } : {}),
            },
          };
        }

        return {
          connection: {
            host: configService.get<string>("REDIS_HOST", "127.0.0.1"),
            port: Number(configService.get<string>("REDIS_PORT", "6379")),
            username: configService.get<string>("REDIS_USERNAME") || undefined,
            password: configService.get<string>("REDIS_PASSWORD") || undefined,
            ...(configService.get<string>("REDIS_TLS") === "true"
              ? { tls: {} }
              : {}),
          },
        };
      },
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
