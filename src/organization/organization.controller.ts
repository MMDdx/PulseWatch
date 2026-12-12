import { Body, Controller, Delete, Get, Param, Post, UseGuards } from "@nestjs/common";
import { OrganizationService } from "./organization.service.js";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";
import { createOrganizationDto } from "./dtos/create-organization.dto.js";
import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import type { AuthUser } from "../auth/types/auth-user.type.js";
import {AddMemberToOrganizationDto} from "./dtos/add-member.dto.js";
import { CreateOrganizationInvitationDto } from "./dtos/invitation.dto.js";

@Controller("organization")
@UseGuards(JwtAuthGuard)
export class OrganizationController {
  constructor(private readonly OrganizationService: OrganizationService) {}

  @Post()
  createOrganization(
    @Body() createOrganizationDto: createOrganizationDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.OrganizationService.createOrganization(
      createOrganizationDto,
      user,
    );
  }

  @Get()
  getOrganizations(@CurrentUser() user: AuthUser) {
    return this.OrganizationService.getOrganizations(user);
  }

  @Get("/:id")
  getOrganization(@Param("id") id: string, @CurrentUser() user: AuthUser) {
    return this.OrganizationService.getOrganizationById(id, user);
  }

  @Post("/:id/members")
  addMemberToOrganization(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @Body() addMemberDto: AddMemberToOrganizationDto,
  ) {
    return this.OrganizationService.addMemberToOrganization(
      id,
      addMemberDto,
      user,
    );
  }

  @Delete("/:id/members/:memberId")
  deleteMemberFromOrganization(
    @Param("memberId") memberId: string,
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.OrganizationService.deleteMemberFromOrganization(
      id,
      memberId,
      user,
    );
  }

  @Get("/:id/members")
  getOrganizationMembers(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.OrganizationService.getOrganizationMembers(id, user);
  }

  @Post("/:id/invintations")
  sendInvitation(
    @Param("id") id: string,
    @Body() invitationBodyDto: CreateOrganizationInvitationDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.OrganizationService.sendInvitation(id, invitationBodyDto, user);
  }

  @Get("/:id/invitations")
  getOrganizationInvitations(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.OrganizationService.getOrganizationInvitations(id, user);
  }

  @Delete("/:id/invitations/:invitationId")
  revokeInvitation(
    @Param("id") id: string,
    @Param("invitationId") invitationId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.OrganizationService.revokeInvitation(id, invitationId, user);
  }
}
