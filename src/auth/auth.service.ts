import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import {UserService} from "../user/user.service.js";
import {registerDto} from "./dto/register.dto.js";
import {verify, hash} from "argon2";
import type {AuthUser} from "./types/auth-user.type.js";
import {JwtService} from "@nestjs/jwt";

@Injectable()
export class AuthService {
  constructor(
    private readonly userService: UserService,
    private readonly JwtService: JwtService,
  ) {}

  async register(registerDto: registerDto) {
    const { email, password, confirmPassword } = registerDto;

    if (!email || !password || !confirmPassword) {
      throw new UnauthorizedException(
        "please provide all fields! (email, password, confirmPassword)",
      );
    }

    if (password != confirmPassword) {
      throw new BadRequestException(
        "Password and confirm password do not match!",
      );
    }
    const hashedPassword = await hash(password);
    return this.userService.createUser(email, hashedPassword);
  }

  async validateUser(email: string, password: string): Promise<AuthUser> {
    const user = await this.userService.findUserByEmail(email);

    if (!user) {
      throw new UnauthorizedException("Invalid email or password");
    }

    const isPasswordValid = await verify(user.passwordHash, password);

    if (!isPasswordValid) {
      throw new UnauthorizedException("Invalid email or password");
    }

    return {
      id: user.id,
      email: user.email,
    };
  }

  async login(user: AuthUser) {
    const payload = {
      email: user.email,
      sub: user.id,
    };

    const accessToken = await this.JwtService.signAsync(payload);
    return { accessToken };
  }
}
