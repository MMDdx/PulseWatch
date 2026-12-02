import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { Test } from "@nestjs/testing";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import request from "supertest";

import { AppModule } from "../../src/app.module.js";
import { NotificationsService } from "../../src/notifications/notifications.service.js";

// Give this test run its own Redis namespace.
// Both application instances will share it.
const previousPrefix = process.env.THROTTLER_KEY_PREFIX;
process.env.THROTTLER_KEY_PREFIX = `api-monitoring:test:distributed:${randomUUID()}`;

let firstApp: INestApplication | undefined;
let secondApp: INestApplication | undefined;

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
    firstApp = await createTestApp();
    secondApp = await createTestApp();
  });

  afterAll(async () => {
    try {
      await secondApp?.close();
    } finally {
      try {
        await firstApp?.close();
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
});
