import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import { ValidationPipe, INestApplication } from "@nestjs/common";
import request from "supertest";

import { AppModule } from "../../src/app.module.js";
import { PrismaService } from "../../src/prisma/prisma.service.js";

describe("Authentication E2E tests", () => {
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;

  const testEmail = `auth-e2e-${randomUUID()}@example.test`;
  const testPassword = "TestPassword123!";

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();

    // Apply the same validation configuration as main.ts.
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
      }),
    );

    await app.init();

    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.user.deleteMany({
        where: { email: testEmail },
      });
    }

    await app?.close();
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
});
