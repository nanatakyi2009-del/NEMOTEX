import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomBytes, scrypt, timingSafeEqual, randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { isRecord } from '../common/request-validation';
import { createAccessToken } from './token';

export interface PublicUser {
  id: string;
  email: string;
  username: string | null;
  displayName: string;
  createdAt: string;
}

interface UserRow {
  id: string;
  email: string;
  username: string | null;
  display_name: string;
  password_hash: string;
  created_at: string;
}

function toPublicUser(user: UserRow): PublicUser {
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    displayName: user.display_name,
    createdAt: user.created_at,
  };
}

function derivePassword(password: string, salt: Buffer, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, length, (error, key) => {
      if (error) {
        reject(error);
      } else {
        resolve(key);
      }
    });
  });
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derivePassword(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algorithm, saltHex, hashHex] = stored.split('$');
  if (algorithm !== 'scrypt' || !saltHex || !hashHex) {
    return false;
  }
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await derivePassword(password, Buffer.from(saltHex, 'hex'), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

@Injectable()
export class AuthService {
  constructor(private readonly database: DatabaseService) {}

  async register(input: unknown) {
    if (!isRecord(input)) {
      throw new UnprocessableEntityException('Email, username, display name and password are required.');
    }
    if (
      typeof input.email !== 'string' ||
      typeof input.username !== 'string' ||
      typeof input.displayName !== 'string' ||
      typeof input.password !== 'string'
    ) {
      throw new UnprocessableEntityException('Email, username, display name and password are required.');
    }

    const email = input.email.trim().toLowerCase();
    const username = this.normalizeUsername(input.username);
    const displayName = input.displayName.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      throw new UnprocessableEntityException('Enter a valid email address.');
    }
    if (displayName.length < 1 || displayName.length > 40) {
      throw new UnprocessableEntityException('Display name must be between 1 and 40 characters.');
    }
    if (input.password.length < 10 || input.password.length > 128) {
      throw new UnprocessableEntityException('Password must be between 10 and 128 characters.');
    }

    const user: UserRow = {
      id: randomUUID(),
      email,
      username,
      display_name: displayName,
      password_hash: await hashPassword(input.password),
      created_at: new Date().toISOString(),
    };

    try {
      await this.database.run(
        'INSERT INTO users (id, email, username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        user.id,
        user.email,
        user.username,
        user.display_name,
        user.password_hash,
        user.created_at,
      );
    } catch (error) {
      if (
        (typeof error === 'object' &&
          error !== null &&
          'constraint' in error &&
          error.constraint === 'users_username_unique') ||
        (error instanceof Error && error.message.includes('UNIQUE constraint failed: users.username'))
      ) {
        throw new ConflictException('That username is already taken.');
      }
      if (
        (typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === '23505') ||
        (error instanceof Error && error.message.includes('UNIQUE constraint failed: users.email'))
      ) {
        throw new ConflictException('An account with this email already exists.');
      }
      throw error;
    }

    return { user: toPublicUser(user), accessToken: createAccessToken(user.id) };
  }

  async login(input: unknown) {
    if (!isRecord(input)) {
      throw new UnauthorizedException('Invalid email or password.');
    }
    if (
      typeof input.email !== 'string' ||
      input.email.length > 254 ||
      typeof input.password !== 'string' ||
      input.password.length < 1 ||
      input.password.length > 128
    ) {
      throw new UnauthorizedException('Invalid email or password.');
    }
    const user = await this.database.get<UserRow>(
      'SELECT id, email, username, display_name, password_hash, created_at FROM users WHERE email = ?',
      input.email.trim().toLowerCase(),
    );

    if (!user || !(await verifyPassword(input.password, user.password_hash))) {
      throw new UnauthorizedException('Invalid email or password.');
    }
    return { user: toPublicUser(user), accessToken: createAccessToken(user.id) };
  }

  async getPublicUser(userId: string): Promise<PublicUser> {
    const user = await this.database.get<UserRow>(
      'SELECT id, email, username, display_name, password_hash, created_at FROM users WHERE id = ?',
      userId,
    );
    if (!user) {
      throw new UnauthorizedException('Account no longer exists.');
    }
    return toPublicUser(user);
  }

  async findByUsername(value: unknown) {
    if (typeof value !== 'string') {
      throw new UnprocessableEntityException('Enter a username to search.');
    }
    const username = this.normalizeUsername(value);
    const user = await this.database.get<Pick<UserRow, 'id' | 'username' | 'display_name'>>(
      'SELECT id, username, display_name FROM users WHERE username = ?',
      username,
    );
    if (!user) {
      throw new NotFoundException('No account found with that username.');
    }
    return {
      id: user.id,
      username: user.username,
      displayName: user.display_name,
    };
  }

  async setUsername(userId: string, value: unknown) {
    if (typeof value !== 'string') {
      throw new UnprocessableEntityException('Enter a username.');
    }
    const username = this.normalizeUsername(value);
    try {
      const result = await this.database.run(
        'UPDATE users SET username = ? WHERE id = ? AND username IS NULL',
        username,
        userId,
      );
      if (result.changes === 0) {
        const user = await this.database.get<{ username: string | null }>(
          'SELECT username FROM users WHERE id = ?',
          userId,
        );
        if (!user) {
          throw new UnauthorizedException('Account no longer exists.');
        }
        if (user.username !== null) {
          throw new ConflictException('A username is already set for this account.');
        }
      }
    } catch (error) {
      if (
        (typeof error === 'object' &&
          error !== null &&
          'constraint' in error &&
          error.constraint === 'users_username_unique') ||
        (error instanceof Error && error.message.includes('UNIQUE constraint failed: users.username'))
      ) {
        throw new ConflictException('That username is already taken.');
      }
      throw error;
    }
    return { username };
  }

  private normalizeUsername(value: string) {
    const username = value.trim().replace(/^@/, '').toLowerCase();
    if (!/^[a-z][a-z0-9_]{2,19}$/.test(username)) {
      throw new UnprocessableEntityException(
        'Username must be 3-20 characters, start with a letter, and contain only letters, numbers or underscores.',
      );
    }
    return username;
  }
}
