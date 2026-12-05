import { ConfigService } from "@nestjs/config";

export function createBullConnectionOptions(configService: ConfigService) {
  const redisUrl = configService.get<string>("REDIS_URL");

  if (redisUrl) {
    const url = new URL(redisUrl);

    if (url.protocol !== "redis:" && url.protocol !== "rediss:") {
      throw new Error("Invalid Redis URL protocol.");
    }

    const database =
      url.pathname.length > 1 ? Number(url.pathname.slice(1)) : undefined;

    if (database !== undefined && !Number.isInteger(database)) {
      throw new Error("Invalid Redis database in REDIS_URL");
    }

    return {
      connection: {
        host: url.hostname,
        port: url.port ? Number(url.port) : 6379,
        ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
        ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
        ...(url.protocol === "rediss:" ? { tls: {} } : {}),
        ...(database !== undefined ? { db: database } : {}),
      },
    };
  }

  return {
    connection: {
      host: configService.get<string>("REDIS_HOST", "127.0.0.1"),
      port: Number(configService.get<string>("REDIS_PORT", "6379")),
      username: configService.get<string>("REDIS_USERNAME") || undefined,
      password: configService.get<string>("REDIS_PASSWORD") || undefined,
      ...(configService.get<string>("REDIS_TLS") === "true" ? { tls: {} } : {}),
    },
  };
}
