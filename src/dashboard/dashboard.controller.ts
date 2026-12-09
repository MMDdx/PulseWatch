import { Controller, Get, Param, UseGuards } from "@nestjs/common";

import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";
import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import type { AuthUser } from "../auth/types/auth-user.type.js";

import { DashboardService } from "./dashboard.service.js";

@Controller("organizations/:organizationId/dashboard")
@UseGuards(JwtAuthGuard)
export class DashboardController {
  constructor(
    private readonly dashboardService: DashboardService,
  ) {}

  @Get()
  getDashboard(
    @Param("organizationId") organizationId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.dashboardService.getDashboard(
      organizationId,
      user,
    );
  }
}