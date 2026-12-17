import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { AuthService } from '../src/auth/auth.service';
import { verifyAccessToken } from '../src/auth/token';
import { ConversationsService } from '../src/conversations/conversations.service';
import { DatabaseService } from '../src/database/database.service';
import { RealtimeService } from '../src/realtime/realtime.service';

function createTestServices() {
  const database = new DatabaseService(':memory:');
  return {
    database,
    auth: new AuthService(database),
    conversations: new ConversationsService(database, new RealtimeService()),
  };
}

test('registration requires unique usernames, hashes passwords, and prevents duplicate email', async () => {
  const { database, auth } = createTestServices();
  try {
    await assert.rejects(
      auth.register({
        email: 'missing-username@example.com',
        displayName: 'No Username',
        password: 'a-long-test-password',
      }),
      UnprocessableEntityException,
    );
    const result = await auth.register({
      email: 'User@example.com',
      username: 'Nemo_One',
      displayName: 'Nemo',
      password: 'a-long-test-password',
    });
    assert.equal(result.user.email, 'user@example.com');
    assert.equal(result.user.username, 'nemo_one');
    assert.equal(verifyAccessToken(result.accessToken), result.user.id);
    assert.equal(JSON.stringify(result).includes('a-long-test-password'), false);
    assert.equal(
      (await auth.login({ email: 'user@example.com', password: 'a-long-test-password' })).user.id,
      result.user.id,
    );
    await assert.rejects(
      auth.register({
        email: 'USER@example.com',
        username: 'other_user',
        displayName: 'Other',
        password: 'another-long-password',
      }),
      ConflictException,
    );
    await assert.rejects(
      auth.register({
        email: 'other@example.com',
        username: 'NEMO_ONE',
        displayName: 'Another Nemo',
        password: 'another-long-password',
      }),
      (error: unknown) =>
        error instanceof ConflictException && error.message.includes('username is already taken'),
    );
    const legacyUserId = 'legacy-user-id';
    await database.run(
      'INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
      legacyUserId,
      'legacy@example.com',
      'Legacy User',
      'unused-password-hash',
      new Date().toISOString(),
    );
    assert.equal((await auth.getPublicUser(legacyUserId)).username, null);
    assert.deepEqual(await auth.setUsername(legacyUserId, '@legacy_user'), { username: 'legacy_user' });
    assert.deepEqual(await auth.findByUsername('LEGACY_USER'), {
      id: legacyUserId,
      username: 'legacy_user',
      displayName: 'Legacy User',
    });
  } finally {
    await database.onModuleDestroy();
  }
});

test('database migration adds usernames to existing accounts and enforces uniqueness', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nemotex-usernames-'));
  const path = join(directory, 'legacy.sqlite');
  const legacyDatabase = new DatabaseSync(path);
  legacyDatabase.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    INSERT INTO users VALUES (
      'existing-user', 'existing@example.com', 'Existing User', 'unused-hash', '2026-01-01T00:00:00.000Z'
    );
    INSERT INTO users VALUES (
      'second-user', 'second@example.com', 'Second User', 'unused-hash', '2026-01-01T00:00:00.000Z'
    );
  `);
  legacyDatabase.close();

  const database = new DatabaseService(path);
  try {
    const auth = new AuthService(database);
    assert.equal((await auth.getPublicUser('existing-user')).username, null);
    await auth.setUsername('existing-user', 'taken_username');
    await assert.rejects(
      auth.setUsername('second-user', 'TAKEN_USERNAME'),
      ConflictException,
    );
    await auth.setUsername('second-user', 'second_user');
    await assert.rejects(
      auth.register({
        email: 'other@example.com',
        username: 'TAKEN_USERNAME',
        displayName: 'Other User',
        password: 'a-long-test-password',
      }),
      ConflictException,
    );
  } finally {
    await database.onModuleDestroy();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('messages are restricted to members and client retries are idempotent', async () => {
  const { database, auth, conversations } = createTestServices();
  try {
    const alice = (await auth.register({
      email: 'alice@example.com',
      username: 'alice',
      displayName: 'Alice',
      password: 'a-long-test-password',
    })).user;
    const bob = (await auth.register({
      email: 'bob@example.com',
      username: 'bob',
      displayName: 'Bob',
      password: 'another-long-password',
    })).user;
    const mallory = (await auth.register({
      email: 'mallory@example.com',
      username: 'mallory',
      displayName: 'Mallory',
      password: 'yet-another-long-password',
    })).user;
    const conversation = await conversations.create(alice.id, { memberIds: [bob.id] });
    const first = await conversations.sendMessage(alice.id, conversation.id, {
      body: 'Hello Bob',
      clientMessageId: 'offline-queue-1',
    });
    const retry = await conversations.sendMessage(alice.id, conversation.id, {
      body: 'Hello Bob',
      clientMessageId: 'offline-queue-1',
    });
    await conversations.sendMessage(bob.id, conversation.id, { body: 'Hi Alice' });

    assert.equal(retry.id, first.id);
    const caughtUp = await conversations.listMessages(
      bob.id,
      conversation.id,
      undefined,
      first.id,
      '100',
    );
    const latestPage = await conversations.listMessages(
      bob.id,
      conversation.id,
      undefined,
      undefined,
      '1',
    );
    const olderPage = await conversations.listMessages(
      bob.id,
      conversation.id,
      latestPage[0].id,
      undefined,
      '1',
    );
    assert.equal(caughtUp.length, 1);
    assert.equal(caughtUp[0].body, 'Hi Alice');
    assert.equal(latestPage.length, 1);
    assert.equal(olderPage.length, 1);
    assert.notEqual(latestPage[0].id, olderPage[0].id);
    await assert.rejects(
      conversations.listMessages(mallory.id, conversation.id, undefined, undefined, undefined),
      NotFoundException,
    );
    await assert.rejects(
      conversations.sendMessage(alice.id, conversation.id, {
          body: 'Different message',
          clientMessageId: 'offline-queue-1',
        }),
    );
  } finally {
    await database.onModuleDestroy();
  }
});
