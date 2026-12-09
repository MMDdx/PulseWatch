import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import request from "supertest";

import { AppModule } from "../../src/app.module.js";
import { PrismaService } from "../../src/prisma/prisma.service.js";
import { NotificationsService } from "../../src/notifications/notifications.service.js";
import { MonitorQueueService } from "../../src/monitor/monitor-queue.service.js";

describe("Dashboard E2E tests", () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;

  let organizationId = "";

  let ownerToken = "";
  let memberToken = "";
  let outsiderToken = "";

  let healthyMonitorId = "";

  const userIds: string[] = [];
  const organizationIds: string[] = [];

  const suffix = randomUUID();

  const dashboardPath = () => `/organizations/${organizationId}/dashboard`;

  const withAuth = (token: string) => ({
    Authorization: `Bearer ${token}`,
  });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(NotificationsService)
      .useValue({
        sendEmail: async () => undefined,
      })
      .overrideProvider(MonitorQueueService)
      .useValue({
        addMonitorCheck: async () => undefined,
        monitorScheduleCheck: async () => undefined,
        removeMonitorCheck: async () => true,
        enqueueManualCheck: async () => ({ id: "test-job" }),
      })
      .compile();

    app = moduleRef.createNestApplication();

    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
      }),
    );

    await app.init();

    prisma = app.get(PrismaService);

    const jwtService = app.get(JwtService, {
      strict: false,
    });

    const createTestUser = async (label: string) => {
      const user = await prisma!.user.create({
        data: {
          email: `${label}-${suffix}@example.test`,
          passwordHash: "unused-test-password-hash",
        },
      });

      userIds.push(user.id);

      return user;
    };

    const owner = await createTestUser("dashboard-owner");
    const member = await createTestUser("dashboard-member");
    const outsider = await createTestUser("dashboard-outsider");

    const organization = await prisma!.organization.create({
      data: {
        name: "Dashboard E2E Organization",
        slug: `dashboard-e2e-${suffix}`,
      },
    });

    organizationId = organization.id;
    organizationIds.push(organization.id);

    await prisma!.organizationMember.createMany({
      data: [
        {
          organizationId,
          userId: owner.id,
          role: "OWNER",
        },
        {
          organizationId,
          userId: member.id,
          role: "MEMBER",
        },
      ],
    });

    ownerToken = await jwtService.signAsync({
      sub: owner.id,
      email: owner.email,
    });

    memberToken = await jwtService.signAsync({
      sub: member.id,
      email: member.email,
    });

    outsiderToken = await jwtService.signAsync({
      sub: outsider.id,
      email: outsider.email,
    });

    // Create three monitors in the organization.

    const healthyMonitor = await prisma!.monitor.create({
      data: {
        organizationId,
        name: "Healthy API",
        url: "https://example.com/health",
        status: "ACTIVE",
      },
    });

    healthyMonitorId = healthyMonitor.id;

    const failingMonitor = await prisma!.monitor.create({
      data: {
        organizationId,
        name: "Failing API",
        url: "https://example.com/failing",
        status: "ACTIVE",
        consecutiveFailures: 3,
      },
    });

    const pausedMonitor = await prisma!.monitor.create({
      data: {
        organizationId,
        name: "Paused API",
        url: "https://example.com/paused",
        status: "PAUSED",
      },
    });

    // Create check history for the healthy monitor.
    await prisma!.monitorCheck.createMany({
      data: [
        {
          monitorId: healthyMonitor.id,
          status: "FAILURE",
          statusCode: 500,
          responseTime: 200,
          checkedAt: new Date("2026-12-01T10:00:00.000Z"),
        },
        {
          monitorId: healthyMonitor.id,
          status: "SUCCESS",
          statusCode: 200,
          responseTime: 120,
          checkedAt: new Date("2026-12-02T10:00:00.000Z"),
        },
      ],
    });

    await prisma!.monitorCheck.create({
      data: {
        monitorId: failingMonitor.id,
        status: "FAILURE",
        statusCode: 503,
        responseTime: 150,
        errorMessage: "Service unavailable",
      },
    });

    // Two unresolved incidents and one resolved incident.
    await prisma!.incident.createMany({
      data: [
        {
          monitorId: failingMonitor.id,
          title: "Failing API is down",
          status: "OPEN",
        },
        {
          monitorId: pausedMonitor.id,
          title: "Paused API incident",
          status: "ACKNOWLEDGED",
        },
        {
          monitorId: healthyMonitor.id,
          title: "Old resolved incident",
          status: "RESOLVED",
          resolvedAt: new Date(),
        },
      ],
    });

    // Create another organization to verify data isolation.
    const otherOrganization = await prisma!.organization.create({
      data: {
        name: "Other Dashboard Organization",
        slug: `other-dashboard-${suffix}`,
      },
    });

    organizationIds.push(otherOrganization.id);

    const otherMonitor = await prisma!.monitor.create({
      data: {
        organizationId: otherOrganization.id,
        name: "Other Organization API",
        url: "https://example.org",
        status: "ACTIVE",
      },
    });

    await prisma!.incident.create({
      data: {
        monitorId: otherMonitor.id,
        title: "Other organization incident",
        status: "OPEN",
      },
    });
  });

  afterAll(async () => {
    try {
      if (prisma && organizationIds.length > 0) {
        // Organization deletion cascades to memberships,
        // monitors, checks, and incidents.
        await prisma.organization.deleteMany({
          where: {
            id: {
              in: organizationIds,
            },
          },
        });
      }

      if (prisma && userIds.length > 0) {
        await prisma.user.deleteMany({
          where: {
            id: {
              in: userIds,
            },
          },
        });
      }
    } finally {
      await app?.close();
    }
  });

  test("should reject requests without a JWT", async () => {
    const response = await request(app!.getHttpServer()).get(dashboardPath());

    expect(response.status).toBe(401);
  });

  test("organization owner should be able to access the dashboard", async () => {
    const response = await request(app!.getHttpServer())
      .get(dashboardPath())
      .set(withAuth(ownerToken));

    expect(response.status).toBe(200);

    expect(response.body).toHaveProperty("summary");
    expect(response.body).toHaveProperty("recentMonitors");
    expect(response.body).toHaveProperty("recentIncidents");
  });

  test("organization member should be able to access the dashboard", async () => {
    const response = await request(app!.getHttpServer())
      .get(dashboardPath())
      .set(withAuth(memberToken));

    expect(response.status).toBe(200);
  });

  test("should return correct dashboard summary", async () => {
    const response = await request(app!.getHttpServer())
      .get(dashboardPath())
      .set(withAuth(ownerToken));

    expect(response.status).toBe(200);

    expect(response.body.summary).toEqual({
      totalMonitors: 3,
      activeMonitors: 2,
      pausedMonitors: 1,
      openIncidents: 2,
    });
  });

  test("should return recent monitors with their latest checks", async () => {
    const response = await request(app!.getHttpServer())
      .get(dashboardPath())
      .set(withAuth(ownerToken));

    expect(response.status).toBe(200);

    expect(response.body.recentMonitors).toHaveLength(3);

    const healthyMonitor = response.body.recentMonitors.find(
      (monitor: { id: string }) => monitor.id === healthyMonitorId,
    );

    expect(healthyMonitor).toBeDefined();

    expect(healthyMonitor.lastCheck).toMatchObject({
      status: "SUCCESS",
      statusCode: 200,
      responseTime: 120,
    });

    expect(healthyMonitor).not.toHaveProperty("monitorChecks");
  });

  test("should return recent incidents with their associated monitors", async () => {
    const response = await request(app!.getHttpServer())
      .get(dashboardPath())
      .set(withAuth(ownerToken));

    expect(response.status).toBe(200);

    expect(response.body.recentIncidents).toHaveLength(3);

    expect(
      response.body.recentIncidents.every(
        (incident: { monitor: unknown }) => incident.monitor !== null,
      ),
    ).toBe(true);
  });

  test("should not expose data from another organization", async () => {
    const response = await request(app!.getHttpServer())
      .get(dashboardPath())
      .set(withAuth(ownerToken));

    expect(response.status).toBe(200);

    expect(response.body.summary.totalMonitors).toBe(3);
    expect(response.body.summary.openIncidents).toBe(2);

    expect(
      response.body.recentMonitors.some(
        (monitor: { name: string }) =>
          monitor.name === "Other Organization API",
      ),
    ).toBe(false);
  });

  test("non-member should not be able to access the dashboard", async () => {
    const response = await request(app!.getHttpServer())
      .get(dashboardPath())
      .set(withAuth(outsiderToken));

    expect(response.status).toBe(403);
  });

  test("should return 404 for a nonexistent organization", async () => {
    const response = await request(app!.getHttpServer())
      .get(`/organizations/${randomUUID()}/dashboard`)
      .set(withAuth(ownerToken));

    expect(response.status).toBe(404);
  });
});
