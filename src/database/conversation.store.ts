import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Database } from './database.js';
import {
  conversations,
  messages,
  orderMetrics,
  type Conversation,
  type Message,
  type OrderMetrics,
} from './schema.js';

export type Channel = Conversation['channel'];

export interface OrderRow {
  channel: Channel;
  metrics: OrderMetrics;
}

export interface Handoff {
  conversation: Conversation;
  metrics: OrderMetrics;
  messages: Message[];
}

export interface InboundMessage {
  conversationId: string;
  /** ID do canal (wamid). Repetido = reenvio do webhook. */
  externalId: string;
  body: string;
  at: Date;
}

export type InboundResult =
  { duplicate: false; messageId: string } | { duplicate: true };

/**
 * Persistência da conversa e das métricas do pedido. Nada aqui loga: os
 * dados têm telefone, endereço e texto do cliente.
 */
export class ConversationStore {
  constructor(private readonly db: Database) {}

  /**
   * Devolve a conversa ativa do contato ou abre uma nova, já com
   * `first_message_at`. Seguro sob concorrência: o índice único parcial
   * garante uma ativa por contato.
   */
  async findOrStartActive(
    channel: Channel,
    contact: string,
    at: Date,
  ): Promise<{ conversation: Conversation; created: boolean }> {
    const existing = await this.findActive(channel, contact);
    if (existing) return { conversation: existing, created: false };

    return this.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(conversations)
        .values({
          channel,
          contact,
          createdAt: at,
          updatedAt: at,
          lastMessageAt: at,
        })
        .onConflictDoNothing({
          target: [conversations.channel, conversations.contact],
          where: sql`${conversations.status} = 'active'`,
        })
        .returning();
      if (!created) {
        const winner = await this.findActive(channel, contact, tx);
        if (!winner) throw new Error('conversa ativa sumiu durante a criação');
        return { conversation: winner, created: false };
      }
      await tx.insert(orderMetrics).values({
        conversationId: created.id,
        firstMessageAt: at,
        createdAt: at,
      });
      return { conversation: created, created: true };
    });
  }

  async findActive(
    channel: Channel,
    contact: string,
    db: Pick<Database, 'select'> = this.db,
  ): Promise<Conversation | undefined> {
    const [row] = await db
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.channel, channel),
          eq(conversations.contact, contact),
          eq(conversations.status, 'active'),
        ),
      )
      .limit(1);
    return row;
  }

  /** Grava a mensagem e conta o turno (só até a venda); ignora reenvios. */
  async recordInbound(input: InboundMessage): Promise<InboundResult> {
    return this.db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(messages)
        .values({
          conversationId: input.conversationId,
          direction: 'inbound',
          externalId: input.externalId,
          body: input.body,
          createdAt: input.at,
        })
        .onConflictDoNothing({ target: messages.externalId })
        .returning({ id: messages.id });
      if (!inserted) return { duplicate: true };

      await tx
        .update(orderMetrics)
        .set({ turns: sql`${orderMetrics.turns} + 1` })
        .where(beforeSale(input.conversationId));
      await tx
        .update(conversations)
        .set({ lastMessageAt: input.at, updatedAt: input.at })
        .where(eq(conversations.id, input.conversationId));
      return { duplicate: false, messageId: inserted.id };
    });
  }

  /**
   * Desfaz o registro de uma mensagem cujo turno falhou: o reenvio do canal
   * passa a ser processado em vez de ignorado como duplicado. Desconta o
   * turno que `recordInbound` contou.
   */
  async forgetInbound(
    messageId: string,
    conversationId: string,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const deleted = await tx
        .delete(messages)
        .where(eq(messages.id, messageId))
        .returning({ id: messages.id });
      if (deleted.length === 0) return;
      await tx
        .update(orderMetrics)
        .set({ turns: sql`GREATEST(${orderMetrics.turns} - 1, 0)` })
        .where(beforeSale(conversationId));
    });
  }

  async recordOutbound(
    conversationId: string,
    body: string,
    at: Date,
    externalId?: string,
  ): Promise<void> {
    await this.db.insert(messages).values({
      conversationId,
      direction: 'outbound',
      externalId,
      body,
      createdAt: at,
    });
  }

  /**
   * Registra a venda. Só a primeira chamada conta para o tempo: alterar ou
   * recriar a venda depois não move `sale_created_at`.
   */
  async markSaleCreated(
    conversationId: string,
    revgasSaleId: number,
    at: Date,
  ): Promise<OrderMetrics> {
    const [row] = await this.db
      .update(orderMetrics)
      .set({
        saleCreatedAt: sql`COALESCE(${orderMetrics.saleCreatedAt}, ${at.toISOString()}::timestamptz)`,
        revgasSaleId: sql`COALESCE(${orderMetrics.revgasSaleId}, ${revgasSaleId})`,
        outcome: 'sale_created',
      })
      .where(eq(orderMetrics.conversationId, conversationId))
      .returning();
    if (!row)
      throw new Error(`métricas da conversa ${conversationId} não existem`);
    return row;
  }

  /** Passagem para atendente. Venda já criada continua como resultado. */
  async markHandedOff(
    conversationId: string,
    reason: string,
    at: Date,
  ): Promise<OrderMetrics> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(orderMetrics)
        .set({
          handedOff: true,
          handedOffAt: sql`COALESCE(${orderMetrics.handedOffAt}, ${at.toISOString()}::timestamptz)`,
          handoffReason: reason,
          outcome: sql`CASE WHEN ${orderMetrics.saleCreatedAt} IS NULL THEN 'handed_off'::order_outcome ELSE ${orderMetrics.outcome} END`,
        })
        .where(eq(orderMetrics.conversationId, conversationId))
        .returning();
      if (!row)
        throw new Error(`métricas da conversa ${conversationId} não existem`);
      await tx
        .update(conversations)
        .set({ status: 'handed_off', updatedAt: at })
        .where(eq(conversations.id, conversationId));
      return row;
    });
  }

  /** Passagens para atendente, a mais recente primeiro. */
  async listHandoffs(limit = 20): Promise<Handoff[]> {
    const rows = await this.db
      .select({ conversation: conversations, metrics: orderMetrics })
      .from(orderMetrics)
      .innerJoin(
        conversations,
        eq(conversations.id, orderMetrics.conversationId),
      )
      .where(eq(orderMetrics.handedOff, true))
      .orderBy(sql`${orderMetrics.handedOffAt} DESC`)
      .limit(limit);
    return Promise.all(
      rows.map(async (row) => ({
        ...row,
        messages: await this.db
          .select()
          .from(messages)
          .where(eq(messages.conversationId, row.conversation.id))
          // Mesmo instante: a mensagem do cliente vem antes da resposta.
          .orderBy(messages.createdAt, messages.direction),
      })),
    );
  }

  async getMetrics(conversationId: string): Promise<OrderMetrics | undefined> {
    const [row] = await this.db
      .select()
      .from(orderMetrics)
      .where(eq(orderMetrics.conversationId, conversationId));
    return row;
  }

  /** Conversa do contato passada a um atendente desde `since`, se houver. */
  async findRecentHandedOff(
    channel: Channel,
    contact: string,
    since: Date,
  ): Promise<Conversation | undefined> {
    const [row] = await this.db
      .select()
      .from(conversations)
      .where(
        and(
          eq(conversations.channel, channel),
          eq(conversations.contact, contact),
          eq(conversations.status, 'handed_off'),
          sql`${conversations.updatedAt} >= ${since.toISOString()}::timestamptz`,
        ),
      )
      .orderBy(sql`${conversations.updatedAt} DESC`)
      .limit(1);
    return row;
  }

  async getConversation(id: string): Promise<Conversation | undefined> {
    const [row] = await this.db
      .select()
      .from(conversations)
      .where(eq(conversations.id, id));
    return row;
  }

  /** Grava a etapa e o rascunho depois de cada turno. */
  async saveState(
    conversationId: string,
    state: {
      step: string;
      collected: Record<string, unknown>;
      revgasCustomerId?: number | null;
    },
    at: Date,
  ): Promise<void> {
    await this.db
      .update(conversations)
      .set({
        step: state.step,
        collected: state.collected,
        ...(state.revgasCustomerId !== undefined
          ? { revgasCustomerId: state.revgasCustomerId }
          : {}),
        updatedAt: at,
      })
      .where(eq(conversations.id, conversationId));
  }

  /** Encerra a conversa; a próxima mensagem do contato abre outra. */
  async closeConversation(
    conversationId: string,
    status: 'completed' | 'abandoned',
    at: Date,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(conversations)
        .set({ status, step: 'closed', updatedAt: at })
        .where(eq(conversations.id, conversationId));
      if (status === 'abandoned') {
        await tx
          .update(orderMetrics)
          .set({ outcome: 'abandoned' })
          .where(
            and(
              eq(orderMetrics.conversationId, conversationId),
              eq(orderMetrics.outcome, 'in_progress'),
            ),
          );
      }
    });
  }

  /** Pedido cancelado pelo cliente (antes ou depois da venda). */
  async markCanceled(
    conversationId: string,
    at: Date,
    reason?: string,
  ): Promise<void> {
    await this.db
      .update(orderMetrics)
      .set({
        outcome: 'canceled',
        canceledAt: sql`COALESCE(${orderMetrics.canceledAt}, ${at.toISOString()}::timestamptz)`,
        // O primeiro motivo vale: a venda cancelada gera dois eventos.
        ...(reason
          ? {
              cancelReason: sql`COALESCE(${orderMetrics.cancelReason}, ${reason})`,
            }
          : {}),
      })
      .where(eq(orderMetrics.conversationId, conversationId));
  }

  /** Tempo por etapa: como o total, só conta até a venda. */
  async addLlmTime(conversationId: string, ms: number): Promise<void> {
    await this.db
      .update(orderMetrics)
      .set({
        llmMs: sql`${orderMetrics.llmMs} + ${Math.max(0, Math.round(ms))}`,
      })
      .where(beforeSale(conversationId));
  }

  async addRevgasTime(conversationId: string, ms: number): Promise<void> {
    await this.db
      .update(orderMetrics)
      .set({
        revgasMs: sql`${orderMetrics.revgasMs} + ${Math.max(0, Math.round(ms))}`,
      })
      .where(beforeSale(conversationId));
  }

  /** Métricas de todos os pedidos, o mais recente primeiro. */
  listOrderMetrics(): Promise<OrderRow[]> {
    return this.db
      .select({ channel: conversations.channel, metrics: orderMetrics })
      .from(orderMetrics)
      .innerJoin(
        conversations,
        eq(conversations.id, orderMetrics.conversationId),
      )
      .orderBy(sql`${orderMetrics.firstMessageAt} DESC`);
  }

  /**
   * Recomeça o atendimento deste contato (botão "Novo pedido" do
   * simulador): encerra a conversa ativa (concluída se teve venda, senão
   * abandonada) e tira o silêncio de uma passagem para atendente recente.
   * As métricas ficam como estão. Devolve quantas conversas mudaram.
   */
  async resetContact(
    channel: Channel,
    contact: string,
    at: Date,
  ): Promise<number> {
    const open = await this.db
      .select({
        id: conversations.id,
        status: conversations.status,
        saleCreatedAt: orderMetrics.saleCreatedAt,
      })
      .from(conversations)
      .leftJoin(orderMetrics, eq(orderMetrics.conversationId, conversations.id))
      .where(
        and(
          eq(conversations.channel, channel),
          eq(conversations.contact, contact),
          inArray(conversations.status, ['active', 'handed_off']),
        ),
      );
    for (const row of open) {
      await this.closeConversation(
        row.id,
        row.status === 'handed_off' || row.saleCreatedAt
          ? 'completed'
          : 'abandoned',
        at,
      );
    }
    return open.length;
  }

  /**
   * Encerra conversas ativas paradas desde antes de `cutoff`: sem venda,
   * abandono; com venda, concluída. Devolve quantas foram encerradas.
   */
  async expireIdle(cutoff: Date, at: Date): Promise<number> {
    const idle = await this.db
      .select({
        id: conversations.id,
        saleCreatedAt: orderMetrics.saleCreatedAt,
      })
      .from(conversations)
      .leftJoin(orderMetrics, eq(orderMetrics.conversationId, conversations.id))
      .where(
        and(
          eq(conversations.status, 'active'),
          sql`${conversations.lastMessageAt} < ${cutoff.toISOString()}::timestamptz`,
        ),
      );
    for (const row of idle) {
      await this.closeConversation(
        row.id,
        row.saleCreatedAt ? 'completed' : 'abandoned',
        at,
      );
    }
    return idle.length;
  }
}

/** Linha de métricas da conversa, enquanto ainda não há venda. */
function beforeSale(conversationId: string) {
  return and(
    eq(orderMetrics.conversationId, conversationId),
    isNull(orderMetrics.saleCreatedAt),
  );
}
