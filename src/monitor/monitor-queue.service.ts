import { Injectable } from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import {Queue} from "bullmq"

@Injectable()
export class MonitorQueueService {
  constructor(
    @InjectQueue("monitor-checks") private readonly monitorQueue: Queue,
  ) {}

  async monitorScheduleCheck(monitorId: string, intervalSeconds: number) {
    return this.monitorQueue.upsertJobScheduler(
      `monitor-${monitorId}`,
      {
        every: intervalSeconds * 1000,
      },
      {
        name: "check-monitor",
        data: { monitorId },
        opts: {
          attempts: 3,
          backoff: {
            type: "exponential",
            delay: 1000,
          },
        },
      },
    );
  }

  async removeMonitorCheck(monitorId: string): Promise<boolean> {
    const schedulerId = `monitor-${monitorId}`;

    const removed = await this.monitorQueue.removeJobScheduler(schedulerId);

    console.log(`Scheduler removal result: ${removed}`);

    return removed;
  }

  async enqueueManualCheck(monitorId: string) {
    return this.monitorQueue.add(
      "check-monitor",
      { monitorId },
      {
        jobId: `manual-${monitorId}-${Date.now()}`,

        attempts: 3,

        backoff: {
          type: "exponential",
          delay: 1000,
        },

        removeOnComplete: true,
        removeOnFail: 100,
      },
    );
  }
}