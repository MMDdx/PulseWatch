import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";
import { CreateMonitorDto } from "./dtos/create-monitor.dto.js";
import { AuthUser } from "../auth/types/auth-user.type.js";
import {UpdateMonitorDto} from "./dtos/update-monitor.dto.js";
import { MonitorCheckService } from './monitor-check.service.js';
import { MonitorCheckerService } from './monitor-checker.service.js';
import { MonitorQueueService } from "./monitor-queue.service.js";
import { GetChecksQueryDto } from './dtos/get-checks-query.dto.js';
import {MonitorStatsQueryDto} from "./dtos/monitor-stats-query.dto.js";
import { OrganizationAccessService } from "../common/organization-access.service.js";

@Injectable()
export class MonitorService {
  constructor(
    private readonly prisma: PrismaService,

    private monitorQueueService: MonitorQueueService,
    private organizationAccessService: OrganizationAccessService,
  ) {}

  async createMonitor(
    organizationId: string,
    createMonitorDto: CreateMonitorDto,
    user: AuthUser,
  ) {
    const { membership } =
      await this.organizationAccessService.getOrganizationWithMembership(
        organizationId,
        user.id,
      );
    this.organizationAccessService.assertOrganizationAdmin(membership);
    return this.prisma.monitor.create({
      data: {
        name: createMonitorDto.name,
        url: createMonitorDto.url,
        timeoutSeconds: createMonitorDto.timeoutSeconds,
        intervalSeconds: createMonitorDto.intervalSeconds,
        organizationId,
      },
    });
  }

  async getAllMonitors(organizationId: string, user: AuthUser) {
    const {} =
      await this.organizationAccessService.getOrganizationWithMembership(
        organizationId,
        user.id,
      );

    return this.prisma.monitor.findMany({
      where: {
        organizationId,
      },
    });
  }

  async getMonitorById(
    monitorId: string,
    organizationId: string,
    user: AuthUser,
  ) {
    const {} =
      await this.organizationAccessService.getOrganizationWithMembership(
        organizationId,
        user.id,
      );

    const monitor = await this.prisma.monitor.findUnique({
      where: {
        id: monitorId,
        organizationId,
      },
    });
    if (!monitor) {
      throw new NotFoundException(`Monitor with id ${monitorId} not found!`);
    }
    return monitor;
  }

  async updateMonitor(
    updateDto: UpdateMonitorDto,
    monitorId: string,
    organizationId: string,
    user: AuthUser,
  ) {
    const { membership } =
      await this.organizationAccessService.getOrganizationWithMembership(
        organizationId,
        user.id,
      );
    this.organizationAccessService.assertOrganizationAdmin(membership);

    const monitor = await this.prisma.monitor.findFirst({
      where: {
        id: monitorId,
        organizationId,
      },
    });

    if (!monitor) {
      throw new NotFoundException("Monitor not found.");
    }

    const currentMonitor = await this.prisma.monitor.update({
      where: {
        id: monitorId,
      },
      data: {
        name: updateDto.name,
        intervalSeconds: updateDto.intervalSeconds,
        timeoutSeconds: updateDto.timeoutSeconds,
      },
    });
    if (currentMonitor.status === "ACTIVE") {
      await this.monitorQueueService.monitorScheduleCheck(
        monitorId,
        currentMonitor.intervalSeconds,
      );
    }

    return currentMonitor;
  }

  async deleteMonitor(
    monitorId: string,
    organizationId: string,
    user: AuthUser,
  ) {
    const { membership } =
      await this.organizationAccessService.getOrganizationWithMembership(
        organizationId,
        user.id,
      );
    this.organizationAccessService.assertOrganizationAdmin(membership);

    const monitor = await this.prisma.monitor.findFirst({
      where: {
        id: monitorId,
        organizationId,
      },
    });
    if (!monitor) {
      throw new NotFoundException("Monitor not found!");
    }

    const currentMonitor = await this.prisma.monitor.delete({
      where: {
        id: monitorId,
      },
    });
    await this.monitorQueueService.removeMonitorCheck(monitorId);
    return currentMonitor;
  }

  async pauseMonitor(
    organizationId: string,
    monitorId: string,
    user: AuthUser,
  ) {
    const { membership } =
      await this.organizationAccessService.getOrganizationWithMembership(
        organizationId,
        user.id,
      );
    this.organizationAccessService.assertOrganizationAdmin(membership);

    await this.assertMonitorBelongsToOrganization(organizationId, monitorId);

    const monitor = await this.prisma.monitor.update({
      where: {
        id: monitorId,
      },
      data: {
        status: "PAUSED",
      },
    });
    await this.monitorQueueService.removeMonitorCheck(monitorId);
    return monitor;
  }

  async resumeMonitor(
    organizationId: string,
    monitorId: string,
    user: AuthUser,
  ) {
    const { membership } =
      await this.organizationAccessService.getOrganizationWithMembership(
        organizationId,
        user.id,
      );
    this.organizationAccessService.assertOrganizationAdmin(membership);

    await this.assertMonitorBelongsToOrganization(organizationId, monitorId);

    const activeMonitor = await this.prisma.monitor.update({
      where: {
        id: monitorId,
      },
      data: {
        status: "ACTIVE",
        consecutiveFailures: 0,
      },
    });
    await this.monitorQueueService.monitorScheduleCheck(
      monitorId,
      activeMonitor.intervalSeconds,
    );
    return activeMonitor;
  }

  async runCheck(organizationId: string, monitorId: string, user: AuthUser) {
    const { membership } =
      await this.organizationAccessService.getOrganizationWithMembership(
        organizationId,
        user.id,
      );

    this.organizationAccessService.assertOrganizationAdmin(membership);

    const monitor = await this.prisma.monitor.findFirst({
      where: {
        id: monitorId,
        organizationId,
      },
      select: {
        id: true,
        status: true,
      },
    });

    if (!monitor) {
      throw new NotFoundException("Monitor not found.");
    }

    if (monitor.status !== "ACTIVE") {
      throw new ConflictException(
        "Cannot run a manual check for a paused monitor. Resume it first.",
      );
    }

    const job = await this.monitorQueueService.enqueueManualCheck(monitorId);

    return {
      message: "Manual check queued successfully.",
      monitorId,
      jobId: job.id?.toString() ?? null,
    };
  }

  async getChecks(
    organizationId: string,
    monitorId: string,
    user: AuthUser,
    query: GetChecksQueryDto,
  ) {
    await this.organizationAccessService.getOrganizationWithMembership(
      organizationId,
      user.id,
    );

    await this.assertMonitorBelongsToOrganization(organizationId, monitorId);

    const monitor = await this.prisma.monitor.findFirst({
      where: {
        id: monitorId,
        organizationId,
      },
      select: {
        id: true,
      },
    });

    if (!monitor) {
      throw new NotFoundException("Monitor not found.");
    }

    const skip = (query.page - 1) * query.limit;

    const [checks, total] = await Promise.all([
      this.prisma.monitorCheck.findMany({
        where: { monitorId: monitor.id },
        orderBy: { checkedAt: "desc" },
        skip,
        take: query.limit,
      }),
      this.prisma.monitorCheck.count({
        where: { monitorId: monitor.id },
      }),
    ]);

    return {
      data: checks,
      total,
      limit: query.limit,
      totalPages: Math.ceil(total / query.limit),
    };
  }

  async getMonitorChecksStats(
    organizationId: string,
    monitorId: string,
    query: MonitorStatsQueryDto,
    user: AuthUser,
  ) {
    await this.organizationAccessService.getOrganizationWithMembership(
      organizationId,
      user.id,
    );

    await this.assertMonitorBelongsToOrganization(organizationId, monitorId);

    const endDate = new Date();
    const startDate = this.getPeriodStartDate(endDate, query.period);

    const [stats] = await this.prisma.$queryRaw<
      {
        totalChecks: number;
        failedChecks: number;
        successfulChecks: number;
        averageResponseTime: number | null;
      }[]
    >`
      SELECT
        COUNT(*)::int AS "totalChecks",
        COUNT(*) FILTER (
      WHERE status IN ('FAILURE', 'TIMEOUT')
    )::int AS "failedChecks",
        COUNT(*) FILTER (
      WHERE status = 'SUCCESS'
    )::int AS "successfulChecks",
        AVG("responseTime") FILTER (
      WHERE status = 'SUCCESS'
    )::float8 AS "averageResponseTime"
      FROM "MonitorCheck"
      WHERE "monitorId" = ${monitorId}
        AND "checkedAt" >= ${startDate}
        AND "checkedAt" < ${endDate}
    `;

    const uptimePercentage =
      stats.totalChecks === 0
        ? null
        : (stats.successfulChecks / stats.totalChecks) * 100;

    return {
      period: query.period,
      totalChecks: stats.totalChecks,
      successfulChecks: stats.successfulChecks,
      failedChecks: stats.failedChecks,
      uptimePercentage,
      averageResponseTime: stats.averageResponseTime,
    };
  }

  private async assertMonitorBelongsToOrganization(
    organizationId: string,
    monitorId: string,
  ): Promise<void> {
    const monitor = await this.prisma.monitor.findFirst({
      where: {
        id: monitorId,
        organizationId,
      },
      select: {
        id: true,
      },
    });

    if (!monitor) {
      throw new NotFoundException("Monitor not found.");
    }
  }

  async getMonitorTimeSeries(
    organizationId: string,
    monitorId: string,
    query: MonitorStatsQueryDto,
    user: AuthUser,
  ) {
    // Verify organization membership.
    await this.organizationAccessService.getOrganizationWithMembership(
      organizationId,
      user.id,
    );

    // Ensure the monitor belongs to this organization.
    await this.assertMonitorBelongsToOrganization(organizationId, monitorId);

    const endDate = new Date();
    const startDate = this.getPeriodStartDate(endDate, query.period);

    const bucketSecondsByPeriod: Record<
      MonitorStatsQueryDto["period"],
      number
    > = {
      "1h": 60,
      "24h": 900,
      "7d": 7200,
    };

    const bucketSeconds = bucketSecondsByPeriod[query.period];

    const points = await this.prisma.$queryRaw<
      {
        bucket: Date;
        averageResponseTime: number | null;
        failed: number;
        checks: number;
      }[]
    >`
      SELECT
        date_bin(
          (${bucketSeconds} * INTERVAL '1 second'),
          "checkedAt",
          TIMESTAMP '2000-01-01 00:00:00'
        ) AS "bucket",

        AVG("responseTime") FILTER (
          WHERE status = 'SUCCESS'
        )::float8 AS "averageResponseTime",

        COUNT(*) FILTER (
          WHERE status IN ('FAILURE', 'TIMEOUT')
        )::int AS "failed",

        COUNT(*)::int AS "checks"

      FROM "MonitorCheck"

      WHERE "monitorId" = ${monitorId}
        AND "checkedAt" >= ${startDate}
        AND "checkedAt" < ${endDate}

      GROUP BY "bucket"
      ORDER BY "bucket" ASC
    `;

    return {
      period: query.period,
      bucketSeconds,
      points: points.map((point) => ({
        ...point,
        bucket: point.bucket.toISOString(),
      })),
    };
  }

  private getPeriodStartDate(
    endDate: Date,
    period: MonitorStatsQueryDto["period"],
  ): Date {
    const durations: Record<MonitorStatsQueryDto["period"], number> = {
      "1h": 60 * 60 * 1000,
      "24h": 24 * 60 * 60 * 1000,
      "7d": 7 * 24 * 60 * 60 * 1000,
    };

    return new Date(endDate.getTime() - durations[period]);
  }
}
