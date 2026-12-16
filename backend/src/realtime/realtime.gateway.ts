import {
  Injectable,
  Logger,
  OnModuleDestroy,
} from '@nestjs/common';
import { IncomingMessage, Server } from 'node:http';
import { Socket } from 'node:net';
import { isRecord } from '../common/request-validation';
import { DatabaseService } from '../database/database.service';
import { verifyAccessTokenDetails } from '../auth/token';
import { RealtimeService } from './realtime.service';
import { RawData, WebSocket, WebSocketServer } from 'ws';

@Injectable()
export class RealtimeGateway implements OnModuleDestroy {
  private readonly logger = new Logger(RealtimeGateway.name);
  private readonly websocketServer = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  private server?: Server;

  constructor(
    private readonly database: DatabaseService,
    private readonly realtime: RealtimeService,
  ) {}

  attach(server: Server) {
    if (this.server) {
      this.server.off('upgrade', this.handleUpgrade);
    }
    this.server = server;
    this.server.on('upgrade', this.handleUpgrade);
  }

  onModuleDestroy() {
    this.server?.off('upgrade', this.handleUpgrade);
    for (const socket of this.websocketServer.clients) {
      socket.close(1001, 'Server shutting down');
    }
    this.websocketServer.close();
  }

  private readonly handleUpgrade = (
    request: IncomingMessage,
    socket: Socket,
    head: Buffer,
  ) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== '/realtime') {
      socket.destroy();
      return;
    }

    const origin = request.headers.origin;
    const allowedOrigins = process.env.CORS_ORIGINS?.split(',').map((value) => value.trim()) ?? [
      'http://localhost:3000',
    ];
    if (origin && !allowedOrigins.includes(origin)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    this.websocketServer.handleUpgrade(request, socket, head, (client) => {
      this.websocketServer.emit('connection', client, request);
      this.handleConnection(client);
    });
  };

  private handleConnection(socket: WebSocket) {
    let userId: string | undefined;
    let expiryTimer: NodeJS.Timeout | undefined;
    const authTimer = setTimeout(() => {
      if (!userId) {
        socket.close(1008, 'Authentication required');
      }
    }, 5000);
    authTimer.unref();

    socket.on('message', async (raw: RawData) => {
      let payload: unknown;
      try {
        payload = JSON.parse(raw.toString());
      } catch {
        socket.close(1007, 'Invalid JSON');
        return;
      }
      if (!isRecord(payload) || typeof payload.type !== 'string') {
        socket.close(1003, 'Invalid event');
        return;
      }

      if (!userId) {
        if (payload.type !== 'authenticate' || typeof payload.accessToken !== 'string') {
          socket.close(1008, 'Authentication required');
          return;
        }
        let identity: ReturnType<typeof verifyAccessTokenDetails>;
        try {
          identity = verifyAccessTokenDetails(payload.accessToken);
        } catch {
          this.realtime.send(socket, { type: 'error', code: 'unauthorized' });
          socket.close(1008, 'Authentication failed');
          return;
        }
        try {
          const exists = await this.database.get(
            'SELECT 1 AS user_exists FROM users WHERE id = ?',
            identity.userId,
          );
          if (!exists) {
            socket.close(1008, 'Authentication failed');
            return;
          }
          userId = identity.userId;
          clearTimeout(authTimer);
          expiryTimer = setTimeout(
            () => socket.close(1008, 'Access token expired'),
            Math.max(1, identity.expiresAt - Date.now()),
          );
          expiryTimer.unref();
          this.realtime.send(socket, { type: 'authenticated', userId });
        } catch (error) {
          this.logger.error('WebSocket authentication database lookup failed.', error);
          socket.close(1011, 'Authentication unavailable');
        }
        return;
      }

      if (payload.type === 'subscribe' && typeof payload.conversationId === 'string') {
        const subscriptions = this.getSubscriptions(socket);
        if (subscriptions.size >= 100 && !subscriptions.has(payload.conversationId)) {
          this.realtime.send(socket, { type: 'error', code: 'subscription_limit' });
          return;
        }
        let membership: Record<string, unknown> | undefined;
        try {
          membership = await this.database.get(
            'SELECT 1 AS member FROM conversation_members WHERE conversation_id = ? AND user_id = ?',
            payload.conversationId,
            userId,
          );
        } catch (error) {
          this.logger.error('WebSocket subscription authorization failed.', error);
          this.realtime.send(socket, { type: 'error', code: 'temporarily_unavailable' });
          return;
        }
        if (!membership) {
          this.realtime.send(socket, {
            type: 'error',
            code: 'conversation_unavailable',
            conversationId: payload.conversationId,
          });
          return;
        }
        this.realtime.subscribe(socket, payload.conversationId);
        this.realtime.send(socket, { type: 'subscribed', conversationId: payload.conversationId });
        return;
      }

      if (payload.type === 'unsubscribe' && typeof payload.conversationId === 'string') {
        this.realtime.unsubscribe(socket, payload.conversationId);
        this.realtime.send(socket, { type: 'unsubscribed', conversationId: payload.conversationId });
        return;
      }

      this.realtime.send(socket, { type: 'error', code: 'unsupported_event' });
    });

    socket.on('close', () => {
      clearTimeout(authTimer);
      if (expiryTimer) {
        clearTimeout(expiryTimer);
      }
      this.realtime.disconnect(socket);
    });
    socket.on('error', () => {
      this.logger.warn('WebSocket client connection error.');
      this.realtime.disconnect(socket);
    });
  }

  private getSubscriptions(socket: WebSocket): Set<string> {
    return new Set(this.realtime.getSubscriptions(socket));
  }
}
