import assert from 'node:assert/strict';
import test from 'node:test';
import WebSocket, { WebSocketServer } from 'ws';
import { RealtimeService } from '../src/realtime/realtime.service';

function connect(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.once('open', () => resolve(socket));
    socket.once('error', reject);
  });
}

test('message events only reach subscribed sockets and stop after unsubscribe', async () => {
  const websocketServer = new WebSocketServer({ port: 0 });
  await new Promise<void>((resolve) => websocketServer.once('listening', resolve));
  const address = websocketServer.address();
  assert.ok(address && typeof address !== 'string');

  const service = new RealtimeService();
  const subscriberPeerPromise = new Promise<WebSocket>((resolve) => {
    websocketServer.once('connection', (socket) => resolve(socket));
  });
  const subscriber = await connect(`ws://127.0.0.1:${address.port}`);
  const subscriberPeer = await subscriberPeerPromise;
  const otherPeerPromise = new Promise<WebSocket>((resolve) => {
    websocketServer.once('connection', (socket) => resolve(socket));
  });
  const otherClient = await connect(`ws://127.0.0.1:${address.port}`);
  const otherPeer = await otherPeerPromise;
  try {
    service.subscribe(subscriberPeer, 'conversation-a');
    let otherClientReceived = false;
    otherClient.on('message', () => {
      otherClientReceived = true;
    });

    const received = new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Subscriber did not receive the event.')), 1000);
      subscriber.once('message', (message) => {
        clearTimeout(timeout);
        resolve(message.toString());
      });
    });
    service.publishMessage({
      id: 'message-a',
      conversationId: 'conversation-a',
      senderId: 'user-a',
      clientMessageId: null,
      body: 'Hello',
      createdAt: new Date().toISOString(),
    });
    assert.equal(JSON.parse(await received).type, 'message.created');
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(otherClientReceived, false);
    assert.equal(service.getSubscriptions(subscriberPeer).has('conversation-a'), true);

    service.unsubscribe(subscriberPeer, 'conversation-a');
    assert.equal(service.getSubscriptions(subscriberPeer).has('conversation-a'), false);
    assert.equal(otherPeer.readyState, WebSocket.OPEN);
    let receivedAfterUnsubscribe = false;
    subscriber.once('message', () => {
      receivedAfterUnsubscribe = true;
    });
    service.publishMessage({
      id: 'message-b',
      conversationId: 'conversation-a',
      senderId: 'user-a',
      clientMessageId: null,
      body: 'No longer subscribed',
      createdAt: new Date().toISOString(),
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(receivedAfterUnsubscribe, false);
  } finally {
    subscriber.close();
    otherClient.close();
    await new Promise<void>((resolve) => websocketServer.close(() => resolve()));
  }
});
