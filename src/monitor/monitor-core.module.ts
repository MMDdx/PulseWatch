import { Module } from "@nestjs/common";

import { PrismaModule } from "../prisma/prisma.module.js";
import { MonitorCheckerService } from "./monitor-checker.service.js";
import { MonitorCheckService } from "./monitor-check.service.js";

@Module({
  imports: [PrismaModule],
  providers: [MonitorCheckerService, MonitorCheckService],
  exports: [MonitorCheckerService, MonitorCheckService],
})
export class MonitorCoreModule {}
