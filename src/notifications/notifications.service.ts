import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

interface MailerooResponse {
  success: boolean;
  message?: string;
  data?: {
    reference_id?: string;
  } | null;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(private readonly configService: ConfigService) {}

  async sendEmail(to: string, subject: string, text: string) {
    const apiKey = this.configService.getOrThrow<string>("MAILEROO_API_KEY");

    const fromEmail = this.configService.getOrThrow<string>("MAIL_FROM_EMAIL");

    const fromName =
      this.configService.get<string>("MAIL_FROM_NAME") ?? "Pulse Watch";

    try {
      const response = await fetch("https://smtp.maileroo.com/api/v2/emails", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Api-Key": apiKey,
        },
        body: JSON.stringify({
          from: {
            address: fromEmail,
            display_name: fromName,
          },
          to: [{ address: to }],
          subject,
          plain: text,
        }),
        signal: AbortSignal.timeout(10_000),
      });

      const responseText = await response.text();

      let result: MailerooResponse;

      try {
        result = JSON.parse(responseText) as MailerooResponse;
      } catch {
        result = {
          success: false,
          message: "Invalid response from Maileroo.",
        };
      }

      if (!response.ok || result.success !== true) {
        throw new Error(
          `Maileroo API failed (${response.status}): ${
            result.message ?? "Unknown error"
          }`,
        );
      }

      this.logger.log(
        `Email accepted by Maileroo. Reference: ${
          result.data?.reference_id ?? "unavailable"
        }`,
      );

      return result;
    } catch (error) {
      this.logger.error(
        `Email delivery failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );

      throw error;
    }
  }
}
