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

describe("Manual Monitor Check E2E tests", () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;

  let organizationId = "";
  let otherOrganizationId = "";

  let activeMonitorId = "";
  let pausedMonitorId = "";
  let otherMonitorId = "";

  let ownerToken = "";
  let adminToken = "";
  let memberToken = "";
  let outsiderToken = "";

  const userIds: string[] = [];
  const organizationIds: string[] = [];

  const queuedMonitorIds: string[] = [];

  const suffix = randomUUID();

  const basePath = () => `/organizations/${organizationId}/monitors`;

  const manualCheckPath = (monitorId: string) =>
    `${basePath()}/${monitorId}/check`;

  const withAuth = (token: string) => ({
    Authorization: `Bearer ${token}`,
  });

  beforeAll(async () => {
    const queueMock = {
      addMonitorCheck: async () => undefined,
      monitorScheduleCheck: async () => undefined,
      removeMonitorCheck: async () => true,

      enqueueManualCheck: async (monitorId: string) => {
        queuedMonitorIds.push(monitorId);

        return {
          id: `manual-${monitorId}`,
        };
      },
    };

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(NotificationsService)
      .useValue({
        sendEmail: async () => undefined,
      })
      .overrideProvider(MonitorQueueService)
      .useValue(queueMock)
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

    const owner = await createTestUser("manual-check-owner");
    const admin = await createTestUser("manual-check-admin");
    const member = await createTestUser("manual-check-member");
    const outsider = await createTestUser("manual-check-outsider");

    const organization = await prisma!.organization.create({
      data: {
        name: "Manual Check E2E Organization",
        slug: `manual-check-e2e-${suffix}`,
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

    // Active monitor.
    const activeMonitor = await prisma!.monitor.create({
      data: {
        organizationId,
        name: "Active API",
        url: "https://example.com/health",
        status: "ACTIVE",
      },
    });

    activeMonitorId = activeMonitor.id;

    // Paused monitor.
    const pausedMonitor = await prisma!.monitor.create({
      data: {
        organizationId,
        name: "Paused API",
        url: "https://example.com/paused",
        status: "PAUSED",
      },
    });

    pausedMonitorId = pausedMonitor.id;

    // A monitor in another organization.
    const otherOrganization = await prisma!.organization.create({
      data: {
        name: "Other Manual Check Organization",
        slug: `other-manual-check-${suffix}`,
      },
    });

    otherOrganizationId = otherOrganization.id;
    organizationIds.push(otherOrganizationId);

    const otherMonitor = await prisma!.monitor.create({
      data: {
        organizationId: otherOrganizationId,
        name: "Other Organization API",
        url: "https://example.org/health",
        status: "ACTIVE",
      },
    });

    otherMonitorId = otherMonitor.id;
  });

  afterAll(async () => {
    try {
      if (prisma && organizationIds.length > 0) {
        // Organization deletion cascades to monitors and related records.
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
    const response = await request(app!.getHttpServer()).post(
      manualCheckPath(activeMonitorId),
    );

    expect(response.status).toBe(401);
  });

  test("owner should be able to trigger a manual check", async () => {
    const response = await request(app!.getHttpServer())
      .post(manualCheckPath(activeMonitorId))
      .set(withAuth(ownerToken));

    expect(response.status).toBe(202);

    expect(response.body).toMatchObject({
      message: "Manual check queued successfully.",
      monitorId: activeMonitorId,
      jobId: `manual-${activeMonitorId}`,
    });

    expect(queuedMonitorIds).toContain(activeMonitorId);
  });

  test("admin should be able to trigger a manual check", async () => {
    const previousQueueCount = queuedMonitorIds.length;

    const response = await request(app!.getHttpServer())
      .post(manualCheckPath(activeMonitorId))
      .set(withAuth(adminToken));

    expect(response.status).toBe(202);

    expect(queuedMonitorIds).toHaveLength(previousQueueCount + 1);
    expect(queuedMonitorIds.at(-1)).toBe(activeMonitorId);
  });

  test("regular member should not be able to trigger a manual check", async () => {
    const previousQueueCount = queuedMonitorIds.length;

    const response = await request(app!.getHttpServer())
      .post(manualCheckPath(activeMonitorId))
      .set(withAuth(memberToken));

    expect(response.status).toBe(403);

    // No job should have been queued.
    expect(queuedMonitorIds).toHaveLength(previousQueueCount);
  });

  test("non-member should not be able to trigger a manual check", async () => {
    const previousQueueCount = queuedMonitorIds.length;

    const response = await request(app!.getHttpServer())
      .post(manualCheckPath(activeMonitorId))
      .set(withAuth(outsiderToken));

    expect(response.status).toBe(403);

    expect(queuedMonitorIds).toHaveLength(previousQueueCount);
  });

  test("should not allow manual checks on paused monitors", async () => {
    const previousQueueCount = queuedMonitorIds.length;

    const response = await request(app!.getHttpServer())
      .post(manualCheckPath(pausedMonitorId))
      .set(withAuth(ownerToken));

    expect(response.status).toBe(409);

    expect(queuedMonitorIds).toHaveLength(previousQueueCount);
  });

  test("should return 404 for a nonexistent monitor", async () => {
    const previousQueueCount = queuedMonitorIds.length;

    const response = await request(app!.getHttpServer())
      .post(manualCheckPath(randomUUID()))
      .set(withAuth(ownerToken));

    expect(response.status).toBe(404);

    expect(queuedMonitorIds).toHaveLength(previousQueueCount);
  });

  test("should not allow accessing another organization's monitor", async () => {
    const previousQueueCount = queuedMonitorIds.length;

    const response = await request(app!.getHttpServer())
      .post(manualCheckPath(otherMonitorId))
      .set(withAuth(ownerToken));

    expect(response.status).toBe(404);

    expect(queuedMonitorIds).toHaveLength(previousQueueCount);
  });
});
