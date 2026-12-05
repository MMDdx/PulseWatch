import { NestFactory } from "@nestjs/core";
import { WorkerModule } from "./worker.module.js";

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);

  app.enableShutdownHooks();

  console.log("Monitoring background worker started.");
}

bootstrap().catch((error) => {
  console.error("Failed to start monitoring worker:", error);
  process.exitCode = 1;
});
