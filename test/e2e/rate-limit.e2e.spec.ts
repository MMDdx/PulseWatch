import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import request from "supertest";
import { Redis } from "ioredis";

import { AppModule } from "../../src/app.module.js";
import { NotificationsService } from "../../src/notifications/notifications.service.js";

// Give this test run its own Redis namespace.
// Both application instances will share it.
const previousPrefix = process.env.THROTTLER_KEY_PREFIX;
process.env.THROTTLER_KEY_PREFIX = `api-monitoring:test:distributed:${randomUUID()}`;

let firstApp: INestApplication | undefined;
let secondApp: INestApplication | undefined;
let redisControl: Redis | undefined;

async function createTestApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(NotificationsService)
    .useValue({})
    .compile();

  const app = moduleRef.createNestApplication();

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
    }),
  );

  await app.init();

  return app;
}

describe("Redis Rate Limiting E2E tests", () => {
  beforeAll(async () => {

    const redisUrl = process.env.REDIS_URL;

    redisControl = redisUrl
      ? new Redis(redisUrl, {
          lazyConnect: true,
        })
      : new Redis({
          host: process.env.REDIS_HOST ?? "127.0.0.1",
          port: Number(process.env.REDIS_PORT ?? "6380"),
          username: process.env.REDIS_USERNAME || undefined,
          password: process.env.REDIS_PASSWORD || undefined,
          ...(process.env.REDIS_TLS === "true" ? { tls: {} } : {}),
          lazyConnect: true,
        });

    await redisControl.connect();
    await redisControl.ping();

    firstApp = await createTestApp();
    secondApp = await createTestApp();
  });

  afterAll(async () => {
    try {
      await secondApp?.close();
    } finally {
      try {
        await firstApp?.close();
        redisControl?.disconnect();
      } finally {
        if (previousPrefix === undefined) {
          delete process.env.THROTTLER_KEY_PREFIX;
        } else {
          process.env.THROTTLER_KEY_PREFIX = previousPrefix;
        }
      }
    }
  });

  test("should share rate limits across independent application instances", async () => {
    for (let i = 0; i < 11; i++) {
      // First 6 requests go to instance one.
      // Remaining 5 requests go to instance two.
      const app = i < 6 ? firstApp! : secondApp!;

      const response = await request(app.getHttpServer())
        .post("/auth/login")
        .send({
          email: `distributed-${randomUUID()}@example.test`,
          password: "WrongPassword123!",
        });

      if (i < 10) {
        expect(response.status).toBe(401);
      } else {
        expect(response.status).toBe(429);
      }
    }
  });

  test("should fail closed when Redis becomes unavailable and recover afterward", async () => {
    expect(await redisControl!.ping()).toBe("PONG");

    // Pause all Redis client commands for 4 seconds.
    await redisControl!.call("CLIENT", "PAUSE", 4000, "ALL");

    // The Redis throttler command should time out after 2 seconds.
    const unavailableResponse = await request(firstApp!.getHttpServer())
      .get("/organization")
      .timeout({
        response: 5000,
        deadline: 6000,
      });

    expect(unavailableResponse.status).toBe(503);

    expect(unavailableResponse.body.message).toBe(
      "Rate limiting is temporarily unavailable.",
    );

    // This PING waits until Redis resumes processing commands.
    expect(await redisControl!.ping()).toBe("PONG");

    // The application should now work again.
    // No JWT is provided, so the expected response is 401.
    const recoveredResponse = await request(firstApp!.getHttpServer()).get(
      "/organization",
    );

    expect(recoveredResponse.status).toBe(401);
  });
});
