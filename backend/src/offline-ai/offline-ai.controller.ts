import {
  Body,
  Controller,
  NotFoundException,
  Param,
  Post,
  UnprocessableEntityException,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard, CurrentUserId } from '../auth/auth.guard';
import { ConversationsService } from '../conversations/conversations.service';
import { DatabaseService } from '../database/database.service';
import { isRecord } from '../common/request-validation';
import { OfflineAiMode, OfflineAiService } from './offline-ai.service';

@Controller('offline-ai')
@UseGuards(AuthGuard)
export class OfflineAiController {
  private readonly service = new OfflineAiService();

  constructor(
    private readonly database: DatabaseService,
    private readonly conversations: ConversationsService,
  ) {}

  @Post('settings')
  setMode(@CurrentUserId() userId: string, @Body() body: unknown) {
    if (!isRecord(body)) {
      throw new UnprocessableEntityException('mode must be a supported Offline AI mode.');
    }
    const modes: OfflineAiMode[] = ['reply_only', 'approved_initiation', 'disabled'];
    if (typeof body.mode !== 'string' || !modes.includes(body.mode as OfflineAiMode)) {
      throw new UnprocessableEntityException('mode must be reply_only, approved_initiation or disabled.');
    }

    this.database.db
      .prepare(`
        INSERT INTO offline_ai_preferences (user_id, mode) VALUES (?, ?)
        ON CONFLICT(user_id) DO UPDATE SET mode = excluded.mode
      `)
      .run(userId, body.mode);
    return { mode: body.mode };
  }

  @Post('conversations/:id')
  setConversationPermission(
    @CurrentUserId() userId: string,
    @Body() body: unknown,
    @Param('id') conversationId: string,
  ) {
    if (!isRecord(body)) {
      throw new UnprocessableEntityException('enabled must be a boolean.');
    }
    if (typeof body.enabled !== 'boolean') {
      throw new UnprocessableEntityException('enabled must be a boolean.');
    }
    this.conversations.requireMembership(conversationId, userId);
    this.database.db
      .prepare(`
        INSERT INTO offline_ai_conversations (user_id, conversation_id, enabled) VALUES (?, ?, ?)
        ON CONFLICT(user_id, conversation_id) DO UPDATE SET enabled = excluded.enabled
      `)
      .run(userId, conversationId, body.enabled ? 1 : 0);
    return { conversationId, enabled: body.enabled };
  }

  @Post('decide')
  decide(@CurrentUserId() userId: string, @Body() body: unknown) {
    if (!isRecord(body)) {
      throw new UnprocessableEntityException('messageId is required.');
    }
    if (typeof body.messageId !== 'string') {
      throw new UnprocessableEntityException('messageId is required.');
    }

    const message = this.database.db
      .prepare('SELECT id, conversation_id, sender_id, body FROM messages WHERE id = ?')
      .get(body.messageId) as
      | { id: string; conversation_id: string; sender_id: string; body: string }
      | undefined;
    if (!message) {
      throw new NotFoundException('Message not found.');
    }
    this.conversations.requireMembership(message.conversation_id, userId);

    const preference = this.database.db
      .prepare('SELECT mode FROM offline_ai_preferences WHERE user_id = ?')
      .get(userId) as { mode: OfflineAiMode } | undefined;
    const permission = this.database.db
      .prepare(
        'SELECT enabled FROM offline_ai_conversations WHERE user_id = ? AND conversation_id = ?',
      )
      .get(userId, message.conversation_id) as { enabled: number } | undefined;
    const mode = preference?.mode ?? 'disabled';
    const authorized = permission?.enabled === 1 && message.sender_id !== userId;
    return this.service.decide(mode, authorized, message.body);
  }
}
