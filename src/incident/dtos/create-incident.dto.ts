import { IsNotEmpty, IsString, IsUUID } from "class-validator";

export class CreateIncidentDto {
  @IsNotEmpty()
  @IsString()
  title: string;

  @IsNotEmpty()
  @IsUUID()
  monitorId: string;
}
