import { describe, expect, it, mock } from "bun:test";
import type { Job } from "bullmq";

import { MonitorProcessor } from "./monitor.processor.js";
import { MonitorStatus } from "../generated/prisma/enums.js";

type TestMonitor = {
  id: string;
  organizationId: string;
  name: string;
  url: string;
  timeoutSeconds: number;
  status: MonitorStatus;
};

type TestOptions = {
  monitor?: TestMonitor | null;
  checkResult?: {
    status: "SUCCESS" | "FAILURE" | "TIMEOUT";
  };
  checkError?: Error;
  failureCount?: number;
  updateCounts?: number[];
  lockToken?: string | null;
  recipients?: Array<{ user: { email: string } }>;
};

const defaultMonitor: TestMonitor = {
  id: "monitor-1",
  organizationId: "org-1",
  name: "Production API",
  url: "https://api.example.com",
  timeoutSeconds: 10,
  status: MonitorStatus.ACTIVE,
};

function createHarness(options: TestOptions = {}) {
  const monitor =
    options.monitor === undefined ? defaultMonitor : options.monitor;

  // Simulates the results of successive updateMany calls.
  const updateCounts = [...(options.updateCounts ?? [1])];

  // Simulated Prisma transaction client.
  const tx = {
    monitor: {
      updateMany: mock(async () => ({
        count: updateCounts.shift() ?? 0,
      })),

      findUniqueOrThrow: mock(async () => ({
        consecutiveFailures: options.failureCount ?? 0,
      })),
    },
  };

  const prisma = {
    monitor: {
      findUnique: mock(async () => monitor),
    },

    $transaction: mock(
      async (callback: (transaction: typeof tx) => Promise<unknown>) =>
        callback(tx),
    ),

    organizationMember: {
      findMany: mock(async () => options.recipients ?? []),
    },
  };

  const monitorCheckerService = {
    check: mock(async () => {
      if (options.checkError) {
        throw options.checkError;
      }

      return options.checkResult ?? { status: "SUCCESS" as const };
    }),
  };

  const monitorCheckService = {
    createCheck: mock(async () => ({ id: "check-1" })),
  };

  const monitorQueueService = {
    removeMonitorCheck: mock(async () => undefined),
  };

  const notificationsService = {
    sendEmail: mock(async () => undefined),
  };

  const monitorLockService = {
    acquire: mock(async () =>
      options.lockToken === undefined ? "lock-token" : options.lockToken,
    ),

    release: mock(async () => undefined),
  };

  const incidentService = {
    openIncidentForMonitor: mock(async () => ({
      id: "incident-1",
    })),

    resolveIncidentForMonitor: mock(async () => ({
      count: 1,
    })),
  };

  const processor = new MonitorProcessor(
    prisma as never,
    monitorCheckerService as never,
    monitorCheckService as never,
    monitorQueueService as never,
    notificationsService as never,
    monitorLockService as never,
    incidentService as never,
  );

  return {
    processor,
    prisma,
    tx,
    monitorCheckerService,
    monitorCheckService,
    monitorQueueService,
    notificationsService,
    monitorLockService,
    incidentService,
  };
}

function createJob(): Job<{ monitorId: string }> {
  return {
    id: "job-1",
    name: "check-monitor",
    data: {
      monitorId: "monitor-1",
    },
  } as unknown as Job<{ monitorId: string }>;
}

describe("MonitorProcessor", () => {
  it("should skip when the monitor does not exist", async () => {
    const h = createHarness({
      monitor: null,
    });

    await h.processor.process(createJob());

    expect(h.monitorLockService.acquire).not.toHaveBeenCalled();
    expect(h.monitorCheckerService.check).not.toHaveBeenCalled();
  });

  it("should skip when the monitor is paused", async () => {
    const h = createHarness({
      monitor: {
        ...defaultMonitor,
        status: MonitorStatus.PAUSED,
      },
    });

    await h.processor.process(createJob());

    expect(h.monitorLockService.acquire).not.toHaveBeenCalled();
    expect(h.monitorCheckerService.check).not.toHaveBeenCalled();
  });

  it("should skip when another check holds the Redis lock", async () => {
    const h = createHarness({
      lockToken: null,
    });

    await h.processor.process(createJob());

    expect(h.monitorCheckerService.check).not.toHaveBeenCalled();
    expect(h.monitorLockService.release).not.toHaveBeenCalled();
  });

  it("should reset failures and resolve an incident after a successful check", async () => {
    const h = createHarness({
      checkResult: {
        status: "SUCCESS",
      },
      updateCounts: [1],
    });

    await h.processor.process(createJob());

    expect(h.monitorCheckService.createCheck).toHaveBeenCalledTimes(1);

    expect(h.tx.monitor.updateMany).toHaveBeenCalledTimes(1);

    expect(h.incidentService.resolveIncidentForMonitor).toHaveBeenCalledWith(
      "monitor-1",
    );

    expect(h.incidentService.openIncidentForMonitor).not.toHaveBeenCalled();

    expect(h.monitorLockService.release).toHaveBeenCalledWith(
      "monitor-1",
      "lock-token",
    );
  });

  it("should open an incident after three consecutive failures", async () => {
    const h = createHarness({
      checkResult: {
        status: "FAILURE",
      },
      failureCount: 3,
      // First call increments failures; second call does not pause.
      updateCounts: [1, 0],
    });

    await h.processor.process(createJob());

    expect(h.incidentService.openIncidentForMonitor).toHaveBeenCalledWith(
      "monitor-1",
      "Production API is experiencing downtime",
    );

    expect(h.monitorQueueService.removeMonitorCheck).not.toHaveBeenCalled();

    expect(h.notificationsService.sendEmail).not.toHaveBeenCalled();

    expect(h.monitorLockService.release).toHaveBeenCalledTimes(1);
  });

  it("should pause after six failures and notify organization administrators", async () => {
    const h = createHarness({
      checkResult: {
        status: "FAILURE",
      },
      failureCount: 6,
      // First call increments failures; second call successfully pauses.
      updateCounts: [1, 1],
      recipients: [
        { user: { email: "owner@example.com" } },
        { user: { email: "admin@example.com" } },
      ],
    });

    await h.processor.process(createJob());

    expect(h.incidentService.openIncidentForMonitor).toHaveBeenCalledTimes(1);

    expect(h.monitorQueueService.removeMonitorCheck).toHaveBeenCalledWith(
      "monitor-1",
    );

    expect(h.notificationsService.sendEmail).toHaveBeenCalledTimes(2);

    expect(h.monitorLockService.release).toHaveBeenCalledTimes(1);
  });

  it("should release the Redis lock when the HTTP check throws an error", async () => {
    const h = createHarness({
      checkError: new Error("Network error"),
    });

    await expect(h.processor.process(createJob())).rejects.toThrow(
      "Network error",
    );

    expect(h.monitorLockService.release).toHaveBeenCalledWith(
      "monitor-1",
      "lock-token",
    );

    expect(h.monitorCheckService.createCheck).not.toHaveBeenCalled();
  });
});
