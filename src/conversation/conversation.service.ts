import { performance } from 'node:perf_hooks';
import type { BusinessHours } from '../attendant/business-hours.js';
import type {
  Channel,
  ConversationStore,
} from '../database/conversation.store.js';
import { measureRevgas } from '../metrics/revgas-timing.js';
import { findCpf, isValidCpf, maskCpf } from '../common/cpf.js';
import type { Conversation } from '../database/schema.js';
import type { ReverseGeocoder } from '../geo/reverse-geocoder.js';
import { EXPECTING, type MessageExtractor } from '../llm/message-extractor.js';
import type { RevgasClient } from '../revgas/revgas-client.js';
import type { Catalog } from './catalog.js';
import { missingFields } from './draft.js';
import type { Coverage } from './coverage.js';
import {
  draftSchema,
  emptyDraft,
  STEPS,
  type Draft,
  type MediaKind,
  type Reply,
  type SessionState,
  type Signal,
  type Step,
  type TurnOutcome,
} from './conversation.types.js';
import {
  markDispatched,
  runTurn,
  signalFromButton,
  signalFromExtraction,
  signalFromMedia,
} from './state-machine.js';

export interface IncomingMessage {
  channel: Channel;
  /** Telefone no WhatsApp; ID da sessão no simulador. */
  contact: string;
  /** ID da mensagem no canal (wamid). Base da idempotência. */
  externalId: string;
  at: Date;
  text?: string;
  /** ID do botão tocado, quando a mensagem é um toque. */
  buttonId?: string;
  /**
   * Tipo de mídia que o bot não lê (áudio, imagem...). Com legenda em
   * `text`, vale a legenda.
   */
  media?: MediaKind;
  /**
   * Localização do WhatsApp. `address` vem quando o cliente compartilha um
   * local com endereço escrito (issue #11).
   */
  location?: { latitude: number; longitude: number; address?: string };
}

export interface HandleResult {
  conversationId: string;
  /** Reenvio do mesmo `externalId`: nada foi processado. */
  duplicate: boolean;
  /** Com atendente: o bot não responde. */
  silenced: boolean;
  step: Step;
  replies: Reply[];
}

export interface ConversationServiceOptions {
  /** Tempo parado até a sessão expirar (abandono). */
  ttlMs: number;
  /** A nota fiscal exige CPF de cliente novo. Padrão: não. */
  cpfRequired?: boolean;
  /**
   * Pix fictício depois da venda: `true` em todo canal (RevGás simulada),
   * `'simulator'` só no simulador (API real na revenda de teste).
   */
  pixDemo?: boolean | 'simulator';
  /** Área de entrega da revenda. */
  coverage?: Coverage;
  /** Janela do pedido idêntico, em minutos. Padrão 10; 0 desliga. */
  duplicateWindowMinutes?: number;
  /** Relógio em ms para medir o turno. Trocável só em teste. */
  clock?: () => number;
  /** Horário do atendimento humano. */
  businessHours?: BusinessHours;
  /** Quanto a entrega costuma levar (DELIVERY_ESTIMATE). */
  deliveryEstimate?: string;
  /** Rua e bairro a partir da localização. Sem ele, só o ponto. */
  geocoder?: ReverseGeocoder;
}

/**
 * Orquestra um turno: sessão, idempotência, LLM, máquina de estados e
 * persistência. A máquina decide o próximo passo; o LLM só preenche campos.
 */
export class ConversationService {
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(
    private readonly store: ConversationStore,
    private readonly extractor: MessageExtractor,
    private readonly revgas: RevgasClient,
    private readonly catalog: Catalog,
    private readonly options: ConversationServiceOptions,
  ) {}

  handleIncoming(message: IncomingMessage): Promise<HandleResult> {
    // Um turno por contato por vez: mensagens seguidas não pisam no estado.
    return this.withLock(`${message.channel}:${message.contact}`, () =>
      this.process(message),
    );
  }

  /** A revenda despachou: avisa o cliente e muda a etapa. */
  async notifyDispatched(conversationId: string, at: Date): Promise<Reply[]> {
    const conversation = await this.store.getConversation(conversationId);
    if (!conversation) throw new Error(`Conversa ${conversationId} não existe`);
    return this.withLock(
      `${conversation.channel}:${conversation.contact}`,
      async () => {
        const state = loadState(conversation);
        const result = markDispatched(state);
        await this.persist(conversation, result, at);
        return result.replies;
      },
    );
  }

  /** Encerra sessões paradas além do TTL. Chamado periodicamente. */
  expireIdle(now: Date): Promise<number> {
    return this.store.expireIdle(
      new Date(now.getTime() - this.options.ttlMs),
      now,
    );
  }

  private async process(message: IncomingMessage): Promise<HandleResult> {
    const { channel, contact, at } = message;
    const clock = this.options.clock ?? (() => performance.now());
    const started = clock();
    const since = new Date(at.getTime() - this.options.ttlMs);

    // Com atendente: só registra a mensagem, sem responder (issue #13).
    const withHuman = await this.store.findRecentHandedOff(
      channel,
      contact,
      since,
    );
    if (withHuman) {
      const recorded = await this.store.recordInbound({
        conversationId: withHuman.id,
        externalId: message.externalId,
        body: bodyOf(message),
        at,
      });
      return {
        conversationId: withHuman.id,
        duplicate: recorded.duplicate,
        silenced: true,
        step: 'closed',
        replies: [],
      };
    }

    // Sessão parada além do TTL: encerra (abandono) e começa outra.
    const active = await this.store.findActive(channel, contact);
    if (active && active.lastMessageAt < since) {
      const metrics = await this.store.getMetrics(active.id);
      await this.store.closeConversation(
        active.id,
        metrics?.saleCreatedAt ? 'completed' : 'abandoned',
        at,
      );
    }

    const { conversation } = await this.store.findOrStartActive(
      channel,
      contact,
      at,
    );
    const recorded = await this.store.recordInbound({
      conversationId: conversation.id,
      externalId: message.externalId,
      body: bodyOf(message),
      at,
    });
    if (recorded.duplicate) {
      return {
        conversationId: conversation.id,
        duplicate: true,
        silenced: false,
        step: loadState(conversation).step,
        replies: [],
      };
    }

    try {
      return await this.runRecordedTurn(conversation, message, clock, started);
    } catch (error) {
      // A mensagem foi gravada, mas o turno falhou: solta o registro, para
      // o reenvio do canal ser processado em vez de descartado como
      // duplicado (issue #14). Se a venda chegou a ser criada, o pedido
      // idêntico no reenvio é pego na confirmação.
      await this.store
        .forgetInbound(recorded.messageId, conversation.id)
        .catch(() => undefined);
      throw error;
    }
  }

  /** O turno em si, depois de a mensagem já estar gravada. */
  private async runRecordedTurn(
    conversation: Conversation,
    message: IncomingMessage,
    clock: () => number,
    started: number,
  ): Promise<HandleResult> {
    const { contact, at } = message;
    const state = loadState(conversation);
    const text = message.text ?? '';
    let signal: Signal;
    if (message.buttonId) {
      signal = signalFromButton(message.buttonId);
    } else if (message.location) {
      signal = await this.locationSignal(conversation.id, message.location);
    } else if (message.media && !text.trim()) {
      // Áudio, imagem etc. sem texto: o bot não lê (issue #14).
      signal = signalFromMedia(message.media);
    } else if (
      state.draft.pendingPlace &&
      missingFields(state.draft)[0] === 'address' &&
      houseNumber(text)
    ) {
      // Depois da localização, o número da casa: o código lê sozinho.
      signal = numberSignal(houseNumber(text) ?? '', text);
    } else if (state.draft.expecting === 'cpf' && findCpf(text)) {
      // Resposta ao pedido de CPF: o código lê, o texto não vai ao LLM.
      signal = { ...signalFromButton(''), intent: 'order', button: null, text };
    } else {
      const expecting =
        EXPECTING.find((e) => e === state.draft.expecting) ?? 'anything';
      const extraction = await this.extractor.extract(redactCpfs(text), {
        expecting,
      });
      await this.store.addLlmTime(conversation.id, extraction.durationMs);
      signal = signalFromExtraction(extraction, text);
    }

    const { result, revgasMs } = await measureRevgas(() =>
      runTurn(state, signal, {
        revgas: this.revgas,
        catalog: this.catalog,
        contact,
        now: at,
        settings: {
          cpfRequired: this.options.cpfRequired ?? false,
          pixDemo:
            this.options.pixDemo === true ||
            (this.options.pixDemo === 'simulator' &&
              conversation.channel === 'simulator'),
          coverage: this.options.coverage,
          businessHours: this.options.businessHours,
          duplicateWindowMinutes: this.options.duplicateWindowMinutes,
          deliveryEstimate: this.options.deliveryEstimate,
        },
      }),
    );
    // Antes de gravar a venda: depois dela o tempo não acumula mais.
    await this.store.addRevgasTime(conversation.id, revgasMs);
    // A venda foi criada ao fim do turno, não quando a mensagem chegou.
    const saleAt = new Date(at.getTime() + Math.round(clock() - started));
    await this.persist(conversation, result, at, saleAt);

    return {
      conversationId: conversation.id,
      duplicate: false,
      silenced: false,
      step: result.step,
      replies: result.replies,
    };
  }

  private async persist(
    conversation: Conversation,
    result: TurnOutcome,
    at: Date,
    saleAt: Date = at,
  ) {
    const id = conversation.id;
    await this.store.saveState(
      id,
      {
        step: result.step,
        collected: result.draft,
        revgasCustomerId: result.draft.customer?.id ?? null,
      },
      at,
    );

    for (const event of result.events) {
      switch (event.type) {
        case 'sale_created':
          await this.store.markSaleCreated(id, event.saleId, saleAt);
          break;
        case 'sale_canceled':
          await this.store.markCanceled(id, at, event.reason);
          break;
        case 'handoff':
          await this.store.markHandedOff(id, event.reason, at);
          break;
        case 'closed':
          if (event.status === 'canceled')
            await this.store.markCanceled(id, at, event.reason);
          await this.store.closeConversation(id, 'completed', at);
          break;
        case 'customer_identified':
          break;
      }
    }

    for (const reply of result.replies) {
      await this.store.recordOutbound(id, reply.text, at);
    }
  }

  /** Ponto no mapa: o endereço escrito (se houver) passa pelo extrator. */
  private async locationSignal(
    conversationId: string,
    location: NonNullable<IncomingMessage['location']>,
  ): Promise<Signal> {
    const point = {
      latitude: location.latitude,
      longitude: location.longitude,
    };
    if (location.address) {
      const extraction = await this.extractor.extract(location.address, {
        expecting: 'address',
      });
      await this.store.addLlmTime(conversationId, extraction.durationMs);
      return { ...signalFromExtraction(extraction, null), location: point };
    }
    const place =
      (await this.options.geocoder?.lookup(point.latitude, point.longitude)) ??
      null;
    return {
      ...signalFromButton(''),
      intent: 'change_address',
      button: null,
      location: point,
      place,
    };
  }

  private async withLock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const run = previous.then(task, task);
    const settled = run.catch(() => undefined);
    this.locks.set(key, settled);
    try {
      return await run;
    } finally {
      if (this.locks.get(key) === settled) this.locks.delete(key);
    }
  }
}

/** Etapa e rascunho salvos; formato inválido recomeça do zero. */
export function loadState(conversation: Conversation): SessionState {
  const step = STEPS.find((s) => s === conversation.step) ?? 'identifying';
  const parsed = draftSchema.safeParse(conversation.collected);
  const draft: Draft = parsed.success ? parsed.data : emptyDraft();
  return { step, draft };
}

/**
 * Mensagem que é só o número da casa ("1651", "nº 45", "casa 12B", "o
 * número da casa é 1651"). Mais que isso (nome, rua) vai para o LLM.
 */
export function houseNumber(text: string): string | null {
  const match =
    /^\s*(?:(?:o\s+)?(?:n[úu]mero|n[º°o]\.?)(?:\s+da\s+(?:casa|resid[êe]ncia))?|(?:a\s+)?casa)?\s*(?:[ée]|eh|:)?\s*(\d{1,5}[a-z]?)\s*\.?\s*$/i.exec(
      text,
    );
  return match?.[1] ?? null;
}

function numberSignal(number: string, text: string): Signal {
  return {
    ...signalFromButton(''),
    intent: 'order',
    button: null,
    text,
    extraction: {
      intent: 'order',
      productSizeKg: null,
      productRelative: null,
      quantity: null,
      address: {
        street: null,
        number,
        neighborhood: null,
        complement: null,
        landmark: null,
      },
      paymentMethod: null,
      changeFor: null,
      customerName: null,
    },
  };
}

/** Texto gravado no banco: CPF só com os dois últimos dígitos. */
function bodyOf(message: IncomingMessage): string {
  // Coordenadas ficam só no rascunho, não no texto da mensagem.
  if (message.location) return '[localização]';
  if (message.media && !message.text?.trim()) return `[${message.media}]`;
  if (message.text !== undefined) {
    return replaceCpfs(message.text, (cpf) => maskCpf(cpf));
  }
  return message.buttonId ? `[botão] ${message.buttonId}` : '';
}

/** Texto que vai ao LLM: sem CPF. */
export function redactCpfs(text: string): string {
  return replaceCpfs(text, () => '[cpf]');
}

function replaceCpfs(text: string, by: (cpf: string) => string): string {
  return text.replace(/\d{3}\.?\d{3}\.?\d{3}-?\d{2}/g, (match) =>
    isValidCpf(match) ? by(match) : match,
  );
}
