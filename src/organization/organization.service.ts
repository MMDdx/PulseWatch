import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException
} from '@nestjs/common';
import  {PrismaService} from '../prisma/prisma.service.js';
import { createOrganizationDto } from "./dtos/create-organization.dto.js";
import { AuthUser } from "../auth/types/auth-user.type.js";
import slugify from "slugify";
import {AddMemberToOrganizationDto} from "./dtos/add-member.dto.js";
import { OrganizationMember, Prisma } from "../generated/prisma/client.js";
import { OrganizationAccessService } from "../common/organization-access.service.js";

@Injectable()
export class OrganizationService {
  constructor(
    private readonly prisma: PrismaService,
    private organizationAccessService: OrganizationAccessService,
  ) {}

  async createOrganization(dto: createOrganizationDto, user: AuthUser) {
    return await this.prisma.organization.create({
      data: {
        name: dto.name,
        slug: slugify(dto.name, { lower: true, strict: true }),
        memberships: {
          create: {
            userId: user.id,
            role: "OWNER",
          },
        },
      },
    });
  }

  async getOrganizations(user: AuthUser) {
    return this.prisma.organization.findMany({
      where: {
        memberships: {
          some: {
            userId: user.id,
          },
        },
      },
    });
  }

  async getOrganizationById(id: string, user: AuthUser) {
    const organization = await this.prisma.organization.findFirst({
      where: {
        id,
        memberships: {
          some: {
            userId: user.id,
          },
        },
      },
    });

    if (!organization) {
      throw new NotFoundException("Organization not found");
    }

    return organization;
  }

  async addMemberToOrganization(
    id: string,
    addMemberDto: AddMemberToOrganizationDto,
    user: AuthUser,
  ) {
    const { organization, membership } =
      await this.organizationAccessService.getOrganizationWithMembership(
        id,
        user.id,
      );

    this.organizationAccessService.assertOrganizationAdmin(membership);

    if (membership.role === "ADMIN" && addMemberDto.role !== "MEMBER") {
      throw new ForbiddenException(
        "Admins can only add members with the MEMBER role.",
      );
    }

    try {
      return await this.prisma.organizationMember.create({
        data: {
          organizationId: id,
          userId: addMemberDto.memberId,
          role: addMemberDto.role,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        throw new ConflictException(
          "User is already a member of this organization.",
        );
      }

      throw error;
    }
  }

  async deleteMemberFromOrganization(
    id: string,
    memberId: string,
    user: AuthUser,
  ) {
    const { membership, organization } =
      await this.organizationAccessService.getOrganizationWithMembership(
        id,
        user.id,
      );

    this.organizationAccessService.assertOrganizationAdmin(membership);

    const targetMembership = await this.prisma.organizationMember.findUnique({
      where: {
        organizationId_userId: {
          organizationId: id,
          userId: memberId,
        },
      },
    });

    if (!targetMembership) {
      throw new NotFoundException("Member not found in this organization.");
    }

    // Admins can only remove regular members.
    if (membership.role === "ADMIN" && targetMembership.role !== "MEMBER") {
      throw new ForbiddenException("Admins can only remove regular members.");
    }

    // Prevent removing the last organization owner.
    if (targetMembership.role === "OWNER") {
      const ownerCount = organization.memberships.filter(
        (member) => member.role === "OWNER",
      ).length;

      if (ownerCount <= 1) {
        throw new ForbiddenException(
          "Cannot remove the last owner of an organization.",
        );
      }
    }

    return this.prisma.organizationMember.delete({
      where: {
        organizationId_userId: {
          organizationId: id,
          userId: memberId,
        },
      },
    });
  }
}
