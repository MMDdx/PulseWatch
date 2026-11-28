import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  mock,
} from "bun:test";

import { Test } from "@nestjs/testing";
import { ConfigModule } from "@nestjs/config";
import { BullModule, getQueueToken } from "@nestjs/bullmq";
import type { INestApplication } from "@nestjs/common";

import { Queue, QueueEvents } from "bullmq";
import { randomUUID } from "node:crypto";

import { PrismaModule } from "../../src/prisma/prisma.module.js";
import { PrismaService } from "../../src/prisma/prisma.service.js";
import { CommonModule } from "../../src/common/common.module.js";

import { MonitorProcessor } from "../../src/monitor/monitor.processor.js";
import { MonitorCheckerService } from "../../src/monitor/monitor-checker.service.js";
import { MonitorCheckService } from "../../src/monitor/monitor-check.service.js";
import { MonitorQueueService } from "../../src/monitor/monitor-queue.service.js";
import { MonitorLockService } from "../../src/monitor/monitor-lock.service.js";

import { IncidentService } from "../../src/incident/incident.service.js";
import { NotificationsService } from "../../src/notifications/notifications.service.js";

import {
  IncidentStatus,
  MonitorStatus,
  MonitorType,
  OrganizationRole,
} from "../../src/generated/prisma/enums.js";

const QUEUE_NAME = "monitor-checks";

const connection = {
  host: process.env.REDIS_HOST ?? "127.0.0.1",
  port: Number(process.env.REDIS_PORT ?? "6380"),
  maxRetriesPerRequest: null,
};

// Only email delivery is mocked.
const sendEmail = mock(
  async (_to: string, _subject: string, _text: string) => undefined,
);

let app: INestApplication;
let prisma: PrismaService;
let queue: Queue;
let queueEvents: QueueEvents;

let responseStatus = 200;
let httpServer: ReturnType<typeof Bun.serve>;

describe("Monitor integration tests", () => {
  beforeAll(async () => {
    // Protect the development database.
    const databaseUrl = process.env.DATABASE_URL;

    if (!databaseUrl) {
      throw new Error("DATABASE_URL is missing.");
    }

    const databaseName = new URL(databaseUrl).pathname.slice(1);

    if (databaseName !== "api_monitoring_test") {
      throw new Error(
        `Refusing to run tests against database: ${databaseName}`,
      );
    }

    // Start a local HTTP server for real monitor checks.
    httpServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response("Integration test response", {
          status: responseStatus,
        }),
    });

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
        }),

        PrismaModule,
        CommonModule,

        BullModule.forRoot({
          connection,
        }),

        BullModule.registerQueue({
          name: QUEUE_NAME,
        }),
      ],

      providers: [
        MonitorProcessor,
        MonitorCheckerService,
        MonitorCheckService,
        MonitorQueueService,
        MonitorLockService,
        IncidentService,
        {
          provide: NotificationsService,
          useValue: { sendEmail },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();

    // This initializes the real BullMQ worker.
    await app.init();

    prisma = app.get(PrismaService);
    queue = app.get<Queue>(getQueueToken(QUEUE_NAME));

    queueEvents = new QueueEvents(QUEUE_NAME, {
      connection: { ...connection },
    });

    await Promise.all([queue.waitUntilReady(), queueEvents.waitUntilReady()]);
  }, 30000);

  beforeEach(async () => {
    responseStatus = 200;
    sendEmail.mockClear();

    // Remove previous job schedulers.
    const schedulers = await queue.getJobSchedulers(0, 999);

    for (const scheduler of schedulers) {
      await queue.removeJobScheduler(scheduler.key);
    }

    // Clean BullMQ jobs.
    await queue.drain(true);
    await queue.clean(0, 1000, "completed");
    await queue.clean(0, 1000, "failed");

    // Clean PostgreSQL in foreign-key-safe order.
    await prisma.incident.deleteMany();
    await prisma.monitorCheck.deleteMany();
    await prisma.monitor.deleteMany();
    await prisma.organizationMember.deleteMany();
    await prisma.organization.deleteMany();
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    if (queueEvents) {
      await queueEvents.close();
    }

    if (app) {
      await app.close();
    }

    if (httpServer) {
      httpServer.stop(true);
    }
  });

  async function createTestMonitor() {
    const suffix = randomUUID();

    const owner = await prisma.user.create({
      data: {
        email: `owner-${suffix}@example.test`,
        passwordHash: "integration-test-hash",
      },
    });

    const admin = await prisma.user.create({
      data: {
        email: `admin-${suffix}@example.test`,
        passwordHash: "integration-test-hash",
      },
    });

    const organization = await prisma.organization.create({
      data: {
        name: `Integration Organization ${suffix}`,
        slug: `integration-${suffix}`,
      },
    });

    await prisma.organizationMember.createMany({
      data: [
        {
          organizationId: organization.id,
          userId: owner.id,
          role: OrganizationRole.OWNER,
        },
        {
          organizationId: organization.id,
          userId: admin.id,
          role: OrganizationRole.ADMIN,
        },
      ],
    });

    const monitor = await prisma.monitor.create({
      data: {
        organizationId: organization.id,
        name: "Integration API",
        url: `http://127.0.0.1:${httpServer.port}/health`,
        type: MonitorType.HTTP,
        intervalSeconds: 30,
        timeoutSeconds: 5,
        status: MonitorStatus.ACTIVE,
      },
    });

    return { monitor, organization };
  }

  async function enqueueCheck(monitorId: string) {
    const job = await queue.add(
      "check-monitor",
      { monitorId },
      {
        jobId: `integration-${randomUUID()}`,
      },
    );

    // Wait until the real BullMQ worker finishes.
    await job.waitUntilFinished(queueEvents, 20000);
  }

  it("should open an incident after 3 failures, pause after 6, and resolve after recovery", async () => {
    const { monitor } = await createTestMonitor();

    // Register a real BullMQ scheduler.

    // Return HTTP 503 to simulate an outage.
    responseStatus = 503;

    // Three actual BullMQ jobs.
    for (let i = 0; i < 3; i++) {
      await enqueueCheck(monitor.id);
    }

    let updatedMonitor = await prisma.monitor.findUniqueOrThrow({
      where: { id: monitor.id },
    });

    expect(updatedMonitor.consecutiveFailures).toBe(3);

    let checks = await prisma.monitorCheck.count({
      where: { monitorId: monitor.id },
    });

    expect(checks).toBe(3);

    let incidents = await prisma.incident.findMany({
      where: { monitorId: monitor.id },
    });

    expect(incidents).toHaveLength(1);
    expect(incidents[0].status).toBe(IncidentStatus.OPEN);

    // Three additional failures should pause the monitor.
    // Two more manual failures: total is now five.
    for (let i = 0; i < 2; i++) {
      await enqueueCheck(monitor.id);
    }

    updatedMonitor = await prisma.monitor.findUniqueOrThrow({
      where: { id: monitor.id },
    });

    expect(updatedMonitor.consecutiveFailures).toBe(5);

    // Now create the real recurring scheduler.
    // BullMQ immediately generates its first job.
    const schedulerId = `monitor-${monitor.id}`;

    const firstScheduledJob = await queue.upsertJobScheduler(
      schedulerId,
      { every: 300000 },
      {
        name: "check-monitor",
        data: { monitorId: monitor.id },
      },
    );

    expect(firstScheduledJob).toBeTruthy();
    expect(await queue.getJobScheduler(schedulerId)).toBeTruthy();

    // Wait for the scheduler-generated sixth check.
    await firstScheduledJob!.waitUntilFinished(queueEvents, 20000);

    updatedMonitor = await prisma.monitor.findUniqueOrThrow({
      where: { id: monitor.id },
    });

    expect(updatedMonitor.consecutiveFailures).toBe(6);
    expect(updatedMonitor.status).toBe(MonitorStatus.PAUSED);

    incidents = await prisma.incident.findMany({
      where: { monitorId: monitor.id },
    });

    expect(incidents).toHaveLength(1);
    expect(incidents[0].status).toBe(IncidentStatus.OPEN);

    // The real recurring scheduler should have been removed.
    expect(await queue.getJobScheduler(schedulerId)).toBeFalsy();

    // The organization OWNER and ADMIN should be notified.
    expect(sendEmail).toHaveBeenCalledTimes(2);

    // Simulate an administrator resuming the monitor.
    await prisma.monitor.update({
      where: { id: monitor.id },
      data: {
        status: MonitorStatus.ACTIVE,
      },
    });

    // The HTTP endpoint is healthy again.
    responseStatus = 200;

    await enqueueCheck(monitor.id);

    updatedMonitor = await prisma.monitor.findUniqueOrThrow({
      where: { id: monitor.id },
    });

    expect(updatedMonitor.consecutiveFailures).toBe(0);

    const resolvedIncident = await prisma.incident.findFirstOrThrow({
      where: { monitorId: monitor.id },
    });

    expect(resolvedIncident.status).toBe(IncidentStatus.RESOLVED);
    expect(resolvedIncident.resolvedAt).toBeInstanceOf(Date);

    checks = await prisma.monitorCheck.count({
      where: { monitorId: monitor.id },
    });

    expect(checks).toBe(7);
  }, 60000);

  it("should enforce Redis lock ownership", async () => {
    const lockService = app.get(MonitorLockService);

    const monitorId = `redis-test-${randomUUID()}`;

    const firstToken = await lockService.acquire(monitorId, 10000);

    expect(firstToken).not.toBeNull();

    const secondToken = await lockService.acquire(monitorId, 10000);

    expect(secondToken).toBeNull();

    // A worker with the wrong token must not release the lock.
    await lockService.release(monitorId, "wrong-token");

    const thirdToken = await lockService.acquire(monitorId, 10000);

    expect(thirdToken).toBeNull();

    // The actual owner can release its lock.
    await lockService.release(monitorId, firstToken!);

    const fourthToken = await lockService.acquire(monitorId, 10000);

    expect(fourthToken).not.toBeNull();

    await lockService.release(monitorId, fourthToken!);
  });
});
