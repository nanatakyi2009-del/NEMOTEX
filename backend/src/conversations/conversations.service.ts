import {
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { isRecord } from '../common/request-validation';
import { DatabaseExecutor, DatabaseService } from '../database/database.service';
import { RealtimeService } from '../realtime/realtime.service';

interface ConversationRow {
  id: string;
  title: string | null;
  created_at: string;
  last_message: string | null;
  last_message_at: string | null;
}

interface MembershipRow {
  conversation_id: string;
  user_id: string;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  sender_id: string;
  client_message_id: string | null;
  body: string;
  created_at: string;
}

@Injectable()
export class ConversationsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly realtime: RealtimeService,
  ) {}

  async create(userId: string, input: unknown) {
    if (!isRecord(input)) {
      throw new UnprocessableEntityException('memberIds must be an array of user IDs.');
    }
    if (!Array.isArray(input.memberIds) || input.memberIds.some((id) => typeof id !== 'string')) {
      throw new UnprocessableEntityException('memberIds must be an array of user IDs.');
    }

    const memberIds = [...new Set([userId, ...input.memberIds])];
    if (memberIds.length < 2 || memberIds.length > 100) {
      throw new UnprocessableEntityException('A conversation must have between 2 and 100 members.');
    }

    let title: string | null = null;
    if (input.title !== undefined && input.title !== null) {
      if (typeof input.title !== 'string' || input.title.trim().length > 80) {
        throw new UnprocessableEntityException('Conversation title must be at most 80 characters.');
      }
      title = input.title.trim() || null;
    }

    const placeholders = memberIds.map(() => '?').join(', ');
    const existingUsers = await this.database.all<{ id: string }>(
      `SELECT id FROM users WHERE id IN (${placeholders})`,
      ...memberIds,
    );
    if (existingUsers.length !== memberIds.length) {
      throw new UnprocessableEntityException('One or more conversation members do not exist.');
    }

    const id = randomUUID();
    const createdAt = new Date().toISOString();
    await this.database.transaction(async (transaction) => {
      await transaction.run(
        'INSERT INTO conversations (id, title, created_by, created_at) VALUES (?, ?, ?, ?)',
        id,
        title,
        userId,
        createdAt,
      );
      for (const memberId of memberIds) {
        await transaction.run(
          'INSERT INTO conversation_members (conversation_id, user_id, joined_at) VALUES (?, ?, ?)',
          id,
          memberId,
          createdAt,
        );
      }
    });

    return { id, title, memberIds, createdAt };
  }

  async list(userId: string) {
    const rawRows = await this.database.all<ConversationRow>(`
        SELECT c.id, c.title, c.created_at,
          (SELECT m.body FROM messages m WHERE m.conversation_id = c.id
           ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message,
          (SELECT m.created_at FROM messages m WHERE m.conversation_id = c.id
           ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_at
        FROM conversations c
        JOIN conversation_members mine ON mine.conversation_id = c.id
        WHERE mine.user_id = ?
        ORDER BY COALESCE(last_message_at, c.created_at) DESC, c.id DESC
      `, userId);
    if (rawRows.length === 0) {
      return [];
    }

    const membershipRows = await this.database.all<MembershipRow>(
      `SELECT conversation_id, user_id FROM conversation_members
       WHERE conversation_id IN (${rawRows.map(() => '?').join(', ')})`,
      ...rawRows.map((row) => row.id),
    );
    const membersByConversation = new Map<string, string[]>();
    for (const membership of membershipRows) {
      const members = membersByConversation.get(membership.conversation_id) ?? [];
      members.push(membership.user_id);
      membersByConversation.set(membership.conversation_id, members);
    }

    return rawRows.map((row) => ({
      id: row.id,
      title: row.title,
      createdAt: row.created_at,
      memberIds: membersByConversation.get(row.id) ?? [],
      lastMessage: row.last_message,
      lastMessageAt: row.last_message_at,
    }));
  }

  async sendMessage(
    userId: string,
    conversationId: string,
    input: unknown,
  ) {
    await this.requireMembership(conversationId, userId);
    if (!isRecord(input)) {
      throw new UnprocessableEntityException('Message body is required.');
    }
    if (typeof input.body !== 'string' || input.body.trim().length < 1 || input.body.length > 4000) {
      throw new UnprocessableEntityException('Message body must be between 1 and 4000 characters.');
    }
    if (
      input.clientMessageId !== undefined &&
      (typeof input.clientMessageId !== 'string' || input.clientMessageId.length < 1 || input.clientMessageId.length > 100)
    ) {
      throw new UnprocessableEntityException('clientMessageId must be between 1 and 100 characters.');
    }

    const body = input.body.trim();
    const clientMessageId =
      typeof input.clientMessageId === 'string' ? input.clientMessageId : undefined;
    const message: MessageRow = {
      id: randomUUID(),
      conversation_id: conversationId,
      sender_id: userId,
      client_message_id: clientMessageId ?? null,
      body,
      created_at: await this.nextMessageTimestamp(),
    };
    const insert = await this.database.run(
      `INSERT INTO messages (id, conversation_id, sender_id, client_message_id, body, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (sender_id, client_message_id) DO NOTHING`,
      message.id,
      message.conversation_id,
      message.sender_id,
      message.client_message_id,
      message.body,
      message.created_at,
    );
    if (insert.changes === 0) {
      const existing = await this.database.get<MessageRow>(
        'SELECT id, conversation_id, sender_id, client_message_id, body, created_at FROM messages WHERE sender_id = ? AND client_message_id = ?',
        userId,
        clientMessageId,
      );
      if (!existing || existing.conversation_id !== conversationId || existing.body !== body) {
        throw new UnprocessableEntityException('clientMessageId was already used for a different message.');
      }
      return this.toMessage(existing);
    }

    const savedMessage = this.toMessage(message);
    this.realtime.publishMessage(savedMessage);
    return savedMessage;
  }

  async listMessages(
    userId: string,
    conversationId: string,
    before: string | undefined,
    after: string | undefined,
    requestedLimit: string | undefined,
  ) {
    await this.requireMembership(conversationId, userId);
    if (before !== undefined && after !== undefined) {
      throw new UnprocessableEntityException('Use either before or after, not both.');
    }
    let limit = 50;
    if (requestedLimit !== undefined) {
      const parsedLimit = Number(requestedLimit);
      if (!Number.isInteger(parsedLimit) || parsedLimit < 1) {
        throw new UnprocessableEntityException('limit must be a positive integer.');
      }
      limit = Math.min(parsedLimit, 100);
    }

    let rawRows: MessageRow[];
    if (before !== undefined) {
      const cursor = await this.database.get<{ created_at: string }>(
        'SELECT created_at FROM messages WHERE id = ? AND conversation_id = ?',
        before,
        conversationId,
      );
      if (!cursor) {
        throw new NotFoundException('Cursor message not found in conversation.');
      }
      rawRows = await this.database.all<MessageRow>(`
          SELECT id, conversation_id, sender_id, client_message_id, body, created_at
          FROM messages
          WHERE conversation_id = ?
            AND (created_at < ? OR (created_at = ? AND id < ?))
          ORDER BY created_at DESC, id DESC LIMIT ?
        `, conversationId, cursor.created_at, cursor.created_at, before, limit);
    } else if (after !== undefined) {
      const cursor = await this.database.get<{ created_at: string }>(
        'SELECT created_at FROM messages WHERE id = ? AND conversation_id = ?',
        after,
        conversationId,
      );
      if (!cursor) {
        throw new NotFoundException('Cursor message not found in conversation.');
      }
      rawRows = await this.database.all<MessageRow>(`
          SELECT id, conversation_id, sender_id, client_message_id, body, created_at
          FROM messages
          WHERE conversation_id = ?
            AND (created_at > ? OR (created_at = ? AND id > ?))
          ORDER BY created_at ASC, id ASC LIMIT ?
        `, conversationId, cursor.created_at, cursor.created_at, after, limit);
    } else {
      rawRows = await this.database.all<MessageRow>(`
          SELECT id, conversation_id, sender_id, client_message_id, body, created_at
          FROM messages WHERE conversation_id = ?
          ORDER BY created_at DESC, id DESC LIMIT ?
        `, conversationId, limit);
    }
    return rawRows.map((row) => this.toMessage(row));
  }

  async requireMembership(conversationId: string, userId: string, executor: DatabaseExecutor = this.database) {
    const member = await executor.get(
      'SELECT 1 AS member FROM conversation_members WHERE conversation_id = ? AND user_id = ?',
      conversationId,
      userId,
    );
    if (!member) {
      throw new NotFoundException('Conversation not found.');
    }
  }

  private toMessage(message: MessageRow) {
    return {
      id: message.id,
      conversationId: message.conversation_id,
      senderId: message.sender_id,
      clientMessageId: message.client_message_id,
      body: message.body,
      createdAt: message.created_at,
    };
  }

  private async nextMessageTimestamp(): Promise<string> {
    const latest = await this.database.get<{ latest: string | null }>(
      'SELECT MAX(created_at) AS latest FROM messages',
    );
    const previousTimestamp = latest?.latest ? Date.parse(latest.latest) : 0;
    return new Date(Math.max(Date.now(), previousTimestamp + 1)).toISOString();
  }
}
