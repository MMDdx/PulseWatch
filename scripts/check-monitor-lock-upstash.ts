import { ConfigService } from "@nestjs/config";
import { randomUUID } from "node:crypto";

import { MonitorLockService } from "../src/monitor/monitor-lock.service.js";

const lockService = new MonitorLockService(new ConfigService(process.env));

const monitorId = `upstash-lock-test-${randomUUID()}`;

let heldToken: string | null = null;

async function main() {

  try {
    await lockService.onModuleInit();
    // Acquire the initial lock.

    heldToken = await lockService.acquire(monitorId, 15_000);

    if (!heldToken) {
      throw new Error("Failed to acquire initial lock.");
    }

    console.log("1. Lock acquired successfully!");

    // Attempt to acquire the same lock again.
    const secondToken = await lockService.acquire(monitorId, 15_000);

    if (secondToken !== null) {
      throw new Error("Another client acquired an existing lock.");
    }

    console.log("2. Duplicate acquisition correctly rejected!");

    // Attempt release with an incorrect token.
    await lockService.release(monitorId, randomUUID());

    const stillLocked = await lockService.acquire(monitorId, 15_000);

    if (stillLocked !== null) {
      throw new Error("Incorrect token released the lock.");
    }

    console.log("3. Incorrect token cannot release the lock!");

    // Release with the correct token.
    await lockService.release(monitorId, heldToken);
    heldToken = null;

    console.log("4. Correct token released the lock!");

    // Verify that another acquisition now succeeds.
    heldToken = await lockService.acquire(monitorId, 15_000);

    if (!heldToken) {
      throw new Error("Failed to reacquire released lock.");
    }

    console.log("5. Lock successfully reacquired!");

    console.log("\nMonitorLockService is working with Upstash!");
  } finally {
    if (heldToken) {
      await lockService.release(monitorId, heldToken);
    }

    lockService.onModuleDestroy();
  }
}

await main();
