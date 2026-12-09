import { Injectable } from "@nestjs/common";

import { PrismaService } from "../prisma/prisma.service.js";
import type { AuthUser } from "../auth/types/auth-user.type.js";

import { OrganizationAccessService } from "../common/organization-access.service.js";

import { IncidentStatus, MonitorStatus } from "../generated/prisma/enums.js";

@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly organizationAccessService: OrganizationAccessService,
  ) {}

  async getDashboard(organizationId: string, user: AuthUser) {
    // Ensure the user belongs to this organization.
    // All organization roles can access the dashboard.
    await this.organizationAccessService.getOrganizationWithMembership(
      organizationId,
      user.id,
    );

    const [
      totalMonitors,
      activeMonitors,
      pausedMonitors,
      openIncidents,
      monitors,
      incidents,
    ] = await Promise.all([
      // Total monitors
      this.prisma.monitor.count({
        where: { organizationId },
      }),

      // Active monitors
      this.prisma.monitor.count({
        where: {
          organizationId,
          status: MonitorStatus.ACTIVE,
        },
      }),

      // Paused monitors
      this.prisma.monitor.count({
        where: {
          organizationId,
          status: MonitorStatus.PAUSED,
        },
      }),

      // Open and acknowledged incidents
      this.prisma.incident.count({
        where: {
          status: {
            in: [IncidentStatus.OPEN, IncidentStatus.ACKNOWLEDGED],
          },
          monitor: {
            is: { organizationId },
          },
        },
      }),

      // Recently updated monitors with their latest check
      this.prisma.monitor.findMany({
        where: { organizationId },
        orderBy: {
          updatedAt: "desc",
        },
        take: 5,
        select: {
          id: true,
          name: true,
          url: true,
          status: true,
          intervalSeconds: true,
          timeoutSeconds: true,
          consecutiveFailures: true,
          createdAt: true,
          updatedAt: true,

          monitorChecks: {
            take: 1,
            orderBy: {
              checkedAt: "desc",
            },
            select: {
              id: true,
              status: true,
              statusCode: true,
              responseTime: true,
              errorMessage: true,
              checkedAt: true,
            },
          },
        },
      }),

      // Recent incidents
      this.prisma.incident.findMany({
        where: {
          monitor: {
            is: { organizationId },
          },
        },
        orderBy: {
          startedAt: "desc",
        },
        take: 5,
        include: {
          monitor: {
            select: {
              id: true,
              name: true,
              url: true,
            },
          },
        },
      }),
    ]);

    // Convert monitorChecks into a single lastCheck property.
    const recentMonitors = monitors.map(({ monitorChecks, ...monitor }) => ({
      ...monitor,
      lastCheck: monitorChecks[0] ?? null,
    }));

    return {
      summary: {
        totalMonitors,
        activeMonitors,
        pausedMonitors,
        openIncidents,
      },
      recentMonitors,
      recentIncidents: incidents,
    };
  }
}
