import { Inject, Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { Pool, PoolClient, QueryResultRow } from 'pg';

export interface DatabaseExecutor {
  all<T extends object>(sql: string, ...parameters: unknown[]): Promise<T[]>;
  get<T extends object>(sql: string, ...parameters: unknown[]): Promise<T | undefined>;
  run(sql: string, ...parameters: unknown[]): Promise<{ changes: number }>;
}

class SqliteExecutor implements DatabaseExecutor {
  constructor(private readonly database: DatabaseSync) {}

  async all<T extends object>(sql: string, ...parameters: unknown[]): Promise<T[]> {
    return this.database.prepare(sql).all(...(parameters as SQLInputValue[])) as unknown as T[];
  }

  async get<T extends object>(
    sql: string,
    ...parameters: unknown[]
  ): Promise<T | undefined> {
    return this.database.prepare(sql).get(...(parameters as SQLInputValue[])) as unknown as T | undefined;
  }

  async run(sql: string, ...parameters: unknown[]): Promise<{ changes: number }> {
    const result = this.database.prepare(sql).run(...(parameters as SQLInputValue[]));
    return { changes: Number(result.changes) };
  }
}

class PostgresExecutor implements DatabaseExecutor {
  constructor(private readonly client: Pool | PoolClient) {}

  async all<T extends object>(sql: string, ...parameters: unknown[]): Promise<T[]> {
    const result = await this.client.query<T & QueryResultRow>(toPostgresSql(sql), parameters);
    return result.rows;
  }

  async get<T extends object>(
    sql: string,
    ...parameters: unknown[]
  ): Promise<T | undefined> {
    const result = await this.client.query<T & QueryResultRow>(toPostgresSql(sql), parameters);
    return result.rows[0];
  }

  async run(sql: string, ...parameters: unknown[]): Promise<{ changes: number }> {
    const result = await this.client.query(toPostgresSql(sql), parameters);
    return { changes: result.rowCount ?? 0 };
  }
}

function toPostgresSql(sql: string): string {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}

const schema = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    username TEXT,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    title TEXT,
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS conversation_members (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at TEXT NOT NULL,
    PRIMARY KEY (conversation_id, user_id)
  );

  CREATE INDEX IF NOT EXISTS conversation_members_user_idx
    ON conversation_members(user_id, conversation_id);

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    sender_id TEXT NOT NULL REFERENCES users(id),
    client_message_id TEXT,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (sender_id, client_message_id)
  );

  CREATE INDEX IF NOT EXISTS messages_conversation_time_idx
    ON messages(conversation_id, created_at DESC, id DESC);

  CREATE TABLE IF NOT EXISTS offline_ai_preferences (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    mode TEXT NOT NULL CHECK (mode IN ('reply_only', 'approved_initiation', 'disabled'))
  );

  CREATE TABLE IF NOT EXISTS offline_ai_conversations (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    PRIMARY KEY (user_id, conversation_id)
  );
`;

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy, DatabaseExecutor {
  readonly dialect: 'sqlite' | 'postgres';

  private readonly sqlite?: DatabaseSync;
  private readonly pool?: Pool;
  private readonly ready: Promise<void>;

  constructor(@Optional() @Inject('DATABASE_PATH') path?: string) {
    const databaseUrl = path === undefined ? process.env.DATABASE_URL : undefined;
    if (databaseUrl) {
      this.dialect = 'postgres';
      this.pool = new Pool({
        connectionString: databaseUrl,
        max: Number(process.env.DATABASE_POOL_SIZE ?? 5),
        connectionTimeoutMillis: 10_000,
        idleTimeoutMillis: 30_000,
      });
      this.ready = this.initializePostgres();
      return;
    }

    this.dialect = 'sqlite';
    const databasePath = path ?? process.env.DATABASE_PATH ?? resolve(__dirname, '../../data/nemotex.sqlite');
    if (databasePath !== ':memory:') {
      mkdirSync(dirname(databasePath), { recursive: true });
    }
    this.sqlite = new DatabaseSync(databasePath);
    this.sqlite.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
    this.sqlite.exec(schema);
    const userColumns = this.sqlite.prepare('PRAGMA table_info(users)').all() as { name: string }[];
    if (!userColumns.some((column) => column.name === 'username')) {
      this.sqlite.exec('ALTER TABLE users ADD COLUMN username TEXT;');
    }
    this.sqlite.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_username_unique ON users(username);');
    this.ready = Promise.resolve();
  }

  async onModuleInit() {
    await this.ready;
  }

  async onModuleDestroy() {
    if (this.pool) {
      await this.pool.end();
    }
    this.sqlite?.close();
  }

  async all<T extends object>(sql: string, ...parameters: unknown[]): Promise<T[]> {
    await this.ready;
    if (this.pool) {
      return new PostgresExecutor(this.pool).all<T>(sql, ...parameters);
    }
    return new SqliteExecutor(this.sqlite!).all<T>(sql, ...parameters);
  }

  async get<T extends object>(
    sql: string,
    ...parameters: unknown[]
  ): Promise<T | undefined> {
    await this.ready;
    if (this.pool) {
      return new PostgresExecutor(this.pool).get<T>(sql, ...parameters);
    }
    return new SqliteExecutor(this.sqlite!).get<T>(sql, ...parameters);
  }

  async run(sql: string, ...parameters: unknown[]): Promise<{ changes: number }> {
    await this.ready;
    if (this.pool) {
      return new PostgresExecutor(this.pool).run(sql, ...parameters);
    }
    return new SqliteExecutor(this.sqlite!).run(sql, ...parameters);
  }

  async transaction<T>(callback: (transaction: DatabaseExecutor) => Promise<T>): Promise<T> {
    await this.ready;
    if (this.pool) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const result = await callback(new PostgresExecutor(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }

    this.sqlite!.exec('BEGIN IMMEDIATE');
    try {
      const result = await callback(new SqliteExecutor(this.sqlite!));
      this.sqlite!.exec('COMMIT');
      return result;
    } catch (error) {
      this.sqlite!.exec('ROLLBACK');
      throw error;
    }
  }

  private async initializePostgres() {
    await this.pool!.query(schema);
    await this.pool!.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT');
    await this.pool!.query('CREATE UNIQUE INDEX IF NOT EXISTS users_username_unique ON users(username)');
  }
}
