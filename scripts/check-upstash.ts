import { Redis } from "ioredis";
import { randomUUID } from "node:crypto";

const redisUrl = process.env.REDIS_URL;

if (!redisUrl) {
  throw new Error("REDIS_URL is not configured.");
}

const redis = new Redis(redisUrl, {
  lazyConnect: true,
  connectTimeout: 5000,
  commandTimeout: 5000,
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
});

try {
  await redis.connect();

  // 1. Verify connection and authentication.
  const pong = await redis.ping();
  console.log("PING:", pong);

  // 2. Test writing.
  const key = `api-monitoring:test:${randomUUID()}`;

  await redis.set(key, "connection-successful", "EX", 30);
  console.log("SET: successful");

  // 3. Test reading.
  const value = await redis.get(key);

  if (value !== "connection-successful") {
    throw new Error("Redis GET returned an unexpected value.");
  }

  console.log("GET:", value);

  // 4. Test deletion.
  const deleted = await redis.del(key);
  console.log("DEL:", deleted);

  console.log("\nUpstash Redis connection verified!");
} catch (error) {
  console.error("Upstash connection failed:", error);
  process.exitCode = 1;
} finally {
  if (redis.status === "ready") {
    await redis.quit();
  } else {
    redis.disconnect();
  }
}
