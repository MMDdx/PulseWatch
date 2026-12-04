import { Injectable, Logger, OnModuleDestroy , OnModuleInit} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Redis } from "ioredis";
import { randomUUID } from "node:crypto";

@Injectable()
export class MonitorLockService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MonitorLockService.name);
  private readonly redis: Redis;

  constructor(private readonly configService: ConfigService) {
    const redisUrl = this.configService.get<string>("REDIS_URL");

    const connectionOptions = {
      connectionName: `api-monitoring-monitor-lock-${process.pid}`,
      connectTimeout: 5_000,
      commandTimeout: 2_000,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      lazyConnect: true,
      retryStrategy: (times: number) => {
        const delay = Math.min(times * 250, 5_000);
        const jitter = Math.floor(Math.random() * 100);

        return delay + jitter;
      },
    };

    if (redisUrl) {
      // Upstash: rediss:// automatically enables TLS.
      this.redis = new Redis(redisUrl, connectionOptions);
    } else {
      // Local development and integration tests.
      this.redis = new Redis({
        ...connectionOptions,
        host: this.configService.get<string>("REDIS_HOST", "127.0.0.1"),
        port: Number(this.configService.get<string>("REDIS_PORT", "6379")),
        username: this.configService.get<string>("REDIS_USERNAME") || undefined,
        password: this.configService.get<string>("REDIS_PASSWORD") || undefined,
        ...(this.configService.get<string>("REDIS_TLS") === "true"
          ? { tls: {} }
          : {}),
      });
    }

    this.redis.on("error", (error: Error) => {
      this.logger.error(`Monitor lock Redis error: ${error.message}`);
    });
  }

  async acquire(monitorId: string, ttlMs: number): Promise<string | null> {
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) {
      throw new RangeError("Lock TTL must be a positive integer.");
    }

    const key = `monitor-check-lock:${monitorId}`;
    const token = randomUUID();

    const result = await this.redis.set(key, token, "PX", ttlMs, "NX");

    return result === "OK" ? token : null;
  }

  async release(monitorId: string, token: string): Promise<void> {
    const key = `monitor-check-lock:${monitorId}`;

    const script = `
      if redis.call("get", KEYS[1]) == ARGV[1] then
        return redis.call("del", KEYS[1])
      end
      return 0
    `;

    await this.redis.eval(script, 1, key, token);
  }

  onModuleDestroy(): void {
    this.redis.disconnect();
  }

  async onModuleInit(): Promise<void> {
    try {
      if (this.redis.status === "wait") {
        await this.redis.connect();
      }

      await this.redis.ping();

      this.logger.log("Monitor lock Redis connection established.");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      this.logger.error(`Failed to initialize monitor lock Redis: ${message}`);

      this.redis.disconnect();

      throw new Error(
        "Monitor lock Redis is unavailable. Application startup aborted.",
      );
    }
  }
}
