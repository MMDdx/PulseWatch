import { Injectable } from '@nestjs/common';
import { PrismaService } from "../prisma/prisma.service.js";
import type { AuthUser } from "../auth/types/auth-user.type.js";
import { CreateIncidentDto } from "./dtos/create-incident.dto.js";
import { OrganizationAccessService } from "../common/organization-access.service.js";
import { IncidentStatus } from "../generated/prisma/enums.js";

@Injectable()
export class IncidentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly organizationAccessService: OrganizationAccessService,
  ) {}

  async getAllIncidents(organizationId: string, currentUser: AuthUser) {
    await this.organizationAccessService.getOrganizationWithMembership(
      organizationId,
      currentUser.id,
    );

    return this.prisma.incident.findMany({
      where: {
        monitor: {
          is: {
            organizationId,
          },
        },
      },
      include: {
        monitor: {
          select: {
            id: true,
            name: true,
            url: true,
          },
        },
      },

      orderBy: {
        startedAt: "desc",
      },
    });
  }

  async openIncidentForMonitor(monitorId: string, title: string) {
    const existingIncident = await this.prisma.incident.findFirst({
      where: {
        monitorId,
        status: {
          in: [IncidentStatus.OPEN, IncidentStatus.ACKNOWLEDGED],
        },
      },
    });

    if (existingIncident) {
      return existingIncident;
    }

    return this.prisma.incident.create({
      data: {
        monitorId,
        title,
      },
    });
  }

  async resolveIncidentForMonitor(monitorId: string) {
    return this.prisma.incident.updateMany({
      where: {
        monitorId,
        status: {
          in: [IncidentStatus.OPEN, IncidentStatus.ACKNOWLEDGED],
        },
      },
      data: {
        status: IncidentStatus.RESOLVED,
        resolvedAt: new Date(),
      },
    });
  }

  async getIncident(
    organizationId: string,
    incidentId: string,
    currentUser: AuthUser,
  ) {
    await this.organizationAccessService.getOrganizationWithMembership(
      organizationId,
      currentUser.id,
    );

    return this.prisma.incident.findFirst({
      where: {
        id: incidentId,
      },
    });
  }
}
