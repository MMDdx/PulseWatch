import { describe, expect, it, mock } from "bun:test";

import { IncidentService } from "./incident.service.js";
import { IncidentStatus } from "../generated/prisma/enums.js";

function createHarness(existingIncident: unknown = null) {
  const prisma = {
    incident: {
      findFirst: mock(async () => existingIncident),

      create: mock(
        async ({
          data,
        }: {
          data: {
            monitorId: string;
            title: string;
          };
        }) => ({
          id: "incident-1",
          ...data,
          status: IncidentStatus.OPEN,
        }),
      ),

      updateMany: mock(async () => ({
        count: 1,
      })),

      findMany: mock(async () => []),
    },
  };

  const organizationAccessService = {
    getOrganizationWithMembership: mock(async () => ({
      organization: { id: "org-1" },
      membership: { userId: "user-1" },
    })),

    assertOrganizationAdmin: mock(() => undefined),
  };

  const service = new IncidentService(
    prisma as never,
    organizationAccessService as never,
  );

  return {
    service,
    prisma,
    organizationAccessService,
  };
}

describe("IncidentService", () => {
  it("should create an incident when no unresolved incident exists", async () => {
    const h = createHarness();

    const result = await h.service.openIncidentForMonitor(
      "monitor-1",
      "Production API is experiencing downtime",
    );

    expect(h.prisma.incident.findFirst).toHaveBeenCalledTimes(1);

    expect(h.prisma.incident.create).toHaveBeenCalledWith({
      data: {
        monitorId: "monitor-1",
        title: "Production API is experiencing downtime",
      },
    });

    expect(result.status).toBe(IncidentStatus.OPEN);
  });

  it("should not create a duplicate unresolved incident", async () => {
    const existingIncident = {
      id: "incident-existing",
      monitorId: "monitor-1",
      title: "Existing incident",
      status: IncidentStatus.OPEN,
      startedAt: new Date("2026-11-20T10:00:00Z"),
      resolvedAt: null,
      createdAt: new Date("2026-11-20T10:00:00Z"),
      updatedAt: new Date("2026-11-20T10:00:00Z"),
    };

    const h = createHarness(existingIncident);

    const result = await h.service.openIncidentForMonitor(
      "monitor-1",
      "Another incident",
    );

    expect(result).toEqual(existingIncident);

    expect(h.prisma.incident.create).not.toHaveBeenCalled();
  });

  it("should resolve open and acknowledged incidents", async () => {
    const h = createHarness();

    await h.service.resolveIncidentForMonitor("monitor-1");

    expect(h.prisma.incident.updateMany).toHaveBeenCalledTimes(1);

    expect(h.prisma.incident.updateMany).toHaveBeenCalledWith({
      where: {
        monitorId: "monitor-1",
        status: {
          in: [IncidentStatus.OPEN, IncidentStatus.ACKNOWLEDGED],
        },
      },
      data: {
        status: IncidentStatus.RESOLVED,
        resolvedAt: expect.any(Date),
      },
    });
  });

  it("should verify organization membership before listing incidents", async () => {
    const h = createHarness();

    await h.service.getAllIncidents("org-1", {
      id: "user-1",
      email: "user@example.com",
    });

    expect(
      h.organizationAccessService.getOrganizationWithMembership,
    ).toHaveBeenCalledWith("org-1", "user-1");

    expect(h.prisma.incident.findMany).toHaveBeenCalledWith({
      where: {
        monitor: {
          is: {
            organizationId: "org-1",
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
  });
});
