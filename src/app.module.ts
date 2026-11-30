import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AttendantModule } from './attendant/attendant.module.js';
import { validateEnv } from './config/env.schema.js';
import { ConversationModule } from './conversation/conversation.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthController } from './health/health.controller.js';
import { LlmModule } from './llm/llm.module.js';
import { MetricsModule } from './metrics/metrics.module.js';
import { RevgasModule } from './revgas/revgas.module.js';
import { SimulatorModule } from './simulator/simulator.module.js';
import { WhatsappModule } from './whatsapp/whatsapp.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      // Testes não leem o .env local: sem isso, o e2e gravaria no banco real
      // (DATABASE_URL) e gastaria cota do Groq. Igual ao CI, que não tem .env.
      ignoreEnvFile: process.env.NODE_ENV === 'test',
      validate: validateEnv,
    }),
    DatabaseModule,
    LlmModule,
    RevgasModule,
    ConversationModule,
    SimulatorModule,
    MetricsModule,
    AttendantModule,
    WhatsappModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
