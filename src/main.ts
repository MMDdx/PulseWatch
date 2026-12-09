import { NestFactory } from "@nestjs/core";
import { ValidationPipe } from "@nestjs/common";

import { AppModule } from "./app.module.js";

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
    }),
  );

  // Configure allowed frontend origins.
  const configuredOrigins =
    process.env.FRONTEND_ORIGIN?.split(",")
      .map((origin) => origin.trim())
      .filter(Boolean) ?? [];

  const allowedOrigins = new Set(configuredOrigins);

  // Allow the local Vite development server outside production.
  if (process.env.NODE_ENV !== "production") {
    allowedOrigins.add("http://localhost:5173");
  }

  const corsOptions: NonNullable<Parameters<typeof app.enableCors>[0]> = {
    origin: (
      origin: string | undefined,
      callback: (
        error: Error | null,
        allow?: boolean | string | RegExp | Array<string | RegExp>,
      ) => void,
    ): void => {
      // Allow requests without an Origin header (e.g. curl).
      if (!origin || allowedOrigins.has(origin)) {
        return callback(null, true);
      }

      return callback(null, false);
    },

    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],

    allowedHeaders: ["Content-Type", "Authorization"],

    credentials: false,
    maxAge: 86400,
  };

  app.enableCors(corsOptions);

  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 3000);

  await app.listen(port, "0.0.0.0");
}

await bootstrap();
