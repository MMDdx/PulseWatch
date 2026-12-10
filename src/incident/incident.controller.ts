import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  UseGuards,
  HttpStatus,
  HttpCode
} from "@nestjs/common";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import type { AuthUser } from "../auth/types/auth-user.type.js";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";

import { IncidentService } from "./incident.service.js";
import { CreateIncidentDto } from "./dtos/create-incident.dto.js";

@Controller("incident")
@UseGuards(JwtAuthGuard)
export class IncidentController {
  constructor(private readonly incidentService: IncidentService) {}

  @Post("/:organizationId")
  createIncident(
    @Param("organizationId") organizationId: string,
    @Body() dto: CreateIncidentDto,
    @CurrentUser() currentUser: AuthUser,
  ) {
    return this.incidentService.createIncident(
      organizationId,
      dto,
      currentUser,
    );
  }

  @Get("/:organizationId")
  getAllIncidents(
    @Param("organizationId") organizationId: string,
    @CurrentUser() currentUser: AuthUser,
  ) {
    return this.incidentService.getAllIncidents(organizationId, currentUser);
  }

  @Get("/:organizationId/:incidentId")
  getIncident(
    @Param("organizationId") organizationId: string,
    @Param("incidentId") incidentId: string,
    @CurrentUser() currentUser: AuthUser,
  ) {
    return this.incidentService.getIncident(
      incidentId,
      organizationId,
      currentUser,
    );
  }

  @Post("/:organizationId/:incidentId/acknowledge")
  @HttpCode(HttpStatus.OK)
  acknowledgeIncident(
    @Param("organizationId") organizationId: string,
    @Param("incidentId") incidentId: string,
    @CurrentUser() currentUser: AuthUser,
  ) {
    return this.incidentService.acknowledgeIncident(
      organizationId,
      incidentId,
      currentUser,
    );
  }
}
