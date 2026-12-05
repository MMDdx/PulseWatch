import { Module } from "@nestjs/common";
import { BullModule } from "@nestjs/bullmq";

import { MonitorQueueService } from "./monitor-queue.service.js";

@Module({
  imports: [
    BullModule.registerQueue({
      name: "monitor-checks",
    }),
  ],
  providers: [MonitorQueueService],
  exports: [MonitorQueueService],
})
export class MonitorQueueModule {}
