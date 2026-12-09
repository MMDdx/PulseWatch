import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { ThrottlerGuard } from "@nestjs/throttler";
import { randomUUID } from "node:crypto";
import { hash } from "argon2";
import { Test } from "@nestjs/testing";
import { INestApplication, ValidationPipe } from "@nestjs/common";

import request from "supertest";

import { AppModule } from "../../src/app.module.js";
import { PrismaService } from "../../src/prisma/prisma.service.js";
import { NotificationsService } from "../../src/notifications/notifications.service.js";

type TestAccount = {
  id: string;
  email: string;
  token: string;
};

describe("Organization E2E tests", () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;

  let owner: TestAccount;
  let admin: TestAccount;
  let member: TestAccount;
  let outsider: TestAccount;
  let invitee: TestAccount;
  let duplicateInvitee: TestAccount;

  let organizationId = "";

  const userIds: string[] = [];
  const createdOrganizationIds: string[] = [];

  const password = "OrganizationE2E123!";

  async function createAccount(prefix: string): Promise<TestAccount> {
    const email = `${prefix}-${randomUUID()}@example.test`;

    const user = await prisma!.user.create({
      data: {
        email,
        passwordHash: await hash(password),
      },
    });

    userIds.push(user.id);

    // Obtain a real JWT through the authentication endpoint.
    const response = await request(app!.getHttpServer())
      .post("/auth/login")
      .send({
        email,
        password,
      });

    if (response.status !== 201) {
      throw new Error(
        `Could not authenticate ${email}: ${JSON.stringify(response.body)}`,
      );
    }

    return {
      id: user.id,
      email,
      token: response.body.accessToken,
    };
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(NotificationsService)
      .useValue({})
      .compile();

    app = moduleRef.createNestApplication();

    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
      }),
    );

    await app.init();

    const db = app.get(PrismaService);
    prisma = db;

    // Create test accounts.
    owner = await createAccount("owner");
    admin = await createAccount("admin");
    member = await createAccount("member");
    outsider = await createAccount("outsider");
    invitee = await createAccount("invitee");
    duplicateInvitee = await createAccount("duplicate");

    // Create a real organization.
    const organization = await db.organization.create({
      data: {
        name: "Organization E2E",
        slug: `organization-e2e-${randomUUID()}`,
      },
    });

    organizationId = organization.id;

    // Assign the appropriate organization roles.
    await db.organizationMember.createMany({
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
  });

  afterAll(async () => {
    try {
      if (prisma) {
        const organizationIds = [
          organizationId,
          ...createdOrganizationIds,
        ].filter(Boolean);

        if (organizationIds.length > 0) {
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

  test("should reject access without JWT", async () => {
    const response = await request(app!.getHttpServer()).get("/organization");

    expect(response.status).toBe(401);
  });

  test("should create an organization and assign creator as OWNER", async () => {
    const name = `Org-${randomUUID().slice(0, 6)}`;

    const response = await request(app!.getHttpServer())
      .post("/organization")
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ name });

    expect(response.status).toBe(201);
    expect(response.body.name).toBe(name);

    createdOrganizationIds.push(response.body.id);

    const membership = await prisma!.organizationMember.findUnique({
      where: {
        organizationId_userId: {
          organizationId: response.body.id,
          userId: owner.id,
        },
      },
    });

    expect(membership).not.toBeNull();
    expect(membership?.role).toBe("OWNER");
  });

  test("should return only organizations the user belongs to", async () => {
    const ownerResponse = await request(app!.getHttpServer())
      .get("/organization")
      .set("Authorization", `Bearer ${owner.token}`);

    expect(ownerResponse.status).toBe(200);
    expect(
      ownerResponse.body.some(
        (organization: { id: string }) => organization.id === organizationId,
      ),
    ).toBe(true);

    const memberResponse = await request(app!.getHttpServer())
      .get("/organization")
      .set("Authorization", `Bearer ${member.token}`);

    expect(memberResponse.status).toBe(200);
    expect(
      memberResponse.body.some(
        (organization: { id: string }) => organization.id === organizationId,
      ),
    ).toBe(true);

    const outsiderResponse = await request(app!.getHttpServer())
      .get("/organization")
      .set("Authorization", `Bearer ${outsider.token}`);

    expect(outsiderResponse.status).toBe(200);
    expect(outsiderResponse.body).toHaveLength(0);
  });

  test("should allow a member to access their organization", async () => {
    const response = await request(app!.getHttpServer())
      .get(`/organization/${organizationId}`)
      .set("Authorization", `Bearer ${member.token}`);

    expect(response.status).toBe(200);
    expect(response.body.id).toBe(organizationId);
  });

  test("should reject access to another user's organization", async () => {
    const response = await request(app!.getHttpServer())
      .get(`/organization/${organizationId}`)
      .set("Authorization", `Bearer ${outsider.token}`);

    expect(response.status).toBe(404);
  });

  test("should allow an OWNER to add a member", async () => {
    const response = await request(app!.getHttpServer())
      .post(`/organization/${organizationId}/members`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({
        memberId: invitee.id,
        role: "MEMBER",
      });

    expect(response.status).toBe(201);

    const membership = await prisma!.organizationMember.findUnique({
      where: {
        organizationId_userId: {
          organizationId,
          userId: invitee.id,
        },
      },
    });

    expect(membership).not.toBeNull();
    expect(membership?.role).toBe("MEMBER");
  });

  test("should reject adding the same member twice", async () => {
    const payload = {
      memberId: duplicateInvitee.id,
      role: "MEMBER",
    };

    const firstResponse = await request(app!.getHttpServer())
      .post(`/organization/${organizationId}/members`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send(payload);

    expect(firstResponse.status).toBe(201);

    const secondResponse = await request(app!.getHttpServer())
      .post(`/organization/${organizationId}/members`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send(payload);

    expect(secondResponse.status).toBe(409);
  });

  test("should prevent a MEMBER from adding another member", async () => {
    const response = await request(app!.getHttpServer())
      .post(`/organization/${organizationId}/members`)
      .set("Authorization", `Bearer ${member.token}`)
      .send({
        memberId: outsider.id,
        role: "MEMBER",
      });

    expect(response.status).toBe(403);
  });

  test("should prevent an ADMIN from creating another ADMIN", async () => {
    const response = await request(app!.getHttpServer())
      .post(`/organization/${organizationId}/members`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        memberId: invitee.id,
        role: "ADMIN",
      });

    expect(response.status).toBe(403);
  });

  test("should reject an invalid organization role", async () => {
    const response = await request(app!.getHttpServer())
      .post(`/organization/${organizationId}/members`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({
        memberId: outsider.id,
        role: "SUPERADMIN",
      });

    expect(response.status).toBe(400);
  });

  test("should prevent an ADMIN from removing the OWNER", async () => {
    const response = await request(app!.getHttpServer())
      .delete(`/organization/${organizationId}/members/${owner.id}`)
      .set("Authorization", `Bearer ${admin.token}`);

    expect(response.status).toBe(403);
  });

  test("should allow an OWNER to remove a regular member", async () => {
    const removableMember = await createAccount("owner-removable");

    await prisma!.organizationMember.create({
      data: {
        organizationId,
        userId: removableMember.id,
        role: "MEMBER",
      },
    });

    const response = await request(app!.getHttpServer())
      .delete(`/organization/${organizationId}/members/${removableMember.id}`)
      .set("Authorization", `Bearer ${owner.token}`);

    expect(response.status).toBe(200);

    const membership = await prisma!.organizationMember.findUnique({
      where: {
        organizationId_userId: {
          organizationId,
          userId: removableMember.id,
        },
      },
    });

    expect(membership).toBeNull();
  });

  test("should allow an ADMIN to remove a regular member", async () => {
    const removableMember = await createAccount("admin-removable");

    await prisma!.organizationMember.create({
      data: {
        organizationId,
        userId: removableMember.id,
        role: "MEMBER",
      },
    });

    const response = await request(app!.getHttpServer())
      .delete(`/organization/${organizationId}/members/${removableMember.id}`)
      .set("Authorization", `Bearer ${admin.token}`);

    expect(response.status).toBe(200);

    const membership = await prisma!.organizationMember.findUnique({
      where: {
        organizationId_userId: {
          organizationId,
          userId: removableMember.id,
        },
      },
    });

    expect(membership).toBeNull();
  });

  test("should prevent an ADMIN from removing another ADMIN", async () => {
    const anotherAdmin = await createAccount("another-admin");

    await prisma!.organizationMember.create({
      data: {
        organizationId,
        userId: anotherAdmin.id,
        role: "ADMIN",
      },
    });

    const response = await request(app!.getHttpServer())
      .delete(`/organization/${organizationId}/members/${anotherAdmin.id}`)
      .set("Authorization", `Bearer ${admin.token}`);

    expect(response.status).toBe(403);

    const membership = await prisma!.organizationMember.findUnique({
      where: {
        organizationId_userId: {
          organizationId,
          userId: anotherAdmin.id,
        },
      },
    });

    expect(membership?.role).toBe("ADMIN");
  });

  test("should return 404 when removing a nonexistent member", async () => {
    const response = await request(app!.getHttpServer())
      .delete(`/organization/${organizationId}/members/${randomUUID()}`)
      .set("Authorization", `Bearer ${owner.token}`);

    expect(response.status).toBe(404);
  });

  test("should prevent the last OWNER from removing themselves", async () => {
    const ownerCount = await prisma!.organizationMember.count({
      where: {
        organizationId,
        role: "OWNER",
      },
    });

    expect(ownerCount).toBe(1);

    const response = await request(app!.getHttpServer())
      .delete(`/organization/${organizationId}/members/${owner.id}`)
      .set("Authorization", `Bearer ${owner.token}`);

    expect(response.status).toBe(403);

    const membership = await prisma!.organizationMember.findUnique({
      where: {
        organizationId_userId: {
          organizationId,
          userId: owner.id,
        },
      },
    });

    expect(membership?.role).toBe("OWNER");
  });

  test("should allow an OWNER to list organization members", async () => {
    const response = await request(app!.getHttpServer())
      .get(`/organization/${organizationId}/members`)
      .set("Authorization", `Bearer ${owner.token}`);

    expect(response.status).toBe(200);

    expect(response.body.members).toBeArray();

    const ownerMember = response.body.members.find(
      (member: { userId: string }) => member.userId === owner.id,
    );

    const adminMember = response.body.members.find(
      (member: { userId: string }) => member.userId === admin.id,
    );

    const regularMember = response.body.members.find(
      (organizationMember: { userId: string }) =>
        organizationMember.userId === member.id,
    );

    expect(ownerMember?.role).toBe("OWNER");
    expect(adminMember?.role).toBe("ADMIN");
    expect(regularMember?.role).toBe("MEMBER");

    expect(ownerMember?.email).toBe(owner.email);
  });

  test("should allow a regular MEMBER to list organization members", async () => {
    const response = await request(app!.getHttpServer())
      .get(`/organization/${organizationId}/members`)
      .set("Authorization", `Bearer ${member.token}`);

    expect(response.status).toBe(200);
    expect(response.body.members.length).toBeGreaterThanOrEqual(3);
  });

  test("should prevent non-members from listing organization members", async () => {
    const response = await request(app!.getHttpServer())
      .get(`/organization/${organizationId}/members`)
      .set("Authorization", `Bearer ${outsider.token}`);

    expect(response.status).toBe(403);
  });

  test("should return OWNER as the current user's organization role", async () => {
    const response = await request(app!.getHttpServer())
      .get(`/organization/${organizationId}`)
      .set("Authorization", `Bearer ${owner.token}`);

    expect(response.status).toBe(200);
    expect(response.body.currentUserRole).toBe("OWNER");
  });

  test("should return ADMIN as the current user's organization role", async () => {
    const response = await request(app!.getHttpServer())
      .get(`/organization/${organizationId}`)
      .set("Authorization", `Bearer ${admin.token}`);

    expect(response.status).toBe(200);
    expect(response.body.currentUserRole).toBe("ADMIN");
  });

  test("should return MEMBER as the current user's organization role", async () => {
    const response = await request(app!.getHttpServer())
      .get(`/organization/${organizationId}`)
      .set("Authorization", `Bearer ${member.token}`);

    expect(response.status).toBe(200);
    expect(response.body.currentUserRole).toBe("MEMBER");
  });
});
