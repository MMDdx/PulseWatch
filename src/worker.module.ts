import { Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { BullModule } from "@nestjs/bullmq";

import { PrismaModule } from "./prisma/prisma.module.js";
import { MonitorWorkerModule } from "./monitor/monitor-worker.module.js";
import { createBullConnectionOptions } from "./queue/bullmq-connection-options.js";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: process.env.NODE_ENV === "test" ? ".env.test" : ".env",
    }),

    PrismaModule,

    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: createBullConnectionOptions,
    }),

    MonitorWorkerModule,
  ],
})
export class WorkerModule {}
