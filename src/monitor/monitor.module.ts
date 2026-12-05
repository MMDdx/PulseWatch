import { Module } from "@nestjs/common";

import { MonitorController } from "./monitor.controller.js";
import { MonitorService } from "./monitor.service.js";
import { CommonModule } from "../common/common.module.js";

import { MonitorCoreModule } from "./monitor-core.module.js";
import { MonitorQueueModule } from "./monitor-queue.module.js";

@Module({
  controllers: [MonitorController],
  providers: [MonitorService],
  imports: [MonitorCoreModule, MonitorQueueModule, CommonModule],
})
export class MonitorModule {}
