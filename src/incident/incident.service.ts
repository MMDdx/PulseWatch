import { Injectable, NotFoundException } from "@nestjs/common";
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
    incidentId: string,
    organizationId: string,
    user: AuthUser,
  ) {
    // Verify membership before looking up the incident.
    await this.organizationAccessService.getOrganizationWithMembership(
      organizationId,
      user.id,
    );

    const incident = await this.prisma.incident.findFirst({
      where: {
        id: incidentId,
        monitor: {
          is: {
            organizationId,
          },
        },
      },
    });

    if (!incident) {
      throw new NotFoundException("Incident not found.");
    }

    return incident;
  }

  async createIncident(
    organizationId: string,
    dto: CreateIncidentDto,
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
        id: dto.monitorId,
        organizationId,
      },
      select: {
        id: true,
      },
    });

    if (!monitor) {
      throw new NotFoundException("Monitor not found.");
    }

    return this.prisma.incident.create({
      data: {
        monitorId: monitor.id,
        title: dto.title,
        status: "OPEN",
        startedAt: new Date(),
      },
    });
  }

  async acknowledgeIncident(organizationId: string, incidentId: string, currentUser: AuthUser) {
    await this.organizationAccessService.getOrganizationWithMembership(organizationId, currentUser.id);
    const incident = await this.prisma.incident.findFirst({
      where: {
        id: incidentId,
      }
    })
    if (!incident) {
      throw new NotFoundException("Incident not found.");
    }
    return this.prisma.incident.update({
      where:{
        id: incidentId
      }, data:{
        status: "ACKNOWLEDGED"
      }
    })
  }
}
