import { Injectable } from '@nestjs/common';
import { WebSocket } from 'ws';

@Injectable()
export class RealtimeService {
  private readonly clientsByConversation = new Map<string, Set<WebSocket>>();
  private readonly subscriptionsByClient = new Map<WebSocket, Set<string>>();

  subscribe(socket: WebSocket, conversationId: string) {
    let conversations = this.subscriptionsByClient.get(socket);
    if (!conversations) {
      conversations = new Set();
      this.subscriptionsByClient.set(socket, conversations);
    }
    conversations.add(conversationId);

    let clients = this.clientsByConversation.get(conversationId);
    if (!clients) {
      clients = new Set();
      this.clientsByConversation.set(conversationId, clients);
    }
    clients.add(socket);
  }

  unsubscribe(socket: WebSocket, conversationId: string) {
    this.subscriptionsByClient.get(socket)?.delete(conversationId);
    const clients = this.clientsByConversation.get(conversationId);
    clients?.delete(socket);
    if (clients?.size === 0) {
      this.clientsByConversation.delete(conversationId);
    }
  }

  getSubscriptions(socket: WebSocket): ReadonlySet<string> {
    return this.subscriptionsByClient.get(socket) ?? new Set();
  }

  disconnect(socket: WebSocket) {
    for (const conversationId of this.subscriptionsByClient.get(socket) ?? []) {
      this.unsubscribe(socket, conversationId);
    }
    this.subscriptionsByClient.delete(socket);
  }

  publishMessage(message: {
    id: string;
    conversationId: string;
    senderId: string;
    clientMessageId: string | null;
    body: string;
    createdAt: string;
  }) {
    const event = JSON.stringify({ type: 'message.created', message });
    for (const socket of this.clientsByConversation.get(message.conversationId) ?? []) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(event, (error) => {
          if (error) {
            socket.terminate();
          }
        });
      }
    }
  }

  send(socket: WebSocket, event: Record<string, unknown>) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(event), (error) => {
        if (error) {
          socket.terminate();
        }
      });
    }
  }
}
