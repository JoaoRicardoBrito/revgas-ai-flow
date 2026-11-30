/**
 * Cliente simulado: manda mensagens, toca botões e responde ao que o bot
 * pergunta a partir do seu perfil. O relógio é virtual: leitura, digitação
 * e espera passam sem esperar de verdade; o tempo do bot é o medido mais a
 * latência configurada da RevGás e do LLM.
 */
import type { Extraction } from '../llm/extraction.schema.js';
import type { ConversationStore } from '../database/conversation.store.js';
import {
  loadState,
  type ConversationService,
  type HandleResult,
} from '../conversation/conversation.service.js';
import type { Button, MediaKind } from '../conversation/conversation.types.js';
import { missingFields, type Field } from '../conversation/draft.js';
import type { Catalog } from '../conversation/catalog.js';
import type { FakeRevgasApi } from '../revgas/fake/fake-revgas-api.js';
import { EMPTY_EXTRACTION, type SimulatedLlm } from './llm.js';
import type { Rng } from './rng.js';

export type PaymentCode =
  'MONEY' | 'PIX' | 'CARTAO_DE_DEBITO' | 'CARTAO_DE_CREDITO';

export interface PersonaAddress {
  street: string;
  number: string;
  neighborhood: string;
}

export interface Persona {
  phone: string;
  name: string;
  kg: 13 | 20 | 45;
  quantity: number;
  address: PersonaAddress;
  payment: PaymentCode;
  /** Troco para quanto, se paga em dinheiro. */
  changeFor: number | null;
  /** Toca botão quando há; senão digita. */
  prefersButtons: boolean;
}

export interface SimEnv {
  service: ConversationService;
  store: ConversationStore;
  fake: FakeRevgasApi;
  catalog: Catalog;
  llm: SimulatedLlm;
  rng: Rng;
  /** Latência virtual por requisição à RevGás. */
  apiLatencyMs: number;
  /** Latência virtual por chamada ao LLM (só no modo roteiro). */
  llmLatencyMs: number;
  /** Modo Groq: o tempo do LLM é o medido. */
  realLlm: boolean;
}

export interface TranscriptLine {
  /** Segundos desde a primeira mensagem. */
  t: number;
  who: 'cliente' | 'bot';
  text: string;
}

/** O bot respondeu algo que o roteiro não previa. */
export class Divergence extends Error {
  override readonly name = 'Divergence';
}

const PRODUCT_ID_BY_KG = { 13: 10, 20: 11, 45: 12 } as const;

export class Customer {
  readonly transcript: TranscriptLine[] = [];
  conversationId: string | null = null;
  last: HandleResult | null = null;
  /** Mensagens e toques do cliente. */
  turns = 0;
  /** Momento virtual da resposta que criou a venda. */
  saleAt: number | null = null;
  /** Tempo do bot somado (processamento + latências), em ms. */
  botMs = 0;
  /** Cenários com pergunta: o bot respondeu o que foi perguntado? */
  questionAnswered: boolean | null = null;
  private clock: number;
  private readonly startedAt: number;

  constructor(
    private readonly env: SimEnv,
    readonly persona: Persona,
    start: Date,
  ) {
    this.clock = start.getTime();
    this.startedAt = this.clock;
  }

  get now(): Date {
    return new Date(this.clock);
  }

  get step(): string {
    return this.last?.step ?? 'identifying';
  }

  /** Texto de todas as respostas do último turno. */
  get lastText(): string {
    return (this.last?.replies ?? []).map((r) => r.text).join('\n');
  }

  /** Texto e rótulos dos botões: o que o cliente vê na tela. */
  get lastScreen(): string {
    return [this.lastText, ...this.buttons().map((b) => b.label)].join('\n');
  }

  buttons(): Button[] {
    return (this.last?.replies ?? []).flatMap((r) => r.buttons ?? []);
  }

  /** Há botão com este ID (ou que começa com ele, se terminar em ":")? */
  has(id: string): boolean {
    return this.find(id) !== undefined;
  }

  /** O tempo passa sem o cliente responder. */
  idle(seconds: number): void {
    this.clock += seconds * 1000;
  }

  /** Manda texto. `x` é o que um LLM correto extrairia dele. */
  async say(text: string, x: Partial<Extraction> = {}): Promise<HandleResult> {
    this.env.llm.expect(text, { ...EMPTY_EXTRACTION, intent: 'order', ...x });
    this.think(this.typingSeconds(text));
    return this.send({ text }, text);
  }

  /** Manda texto que o LLM não consegue ler (fora do ar). */
  async sayWithLlmDown(text: string): Promise<HandleResult> {
    this.env.llm.failOn(text);
    this.think(this.typingSeconds(text));
    return this.send({ text }, text);
  }

  async tap(id: string): Promise<HandleResult> {
    const button = this.find(id);
    if (!button) {
      throw new Divergence(
        `esperava o botão "${id}", veio: ${this.buttons()
          .map((b) => b.id)
          .join(', ')}`,
      );
    }
    this.think(this.env.rng.between(1.5, 4));
    return this.send({ buttonId: button.id }, `[${button.label}]`);
  }

  async shareLocation(): Promise<HandleResult> {
    this.think(this.env.rng.between(8, 20));
    return this.send(
      {
        location: {
          latitude: -5.09 + this.env.rng.between(-0.02, 0.02),
          longitude: -42.8 + this.env.rng.between(-0.02, 0.02),
        },
      },
      '[localização]',
    );
  }

  async sendMedia(media: MediaKind): Promise<HandleResult> {
    this.think(this.env.rng.between(5, 15));
    return this.send({ media }, `[${media}]`);
  }

  /** O que falta no rascunho, como o bot vê. */
  async missing(): Promise<Field[]> {
    if (!this.conversationId) return ['product', 'address', 'payment'];
    const conversation = await this.env.store.getConversation(
      this.conversationId,
    );
    return conversation ? missingFields(loadState(conversation).draft) : [];
  }

  /**
   * Responde ao que o bot pergunta até chegar ao resumo. `together` manda
   * tudo o que falta numa mensagem só quando o bot pede assim.
   */
  async fillMissing(together = false): Promise<void> {
    let stuck = 0;
    for (let i = 0; i < 8 && this.step === 'collecting'; i++) {
      const fields = await this.missing();
      const before = fields.join(',');
      const [field] = fields;
      if (!field) return;
      if (together && fields.length >= 2) {
        const parts = fields.map((f) => this.phrase(f));
        await this.say(
          parts.map((p) => p.text).join(', '),
          mergeExtractions(parts),
        );
      } else {
        await this.answer(field);
      }
      const after = (await this.missing()).join(',');
      stuck = after === before ? stuck + 1 : 0;
      if (stuck >= 2) return; // O bot não está aceitando: deixa o resultado falar.
    }
  }

  /** No resumo: confirma (e responde aos avisos de depois da venda). */
  async confirm(): Promise<void> {
    if (this.has('duplicate:yes')) await this.tap('duplicate:yes');
    if (this.step !== 'confirming') return;
    await this.tap('confirm');
    if (this.has('save_address:yes')) {
      await this.tap(
        this.env.rng.chance(0.7) ? 'save_address:yes' : 'save_address:no',
      );
    }
  }

  /** Responde um campo: toca o botão quando prefere e existe; senão digita. */
  async answer(field: Field): Promise<void> {
    const p = this.persona;
    if (field === 'product' && p.prefersButtons) {
      const id = `product:${PRODUCT_ID_BY_KG[p.kg]}`;
      if (this.has(id) && p.quantity === 1) {
        await this.tap(id);
        return;
      }
    }
    if (field === 'payment' && p.prefersButtons && p.changeFor === null) {
      const id = `payment:${p.payment}`;
      if (this.has(id)) {
        await this.tap(id);
        return;
      }
    }
    if (field === 'address' && this.has('address:')) {
      await this.tap('address:');
      return;
    }
    const { text, x } = this.phrase(field);
    await this.say(text, x);
  }

  /** Frase do cliente para um campo, com a extração esperada. */
  phrase(field: Field): { text: string; x: Partial<Extraction> } {
    const p = this.persona;
    const rng = this.env.rng;
    switch (field) {
      case 'product':
        return productPhrase(rng, p.kg, p.quantity);
      case 'address':
        return addressPhrase(rng, p.address);
      case 'payment':
        return paymentPhrase(rng, p.payment, p.changeFor);
      case 'name':
        return {
          text: rng.pick([p.name, `meu nome é ${p.name}`, `sou ${p.name}`]),
          x: { customerName: p.name },
        };
      case 'cpf':
        return { text: '529.982.247-25', x: {} };
      default: {
        const unknown: never = field;
        throw new Error(`Campo desconhecido: ${String(unknown)}`);
      }
    }
  }

  /** Mensagem com tudo o que um cliente novo precisa dizer. */
  fullOrderPhrase(): { text: string; x: Partial<Extraction> } {
    const parts = (['product', 'address', 'payment', 'name'] as const).map(
      (f) => this.phrase(f),
    );
    const opening = this.env.rng.pick(['', 'boa tarde, ', 'oi, ', 'olá! ']);
    return {
      text: opening + parts.map((p) => p.text).join(', '),
      x: mergeExtractions(parts),
    };
  }

  private find(id: string): Button | undefined {
    const buttons = this.buttons();
    return id.endsWith(':')
      ? buttons.find((b) => b.id.startsWith(id) && !b.id.endsWith(':keep'))
      : buttons.find((b) => b.id === id);
  }

  /** Lê a última resposta e então digita ou toca. */
  private think(actionSeconds: number): void {
    if (this.last) {
      const chars = this.lastText.length;
      this.clock += Math.min(1.5 + chars * 0.03, 10) * 1000;
    }
    this.clock += actionSeconds * 1000;
  }

  /** Celular: uns 4 caracteres por segundo, mais o tempo de pensar. */
  private typingSeconds(text: string): number {
    return 2 + (text.length / 4) * this.env.rng.between(0.8, 1.4);
  }

  private async send(
    content: {
      text?: string;
      buttonId?: string;
      media?: MediaKind;
      location?: { latitude: number; longitude: number };
    },
    shown: string,
  ): Promise<HandleResult> {
    const { env } = this;
    this.turns++;
    this.log('cliente', shown);
    const requestsBefore = env.fake.requests.length;
    const llmCallsBefore = env.llm.calls;
    const llmBusyBefore = env.llm.busyMs;
    const started = performance.now();

    const result = await env.service.handleIncoming({
      channel: 'simulator',
      contact: this.persona.phone,
      externalId: `sim-${this.persona.phone}-${this.turns}`,
      at: this.now,
      ...content,
    });

    const elapsed = performance.now() - started;
    const llmBusy = env.llm.busyMs - llmBusyBefore;
    const apiCalls = env.fake.requests.length - requestsBefore;
    const llmCalls = env.llm.calls - llmCallsBefore;
    const llmMs = env.realLlm ? llmBusy : llmCalls * env.llmLatencyMs;
    const botMs = elapsed - llmBusy + llmMs + apiCalls * env.apiLatencyMs;
    this.botMs += botMs;
    this.clock += botMs;

    this.conversationId = result.conversationId;
    this.last = result;
    for (const reply of result.replies) this.log('bot', reply.text);
    if (this.saleAt === null) {
      const metrics = await env.store.getMetrics(result.conversationId);
      if (metrics?.saleCreatedAt) this.saleAt = this.clock;
    }
    return result;
  }

  private log(who: TranscriptLine['who'], text: string): void {
    this.transcript.push({
      t: Math.round((this.clock - this.startedAt) / 1000),
      who,
      text,
    });
  }

  /** Primeira mensagem até a resposta que criou a venda. */
  get saleSeconds(): number | null {
    return this.saleAt === null ? null : (this.saleAt - this.startedAt) / 1000;
  }
}

/** Junta as extrações das partes de uma mensagem só. */
function mergeExtractions(
  parts: { x: Partial<Extraction> }[],
): Partial<Extraction> {
  return parts.reduce<Partial<Extraction>>(
    (acc, p) => ({ ...acc, ...p.x }),
    {},
  );
}

function productPhrase(
  rng: Rng,
  kg: number,
  quantity: number,
): { text: string; x: Partial<Extraction> } {
  const x = { productSizeKg: kg, quantity: quantity > 1 ? quantity : null };
  if (quantity > 1) {
    return {
      text: rng.pick([
        `${quantity} botijões de ${kg}kg`,
        `quero ${quantity} gás de ${kg}`,
        `manda ${quantity} P${kg}`,
      ]),
      x,
    };
  }
  return {
    text: rng.pick([
      `um gás de ${kg}`,
      `quero um botijão P${kg}`,
      `1 bujão de ${kg}kg`,
      `um P${kg}`,
      `preciso de um gás de ${kg} quilos`,
    ]),
    x,
  };
}

function addressPhrase(
  rng: Rng,
  a: PersonaAddress,
): { text: string; x: Partial<Extraction> } {
  const address = {
    street: a.street,
    number: a.number,
    neighborhood: a.neighborhood,
    complement: null,
    landmark: null,
  };
  return {
    text: rng.pick([
      `${a.street}, ${a.number}, ${a.neighborhood}`,
      `entrega na ${a.street} ${a.number}, bairro ${a.neighborhood}`,
      `${a.street} nº ${a.number} - ${a.neighborhood}`,
    ]),
    x: { address },
  };
}

const PAYMENT_TEXTS: Record<PaymentCode, string[]> = {
  PIX: ['pix', 'vou pagar no pix', 'pago no pix'],
  CARTAO_DE_CREDITO: ['cartão de crédito', 'no crédito', 'passa no crédito'],
  CARTAO_DE_DEBITO: ['cartão de débito', 'no débito', 'débito'],
  MONEY: ['dinheiro', 'pago em dinheiro', 'em espécie'],
};

const PAYMENT_METHOD: Record<PaymentCode, Extraction['paymentMethod']> = {
  PIX: 'pix',
  CARTAO_DE_CREDITO: 'credit_card',
  CARTAO_DE_DEBITO: 'debit_card',
  MONEY: 'money',
};

function paymentPhrase(
  rng: Rng,
  payment: PaymentCode,
  changeFor: number | null,
): { text: string; x: Partial<Extraction> } {
  const base = rng.pick(PAYMENT_TEXTS[payment]);
  return {
    text:
      payment === 'MONEY' && changeFor
        ? `${base}, troco pra ${changeFor}`
        : base,
    x: {
      paymentMethod: PAYMENT_METHOD[payment],
      changeFor: payment === 'MONEY' ? changeFor : null,
    },
  };
}
