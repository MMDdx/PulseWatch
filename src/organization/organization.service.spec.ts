import { Test, TestingModule } from '@nestjs/testing';
import { OrganizationService } from './organization.service.js';
import { OrganizationAccessService } from "../common/organization-access.service.js";
import { PrismaService } from "../prisma/prisma.service.js";

describe('OrganizationService', () => {
  let service: OrganizationService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrganizationService,
        {
          provide: PrismaService,
          useValue: {},
        },
        {
          provide: OrganizationAccessService,
          useValue: {},
        },
      ],
    }).compile();

    service = module.get<OrganizationService>(OrganizationService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
