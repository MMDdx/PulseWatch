import { ConfigService } from "@nestjs/config";
import { NotificationsService } from "../src/notifications/notifications.service.js";

const recipient = process.env.MAIL_TEST_TO;

if (!recipient) {
  throw new Error("MAIL_TEST_TO is not configured.");
}

const configService = new ConfigService(process.env);
const notificationsService = new NotificationsService(configService);

async function main() {

  const result = await notificationsService.sendEmail(
    // @ts-ignore
    recipient,
    "Pulsewatch - Email Integration Test",
    `Hello!

This is a test email from Pulsewatch.

Your Maileroo HTTP API integration is working successfully.

Time: ${new Date().toISOString()}
`,
  );

  console.log("Email accepted by Maileroo!");
  console.log(result);
}

main().catch((error) => {
  console.error("Email test failed:", error);
  process.exitCode = 1;
});
