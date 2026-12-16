import { Module } from '@nestjs/common';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { AuthGuard } from './auth/auth.guard';
import { UsersController } from './auth/users.controller';
import { AppController } from './app.controller';
import { ConversationsController } from './conversations/conversations.controller';
import { ConversationsService } from './conversations/conversations.service';
import { DatabaseService } from './database/database.service';
import { OfflineAiController } from './offline-ai/offline-ai.controller';
import { RealtimeGateway } from './realtime/realtime.gateway';
import { RealtimeService } from './realtime/realtime.service';

@Module({
  controllers: [
    AppController,
    AuthController,
    UsersController,
    ConversationsController,
    OfflineAiController,
  ],
  providers: [
    DatabaseService,
    AuthService,
    AuthGuard,
    ConversationsService,
    RealtimeService,
    RealtimeGateway,
  ],
})
export class AppModule {}
