import { Logger } from "@nestjs/common";
import { Processor, WorkerHost } from "@nestjs/bullmq";
import type { Job } from "bullmq";

import { PrismaService } from "../prisma/prisma.service.js";
import { MonitorCheckerService } from "./monitor-checker.service.js";
import { MonitorCheckService } from "./monitor-check.service.js";
import { MonitorStatus, OrganizationRole } from "../generated/prisma/enums.js";
import { MonitorQueueService } from "./monitor-queue.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { MonitorLockService } from "./monitor-lock.service.js";
import { IncidentService } from "../incident/incident.service.js";

@Processor("monitor-checks")
export class MonitorProcessor extends WorkerHost {
  private readonly logger = new Logger(MonitorProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly monitorCheckerService: MonitorCheckerService,
    private readonly monitorCheckService: MonitorCheckService,
    private readonly monitorQueueService: MonitorQueueService,
    private readonly notificationsService: NotificationsService,
    private readonly monitorLockService: MonitorLockService,
    private readonly incidentService: IncidentService,
  ) {
    super();
  }

  async process(job: Job<{ monitorId: string }>): Promise<void> {
    // 1. Make sure this is the expected job.
    if (job.name !== "check-monitor") {
      this.logger.warn(`Unexpected job name: ${job.name}, jobId=${job.id}`);
      return;
    }

    const { monitorId } = job.data;

    // 2. Find the monitor.
    const initialMonitor = await this.prisma.monitor.findUnique({
      where: { id: monitorId },
    });

    if (!initialMonitor) {
      this.logger.debug(`Monitor not found: monitorId=${monitorId}`);
      return;
    }

    if (initialMonitor.status !== MonitorStatus.ACTIVE) {
      this.logger.debug(`Skipping paused monitor: monitorId=${monitorId}`);
      return;
    }

    // 3. Calculate Redis lock TTL.
    const lockTtlMs = Math.max(
      (initialMonitor.timeoutSeconds + 30) * 1000,
      60000,
    );

    // 4. Acquire the lock.
    const lockToken = await this.monitorLockService.acquire(
      monitorId,
      lockTtlMs,
    );

    if (!lockToken) {
      this.logger.debug(
        `Check skipped because another check is running: monitorId=${monitorId}`,
      );
      return;
    }

    let shouldNotify = false;
    let monitorForNotification: typeof initialMonitor | null = null;

    try {
      // 5. Fetch the monitor again after acquiring the lock.
      const monitor = await this.prisma.monitor.findUnique({
        where: { id: monitorId },
      });

      if (!monitor || monitor.status !== MonitorStatus.ACTIVE) {
        this.logger.debug(
          `Monitor is no longer active. Skipping check: monitorId=${monitorId}`,
        );
        return;
      }

      // 6. Perform HTTP check.
      const result = await this.monitorCheckerService.check(monitor);

      this.logger.debug(
        `Monitor check completed: monitorId=${monitorId}, status=${result.status}`,
      );

      // 7. Save MonitorCheck.
      await this.monitorCheckService.createCheck(monitor.id, result);

      // 8. Update failure counter and determine required actions.
      const outcome = await this.prisma.$transaction(async (tx) => {
        // Successful check: reset consecutive failure counter.
        if (result.status === "SUCCESS") {
          const resetResult = await tx.monitor.updateMany({
            where: {
              id: monitorId,
              status: MonitorStatus.ACTIVE,
            },
            data: {
              consecutiveFailures: 0,
            },
          });

          return {
            shouldNotify: false,
            shouldOpenIncident: false,
            shouldResolveIncident: resetResult.count === 1,
          };
        }

        // Failed check: increment failure counter atomically.
        const incrementResult = await tx.monitor.updateMany({
          where: {
            id: monitorId,
            status: MonitorStatus.ACTIVE,
          },
          data: {
            consecutiveFailures: {
              increment: 1,
            },
          },
        });

        // Monitor may already have been paused.
        if (incrementResult.count === 0) {
          return {
            shouldNotify: false,
            shouldOpenIncident: false,
            shouldResolveIncident: false,
          };
        }

        // Get updated failure count.
        const updatedMonitor = await tx.monitor.findUniqueOrThrow({
          where: { id: monitorId },
          select: {
            consecutiveFailures: true,
          },
        });

        // Pause after six consecutive failures.
        const pauseResult = await tx.monitor.updateMany({
          where: {
            id: monitorId,
            status: MonitorStatus.ACTIVE,
            consecutiveFailures: {
              gte: 6,
            },
          },
          data: {
            status: MonitorStatus.PAUSED,
          },
        });

        return {
          shouldNotify: pauseResult.count === 1,
          shouldOpenIncident: updatedMonitor.consecutiveFailures >= 3,
          shouldResolveIncident: false,
        };
      });

      // 9. Update notification state.
      shouldNotify = outcome.shouldNotify;

      if (shouldNotify) {
        monitorForNotification = monitor;
      }

      // 10. Resolve existing incident after successful check.
      if (outcome.shouldResolveIncident) {
        const resolved =
          await this.incidentService.resolveIncidentForMonitor(monitorId);

        if (resolved.count > 0) {
          this.logger.log(
            `Resolved ${resolved.count} incident(s): monitorId=${monitorId}`,
          );
        }
      }

      // 11. Open an incident after three consecutive failures.
      if (outcome.shouldOpenIncident) {
        await this.incidentService.openIncidentForMonitor(
          monitorId,
          `${monitor.name} is experiencing downtime`,
        );

        this.logger.debug(
          `Incident handling triggered after consecutive failures: monitorId=${monitorId}`,
        );
      }
    } finally {
      // 12. Always attempt to release Redis lock.
      try {
        await this.monitorLockService.release(monitorId, lockToken);
      } catch {
        this.logger.error(
          `Failed to release monitor lock: monitorId=${monitorId}. Redis TTL will eventually expire the lock.`,
        );
      }
    }

    // 13. Notify organization administrators after releasing the lock.
    if (shouldNotify && monitorForNotification) {
      this.logger.warn(
        `Monitor automatically paused after six consecutive failures: monitorId=${monitorId}`,
      );

      // Remove the recurring scheduler.
      try {
        const removed =
          await this.monitorQueueService.removeMonitorCheck(monitorId);

        if (!removed) {
          this.logger.debug(
            `Recurring scheduler was not found: monitorId=${monitorId}`,
          );
        }
      } catch {
        this.logger.error(
          `Failed to remove recurring scheduler: monitorId=${monitorId}`,
        );
      }

      // Find organization administrators.
      const recipients = await this.prisma.organizationMember.findMany({
        where: {
          organizationId: monitorForNotification.organizationId,
          role: {
            in: [OrganizationRole.OWNER, OrganizationRole.ADMIN],
          },
        },
        select: {
          user: {
            select: {
              email: true,
            },
          },
        },
      });

      if (recipients.length === 0) {
        this.logger.debug(
          `No organization administrators found for monitor notification: monitorId=${monitorId}`,
        );
      }

      // Send notifications.
      const results = await Promise.allSettled(
        recipients.map((recipient) =>
          this.notificationsService.sendEmail(
            recipient.user.email,
            "Monitor Automatically Paused",
            `Your monitor "${monitorForNotification.name}" has been automatically paused after 6 consecutive failures.

URL: ${monitorForNotification.url}

Please investigate the issue and resume the monitor when appropriate.`,
          ),
        ),
      );

      const failedCount = results.filter(
        (result) => result.status === "rejected",
      ).length;

      const sentCount = results.length - failedCount;

      // Log notification summary without exposing recipient emails.
      if (failedCount > 0) {
        this.logger.error(
          `Monitor pause notifications completed with failures: monitorId=${monitorId}, sent=${sentCount}, failed=${failedCount}`,
        );
      } else {
        this.logger.log(
          `Monitor pause notifications completed: monitorId=${monitorId}, sent=${sentCount}`,
        );
      }
    }
  }
}
