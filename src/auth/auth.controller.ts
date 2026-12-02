import {Body, Controller, Post, UseGuards, Request} from '@nestjs/common';
import {registerDto} from "./dto/register.dto.js";
import {AuthService} from "./auth.service.js";
import {LocalAuthGuard} from "./guards/local-auth.guard.js";
import {CurrentUser} from "./decorators/current-user.decorator.js";
import type { AuthUser } from "./types/auth-user.type.js";
import { Throttle } from "@nestjs/throttler";

@Controller("auth")
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post("register")
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  register(@Body() registerDto: registerDto) {
    return this.authService.register(registerDto);
  }

  @Post("login")
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseGuards(LocalAuthGuard)
  login(@CurrentUser() user: AuthUser) {
    return this.authService.login(user);
  }
}
