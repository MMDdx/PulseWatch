import { randomUUID } from "node:crypto";
import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Redis } from "ioredis";
import type { ThrottlerStorage } from "@nestjs/throttler";
import {
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
} from "@nestjs/common";

const INCREMENT_SCRIPT = `
  local hitsKey = KEYS[1]
  local blockKey = KEYS[2]

  local ttl = tonumber(ARGV[1])
  local limit = tonumber(ARGV[2])
  local blockDuration = tonumber(ARGV[3])
  local requestId = ARGV[4]

  -- Use Redis's clock so all application instances share the same time.
  local redisTime = redis.call("TIME")
  local now = tonumber(redisTime[1]) * 1000
    + math.floor(tonumber(redisTime[2]) / 1000)

  -- Remove requests that have passed their individual TTL.
  redis.call(
    "ZREMRANGEBYSCORE",
    hitsKey,
    "-inf",
    now - ttl
  )

  local totalHits = redis.call("ZCARD", hitsKey)

  -- Calculate the time until the oldest request expires.
  local function getTimeToExpireMs()
    local oldest = redis.call(
      "ZRANGE",
      hitsKey,
      0,
      0,
      "WITHSCORES"
    )

    if #oldest == 0 then
      return ttl
    end

    return math.max(
      0,
      tonumber(oldest[2]) + ttl - now
    )
  end

  local timeToExpireMs = getTimeToExpireMs()
  local timeToBlockExpire = redis.call("PTTL", blockKey)

  -- An active block takes precedence.
  if timeToBlockExpire > 0 then
    return {
      totalHits,
      timeToExpireMs,
      1,
      timeToBlockExpire
    }
  end

  -- No additional blocking period: reject requests without recording
  -- them, allowing access again when the oldest hit expires.
  if blockDuration <= 0 then
    if totalHits >= limit then
      return {
        totalHits + 1,
        timeToExpireMs,
        1,
        timeToExpireMs
      }
    end

    redis.call("ZADD", hitsKey, now, requestId)
    redis.call("PEXPIRE", hitsKey, ttl)

    totalHits = totalHits + 1
    timeToExpireMs = getTimeToExpireMs()

    return {
      totalHits,
      timeToExpireMs,
      0,
      0
    }
  end

  -- Record the request.
  redis.call("ZADD", hitsKey, now, requestId)
  redis.call("PEXPIRE", hitsKey, ttl)

  totalHits = totalHits + 1
  timeToExpireMs = getTimeToExpireMs()

  -- Start a separate blocking period after exceeding the limit.
  if totalHits > limit then
    redis.call("SET", blockKey, "1", "PX", blockDuration)

    -- Clear this request window when the block expires.
    redis.call("PEXPIRE", hitsKey, blockDuration)

    return {
      totalHits,
      timeToExpireMs,
      1,
      blockDuration
    }
  end

  return {
    totalHits,
    timeToExpireMs,
    0,
    0
  }
`;

type ThrottlerStorageResult = Awaited<
  ReturnType<ThrottlerStorage["increment"]>
>;

@Injectable()
export class RedisThrottlerStorage
  implements ThrottlerStorage, OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private redisHealthy = false;
  private readonly redis: Redis;
  private readonly keyPrefix: string;
  private isClosing = false;

  constructor(private readonly configService: ConfigService) {
    const environment =
      configService.get<string>("NODE_ENV") ??
      process.env.NODE_ENV ??
      "development";

    const redisUrl = configService.get<string>("REDIS_URL");
    const redisPassword = configService.get<string>("REDIS_PASSWORD");
    const useTls = configService.get<string>("REDIS_TLS") === "true";

    // Enforce secure Redis configuration in production.
    const isRender = configService.get<string>("RENDER") === "true";

    if (environment === "production") {
      if (redisUrl) {
        const parsedUrl = new URL(redisUrl);

        const hasCredentials =
          Boolean(parsedUrl.username) && Boolean(parsedUrl.password);

        const isExternalTls = parsedUrl.protocol === "rediss:";

        const isAuthenticatedRenderInternal =
          isRender && parsedUrl.protocol === "redis:";

        if (
          !hasCredentials ||
          (!isExternalTls && !isAuthenticatedRenderInternal)
        ) {
          throw new Error(
            "Production Redis must use authenticated TLS or an authenticated Render private-network connection.",
          );
        }
      } else if (!useTls || !redisPassword) {
        throw new Error("Production Redis requires TLS and authentication.");
      }
    }

    const connectionOptions = {
      connectionName: `api-monitoring-throttler-${process.pid}`,
      lazyConnect: true,
      connectTimeout: 5_000,
      commandTimeout: 2_000,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,

      retryStrategy: (times: number) => {
        const delay = Math.min(times * 250, 5_000);
        const jitter = Math.floor(Math.random() * 100);

        return delay + jitter;
      },
    };

    if (redisUrl) {
      this.redis = new Redis(redisUrl, connectionOptions);
    } else {
      this.redis = new Redis({
        ...connectionOptions,
        host: configService.get<string>("REDIS_HOST", "127.0.0.1"),
        port: Number(configService.get<string>("REDIS_PORT", "6379")),
        username: configService.get<string>("REDIS_USERNAME") || undefined,
        password: redisPassword || undefined,
        ...(useTls ? { tls: {} } : {}),
      });
    }

    this.redis.on("error", (error: Error) => {
      if (this.redisHealthy) {
        this.logger.error(
          `Redis rate-limiter connection lost: ${error.message}`,
        );
      }

      this.redisHealthy = false;
    });

    this.redis.on("ready", () => {
      if (!this.redisHealthy) {
        this.logger.log("Redis rate-limiter connection established.");
      }

      this.redisHealthy = true;
    });

    const defaultPrefix =
      environment === "test"
        ? `api-monitoring:test:${process.pid}:${randomUUID()}`
        : "api-monitoring:throttler";

    this.keyPrefix =
      configService.get<string>("THROTTLER_KEY_PREFIX") ?? defaultPrefix;
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageResult> {
    if (!Number.isFinite(ttl) || ttl <= 0) {
      throw new RangeError("Throttler TTL must be greater than zero");
    }

    if (!Number.isSafeInteger(limit) || limit < 0) {
      throw new RangeError("Throttler limit must be a non-negative integer");
    }

    if (!Number.isFinite(blockDuration) || blockDuration < 0) {
      throw new RangeError("Block duration must be non-negative");
    }

    const baseKey = `${this.keyPrefix}:${throttlerName}:{${key}}`;
    const hitsKey = `${baseKey}:hits`;
    const blockKey = `${baseKey}:blocked`;

    let result: unknown;

    try {
      result = await this.redis.eval(
        INCREMENT_SCRIPT,
        2,
        hitsKey,
        blockKey,
        ttl,
        limit,
        blockDuration,
        randomUUID(),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      this.logger.error(`Redis rate-limit operation failed: ${message}`);

      throw new ServiceUnavailableException(
        "Rate limiting is temporarily unavailable.",
      );
    }

    if (!Array.isArray(result) || result.length !== 4) {
      throw new Error("Invalid response from Redis throttler storage");
    }

    const [totalHitsRaw, timeToExpireRaw, isBlockedRaw, timeToBlockExpireRaw] =
      result;

    const totalHits = Number(totalHitsRaw);
    const timeToExpireMs = Number(timeToExpireRaw);
    const isBlocked = Number(isBlockedRaw) === 1;
    const timeToBlockExpireMs = Number(timeToBlockExpireRaw);

    if (
      !Number.isFinite(totalHits) ||
      !Number.isFinite(timeToExpireMs) ||
      !Number.isFinite(timeToBlockExpireMs)
    ) {
      throw new Error("Invalid values returned by Redis throttler storage");
    }

    return {
      totalHits,
      timeToExpire: Math.ceil(Math.max(0, timeToExpireMs) / 1000),
      isBlocked,
      timeToBlockExpire: Math.ceil(Math.max(0, timeToBlockExpireMs) / 1000),
    };
  }

  onModuleDestroy(): void {
    if (this.isClosing) return;

    this.isClosing = true;
    this.redis.disconnect();
  }

  async onModuleInit(): Promise<void> {
    try {
      if (this.redis.status === "wait") {
        // No connection has started yet.
        await this.redis.connect();
      } else if (this.redis.status !== "ready") {
        // A connection is already in progress.
        await this.waitForRedisReady();
      }

      // Verify that Redis actually accepts commands.
      await this.redis.ping();

      this.redisHealthy = true;

      this.logger.log("Redis rate-limiter storage is ready.");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      this.logger.error(
        `Failed to initialize Redis rate-limiter storage: ${message}`,
      );

      this.redis.disconnect();

      throw new Error("Redis is unavailable. Application startup aborted.");
    }
  }

  private async waitForRedisReady(): Promise<void> {
    if (this.redis.status === "ready") {
      return;
    }

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error("Timed out waiting for Redis connection"));
      }, 7_000);

      const cleanup = () => {
        clearTimeout(timeout);
        this.redis.off("ready", onReady);
        this.redis.off("error", onError);
      };

      const onReady = () => {
        cleanup();
        resolve();
      };

      const onError = (error: Error) => {
        cleanup();
        reject(error);
      };

      this.redis.once("ready", onReady);
      this.redis.once("error", onError);

      // Avoid a race if Redis became ready while listeners were being added.
      if (this.redis.status === "ready") {
        onReady();
      }
    });
  }
}
