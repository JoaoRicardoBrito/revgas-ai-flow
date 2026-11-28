import { Logger, type OnModuleDestroy } from '@nestjs/common';
import type { ConversationService } from '../conversation/conversation.service.js';
import { toWhatsapp } from './outbound.js';
import { customerPhone, type WhatsappMessage } from './payload.js';
import { WhatsappSendError, type WhatsappClient } from './whatsapp.client.js';

/**
 * Canal WhatsApp (issue #18): entrega a mensagem ao mesmo núcleo do simulador
 * e envia as respostas. Roda depois do 200 do webhook, uma mensagem por vez
 * para cada contato, para as respostas não saírem embaralhadas.
 */
export class WhatsappService implements OnModuleDestroy {
  private readonly logger = new Logger('Whatsapp');
  private readonly queues = new Map<string, Promise<void>>();

  constructor(
    private readonly conversations: Pick<ConversationService, 'handleIncoming'>,
    private readonly client: Pick<WhatsappClient, 'send'>,
  ) {}

  /** Põe na fila e volta na hora. */
  accept(message: WhatsappMessage): void {
    const contact = customerPhone(message.from);
    const run = (this.queues.get(contact) ?? Promise.resolve())
      .then(() => this.handle(contact, message))
      .catch((error: unknown) => {
        // Só o tipo do erro: a mensagem pode citar dados do cliente.
        this.logger.error(
          error instanceof WhatsappSendError
            ? error.message
            : `Falha ao tratar mensagem: ${error instanceof Error ? error.name : 'erro'}`,
        );
      })
      .finally(() => {
        if (this.queues.get(contact) === run) this.queues.delete(contact);
      });
    this.queues.set(contact, run);
  }

  /** Espera as filas esvaziarem. */
  async drain(): Promise<void> {
    await Promise.all(this.queues.values());
  }

  /** Antes de o banco fechar, termina o que já foi aceito. */
  onModuleDestroy(): Promise<void> {
    return this.drain();
  }

  private async handle(
    contact: string,
    message: WhatsappMessage,
  ): Promise<void> {
    const result = await this.conversations.handleIncoming({
      channel: 'whatsapp',
      contact,
      externalId: message.id,
      at: new Date(),
      ...message.content,
    });
    // Reenvio e conversa com atendente voltam sem respostas.
    for (const reply of result.replies) {
      for (const content of toWhatsapp(reply)) {
        await this.client.send(message.from, content);
      }
    }
  }
}
