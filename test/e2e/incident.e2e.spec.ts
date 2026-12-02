import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ThrottlerGuard } from "@nestjs/throttler";
import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import request from "supertest";

import { AppModule } from "../../src/app.module.js";
import { PrismaService } from "../../src/prisma/prisma.service.js";
import { NotificationsService } from "../../src/notifications/notifications.service.js";
import { MonitorQueueService } from "../../src/monitor/monitor-queue.service.js";

describe("Incident E2E tests", () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;

  let organizationId = "";
  let otherOrganizationId = "";

  let monitorId = "";
  let otherMonitorId = "";

  let incidentId = "";
  let otherIncidentId = "";

  let ownerToken = "";
  let adminToken = "";
  let memberToken = "";
  let outsiderToken = "";

  const userIds: string[] = [];
  const organizationIds: string[] = [];
  const incidentIds: string[] = [];

  const suffix = randomUUID();

  const basePath = () => `/incident/${organizationId}`;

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

    const owner = await createTestUser("incident-owner");
    const admin = await createTestUser("incident-admin");
    const member = await createTestUser("incident-member");
    const outsider = await createTestUser("incident-outsider");

    const organization = await prisma!.organization.create({
      data: {
        name: "Incident E2E Organization",
        slug: `incident-e2e-${suffix}`,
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

    const monitor = await prisma!.monitor.create({
      data: {
        organizationId,
        name: "Primary API",
        url: "https://example.com/health",
        type: "HTTP",
        intervalSeconds: 60,
        timeoutSeconds: 10,
        status: "ACTIVE",
      },
    });

    monitorId = monitor.id;

    const incident = await prisma!.incident.create({
      data: {
        monitorId,
        title: "Primary API is down",
        status: "OPEN",
        startedAt: new Date(),
      },
    });

    incidentId = incident.id;
    incidentIds.push(incident.id);

    // Create a second organization and incident for isolation tests.
    const otherOrganization = await prisma!.organization.create({
      data: {
        name: "Other Incident Organization",
        slug: `other-incident-${suffix}`,
      },
    });

    otherOrganizationId = otherOrganization.id;
    organizationIds.push(otherOrganization.id);

    const otherMonitor = await prisma!.monitor.create({
      data: {
        organizationId: otherOrganizationId,
        name: "Other API",
        url: "https://example.org/health",
        type: "HTTP",
        intervalSeconds: 60,
        timeoutSeconds: 10,
        status: "ACTIVE",
      },
    });

    otherMonitorId = otherMonitor.id;

    const otherIncident = await prisma!.incident.create({
      data: {
        monitorId: otherMonitorId,
        title: "Other API is down",
        status: "OPEN",
        startedAt: new Date(),
      },
    });

    otherIncidentId = otherIncident.id;
    incidentIds.push(otherIncident.id);
  });

  afterAll(async () => {
    try {
      if (prisma) {
        if (incidentIds.length > 0) {
          await prisma.incident.deleteMany({
            where: {
              id: {
                in: incidentIds,
              },
            },
          });
        }

        if (organizationIds.length > 0) {
          await prisma.monitor.deleteMany({
            where: {
              organizationId: {
                in: organizationIds,
              },
            },
          });

          await prisma.organizationMember.deleteMany({
            where: {
              organizationId: {
                in: organizationIds,
              },
            },
          });

          await prisma.organization.deleteMany({
            where: {
              id: {
                in: organizationIds,
              },
            },
          });
        }

        if (userIds.length > 0) {
          await prisma.user.deleteMany({
            where: {
              id: {
                in: userIds,
              },
            },
          });
        }
      }
    } finally {
      await app?.close();
    }
  });

  test("should reject requests without a JWT", async () => {
    const response = await request(app!.getHttpServer()).get(basePath());

    expect(response.status).toBe(401);
  });

  test("owner should be able to create an incident", async () => {
    const response = await request(app!.getHttpServer())
      .post(basePath())
      .set(withAuth(ownerToken))
      .send({
        title: "Manually created incident",
        monitorId,
      });

    expect(response.status).toBe(201);

    expect(response.body).toMatchObject({
      title: "Manually created incident",
      monitorId,
    });

    expect(response.body.id).toBeDefined();

    incidentIds.push(response.body.id);
  });

  test("admin should also be able to create an incident", async () => {
    const response = await request(app!.getHttpServer())
      .post(basePath())
      .set(withAuth(adminToken))
      .send({
        title: "Admin-created incident",
        monitorId,
      });

    expect(response.status).toBe(201);
    expect(response.body.title).toBe("Admin-created incident");

    incidentIds.push(response.body.id);
  });

  test("regular member should not be able to create an incident", async () => {
    const response = await request(app!.getHttpServer())
      .post(basePath())
      .set(withAuth(memberToken))
      .send({
        title: "Unauthorized incident",
        monitorId,
      });

    expect(response.status).toBe(403);
  });

  test("should reject an invalid incident DTO", async () => {
    const response = await request(app!.getHttpServer())
      .post(basePath())
      .set(withAuth(ownerToken))
      .send({
        title: "",
        monitorId: "not-a-uuid",
      });

    expect(response.status).toBe(400);
  });

  test("should reject creating an incident for another organization's monitor", async () => {
    const response = await request(app!.getHttpServer())
      .post(basePath())
      .set(withAuth(ownerToken))
      .send({
        title: "Unauthorized cross-organization incident",
        monitorId: otherMonitorId,
      });

    expect(response.status).toBe(404);
  });

  test("owner should be able to list incidents", async () => {
    const response = await request(app!.getHttpServer())
      .get(basePath())
      .set(withAuth(ownerToken));

    expect(response.status).toBe(200);

    expect(
      response.body.some(
        (incident: { id: string }) => incident.id === incidentId,
      ),
    ).toBe(true);
  });

  test("regular member should be able to list incidents", async () => {
    const response = await request(app!.getHttpServer())
      .get(basePath())
      .set(withAuth(memberToken));

    expect(response.status).toBe(200);
  });

  test("non-member should not be able to list incidents", async () => {
    const response = await request(app!.getHttpServer())
      .get(basePath())
      .set(withAuth(outsiderToken));

    expect(response.status).toBe(403);
  });

  test("organization member should be able to get an incident", async () => {
    const response = await request(app!.getHttpServer())
      .get(`${basePath()}/${incidentId}`)
      .set(withAuth(memberToken));

    expect(response.status).toBe(200);
    expect(response.body.id).toBe(incidentId);
    expect(response.body.title).toBe("Primary API is down");
  });

  test("non-member should not be able to get an incident", async () => {
    const response = await request(app!.getHttpServer())
      .get(`${basePath()}/${incidentId}`)
      .set(withAuth(outsiderToken));

    expect(response.status).toBe(403);
  });

  test("should return 404 for an incident belonging to another organization", async () => {
    const response = await request(app!.getHttpServer())
      .get(`${basePath()}/${otherIncidentId}`)
      .set(withAuth(ownerToken));

    expect(response.status).toBe(404);
  });

  test("should return 404 for a nonexistent incident", async () => {
    const response = await request(app!.getHttpServer())
      .get(`${basePath()}/${randomUUID()}`)
      .set(withAuth(ownerToken));

    expect(response.status).toBe(404);
  });
});
