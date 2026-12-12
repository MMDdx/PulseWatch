import { Body, Controller, Post, UseGuards } from "@nestjs/common";

import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";
import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import type { AuthUser } from "../auth/types/auth-user.type.js";

import { OrganizationService } from "./organization.service.js";

import { AcceptOrganizationInvitationDto } from "./dtos/accept-organization-invitation.dto.js";

@Controller("invitations")
@UseGuards(JwtAuthGuard)
export class InvitationController {
  constructor(private readonly organizationService: OrganizationService) {}

  @Post("accept")
  acceptInvitation(
    @Body() dto: AcceptOrganizationInvitationDto,
    @CurrentUser() currentUser: AuthUser,
  ) {
    return this.organizationService.acceptInvitation(dto.token, currentUser);
  }
}

