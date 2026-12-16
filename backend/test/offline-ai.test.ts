import assert from 'node:assert/strict';
import test from 'node:test';
import { OfflineAiService } from '../src/offline-ai/offline-ai.service';

test('disabled mode never replies or initiates', () => {
  const result = new OfflineAiService().decide('disabled', true, 'hello');
  assert.equal(result.action, 'decline');
});

test('unauthorized conversations are declined', () => {
  const result = new OfflineAiService().decide('reply_only', false, 'hello');
  assert.equal(result.action, 'decline');
});

test('routine greeting receives a transparent AI-labelled reply', () => {
  const result = new OfflineAiService().decide('reply_only', true, 'Hey, are you around?');
  assert.equal(result.action, 'reply');
  assert.match(result.reply ?? '', /AI assistant/);
});

test('financial and sensitive messages escalate', () => {
  const result = new OfflineAiService().decide('approved_initiation', true, 'Can you lend me money?');
  assert.equal(result.action, 'escalate');
});
