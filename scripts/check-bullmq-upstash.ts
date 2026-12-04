import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { randomUUID } from "node:crypto";

const redisUrl = process.env.REDIS_URL;

if (!redisUrl) {
  throw new Error("REDIS_URL is not configured.");
}

const queueName = `upstash-smoke-${randomUUID()}`;
const marker = randomUUID();

const producerRedis = new Redis(redisUrl, {
  connectTimeout: 5_000,
  maxRetriesPerRequest: 1,
});

const workerRedis = new Redis(redisUrl, {
  connectTimeout: 5_000,
  maxRetriesPerRequest: null,
});

const queue = new Queue(queueName, {
  connection: producerRedis,
  defaultJobOptions: {
    removeOnComplete: true,
    removeOnFail: true,
  },
});

const worker = new Worker(
  queueName,
  async (job) => {
    console.log("Processing job:", job.name);

    return {
      message: job.data.message,
      processed: true,
    };
  },
  {
    connection: workerRedis,
  },
);

queue.on("error", (error) => {
  console.error("Queue error:", error);
});

worker.on("error", (error) => {
  console.error("Worker error:", error);
});

async function closeRedis(client: Redis): Promise<void> {
  if (client.status === "ready") {
    try {
      await client.quit();
      return;
    } catch {
      // Fall back to immediate disconnection.
    }
  }

  client.disconnect();
}

async function main() {
  try {
    await Promise.all([queue.waitUntilReady(), worker.waitUntilReady()]);

    console.log("BullMQ connected to Upstash!");

    const completed = new Promise<unknown>((resolve, reject) => {
      worker.once("completed", (job, result) => {
        if (job.data.marker === marker) {
          resolve(result);
        }
      });

      worker.once("failed", (job, error) => {
        if (job?.data.marker === marker) {
          reject(error);
        }
      });
    });

    const job = await queue.add("upstash-smoke-test", {
      message: "Hello from BullMQ!",
      marker,
    });

    console.log("Job added:", job.id);

    let timeout: ReturnType<typeof setTimeout>;

    try {
      const result = await Promise.race([
        completed,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error("BullMQ processing timed out.")),
            15_000,
          );
        }),
      ]);

      console.log("Job completed successfully!");
      console.log("Result:", result);
    } finally {
      clearTimeout(timeout!);
    }
  } finally {
    try {
      await worker.close();
    } finally {
      try {
        await queue.close();
      } finally {
        await Promise.all([closeRedis(producerRedis), closeRedis(workerRedis)]);
      }
    }
  }
}

await main();
