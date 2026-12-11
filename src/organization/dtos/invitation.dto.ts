import { Transform } from "class-transformer";
import { IsEmail, IsEnum, IsOptional } from "class-validator";

import { OrganizationRole } from "../../generated/prisma/enums.js";

export class CreateOrganizationInvitationDto {
  @Transform(({ value }) =>
    typeof value === "string" ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  email: string;

  @IsOptional()
  @IsEnum(OrganizationRole)
  role: OrganizationRole = OrganizationRole.MEMBER;
}
