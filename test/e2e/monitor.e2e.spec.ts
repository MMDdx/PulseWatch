import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { ThrottlerGuard } from "@nestjs/throttler";
import { Test } from "@nestjs/testing";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import request from "supertest";

import { AppModule } from "../../src/app.module.js";
import { PrismaService } from "../../src/prisma/prisma.service.js";
import { NotificationsService } from "../../src/notifications/notifications.service.js";
import { MonitorQueueService } from "../../src/monitor/monitor-queue.service.js";

describe("Monitor E2E tests", () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;

  let organizationId = "";
  let otherOrganizationId = "";
  let monitorId = "";
  let otherMonitorId = "";

  let ownerToken = "";
  let adminToken = "";
  let memberToken = "";
  let outsiderToken = "";

  const userIds: string[] = [];
  const organizationIds: string[] = [];

  const suffix = randomUUID();

  const basePath = () => `/organizations/${organizationId}/monitors`;

  const monitorPath = () => `${basePath()}/${monitorId}`;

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

    const owner = await createTestUser("monitor-owner");
    const admin = await createTestUser("monitor-admin");
    const member = await createTestUser("monitor-member");
    const outsider = await createTestUser("monitor-outsider");

    const organization = await prisma!.organization.create({
      data: {
        name: "Monitor E2E Organization",
        slug: `monitor-e2e-${suffix}`,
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
          userId: admin.id,
          role: "ADMIN",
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

    adminToken = await jwtService.signAsync({
      sub: admin.id,
      email: admin.email,
    });

    memberToken = await jwtService.signAsync({
      sub: member.id,
      email: member.email,
    });

    outsiderToken = await jwtService.signAsync({
      sub: outsider.id,
      email: outsider.email,
    });

    // Create a second organization and monitor to test isolation.
    const otherOrganization = await prisma!.organization.create({
      data: {
        name: "Another E2E Organization",
        slug: `other-monitor-e2e-${suffix}`,
      },
    });

    otherOrganizationId = otherOrganization.id;
    organizationIds.push(otherOrganization.id);

    const otherMonitor = await prisma!.monitor.create({
      data: {
        organizationId: otherOrganizationId,
        name: "Other organization's monitor",
        url: "https://example.org/health",
        status: "ACTIVE",
      },
    });

    otherMonitorId = otherMonitor.id;
  });

  afterAll(async () => {
    try {
      if (prisma && organizationIds.length > 0) {
        // Organization deletion cascades to monitors, checks and incidents.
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
    const response = await request(app!.getHttpServer()).get(basePath());

    expect(response.status).toBe(401);
  });

  test("owner should be able to create a monitor", async () => {
    const response = await request(app!.getHttpServer())
      .post(basePath())
      .set(withAuth(ownerToken))
      .send({
        name: "Primary API",
        url: "https://example.com/health",
        intervalSeconds: 30,
        timeoutSeconds: 5,
      });

    expect(response.status).toBe(201);

    expect(response.body).toMatchObject({
      name: "Primary API",
      url: "https://example.com/health",
      organizationId,
      intervalSeconds: 30,
      timeoutSeconds: 5,
      status: "PAUSED",
    });

    expect(response.body.id).toBeDefined();

    monitorId = response.body.id;
  });

  test("admin should also be able to create a monitor", async () => {
    const response = await request(app!.getHttpServer())
      .post(basePath())
      .set(withAuth(adminToken))
      .send({
        name: "Admin-created API",
        url: "https://example.org/health",
      });

    expect(response.status).toBe(201);
    expect(response.body.name).toBe("Admin-created API");
  });

  test("regular member should not be able to create a monitor", async () => {
    const response = await request(app!.getHttpServer())
      .post(basePath())
      .set(withAuth(memberToken))
      .send({
        name: "Unauthorized monitor",
        url: "https://example.com",
      });

    expect(response.status).toBe(403);
  });

  test("owner and member should be able to list monitors", async () => {
    const ownerResponse = await request(app!.getHttpServer())
      .get(basePath())
      .set(withAuth(ownerToken));

    const memberResponse = await request(app!.getHttpServer())
      .get(basePath())
      .set(withAuth(memberToken));

    expect(ownerResponse.status).toBe(200);
    expect(memberResponse.status).toBe(200);

    expect(
      ownerResponse.body.some(
        (monitor: { id: string }) => monitor.id === monitorId,
      ),
    ).toBe(true);

    expect(
      memberResponse.body.some(
        (monitor: { id: string }) => monitor.id === monitorId,
      ),
    ).toBe(true);
  });

  test("non-member should not be able to list monitors", async () => {
    const response = await request(app!.getHttpServer())
      .get(basePath())
      .set(withAuth(outsiderToken));

    expect(response.status).toBe(403);
  });

  test("organization member should be able to get a monitor", async () => {
    const response = await request(app!.getHttpServer())
      .get(monitorPath())
      .set(withAuth(memberToken));

    expect(response.status).toBe(200);
    expect(response.body.id).toBe(monitorId);
  });

  test("non-member should not be able to get a monitor", async () => {
    const response = await request(app!.getHttpServer())
      .get(monitorPath())
      .set(withAuth(outsiderToken));

    expect(response.status).toBe(403);
  });

  test("should return 404 for a monitor that does not exist", async () => {
    const response = await request(app!.getHttpServer())
      .get(`${basePath()}/${randomUUID()}`)
      .set(withAuth(ownerToken));

    expect(response.status).toBe(404);
  });

  test("owner should be able to update a monitor", async () => {
    const response = await request(app!.getHttpServer())
      .patch(monitorPath())
      .set(withAuth(ownerToken))
      .send({
        name: "Updated Primary API",
        intervalSeconds: 45,
        timeoutSeconds: 8,
      });

    expect(response.status).toBe(200);

    expect(response.body).toMatchObject({
      name: "Updated Primary API",
      intervalSeconds: 45,
      timeoutSeconds: 8,
    });
  });

  test("regular member should not be able to update a monitor", async () => {
    const response = await request(app!.getHttpServer())
      .patch(monitorPath())
      .set(withAuth(memberToken))
      .send({
        name: "Unauthorized update",
      });

    expect(response.status).toBe(403);
  });

  test("should reject an invalid monitor update", async () => {
    const response = await request(app!.getHttpServer())
      .patch(monitorPath())
      .set(withAuth(ownerToken))
      .send({
        intervalSeconds: 2,
      });

    expect(response.status).toBe(400);
  });

  test("owner should be able to pause a monitor", async () => {
    const response = await request(app!.getHttpServer())
      .post(`${monitorPath()}/pause`)
      .set(withAuth(ownerToken));

    expect(response.status).toBe(201);
    expect(response.body.status).toBe("PAUSED");
  });

  test("regular member should not be able to pause a monitor", async () => {
    const response = await request(app!.getHttpServer())
      .post(`${monitorPath()}/pause`)
      .set(withAuth(memberToken));

    expect(response.status).toBe(403);
  });

  test("owner should be able to resume a monitor", async () => {
    const response = await request(app!.getHttpServer())
      .post(`${monitorPath()}/resume`)
      .set(withAuth(ownerToken));

    expect(response.status).toBe(201);
    expect(response.body.status).toBe("ACTIVE");
  });

  test("regular member should not be able to resume a monitor", async () => {
    const response = await request(app!.getHttpServer())
      .post(`${monitorPath()}/resume`)
      .set(withAuth(memberToken));

    expect(response.status).toBe(403);
  });

  test("member should be able to read paginated monitor checks", async () => {
    await prisma!.monitorCheck.createMany({
      data: [
        {
          monitorId,
          status: "SUCCESS",
          statusCode: 200,
          responseTime: 100,
          checkedAt: new Date(Date.now() - 3000),
        },
        {
          monitorId,
          status: "SUCCESS",
          statusCode: 200,
          responseTime: 200,
          checkedAt: new Date(Date.now() - 2000),
        },
        {
          monitorId,
          status: "FAILURE",
          statusCode: 500,
          responseTime: 300,
          checkedAt: new Date(Date.now() - 1000),
        },
      ],
    });

    const response = await request(app!.getHttpServer())
      .get(`${monitorPath()}/checks`)
      .query({
        page: 1,
        limit: 2,
      })
      .set(withAuth(memberToken));

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(2);
    expect(response.body.total).toBe(3);
    expect(response.body.limit).toBe(2);
    expect(response.body.totalPages).toBe(2);
  });

  test("should reject invalid monitor check pagination", async () => {
    const response = await request(app!.getHttpServer())
      .get(`${monitorPath()}/checks`)
      .query({
        page: 0,
        limit: 2,
      })
      .set(withAuth(memberToken));

    expect(response.status).toBe(400);
  });

  test("member should be able to read monitor statistics", async () => {
    const response = await request(app!.getHttpServer())
      .get(`${monitorPath()}/stats`)
      .query({
        period: "24h",
      })
      .set(withAuth(memberToken));

    expect(response.status).toBe(200);

    expect(response.body).toMatchObject({
      period: "24h",
      totalChecks: 3,
      successfulChecks: 2,
      failedChecks: 1,
      averageResponseTime: 150,
    });

    expect(response.body.uptimePercentage).toBeCloseTo(66.6667, 3);
  });

  test("should reject an invalid statistics period", async () => {
    const response = await request(app!.getHttpServer())
      .get(`${monitorPath()}/stats`)
      .query({
        period: "30d",
      })
      .set(withAuth(memberToken));

    expect(response.status).toBe(400);
  });

  test("should prevent access to another organization's monitor", async () => {
    const pauseResponse = await request(app!.getHttpServer())
      .post(`${basePath()}/${otherMonitorId}/pause`)
      .set(withAuth(ownerToken));

    const resumeResponse = await request(app!.getHttpServer())
      .post(`${basePath()}/${otherMonitorId}/resume`)
      .set(withAuth(ownerToken));

    const statsResponse = await request(app!.getHttpServer())
      .get(`${basePath()}/${otherMonitorId}/stats`)
      .set(withAuth(ownerToken));

    expect(pauseResponse.status).toBe(404);
    expect(resumeResponse.status).toBe(404);
    expect(statsResponse.status).toBe(404);

    const otherMonitor = await prisma!.monitor.findUnique({
      where: {
        id: otherMonitorId,
      },
    });

    expect(otherMonitor?.status).toBe("ACTIVE");
  });

  test("regular member should not be able to delete a monitor", async () => {
    const response = await request(app!.getHttpServer())
      .delete(monitorPath())
      .set(withAuth(memberToken));

    expect(response.status).toBe(403);
  });

  test("owner should be able to delete a monitor", async () => {
    const response = await request(app!.getHttpServer())
      .delete(monitorPath())
      .set(withAuth(ownerToken));

    expect(response.status).toBe(200);
    expect(response.body.id).toBe(monitorId);

    const deletedMonitor = await prisma!.monitor.findUnique({
      where: {
        id: monitorId,
      },
    });

    expect(deletedMonitor).toBeNull();
  });

  test("should not expose the queue-test endpoint", async () => {
    const response = await request(app!.getHttpServer())
      .post(`${basePath()}/queue-test`)
      .set(withAuth(outsiderToken))
      .send({
        monitorId: otherMonitorId,
      });

    expect(response.status).toBe(404);
  });

  test("member should be able to read monitor time-series data", async () => {
    const timeseriesMonitor = await prisma!.monitor.create({
      data: {
        organizationId,
        name: "Timeseries Test API",
        url: "https://example.com/timeseries",
        status: "ACTIVE",
      },
    });

    const now = Date.now();

    await prisma!.monitorCheck.createMany({
      data: [
        {
          monitorId: timeseriesMonitor.id,
          status: "SUCCESS",
          statusCode: 200,
          responseTime: 100,
          checkedAt: new Date(now - 20 * 60 * 1000),
        },
        {
          monitorId: timeseriesMonitor.id,
          status: "SUCCESS",
          statusCode: 200,
          responseTime: 200,
          checkedAt: new Date(now - 15 * 60 * 1000),
        },
        {
          monitorId: timeseriesMonitor.id,
          status: "FAILURE",
          statusCode: 500,
          responseTime: 300,
          checkedAt: new Date(now - 10 * 60 * 1000),
        },
        {
          monitorId: timeseriesMonitor.id,
          status: "TIMEOUT",
          responseTime: 400,
          checkedAt: new Date(now - 5 * 60 * 1000),
        },
      ],
    });

    const response = await request(app!.getHttpServer())
      .get(`${basePath()}/${timeseriesMonitor.id}/timeseries`)
      .query({ period: "1h" })
      .set(withAuth(memberToken));

    expect(response.status).toBe(200);

    expect(response.body).toMatchObject({
      period: "1h",
      bucketSeconds: 60,
    });

    expect(response.body.points.length).toBeGreaterThan(0);

    const totalChecks = response.body.points.reduce(
      (sum: number, point: { checks: number }) => sum + point.checks,
      0,
    );

    const totalFailures = response.body.points.reduce(
      (sum: number, point: { failed: number }) => sum + point.failed,
      0,
    );

    expect(totalChecks).toBe(4);
    expect(totalFailures).toBe(2);

    expect(
      response.body.points.some(
        (point: { averageResponseTime: number | null }) =>
          point.averageResponseTime === 100 ||
          point.averageResponseTime === 200,
      ),
    ).toBe(true);
  });

  test("should return the correct bucket size for each period", async () => {
    // Create a dedicated monitor for this test.
    const testMonitor = await prisma!.monitor.create({
      data: {
        organizationId,
        name: "Timeseries Bucket Test API",
        url: "https://example.com/timeseries-bucket",
        status: "ACTIVE",
      },
    });

    const periods = [
      { period: "1h", bucketSeconds: 60 },
      { period: "24h", bucketSeconds: 900 },
      { period: "7d", bucketSeconds: 7200 },
    ] as const;

    for (const item of periods) {
      const response = await request(app!.getHttpServer())
        .get(`${basePath()}/${testMonitor.id}/timeseries`)
        .query({ period: item.period })
        .set(withAuth(memberToken));

      expect(response.status).toBe(200);
      expect(response.body.period).toBe(item.period);
      expect(response.body.bucketSeconds).toBe(item.bucketSeconds);
    }
  });

  test("should reject an invalid time-series period", async () => {
    const response = await request(app!.getHttpServer())
      .get(`${monitorPath()}/timeseries`)
      .query({ period: "30d" })
      .set(withAuth(memberToken));

    expect(response.status).toBe(400);
  });
  test("should prevent access to another organization's monitor time-series", async () => {
    const response = await request(app!.getHttpServer())
      .get(`${basePath()}/${otherMonitorId}/timeseries`)
      .query({ period: "24h" })
      .set(withAuth(ownerToken));

    expect(response.status).toBe(404);
  });
});
