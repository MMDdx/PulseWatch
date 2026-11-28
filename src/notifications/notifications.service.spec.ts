import { Test, TestingModule } from '@nestjs/testing';
import { NotificationsService } from './notifications.service.js';
import { ConfigService } from "@nestjs/config";

describe('NotificationsService', () => {
  let service: NotificationsService;

  beforeEach(async () => {
    const mockConfigService = {
      getOrThrow: (key: string) => {
        const config: Record<string, string | number> = {
          MAILEROO_HOST: "smtp.example.com",
          MAILEROO_PORT: 587,
          MAILEROO_USER: "test-user",
          MAILEROO_PASSWORD: "test-password",
          MAILEROO_FROM: "test@example.com",
        };

        return config[key];
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationsService,
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
      ],
    }).compile();

    service = module.get<NotificationsService>(NotificationsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
