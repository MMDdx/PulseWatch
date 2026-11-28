import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";

import { randomUUID } from "node:crypto";
import { ConfigModule } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";

import { PrismaModule } from "../../src/prisma/prisma.module.js";
import { PrismaService } from "../../src/prisma/prisma.service.js";
import { IncidentModule } from "../../src/incident/incident.module.js";
import { IncidentService } from "../../src/incident/incident.service.js";

describe("Incident integration tests", () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let incidentService: IncidentService;

  // Initialize these because TypeScript cannot track assignments
  // performed inside beforeAll callbacks.
  let userId = "";
  let organizationId = "";
  let monitorId = "";

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
        }),
        PrismaModule,
        IncidentModule,
      ],
    }).compile();

    await moduleRef.init();

    prisma = moduleRef.get(PrismaService);
    incidentService = moduleRef.get(IncidentService);

    // Create unique test data.
    const uniqueId = randomUUID();

    const user = await prisma.user.create({
      data: {
        email: `incident-test-${uniqueId}@example.test`,
        passwordHash: "test-password-hash",
      },
    });

    userId = user.id;

    const organization = await prisma.organization.create({
      data: {
        name: "Incident Integration Test",
        slug: `incident-test-${uniqueId}`,
      },
    });

    organizationId = organization.id;

    await prisma.organizationMember.create({
      data: {
        organizationId,
        userId,
        role: "OWNER",
      },
    });

    const monitor = await prisma.monitor.create({
      data: {
        organizationId,
        name: "Incident Test Monitor",
        url: "https://example.com",
        type: "HTTP",
        intervalSeconds: 60,
        timeoutSeconds: 10,
        status: "ACTIVE",
      },
    });

    monitorId = monitor.id;
  });

  // Clean incidents before each test.
  beforeEach(async () => {
    await prisma.incident.deleteMany({
      where: { monitorId },
    });
  });

  // Clean up all test data after completion.
  afterAll(async () => {
    if (prisma && monitorId) {
      await prisma.incident.deleteMany({
        where: { monitorId },
      });

      await prisma.monitorCheck.deleteMany({
        where: { monitorId },
      });

      await prisma.monitor.deleteMany({
        where: { id: monitorId },
      });

      await prisma.organizationMember.deleteMany({
        where: { organizationId },
      });

      await prisma.organization.deleteMany({
        where: { id: organizationId },
      });

      await prisma.user.deleteMany({
        where: { id: userId },
      });
    }

    await moduleRef?.close();
  });

  test("should open an incident for a monitor", async () => {
    await incidentService.openIncidentForMonitor(
      monitorId,
      "Monitor has failed repeatedly",
    );

    const incident = await prisma.incident.findFirst({
      where: { monitorId },
    });

    expect(incident).not.toBeNull();
    expect(incident?.status).toBe("OPEN");
    expect(incident?.title).toBe("Monitor has failed repeatedly");
  });

  test("should not create duplicate unresolved incidents", async () => {
    await incidentService.openIncidentForMonitor(monitorId, "First incident");

    await incidentService.openIncidentForMonitor(monitorId, "Second incident");

    const incidents = await prisma.incident.findMany({
      where: {
        monitorId,
        status: { in: ["OPEN", "ACKNOWLEDGED"] },
      },
    });

    expect(incidents).toHaveLength(1);
  });

  test("should resolve an open incident", async () => {
    await incidentService.openIncidentForMonitor(monitorId, "Monitor failure");

    await incidentService.resolveIncidentForMonitor(monitorId);

    const incident = await prisma.incident.findFirst({
      where: { monitorId },
    });

    expect(incident?.status).toBe("RESOLVED");
    expect(incident?.resolvedAt).not.toBeNull();
  });

  test("should resolve both OPEN and ACKNOWLEDGED incidents", async () => {
    await incidentService.openIncidentForMonitor(monitorId, "Open incident");

    await prisma.incident.create({
      data: {
        monitorId,
        title: "Acknowledged incident",
        status: "ACKNOWLEDGED",
        startedAt: new Date(),
      },
    });

    await incidentService.resolveIncidentForMonitor(monitorId);

    const incidents = await prisma.incident.findMany({
      where: { monitorId },
    });

    expect(incidents).toHaveLength(2);

    for (const incident of incidents) {
      expect(incident.status).toBe("RESOLVED");
      expect(incident.resolvedAt).not.toBeNull();
    }
  });

  test("should allow a new incident after the previous one is resolved", async () => {
    await incidentService.openIncidentForMonitor(monitorId, "First incident");

    await incidentService.resolveIncidentForMonitor(monitorId);

    await incidentService.openIncidentForMonitor(monitorId, "Second incident");

    const incidents = await prisma.incident.findMany({
      where: { monitorId },
    });

    expect(incidents).toHaveLength(2);

    expect(
      incidents.filter((incident) => incident.status === "OPEN"),
    ).toHaveLength(1);

    expect(
      incidents.filter((incident) => incident.status === "RESOLVED"),
    ).toHaveLength(1);
  });

  test("resolving incidents more than once should not cause an error", async () => {
    await incidentService.openIncidentForMonitor(monitorId, "Monitor failure");

    await incidentService.resolveIncidentForMonitor(monitorId);
    await incidentService.resolveIncidentForMonitor(monitorId);

    const incident = await prisma.incident.findFirst({
      where: { monitorId },
    });

    expect(incident?.status).toBe("RESOLVED");
  });
});
