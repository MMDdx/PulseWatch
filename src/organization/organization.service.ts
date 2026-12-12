import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import  {PrismaService} from '../prisma/prisma.service.js';
import { createOrganizationDto } from "./dtos/create-organization.dto.js";
import { AuthUser } from "../auth/types/auth-user.type.js";
import slugify from "slugify";
import {AddMemberToOrganizationDto} from "./dtos/add-member.dto.js";
import {
  InvitationStatus,
  OrganizationMember,
  OrganizationRole,
  Prisma,
} from "../generated/prisma/client.js";
import { OrganizationAccessService } from "../common/organization-access.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { CreateOrganizationInvitationDto } from "./dtos/invitation.dto.js";
import { createHash, randomBytes } from "crypto";
import { ConfigService } from "@nestjs/config";

@Injectable()
export class OrganizationService {
  constructor(
    private readonly prisma: PrismaService,
    private organizationAccessService: OrganizationAccessService,
    private readonly notificationsService: NotificationsService,
    private readonly configService: ConfigService,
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

      select: {
        id: true,
        name: true,
        slug: true,
        createdAt: true,
        updatedAt: true,

        memberships: {
          where: {
            userId: user.id,
          },

          select: {
            role: true,
          },

          take: 1,
        },
      },
    });

    if (!organization) {
      throw new NotFoundException("Organization not found");
    }

    const membership = organization.memberships[0];

    if (!membership) {
      throw new NotFoundException("Organization not found");
    }

    const { memberships, ...organizationData } = organization;

    return {
      ...organizationData,
      currentUserRole: membership.role,
    };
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

  async getOrganizationMembers(id: string, user: AuthUser) {
    // Verify that the organization exists
    // and the requesting user is a member.
    await this.organizationAccessService.getOrganizationWithMembership(
      id,
      user.id,
    );

    const memberships = await this.prisma.organizationMember.findMany({
      where: {
        organizationId: id,
      },

      orderBy: {
        createdAt: "asc",
      },

      select: {
        userId: true,
        role: true,
        createdAt: true,

        user: {
          select: {
            email: true,
          },
        },
      },
    });

    return {
      members: memberships.map((membership) => ({
        userId: membership.userId,
        email: membership.user.email,
        role: membership.role,
        joinedAt: membership.createdAt,
      })),
    };
  }

  async sendInvitation(
    id: string,
    invitationBodyDto: CreateOrganizationInvitationDto,
    user: AuthUser,
  ) {
    const { membership, organization } =
      await this.organizationAccessService.getOrganizationWithMembership(
        id,
        user.id,
      );
    this.organizationAccessService.assertOrganizationAdmin(membership);

    if (invitationBodyDto.role === OrganizationRole.OWNER) {
      throw new BadRequestException(
        "OWNER role cannot be assigned through an invitation.",
      );
    }

    // Admins can only invite regular members.
    if (
      membership.role === OrganizationRole.ADMIN &&
      invitationBodyDto.role !== OrganizationRole.MEMBER
    ) {
      throw new ForbiddenException(
        "Admins can only invite users with the MEMBER role.",
      );
    }

    const email = invitationBodyDto.email.trim().toLowerCase();

    // 3. Check whether the user is already a member.
    const existingUser = await this.prisma.user.findFirst({
      where: {
        email: {
          equals: email,
          mode: "insensitive",
        },
      },
      select: {
        id: true,
      },
    });

    if (existingUser) {
      const existingMembership =
        await this.prisma.organizationMember.findUnique({
          where: {
            organizationId_userId: {
              organizationId: organization.id,
              userId: existingUser.id,
            },
          },
        });

      if (existingMembership) {
        throw new ConflictException(
          "This user is already a member of the organization.",
        );
      }
    }

    // 4. Check for an existing invitation.
    const existingInvitation =
      await this.prisma.organizationInvitation.findUnique({
        where: {
          organizationId_email: {
            organizationId: organization.id,
            email,
          },
        },
      });

    const now = new Date();

    // Don't create another active invitation.
    if (
      existingInvitation?.status === InvitationStatus.PENDING &&
      existingInvitation.expiresAt > now
    ) {
      throw new ConflictException(
        "An active invitation already exists for this email.",
      );
    }

    // 5. Generate a secure invitation token.
    const rawToken = randomBytes(32).toString("base64url");

    const tokenHash = createHash("sha256").update(rawToken).digest("hex");

    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    // 6. Get frontend URL.
    const frontendUrl = this.configService
      .getOrThrow<string>("FRONTEND_URL")
      .replace(/\/+$/, "");

    const invitationUrl = new URL("/accept-invitation", `${frontendUrl}/`);

    invitationUrl.searchParams.set("token", rawToken);

    // 7. Create a new invitation or reissue an expired/revoked one.
    const invitation = existingInvitation
      ? await this.prisma.organizationInvitation.update({
          where: {
            id: existingInvitation.id,
          },
          data: {
            email,
            role: invitationBodyDto.role,
            status: InvitationStatus.PENDING,
            tokenHash,
            invitedById: user.id,
            expiresAt,
            acceptedAt: null,
            revokedAt: null,
          },
        })
      : await this.prisma.organizationInvitation.create({
          data: {
            organizationId: organization.id,
            email,
            role: invitationBodyDto.role,
            status: InvitationStatus.PENDING,
            tokenHash,
            invitedById: user.id,
            expiresAt,
          },
        });

    // 8. Send invitation email.
    const subject = `You're invited to join ${organization.name} on Pulsewatch`;

    const message = `
Hello,

${user.email} has invited you to join "${organization.name}" on Pulsewatch.

Your assigned organization role will be: ${invitationBodyDto.role}

Accept your invitation using the following link:

${invitationUrl.toString()}

This invitation expires on ${expiresAt.toISOString()}.

If you weren't expecting this invitation, you can safely ignore this email.

Pulsewatch
Know when your APIs stop beating.
  `.trim();

    try {
      await this.notificationsService.sendEmail(email, subject, message);
    } catch (error) {
      // Don't leave an unusable pending invitation behind.
      await this.prisma.organizationInvitation.update({
        where: {
          id: invitation.id,
        },
        data: {
          status: InvitationStatus.REVOKED,
          revokedAt: new Date(),
        },
      });

      throw new ServiceUnavailableException(
        "Unable to send the invitation email. Please try again.",
      );
    }

    // Never expose the raw invitation token in the API response.
    return {
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      status: invitation.status,
      expiresAt: invitation.expiresAt,
      createdAt: invitation.createdAt,
    };
  }

  async getOrganizationInvitations(organizationId: string, user: AuthUser) {
    const { membership } =
      await this.organizationAccessService.getOrganizationWithMembership(
        organizationId,
        user.id,
      );

    this.organizationAccessService.assertOrganizationAdmin(membership);

    const invitations = await this.prisma.organizationInvitation.findMany({
      where: {
        organizationId,
      },
      orderBy: {
        createdAt: "desc",
      },
      select: {
        id: true,
        email: true,
        role: true,
        status: true,
        expiresAt: true,
        acceptedAt: true,
        revokedAt: true,
        createdAt: true,
        invitedBy: {
          select: {
            id: true,
            email: true,
          },
        },
      },
    });

    const now = new Date();

    return {
      invitations: invitations.map((invitation) => ({
        ...invitation,
        status:
          invitation.status === "PENDING" && invitation.expiresAt <= now
            ? "EXPIRED"
            : invitation.status,
      })),
    };
  }

  async revokeInvitation(
    organizationId: string,
    invitationId: string,
    user: AuthUser,
  ) {
    const { membership } =
      await this.organizationAccessService.getOrganizationWithMembership(
        organizationId,
        user.id,
      );

    this.organizationAccessService.assertOrganizationAdmin(membership);

    const invitation = await this.prisma.organizationInvitation.findFirst({
      where: {
        id: invitationId,
        organizationId,
      },
      select: {
        id: true,
        role: true,
        status: true,
        expiresAt: true,
      },
    });

    if (!invitation) {
      throw new NotFoundException("Invitation not found.");
    }

    // Admins can only manage invitations for regular members.
    if (membership.role === "ADMIN" && invitation.role !== "MEMBER") {
      throw new ForbiddenException(
        "Admins can only revoke MEMBER invitations.",
      );
    }

    // Make repeated revoke requests idempotent.
    if (invitation.status === "REVOKED") {
      return {
        id: invitation.id,
        status: invitation.status,
      };
    }

    if (invitation.status === "ACCEPTED") {
      throw new ConflictException("An accepted invitation cannot be revoked.");
    }

    const now = new Date();

    if (invitation.expiresAt <= now) {
      throw new ConflictException("An expired invitation cannot be revoked.");
    }

    // Update only an invitation that is still pending.
    const result = await this.prisma.organizationInvitation.updateMany({
      where: {
        id: invitationId,
        organizationId,
        status: "PENDING",
        expiresAt: {
          gt: now,
        },
      },
      data: {
        status: "REVOKED",
        revokedAt: now,
      },
    });

    if (result.count === 0) {
      // The invitation may have been accepted or revoked
      // by another request while this request was running.
      const current = await this.prisma.organizationInvitation.findFirst({
        where: {
          id: invitationId,
          organizationId,
        },
        select: {
          id: true,
          status: true,
        },
      });

      if (!current) {
        throw new NotFoundException("Invitation not found.");
      }

      if (current.status === "REVOKED") {
        return current;
      }

      throw new ConflictException("The invitation is no longer pending.");
    }

    return {
      id: invitationId,
      status: "REVOKED",
    };
  }

  async acceptInvitation(token: string, currentUser: AuthUser) {
    // 1. Retrieve the authenticated user's actual email.
    const account = await this.prisma.user.findUnique({
      where: {
        id: currentUser.id,
      },
      select: {
        id: true,
        email: true,
      },
    });

    if (!account) {
      throw new UnauthorizedException("Authenticated user not found.");
    }

    // 2. Hash the raw invitation token.
    const tokenHash = createHash("sha256").update(token).digest("hex");

    // 3. Find the invitation.
    const invitation = await this.prisma.organizationInvitation.findUnique({
      where: {
        tokenHash,
      },
      select: {
        id: true,
        organizationId: true,
        email: true,
        role: true,
        status: true,
        expiresAt: true,
        organization: {
          select: {
            id: true,
            name: true,
            slug: true,
          },
        },
      },
    });

    if (!invitation) {
      throw new NotFoundException("Invitation not found or invalid.");
    }

    // 4. Validate invitation status.
    if (invitation.status === InvitationStatus.ACCEPTED) {
      throw new ConflictException("This invitation has already been accepted.");
    }

    if (invitation.status === InvitationStatus.REVOKED) {
      throw new ConflictException("This invitation has been revoked.");
    }

    if (invitation.expiresAt <= new Date()) {
      throw new ConflictException("This invitation has expired.");
    }

    // 5. Ensure the authenticated account matches the invited email.
    const normalizedUserEmail = account.email.trim().toLowerCase();
    const normalizedInvitationEmail = invitation.email.trim().toLowerCase();

    if (normalizedUserEmail !== normalizedInvitationEmail) {
      throw new ForbiddenException(
        "This invitation was sent to a different email address.",
      );
    }

    // 6. Check whether the user is already a member.
    const existingMembership = await this.prisma.organizationMember.findUnique({
      where: {
        organizationId_userId: {
          organizationId: invitation.organizationId,
          userId: account.id,
        },
      },
    });

    if (existingMembership) {
      throw new ConflictException(
        "You are already a member of this organization.",
      );
    }

    // 7. Atomically accept the invitation and create membership.
    try {
      return await this.prisma.$transaction(async (tx) => {
        const now = new Date();

        // Claim the invitation only if it is still pending and valid.
        const result = await tx.organizationInvitation.updateMany({
          where: {
            id: invitation.id,
            tokenHash,
            status: InvitationStatus.PENDING,
            expiresAt: {
              gt: now,
            },
          },
          data: {
            status: InvitationStatus.ACCEPTED,
            acceptedAt: now,
          },
        });

        if (result.count !== 1) {
          throw new ConflictException(
            "This invitation is no longer available.",
          );
        }

        // Create organization membership.
        await tx.organizationMember.create({
          data: {
            organizationId: invitation.organizationId,
            userId: account.id,
            role: invitation.role,
          },
        });

        return {
          message: "Invitation accepted successfully.",
          organization: invitation.organization,
          role: invitation.role,
          acceptedAt: now,
        };
      });
    } catch (error) {
      // Handle a concurrent membership creation or existing membership.
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "P2002"
      ) {
        throw new ConflictException(
          "You are already a member of this organization.",
        );
      }

      throw error;
    }
  }
}
