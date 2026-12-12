import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { randomUUID, createHash } from "node:crypto";

import { Test } from "@nestjs/testing";
import { INestApplication, ValidationPipe } from "@nestjs/common";

import { JwtService } from "@nestjs/jwt";
import request from "supertest";

import { AppModule } from "../../src/app.module.js";
import { PrismaService } from "../../src/prisma/prisma.service.js";
import { NotificationsService } from "../../src/notifications/notifications.service.js";
import { MonitorQueueService } from "../../src/monitor/monitor-queue.service.js";

describe("Organization Invitation E2E tests", () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;

  let organizationId = "";
  let otherOrganizationId = "";

  let ownerId = "";
  let adminId = "";
  let memberId = "";

  let ownerToken = "";
  let adminToken = "";
  let memberToken = "";
  let outsiderToken = "";

  const userIds: string[] = [];
  const organizationIds: string[] = [];
  const invitationIds: string[] = [];

  const suffix = randomUUID();

  const basePath = () => `/organization/${organizationId}`;

  const withAuth = (token: string) => ({
    Authorization: `Bearer ${token}`,
  });

  // Create independent invitation records for each test.
  const createInvitation = async (
    label: string,
    options: {
      organizationId?: string;
      role?: "OWNER" | "ADMIN" | "MEMBER";
      status?: "PENDING" | "ACCEPTED" | "REVOKED";
      expiresAt?: Date;
    } = {},
  ) => {
    const invitation = await prisma!.organizationInvitation.create({
      data: {
        organizationId: options.organizationId ?? organizationId,

        email: `${label}-${suffix}@example.test`,

        role: options.role ?? "MEMBER",
        status: options.status ?? "PENDING",

        tokenHash: createHash("sha256")
          .update(`${label}-${suffix}`)
          .digest("hex"),

        invitedById: ownerId,

        expiresAt:
          options.expiresAt ?? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),

        ...(options.status === "ACCEPTED" ? { acceptedAt: new Date() } : {}),

        ...(options.status === "REVOKED" ? { revokedAt: new Date() } : {}),
      },
    });

    invitationIds.push(invitation.id);

    return invitation;
  };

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
        enqueueManualCheck: async () => ({
          id: "test-job",
        }),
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

    // Create users.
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

    const owner = await createTestUser("invitation-owner");
    const admin = await createTestUser("invitation-admin");
    const member = await createTestUser("invitation-member");
    const outsider = await createTestUser("invitation-outsider");

    ownerId = owner.id;
    adminId = admin.id;
    memberId = member.id;

    // Create organization.
    const organization = await prisma!.organization.create({
      data: {
        name: "Invitation E2E Organization",
        slug: `invitation-e2e-${suffix}`,
      },
    });

    organizationId = organization.id;
    organizationIds.push(organization.id);

    // Create memberships.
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

    // Create JWTs.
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

    // Create another organization for isolation tests.
    const otherOrganization = await prisma!.organization.create({
      data: {
        name: "Other Invitation Organization",
        slug: `other-invitation-${suffix}`,
      },
    });

    otherOrganizationId = otherOrganization.id;
    organizationIds.push(otherOrganization.id);
  });

  afterAll(async () => {
    try {
      if (prisma && invitationIds.length > 0) {
        await prisma.organizationInvitation.deleteMany({
          where: {
            id: {
              in: invitationIds,
            },
          },
        });
      }

      if (prisma && organizationIds.length > 0) {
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

  // --------------------------------------------------
  // LIST INVITATIONS
  // --------------------------------------------------

  test("should reject listing invitations without JWT", async () => {
    const response = await request(app!.getHttpServer()).get(
      `${basePath()}/invitations`,
    );

    expect(response.status).toBe(401);
  });

  test("OWNER should be able to list invitations", async () => {
    await createInvitation("owner-list");

    const response = await request(app!.getHttpServer())
      .get(`${basePath()}/invitations`)
      .set(withAuth(ownerToken));

    expect(response.status).toBe(200);
    expect(response.body.invitations).toBeArray();

    expect(response.body.invitations.length).toBeGreaterThan(0);
  });

  test("ADMIN should be able to list invitations", async () => {
    const response = await request(app!.getHttpServer())
      .get(`${basePath()}/invitations`)
      .set(withAuth(adminToken));

    expect(response.status).toBe(200);
    expect(response.body.invitations).toBeArray();
  });

  test("MEMBER should not be able to list invitations", async () => {
    const response = await request(app!.getHttpServer())
      .get(`${basePath()}/invitations`)
      .set(withAuth(memberToken));

    expect(response.status).toBe(403);
  });

  test("non-member should not be able to list invitations", async () => {
    const response = await request(app!.getHttpServer())
      .get(`${basePath()}/invitations`)
      .set(withAuth(outsiderToken));

    expect(response.status).toBe(403);
  });

  test("should not expose invitation token hashes", async () => {
    const invitation = await createInvitation("token-security");

    const response = await request(app!.getHttpServer())
      .get(`${basePath()}/invitations`)
      .set(withAuth(ownerToken));

    expect(response.status).toBe(200);

    const returnedInvitation = response.body.invitations.find(
      (item: { id: string }) => item.id === invitation.id,
    );

    expect(returnedInvitation).toBeDefined();
    expect(returnedInvitation).not.toHaveProperty("tokenHash");
  });

  test("should include inviter information", async () => {
    const invitation = await createInvitation("inviter-info");

    const response = await request(app!.getHttpServer())
      .get(`${basePath()}/invitations`)
      .set(withAuth(ownerToken));

    expect(response.status).toBe(200);

    const returnedInvitation = response.body.invitations.find(
      (item: { id: string }) => item.id === invitation.id,
    );

    expect(returnedInvitation.invitedBy).toMatchObject({
      id: ownerId,
    });
  });

  test("should return EXPIRED for expired pending invitations", async () => {
    const invitation = await createInvitation("expired-list", {
      expiresAt: new Date(Date.now() - 60 * 1000),
    });

    const response = await request(app!.getHttpServer())
      .get(`${basePath()}/invitations`)
      .set(withAuth(ownerToken));

    expect(response.status).toBe(200);

    const returnedInvitation = response.body.invitations.find(
      (item: { id: string }) => item.id === invitation.id,
    );

    expect(returnedInvitation.status).toBe("EXPIRED");

    // Expiration is calculated dynamically.
    // The stored database status remains PENDING.
    const storedInvitation = await prisma!.organizationInvitation.findUnique({
      where: {
        id: invitation.id,
      },
    });

    expect(storedInvitation?.status).toBe("PENDING");
  });

  // --------------------------------------------------
  // REVOKE INVITATIONS
  // --------------------------------------------------

  test("should reject revocation without JWT", async () => {
    const invitation = await createInvitation("no-auth-revoke");

    const response = await request(app!.getHttpServer()).delete(
      `${basePath()}/invitations/${invitation.id}`,
    );

    expect(response.status).toBe(401);
  });

  test("OWNER should be able to revoke a pending invitation", async () => {
    const invitation = await createInvitation("owner-revoke");

    const response = await request(app!.getHttpServer())
      .delete(`${basePath()}/invitations/${invitation.id}`)
      .set(withAuth(ownerToken));

    expect(response.status).toBe(200);

    expect(response.body).toMatchObject({
      id: invitation.id,
      status: "REVOKED",
    });

    const storedInvitation = await prisma!.organizationInvitation.findUnique({
      where: {
        id: invitation.id,
      },
    });

    expect(storedInvitation?.status).toBe("REVOKED");
    expect(storedInvitation?.revokedAt).toBeInstanceOf(Date);
  });

  test("ADMIN should be able to revoke a MEMBER invitation", async () => {
    const invitation = await createInvitation("admin-revoke", {
      role: "MEMBER",
    });

    const response = await request(app!.getHttpServer())
      .delete(`${basePath()}/invitations/${invitation.id}`)
      .set(withAuth(adminToken));

    expect(response.status).toBe(200);
    expect(response.body.status).toBe("REVOKED");
  });

  test("ADMIN should not be able to revoke an ADMIN invitation", async () => {
    const invitation = await createInvitation("admin-role-revoke", {
      role: "ADMIN",
    });

    const response = await request(app!.getHttpServer())
      .delete(`${basePath()}/invitations/${invitation.id}`)
      .set(withAuth(adminToken));

    expect(response.status).toBe(403);

    const unchangedInvitation = await prisma!.organizationInvitation.findUnique(
      {
        where: {
          id: invitation.id,
        },
      },
    );

    expect(unchangedInvitation?.status).toBe("PENDING");
  });

  test("MEMBER should not be able to revoke invitations", async () => {
    const invitation = await createInvitation("member-revoke");

    const response = await request(app!.getHttpServer())
      .delete(`${basePath()}/invitations/${invitation.id}`)
      .set(withAuth(memberToken));

    expect(response.status).toBe(403);
  });

  test("should not allow revoking an accepted invitation", async () => {
    const invitation = await createInvitation("accepted-revoke", {
      status: "ACCEPTED",
    });

    const response = await request(app!.getHttpServer())
      .delete(`${basePath()}/invitations/${invitation.id}`)
      .set(withAuth(ownerToken));

    expect(response.status).toBe(409);
  });

  test("should allow repeated revocation without changing the original revocation date", async () => {
    const invitation = await createInvitation("repeat-revoke");

    const firstResponse = await request(app!.getHttpServer())
      .delete(`${basePath()}/invitations/${invitation.id}`)
      .set(withAuth(ownerToken));

    expect(firstResponse.status).toBe(200);
    expect(firstResponse.body.status).toBe("REVOKED");

    const firstRevocation = await prisma!.organizationInvitation.findUnique({
      where: {
        id: invitation.id,
      },
      select: {
        revokedAt: true,
      },
    });

    const secondResponse = await request(app!.getHttpServer())
      .delete(`${basePath()}/invitations/${invitation.id}`)
      .set(withAuth(ownerToken));

    expect(secondResponse.status).toBe(200);
    expect(secondResponse.body.status).toBe("REVOKED");

    const secondRevocation = await prisma!.organizationInvitation.findUnique({
      where: {
        id: invitation.id,
      },
      select: {
        revokedAt: true,
      },
    });

    expect(secondRevocation?.revokedAt).toEqual(firstRevocation?.revokedAt);
  });

  test("should not allow revoking an expired invitation", async () => {
    const invitation = await createInvitation("expired-revoke", {
      expiresAt: new Date(Date.now() - 60 * 1000),
    });

    const response = await request(app!.getHttpServer())
      .delete(`${basePath()}/invitations/${invitation.id}`)
      .set(withAuth(ownerToken));

    expect(response.status).toBe(409);

    const storedInvitation = await prisma!.organizationInvitation.findUnique({
      where: {
        id: invitation.id,
      },
    });

    expect(storedInvitation?.status).toBe("PENDING");
  });

  test("should return 404 for an invitation from another organization", async () => {
    const invitation = await createInvitation("other-org", {
      organizationId: otherOrganizationId,
    });

    const response = await request(app!.getHttpServer())
      .delete(`${basePath()}/invitations/${invitation.id}`)
      .set(withAuth(ownerToken));

    expect(response.status).toBe(404);

    const unchangedInvitation = await prisma!.organizationInvitation.findUnique(
      {
        where: {
          id: invitation.id,
        },
      },
    );

    expect(unchangedInvitation?.status).toBe("PENDING");
  });

  test("should return 404 for a nonexistent invitation", async () => {
    const response = await request(app!.getHttpServer())
      .delete(`${basePath()}/invitations/${randomUUID()}`)
      .set(withAuth(ownerToken));

    expect(response.status).toBe(404);
  });
});
