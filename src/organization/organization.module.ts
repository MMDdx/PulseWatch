import { Module } from '@nestjs/common';
import { OrganizationController } from './organization.controller.js';
import { OrganizationService } from './organization.service.js';
import { CommonModule } from "../common/common.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { InvitationController } from './invitation.controller.js';

@Module({
  controllers: [OrganizationController, InvitationController],
  providers: [OrganizationService],
  imports: [CommonModule, NotificationsModule],
})
export class OrganizationModule {}
