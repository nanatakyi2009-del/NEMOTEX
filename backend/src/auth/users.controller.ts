import { Body, Controller, Get, Put, Query, UseGuards } from '@nestjs/common';
import { isRecord } from '../common/request-validation';
import { AuthService } from './auth.service';
import { AuthGuard, CurrentUserId } from './auth.guard';

@Controller('users')
@UseGuards(AuthGuard)
export class UsersController {
  constructor(private readonly authService: AuthService) {}

  @Get('me')
  getCurrentUser(@CurrentUserId() userId: string) {
    return this.authService.getPublicUser(userId);
  }

  @Get('lookup')
  findByUsername(@Query('username') username: string) {
    return this.authService.findByUsername(username);
  }

  @Put('username')
  setUsername(@CurrentUserId() userId: string, @Body() body: unknown) {
    const username = isRecord(body) ? body.username : undefined;
    return this.authService.setUsername(userId, username);
  }
}
