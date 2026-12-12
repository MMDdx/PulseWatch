import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { createHash, randomBytes, randomUUID } from "node:crypto";

import { Test } from "@nestjs/testing";
import { INestApplication, ValidationPipe } from "@nestjs/common";

import { JwtService } from "@nestjs/jwt";
import request from "supertest";

import { AppModule } from "../../src/app.module.js";
import { PrismaService } from "../../src/prisma/prisma.service.js";
import { NotificationsService } from "../../src/notifications/notifications.service.js";
import { MonitorQueueService } from "../../src/monitor/monitor-queue.service.js";

describe("Invitation Acceptance E2E tests", () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;

  let organizationId = "";

  let ownerId = "";
  let inviteeId = "";
  let wrongUserId = "";
  let existingMemberId = "";

  let ownerToken = "";
  let inviteeToken = "";
  let wrongUserToken = "";
  let wrongUserEmail = "";
  const userIds: string[] = [];
  const invitationIds: string[] = [];

  const suffix = randomUUID();

  const endpoint = "/invitations/accept";

  const withAuth = (token: string) => ({
    Authorization: `Bearer ${token}`,
  });

  // Create an invitation and return its raw token.
  // Only the SHA-256 hash is stored in the database.
  const createTestInvitation = async (
    email: string,
    options: {
      role?: "ADMIN" | "MEMBER";
      status?: "PENDING" | "ACCEPTED" | "REVOKED";
      expiresAt?: Date;
    } = {},
  ) => {
    const rawToken = randomBytes(32).toString("base64url");

    const tokenHash = createHash("sha256").update(rawToken).digest("hex");

    const invitation = await prisma!.organizationInvitation.create({
      data: {
        organizationId,
        email,
        role: options.role ?? "MEMBER",
        status: options.status ?? "PENDING",
        tokenHash,
        invitedById: ownerId,
        expiresAt:
          options.expiresAt ?? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        ...(options.status === "ACCEPTED" ? { acceptedAt: new Date() } : {}),
        ...(options.status === "REVOKED" ? { revokedAt: new Date() } : {}),
      },
    });

    invitationIds.push(invitation.id);

    return {
      invitation,
      rawToken,
    };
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

    const owner = await createTestUser("accept-owner");
    const invitee = await createTestUser("accept-invitee");
    const wrongUser = await createTestUser("accept-wrong-user");
    const existingMember = await createTestUser("accept-existing-member");

    ownerId = owner.id;
    inviteeId = invitee.id;
    wrongUserId = wrongUser.id;
    existingMemberId = existingMember.id;

    wrongUserEmail = wrongUser.email;

    const organization = await prisma!.organization.create({
      data: {
        name: "Invitation Acceptance Organization",
        slug: `invitation-acceptance-${suffix}`,
      },
    });

    organizationId = organization.id;

    // Owner and existing member.
    await prisma!.organizationMember.createMany({
      data: [
        {
          organizationId,
          userId: owner.id,
          role: "OWNER",
        },
        {
          organizationId,
          userId: existingMember.id,
          role: "MEMBER",
        },
      ],
    });

    ownerToken = await jwtService.signAsync({
      sub: owner.id,
      email: owner.email,
    });

    inviteeToken = await jwtService.signAsync({
      sub: invitee.id,
      email: invitee.email,
    });

    wrongUserToken = await jwtService.signAsync({
      sub: wrongUser.id,
      email: wrongUser.email,
    });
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

      if (prisma && organizationId) {
        await prisma.organizationMember.deleteMany({
          where: {
            organizationId,
          },
        });

        await prisma.organization.delete({
          where: {
            id: organizationId,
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

  // -----------------------------------------------
  // AUTHENTICATION
  // -----------------------------------------------

  test("should reject acceptance without JWT", async () => {
    const { rawToken } = await createTestInvitation(
      `no-auth-${suffix}@example.test`,
    );

    const response = await request(app!.getHttpServer()).post(endpoint).send({
      token: rawToken,
    });

    expect(response.status).toBe(401);
  });

  // -----------------------------------------------
  // SUCCESSFUL ACCEPTANCE
  // -----------------------------------------------

  test("should allow an invited user to accept an invitation", async () => {
    const { invitation, rawToken } = await createTestInvitation(
      "accept-invitee-" + suffix + "@example.test",
    );

    const response = await request(app!.getHttpServer())
      .post(endpoint)
      .set(withAuth(inviteeToken))
      .send({
        token: rawToken,
      });

    expect(response.status).toBe(201);

    expect(response.body).toMatchObject({
      message: "Invitation accepted successfully.",
      organization: {
        id: organizationId,
        name: "Invitation Acceptance Organization",
      },
      role: "MEMBER",
    });

    expect(response.body.acceptedAt).toBeDefined();

    // Verify invitation was accepted.
    const updatedInvitation = await prisma!.organizationInvitation.findUnique({
      where: {
        id: invitation.id,
      },
    });

    expect(updatedInvitation?.status).toBe("ACCEPTED");
    expect(updatedInvitation?.acceptedAt).toBeInstanceOf(Date);

    // Verify organization membership was created.
    const membership = await prisma!.organizationMember.findUnique({
      where: {
        organizationId_userId: {
          organizationId,
          userId: inviteeId,
        },
      },
    });

    expect(membership).toBeDefined();
    expect(membership?.role).toBe("MEMBER");
  });

  test("should assign the role specified by the invitation", async () => {
    const { rawToken } = await createTestInvitation(
      `accept-admin-${suffix}@example.test`,
      {
        role: "ADMIN",
      },
    );

    // Create a user whose email matches this invitation.
    const adminInvitee = await prisma!.user.create({
      data: {
        email: `accept-admin-${suffix}@example.test`,
        passwordHash: "unused-test-password-hash",
      },
    });

    userIds.push(adminInvitee.id);

    const jwtService = app!.get(JwtService, {
      strict: false,
    });

    const adminToken = await jwtService.signAsync({
      sub: adminInvitee.id,
      email: adminInvitee.email,
    });

    const response = await request(app!.getHttpServer())
      .post(endpoint)
      .set(withAuth(adminToken))
      .send({
        token: rawToken,
      });

    expect(response.status).toBe(201);
    expect(response.body.role).toBe("ADMIN");

    const membership = await prisma!.organizationMember.findUnique({
      where: {
        organizationId_userId: {
          organizationId,
          userId: adminInvitee.id,
        },
      },
    });

    expect(membership?.role).toBe("ADMIN");
  });

  // -----------------------------------------------
  // EMAIL VALIDATION
  // -----------------------------------------------

  test("should reject acceptance when authenticated email does not match invitation email", async () => {
    const { invitation, rawToken } = await createTestInvitation(wrongUserEmail);

    const response = await request(app!.getHttpServer())
      .post(endpoint)
      .set(withAuth(inviteeToken))
      .send({ token: rawToken });

    expect(response.status).toBe(403);

    const storedInvitation = await prisma!.organizationInvitation.findUnique({
      where: { id: invitation.id },
    });

    expect(storedInvitation?.status).toBe("PENDING");
  });

  // -----------------------------------------------
  // INVALID TOKENS
  // -----------------------------------------------

  test("should reject an invalid invitation token", async () => {
    const response = await request(app!.getHttpServer())
      .post(endpoint)
      .set(withAuth(inviteeToken))
      .send({
        token: randomBytes(32).toString("base64url"),
      });

    expect(response.status).toBe(404);
  });

  test("should reject a malformed invitation token", async () => {
    const response = await request(app!.getHttpServer())
      .post(endpoint)
      .set(withAuth(inviteeToken))
      .send({
        token: "short",
      });

    expect(response.status).toBe(400);
  });

  // -----------------------------------------------
  // EXPIRATION AND REVOCATION
  // -----------------------------------------------

  test("should reject an expired invitation", async () => {
    const { invitation, rawToken } = await createTestInvitation(
      `expired-${suffix}@example.test`,
      {
        expiresAt: new Date(Date.now() - 60 * 1000),
      },
    );

    const response = await request(app!.getHttpServer())
      .post(endpoint)
      .set(withAuth(inviteeToken))
      .send({
        token: rawToken,
      });

    expect(response.status).toBe(409);

    const storedInvitation = await prisma!.organizationInvitation.findUnique({
      where: {
        id: invitation.id,
      },
    });

    expect(storedInvitation?.status).toBe("PENDING");
  });

  test("should reject a revoked invitation", async () => {
    const { rawToken } = await createTestInvitation(
      `revoked-${suffix}@example.test`,
      {
        status: "REVOKED",
      },
    );

    const response = await request(app!.getHttpServer())
      .post(endpoint)
      .set(withAuth(inviteeToken))
      .send({
        token: rawToken,
      });

    expect(response.status).toBe(409);
  });

  test("should reject an already accepted invitation", async () => {
    const { rawToken } = await createTestInvitation(
      `accepted-${suffix}@example.test`,
      {
        status: "ACCEPTED",
      },
    );

    const response = await request(app!.getHttpServer())
      .post(endpoint)
      .set(withAuth(inviteeToken))
      .send({
        token: rawToken,
      });

    expect(response.status).toBe(409);
  });

  // -----------------------------------------------
  // EXISTING MEMBERSHIP
  // -----------------------------------------------

  test("should reject an invitation when the user is already a member", async () => {
    const { rawToken } = await createTestInvitation(
      `accept-owner-${suffix}@example.test`,
    );

    const response = await request(app!.getHttpServer())
      .post(endpoint)
      .set(withAuth(ownerToken))
      .send({ token: rawToken });

    expect(response.status).toBe(409);
  });
});
