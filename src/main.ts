import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import type { Env } from './config/env.schema.js';
import { serveChat } from './simulator/static-chat.js';

async function bootstrap(): Promise<void> {
  // oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment -- o Nest tipa as opções como classe
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // A assinatura do webhook do WhatsApp é sobre o corpo cru.
    rawBody: true,
  });
  app.enableShutdownHooks();
  serveChat(app);

  const config = app.get<ConfigService<Env, true>>(ConfigService);
  await app.listen(config.get('PORT', { infer: true }));
}

await bootstrap();
