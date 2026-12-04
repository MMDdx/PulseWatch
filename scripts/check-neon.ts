import { ConfigService } from "@nestjs/config";
import { PrismaService } from "../src/prisma/prisma.service.js";

const configService = new ConfigService(process.env);
const prisma = new PrismaService(configService);

try {
  await prisma.$connect();

  const result = await prisma.$queryRaw`
    SELECT 1 AS connected
  `;

  console.log("Neon pooled connection successful!");
  console.log(result);
} catch (error) {
  console.error("Neon connection failed:", error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
