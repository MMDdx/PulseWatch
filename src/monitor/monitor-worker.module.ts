import { Module } from "@nestjs/common";

import { MonitorProcessor } from "./monitor.processor.js";
import { MonitorLockService } from "./monitor-lock.service.js";

import { MonitorCoreModule } from "./monitor-core.module.js";
import { MonitorQueueModule } from "./monitor-queue.module.js";

import { PrismaModule } from "../prisma/prisma.module.js";
import { CommonModule } from "../common/common.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { IncidentModule } from "../incident/incident.module.js";

@Module({
  imports: [
    PrismaModule,
    CommonModule,
    MonitorCoreModule,
    MonitorQueueModule,
    NotificationsModule,
    IncidentModule,
  ],
  providers: [MonitorProcessor, MonitorLockService],
})
export class MonitorWorkerModule {}
