import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { RealtimeGateway } from './realtime/realtime.gateway';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const allowedOrigins = process.env.CORS_ORIGINS?.split(',').map((origin) => origin.trim());
  app.enableCors({ origin: allowedOrigins?.length ? allowedOrigins : ['http://localhost:3000'] });
  app.get(RealtimeGateway).attach(app.getHttpServer());
  await app.listen(process.env.PORT ?? 3000);
}

bootstrap();
