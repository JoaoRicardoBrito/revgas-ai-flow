import { randomInt } from 'node:crypto';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import { LocalDemoGuard } from '../attendant/local-demo.guard.js';
import type { Env } from '../config/env.schema.js';
import { Catalog } from '../conversation/catalog.js';
import { ConversationStore } from '../database/conversation.store.js';
import {
  ConversationService,
  type HandleResult,
} from '../conversation/conversation.service.js';
import type { DeliveryStatus } from '../delivery/delivery-timeline.js';
import { FakeRevgasApi } from '../revgas/fake/fake-revgas-api.js';
import { SEED } from '../revgas/fake/seed.js';
import { DeliveryService } from './delivery.service.js';

const messageSchema = z
  .object({
    /** Telefone do cliente simulado, só dígitos, com DDI e DDD. */
    phone: z.string().regex(/^\d{10,13}$/),
    /** Reenvio com o mesmo ID não é processado de novo. */
    messageId: z.uuid(),
    text: z.string().trim().min(1).max(1000).optional(),
    buttonId: z.string().min(1).max(200).optional(),
    /** Localização compartilhada, como a do WhatsApp. */
    location: z
      .object({
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
      })
      .optional(),
  })
  // Exatamente um: texto, toque ou localização.
  .refine(
    (m) =>
      [m.text, m.buttonId, m.location].filter((v) => v !== undefined).length ===
      1,
  );

const resetSchema = z.object({ phone: z.string().regex(/^\d{10,13}$/) });

const scenarioSchema = z.object({
  scenario: z.enum(['out_of_stock', 'payment_declined', 'normal']),
});

/** Estoque do P13 no mock, para voltar ao normal. */
const P13_STOCK = 40;

export interface Profile {
  label: string;
  phone: string;
}

/**
 * Canal do simulador web (issue #16): o mesmo núcleo do WhatsApp, com o
 * telefone escolhido na tela. Como qualquer telefone pode ser simulado, só
 * existe com a RevGás simulada e para quem está na própria máquina.
 */
@Controller('simulator')
@UseGuards(LocalDemoGuard)
export class SimulatorController {
  constructor(
    @Inject(ConversationService) private readonly service: ConversationService,
    @Inject(DeliveryService) private readonly delivery: DeliveryService,
    @Inject(ConversationStore) private readonly store: ConversationStore,
    @Inject(FakeRevgasApi) private readonly fake: FakeRevgasApi,
    @Inject(Catalog) private readonly catalog: Catalog,
    @Inject(ConfigService) private readonly config: ConfigService<Env, true>,
  ) {}

  /** Prepara no mock os casos do roteiro da demo (issue #20). */
  @Post('scenario')
  @HttpCode(204)
  scenario(@Body() body: unknown): void {
    // Com a API real não há o que simular.
    if (!this.config.get('REVGAS_USE_MOCK', { infer: true })) {
      throw new NotFoundException();
    }
    const parsed = scenarioSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Cenário inválido');
    const { scenario } = parsed.data;
    if (scenario === 'payment_declined') {
      this.fake.clearPaymentDeclines();
      this.fake.declinePayment();
      return;
    }
    if (scenario === 'normal') this.fake.clearPaymentDeclines();
    this.fake.setStock(
      SEED.products.p13,
      scenario === 'normal' ? P13_STOCK : 0,
    );
    // Sem esperar o cache do catálogo vencer.
    this.catalog.invalidate();
  }

  /** Entrega simulada do pedido desta conversa (motoboy, rota, chegada). */
  @Get('deliveries/:conversationId')
  @Header('Cache-Control', 'no-store')
  async deliveryOf(
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
  ): Promise<{ delivery: DeliveryStatus | null }> {
    return {
      delivery: await this.delivery.status(conversationId, new Date()),
    };
  }

  /**
   * Botão "Novo pedido": encerra a conversa deste telefone (inclusive com
   * atendente, que deixaria o bot mudo por 30 minutos) para recomeçar.
   */
  @Post('reset')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async reset(@Body() body: unknown): Promise<{ closed: number }> {
    const parsed = resetSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Telefone inválido');
    return {
      closed: await this.store.resetContact(
        'simulator',
        parsed.data.phone,
        new Date(),
      ),
    };
  }

  /** Clientes fictícios para escolher na tela. */
  @Get('profiles')
  @Header('Cache-Control', 'no-store')
  profiles(): Profile[] {
    return [
      { label: 'Cliente recorrente', phone: SEED.recurringCustomer.phone },
      {
        label: 'Cadastrado, sem pedidos',
        phone: SEED.customerWithoutSales.phone,
      },
      // Número sorteado: cada vez é alguém que a revenda nunca viu.
      { label: 'Cliente novo', phone: `55869${randomInt(1e7, 1e8)}` },
    ];
  }

  @Post('messages')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async send(@Body() body: unknown): Promise<HandleResult> {
    const parsed = messageSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Mensagem inválida');
    const { phone, messageId, text, buttonId, location } = parsed.data;
    return this.service.handleIncoming({
      channel: 'simulator',
      contact: phone,
      externalId: `sim-${messageId}`,
      at: new Date(),
      text,
      buttonId,
      location,
    });
  }
}
