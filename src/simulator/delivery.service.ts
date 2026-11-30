import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import {
  ConversationService,
  loadState,
} from '../conversation/conversation.service.js';
import { ConversationStore } from '../database/conversation.store.js';
import {
  deliveryStatus,
  type DeliveryStatus,
  type Point,
} from '../delivery/delivery-timeline.js';
import { FakeRevgasApi } from '../revgas/fake/fake-revgas-api.js';

/**
 * Entrega simulada do simulador: a linha do tempo vem de
 * `deliveryStatus`; aqui ficam os efeitos na conversa. Quando o motoboy sai,
 * a conversa passa para "despachado" (o bot responde como depois do
 * despacho). Com a RevGás simulada, o fake também registra o entregador.
 * Com a API real, nada é enviado à RevGás.
 */
@Injectable()
export class DeliveryService {
  private readonly logger = new Logger('DeliveryService');

  constructor(
    @Inject(ConversationStore) private readonly store: ConversationStore,
    @Inject(ConversationService)
    private readonly conversations: ConversationService,
    @Inject(FakeRevgasApi) private readonly fake: FakeRevgasApi,
    @Inject(ConfigService) private readonly config: ConfigService<Env, true>,
  ) {}

  /** Estado da entrega da venda desta conversa; null sem venda ativa. */
  async status(
    conversationId: string,
    now: Date,
  ): Promise<DeliveryStatus | null> {
    const conversation = await this.store.getConversation(conversationId);
    const metrics = await this.store.getMetrics(conversationId);
    if (!conversation || !metrics?.saleCreatedAt) return null;
    if (metrics.outcome === 'canceled') return null;
    const { step, draft } = loadState(conversation);
    if (draft.saleId === null) return null;

    const status = deliveryStatus({
      saleId: draft.saleId,
      saleCreatedAt: metrics.saleCreatedAt,
      now,
      destination: pointOf(draft.address),
    });

    if (status.courier && step === 'sale_created') {
      await this.conversations.notifyDispatched(conversationId, now);
      if (this.config.get('REVGAS_USE_MOCK', { infer: true })) {
        try {
          this.fake.dispatchSale(draft.saleId);
        } catch (error) {
          this.logger.warn(
            `Venda ${draft.saleId} fora do fake: ${String(error)}`,
          );
        }
      }
    }
    // Chegou: a conversa termina como concluída, para o próximo "oi" do
    // mesmo cliente abrir um pedido novo em vez de "seu pedido já está a
    // caminho" por mais 30 minutos.
    if (status.finished && conversation.status === 'active') {
      await this.store.closeConversation(conversationId, 'completed', now);
      if (this.config.get('REVGAS_USE_MOCK', { infer: true })) {
        try {
          this.fake.deliverSale(draft.saleId);
        } catch (error) {
          this.logger.warn(
            `Venda ${draft.saleId} fora do fake: ${String(error)}`,
          );
        }
      }
    }
    return status;
  }
}

function pointOf(
  address: { latitude?: string; longitude?: string } | null,
): Point | null {
  const latitude = Number(address?.latitude);
  const longitude = Number(address?.longitude);
  return address?.latitude &&
    address.longitude &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude)
    ? { latitude, longitude }
    : null;
}
