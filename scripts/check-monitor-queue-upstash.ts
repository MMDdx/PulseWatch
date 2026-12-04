import { NestFactory } from "@nestjs/core";
import { getQueueToken } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { randomUUID } from "node:crypto";

import { AppModule } from "../src/app.module.js";
import { MonitorQueueService } from "../src/monitor/monitor-queue.service.js";

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule);

  const monitorQueueService = app.get(MonitorQueueService);

  const queue = app.get<Queue>(getQueueToken("monitor-checks"));

  const monitorId = `upstash-smoke-${randomUUID()}`;
  const schedulerId = `monitor-${monitorId}`;

  try {
    console.log("Testing MonitorQueueService with Upstash...");

    // Create a recurring scheduler with a one-hour interval.
    await monitorQueueService.monitorScheduleCheck(monitorId, 3600);

    console.log("Scheduler created!");

    // Verify that the scheduler exists in Redis.
    const scheduler = await queue.getJobScheduler(schedulerId);

    if (!scheduler) {
      throw new Error("Scheduler was not found in Redis.");
    }

    console.log("Scheduler found:", scheduler);

    // Remove the scheduler.
    const removed = await monitorQueueService.removeMonitorCheck(monitorId);

    if (!removed) {
      throw new Error("Failed to remove scheduler.");
    }

    console.log("Scheduler removed successfully!");

    // Verify that it no longer exists.
    const remainingScheduler = await queue.getJobScheduler(schedulerId);

    if (remainingScheduler) {
      throw new Error("Scheduler still exists after removal.");
    }

    console.log("\nMonitorQueueService is working with Upstash!");
  } finally {
    await app.close();
  }
}

await main();
