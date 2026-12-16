import assert from 'node:assert/strict';
import test from 'node:test';
import { ConflictException, NotFoundException } from '@nestjs/common';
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

test('registration hashes passwords, returns a verifiable token, and prevents duplicate email', async () => {
  const { database, auth } = createTestServices();
  try {
    const result = await auth.register({
      email: 'User@example.com',
      displayName: 'Nemo',
      password: 'a-long-test-password',
    });
    assert.equal(result.user.email, 'user@example.com');
    assert.equal(verifyAccessToken(result.accessToken), result.user.id);
    assert.equal(JSON.stringify(result).includes('a-long-test-password'), false);
    assert.equal(
      (await auth.login({ email: 'user@example.com', password: 'a-long-test-password' })).user.id,
      result.user.id,
    );
    await assert.rejects(
      auth.register({ email: 'USER@example.com', displayName: 'Other', password: 'another-long-password' }),
      ConflictException,
    );
  } finally {
    await database.onModuleDestroy();
  }
});

test('messages are restricted to members and client retries are idempotent', async () => {
  const { database, auth, conversations } = createTestServices();
  try {
    const alice = (await auth.register({
      email: 'alice@example.com',
      displayName: 'Alice',
      password: 'a-long-test-password',
    })).user;
    const bob = (await auth.register({
      email: 'bob@example.com',
      displayName: 'Bob',
      password: 'another-long-password',
    })).user;
    const mallory = (await auth.register({
      email: 'mallory@example.com',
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
