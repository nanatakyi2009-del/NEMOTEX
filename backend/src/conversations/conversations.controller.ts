import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUserId } from '../auth/auth.guard';
import { ConversationsService } from './conversations.service';

@Controller('conversations')
@UseGuards(AuthGuard)
export class ConversationsController {
  constructor(private readonly conversations: ConversationsService) {}

  @Get()
  list(@CurrentUserId() userId: string) {
    return this.conversations.list(userId);
  }

  @Post()
  create(
    @CurrentUserId() userId: string,
    @Body() body: unknown,
  ) {
    return this.conversations.create(userId, body);
  }

  @Get(':id/messages')
  listMessages(
    @CurrentUserId() userId: string,
    @Param('id') conversationId: string,
    @Query('before') before?: string,
    @Query('after') after?: string,
    @Query('limit') limit?: string,
  ) {
    return this.conversations.listMessages(userId, conversationId, before, after, limit);
  }

  @Post(':id/messages')
  sendMessage(
    @CurrentUserId() userId: string,
    @Param('id') conversationId: string,
    @Body() body: unknown,
  ) {
    return this.conversations.sendMessage(userId, conversationId, body);
  }
}
