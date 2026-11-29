import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { ConversationModule } from '../conversation/conversation.module.js';
import { ConversationService } from '../conversation/conversation.service.js';
import { WhatsappClient } from './whatsapp.client.js';
import { WhatsappController } from './whatsapp.controller.js';
import { WhatsappService } from './whatsapp.service.js';

@Module({
  imports: [ConversationModule],
  controllers: [WhatsappController],
  providers: [
    {
      provide: WhatsappService,
      inject: [ConversationService, ConfigService],
      useFactory: (
        conversations: ConversationService,
        config: ConfigService<Env, true>,
      ): WhatsappService | null => {
        const token = config.get('WHATSAPP_TOKEN', { infer: true });
        const phoneNumberId = config.get('WHATSAPP_PHONE_NUMBER_ID', {
          infer: true,
        });
        // Canal opcional: o schema do ambiente exige as variáveis juntas.
        if (!token || !phoneNumberId) return null;
        new Logger('Whatsapp').log('Canal WhatsApp ligado');
        return new WhatsappService(
          conversations,
          new WhatsappClient({ token, phoneNumberId }),
        );
      },
    },
  ],
})
export class WhatsappModule {}
