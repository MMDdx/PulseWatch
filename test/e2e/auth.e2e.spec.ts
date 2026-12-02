import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { hash } from "argon2";
import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import { ValidationPipe, INestApplication } from "@nestjs/common";
import request from "supertest";
import { NotificationsService } from "../../src/notifications/notifications.service.js";
import { AppModule } from "../../src/app.module.js";
import { PrismaService } from "../../src/prisma/prisma.service.js";


const loginEmail = `login-e2e-${randomUUID()}@example.test`;
const loginPassword = "LoginPassword123!";

let accessToken = "";

describe("Authentication E2E tests", () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;

  const testEmail = `auth-e2e-${randomUUID()}@example.test`;
  const testPassword = "TestPassword123!";

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(NotificationsService)
      .useValue({})
      .compile();

    app = moduleRef.createNestApplication();

    // Apply the same validation configuration as main.ts.
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
      }),
    );

    await app.init();

    prisma = app.get(PrismaService);

    // @ts-ignore
    await prisma.user.create({
      data: {
        email: loginEmail,
        passwordHash: await hash(loginPassword),
      },
    });
  });

  afterAll(async () => {
    try {
      if (prisma) {
        await prisma.user.deleteMany({
          where: {
            email: {
              in: [testEmail, loginEmail],
            },
          },
        });
      }
    } finally {
      await app?.close();
    }
  });

  test("should register a user with valid credentials", async () => {
    const response = await request(app!.getHttpServer())
      .post("/auth/register")
      .send({
        email: testEmail,
        password: testPassword,
        confirmPassword: testPassword,
      });

    expect(response.status).toBe(201);

    const user = await prisma!.user.findUnique({
      where: { email: testEmail },
    });

    expect(user).not.toBeNull();
    expect(user?.email).toBe(testEmail);
  });

  test("should reject registration with an invalid email", async () => {
    const response = await request(app!.getHttpServer())
      .post("/auth/register")
      .send({
        email: "invalid-email",
        password: testPassword,
        confirmPassword: testPassword,
      });

    expect(response.status).toBe(400);
  });

  test("should reject registration with missing fields", async () => {
    const response = await request(app!.getHttpServer())
      .post("/auth/register")
      .send({
        email: testEmail,
      });

    expect(response.status).toBe(400);
  });

  test("should reject login with incorrect credentials", async () => {
    const response = await request(app!.getHttpServer())
      .post("/auth/login")
      .send({
        email: `unknown-${randomUUID()}@example.test`,
        password: "WrongPassword123!",
      });

    expect(response.status).toBe(401);
  });

  test("should reject access to protected organization routes without JWT", async () => {
    const response = await request(app!.getHttpServer()).get("/organization");

    expect(response.status).toBe(401);
  });

  test("should login with valid credentials and return JWT", async () => {
    const response = await request(app!.getHttpServer())
      .post("/auth/login")
      .send({
        email: loginEmail,
        password: loginPassword,
      });

    expect(response.status).toBe(201);
    expect(response.body.accessToken).toBeDefined();
    expect(typeof response.body.accessToken).toBe("string");

    accessToken = response.body.accessToken;
  });

  test("should reject login with an incorrect password", async () => {
    const response = await request(app!.getHttpServer())
      .post("/auth/login")
      .send({
        email: loginEmail,
        password: "WrongPassword123!",
      });

    expect(response.status).toBe(401);
  });

  test("should access protected organization routes with valid JWT", async () => {
    const response = await request(app!.getHttpServer())
      .get("/organization")
      .set("Authorization", `Bearer ${accessToken}`);

    expect(response.status).toBe(200);
    expect(response.body).toBeArray();
  });

  test("should reject an invalid JWT", async () => {
    const response = await request(app!.getHttpServer())
      .get("/organization")
      .set("Authorization", "Bearer invalid.token.here");

    expect(response.status).toBe(401);
  });


  test("should reject a JWT belonging to a deleted user", async () => {
    const email = `deleted-${randomUUID()}@example.test`;

    // Register a user.
    const registerResponse = await request(app!.getHttpServer())
      .post("/auth/register")
      .send({
        email,
        password: testPassword,
        confirmPassword: testPassword,
      });

    expect(registerResponse.status).toBe(201);

    // Login and obtain an access token.
    const loginResponse = await request(app!.getHttpServer())
      .post("/auth/login")
      .send({
        email,
        password: testPassword,
      });

    expect(loginResponse.status).toBe(201);

    const accessToken = loginResponse.body.accessToken;

    // Delete the user directly from the database.
    await prisma!.user.delete({
      where: { email },
    });

    // The old token should no longer be accepted.
    const response = await request(app!.getHttpServer())
      .get("/organization")
      .set("Authorization", `Bearer ${accessToken}`);


    expect(response.status).toBe(401);

  });

  test("should rate limit repeated login attempts", async () => {
    let rateLimited = false;

    for (let i = 0; i < 15; i++) {
      const response = await request(app!.getHttpServer())
        .post("/auth/login")
        .send({
          email: `throttle-${randomUUID()}@example.test`,
          password: "WrongPassword123!",
        });

      if (response.status === 429) {
        rateLimited = true;
        break;
      }

      expect(response.status).toBe(401);
    }

    expect(rateLimited).toBe(true);
  });
});
