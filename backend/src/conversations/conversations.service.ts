import {
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { isRecord } from '../common/request-validation';
import { DatabaseService } from '../database/database.service';
import { RealtimeService } from '../realtime/realtime.service';

interface ConversationRow {
  id: string;
  title: string | null;
  created_at: string;
  member_ids: string;
  last_message: string | null;
  last_message_at: string | null;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  sender_id: string;
  client_message_id: string | null;
  body: string;
  created_at: string;
}

function getString(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== 'string') {
    throw new Error(`Unexpected database value for ${key}.`);
  }
  return value;
}

function getNullableString(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new Error(`Unexpected database value for ${key}.`);
  }
  return value;
}

@Injectable()
export class ConversationsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly realtime: RealtimeService,
  ) {}

  create(userId: string, input: unknown) {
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
    const existingUsers = this.database.db
      .prepare(`SELECT id FROM users WHERE id IN (${placeholders})`)
      .all(...memberIds) as Array<{ id: string }>;
    if (existingUsers.length !== memberIds.length) {
      throw new UnprocessableEntityException('One or more conversation members do not exist.');
    }

    const id = randomUUID();
    const createdAt = new Date().toISOString();
    this.database.db.exec('BEGIN IMMEDIATE');
    try {
      this.database.db
        .prepare('INSERT INTO conversations (id, title, created_by, created_at) VALUES (?, ?, ?, ?)')
        .run(id, title, userId, createdAt);
      const insertMember = this.database.db.prepare(
        'INSERT INTO conversation_members (conversation_id, user_id, joined_at) VALUES (?, ?, ?)',
      );
      for (const memberId of memberIds) {
        insertMember.run(id, memberId, createdAt);
      }
      this.database.db.exec('COMMIT');
    } catch (error) {
      this.database.db.exec('ROLLBACK');
      throw error;
    }

    return { id, title, memberIds, createdAt };
  }

  list(userId: string) {
    const rawRows = this.database.db
      .prepare(`
        SELECT c.id, c.title, c.created_at,
          (SELECT group_concat(cm.user_id) FROM conversation_members cm
           WHERE cm.conversation_id = c.id) AS member_ids,
          (SELECT m.body FROM messages m WHERE m.conversation_id = c.id
           ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message,
          (SELECT m.created_at FROM messages m WHERE m.conversation_id = c.id
           ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_at
        FROM conversations c
        JOIN conversation_members mine ON mine.conversation_id = c.id
        WHERE mine.user_id = ?
        ORDER BY COALESCE(last_message_at, c.created_at) DESC, c.id DESC
      `)
      .all(userId);
    const rows: ConversationRow[] = rawRows.map((row) => ({
      id: getString(row, 'id'),
      title: getNullableString(row, 'title'),
      created_at: getString(row, 'created_at'),
      member_ids: getString(row, 'member_ids'),
      last_message: getNullableString(row, 'last_message'),
      last_message_at: getNullableString(row, 'last_message_at'),
    }));

    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      createdAt: row.created_at,
      memberIds: row.member_ids.split(','),
      lastMessage: row.last_message,
      lastMessageAt: row.last_message_at,
    }));
  }

  sendMessage(
    userId: string,
    conversationId: string,
    input: unknown,
  ) {
    this.requireMembership(conversationId, userId);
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
    if (clientMessageId) {
      const existing = this.database.db
        .prepare(
          'SELECT id, conversation_id, sender_id, client_message_id, body, created_at FROM messages WHERE sender_id = ? AND client_message_id = ?',
        )
        .get(userId, clientMessageId) as MessageRow | undefined;
      if (existing) {
        if (existing.conversation_id !== conversationId || existing.body !== body) {
          throw new UnprocessableEntityException('clientMessageId was already used for a different message.');
        }
        return this.toMessage(existing);
      }
    }

    const message: MessageRow = {
      id: randomUUID(),
      conversation_id: conversationId,
      sender_id: userId,
      client_message_id: clientMessageId ?? null,
      body,
      created_at: this.nextMessageTimestamp(),
    };
    this.database.db
      .prepare(
        'INSERT INTO messages (id, conversation_id, sender_id, client_message_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        message.id,
        message.conversation_id,
        message.sender_id,
        message.client_message_id,
        message.body,
        message.created_at,
      );
    const savedMessage = this.toMessage(message);
    this.realtime.publishMessage(savedMessage);
    return savedMessage;
  }

  listMessages(
    userId: string,
    conversationId: string,
    before: string | undefined,
    after: string | undefined,
    requestedLimit: string | undefined,
  ) {
    this.requireMembership(conversationId, userId);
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

    let rawRows;
    if (before !== undefined) {
      const cursor = this.database.db
        .prepare('SELECT created_at FROM messages WHERE id = ? AND conversation_id = ?')
        .get(before, conversationId) as { created_at: string } | undefined;
      if (!cursor) {
        throw new NotFoundException('Cursor message not found in conversation.');
      }
      rawRows = this.database.db
        .prepare(`
          SELECT id, conversation_id, sender_id, client_message_id, body, created_at
          FROM messages
          WHERE conversation_id = ?
            AND (created_at < ? OR (created_at = ? AND id < ?))
          ORDER BY created_at DESC, id DESC LIMIT ?
        `)
        .all(conversationId, cursor.created_at, cursor.created_at, before, limit);
    } else if (after !== undefined) {
      const cursor = this.database.db
        .prepare('SELECT created_at FROM messages WHERE id = ? AND conversation_id = ?')
        .get(after, conversationId) as { created_at: string } | undefined;
      if (!cursor) {
        throw new NotFoundException('Cursor message not found in conversation.');
      }
      rawRows = this.database.db
        .prepare(`
          SELECT id, conversation_id, sender_id, client_message_id, body, created_at
          FROM messages
          WHERE conversation_id = ?
            AND (created_at > ? OR (created_at = ? AND id > ?))
          ORDER BY created_at ASC, id ASC LIMIT ?
        `)
        .all(conversationId, cursor.created_at, cursor.created_at, after, limit);
    } else {
      rawRows = this.database.db
        .prepare(`
          SELECT id, conversation_id, sender_id, client_message_id, body, created_at
          FROM messages WHERE conversation_id = ?
          ORDER BY created_at DESC, id DESC LIMIT ?
        `)
        .all(conversationId, limit);
    }
    const rows: MessageRow[] = rawRows.map((row) => ({
      id: getString(row, 'id'),
      conversation_id: getString(row, 'conversation_id'),
      sender_id: getString(row, 'sender_id'),
      client_message_id: getNullableString(row, 'client_message_id'),
      body: getString(row, 'body'),
      created_at: getString(row, 'created_at'),
    }));
    return rows.map((row) => this.toMessage(row));
  }

  requireMembership(conversationId: string, userId: string) {
    const member = this.database.db
      .prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?')
      .get(conversationId, userId);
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

  private nextMessageTimestamp(): string {
    const latest = this.database.db
      .prepare('SELECT MAX(created_at) AS latest FROM messages')
      .get() as { latest: string | null };
    const previousTimestamp = latest.latest ? Date.parse(latest.latest) : 0;
    return new Date(Math.max(Date.now(), previousTimestamp + 1)).toISOString();
  }
}
