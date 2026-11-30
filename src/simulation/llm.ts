/**
 * LLM do simulador. Cada texto que o cliente simulado manda vem anotado com
 * a extração que um modelo correto devolveria:
 *
 * - modo roteiro (padrão): o LLM devolve a anotação. Mede o fluxo da
 *   conversa, de graça e de forma reproduzível;
 * - modo Groq: o texto vai ao Groq de verdade, e a resposta é comparada com
 *   a anotação campo a campo.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { extractionSchema, type Extraction } from '../llm/extraction.schema.js';
import {
  LlmError,
  type JsonCompletion,
  type JsonCompletionRequest,
  type LlmClient,
} from '../llm/llm-client.js';

export const EMPTY_EXTRACTION: Extraction = {
  intent: 'other',
  productSizeKg: null,
  productRelative: null,
  quantity: null,
  address: null,
  paymentMethod: null,
  changeFor: null,
  customerName: null,
};

/** Campos comparados no modo Groq. */
export const COMPARED_FIELDS = [
  'intent',
  'productSizeKg',
  'quantity',
  'address',
  'paymentMethod',
  'changeFor',
  'customerName',
] as const;
export type ComparedField = (typeof COMPARED_FIELDS)[number];

export interface Mismatch {
  text: string;
  field: ComparedField;
  expected: unknown;
  got: unknown;
}

const messageOf = (request: JsonCompletionRequest) =>
  /<mensagem>\n([\s\S]*)\n<\/mensagem>/.exec(request.user)?.[1] ?? '';

export class SimulatedLlm implements LlmClient {
  readonly provider: string;
  /** Chamadas feitas (inclui as que falharam de propósito). */
  calls = 0;
  /** Tempo real gasto no provedor, sem as esperas por limite. */
  busyMs = 0;
  /** Tempo esperando o limite do plano (só Groq). */
  waitedMs = 0;
  readonly hits: Record<ComparedField, number> = zeroed();
  readonly checked: Record<ComparedField, number> = zeroed();
  readonly mismatches: Mismatch[] = [];

  private readonly expected = new Map<string, Extraction>();
  /** Textos que o LLM "não consegue ler" (cenário do LLM fora do ar). */
  private readonly down = new Set<string>();

  constructor(private readonly groq: LlmClient | null) {
    this.provider = groq ? `simulado+${groq.provider}` : 'roteiro';
  }

  /** O cliente vai mandar `text`; um modelo correto extrairia `extraction`. */
  expect(text: string, extraction: Extraction): void {
    this.expected.set(text, extraction);
  }

  /** O LLM está fora do ar para este texto. */
  failOn(text: string): void {
    this.down.add(text);
  }

  async completeJson(request: JsonCompletionRequest): Promise<JsonCompletion> {
    this.calls++;
    const text = messageOf(request);
    if (this.down.has(text)) {
      throw new LlmError('unavailable', 'LLM fora do ar (simulado)');
    }
    const expected = this.expected.get(text);
    if (!expected) {
      throw new Error(`Texto sem anotação no simulador: "${text}"`);
    }
    if (!this.groq) {
      return { content: JSON.stringify(expected), model: 'roteiro' };
    }
    const completion = await this.callGroq(request);
    this.compare(text, expected, completion.content);
    return completion;
  }

  /** No limite do plano, espera e tenta de novo: medimos o bot, não a cota. */
  private async callGroq(
    request: JsonCompletionRequest,
  ): Promise<JsonCompletion> {
    const groq = this.groq;
    if (!groq) throw new Error('Groq não configurado');
    for (let attempt = 1; ; attempt++) {
      const started = performance.now();
      try {
        const completion = await groq.completeJson(request);
        this.busyMs += performance.now() - started;
        return completion;
      } catch (error) {
        this.busyMs += performance.now() - started;
        if (
          !(error instanceof LlmError) ||
          error.code !== 'rate_limited' ||
          attempt >= 6
        ) {
          throw error;
        }
        const wait = error.details.retryAfterMs ?? 10_000;
        this.waitedMs += wait;
        await sleep(wait);
      }
    }
  }

  private compare(text: string, expected: Extraction, content: string): void {
    // Saída inválida: todos os campos contam como erro.
    const got = parsePartial(content);
    for (const field of COMPARED_FIELDS) {
      this.checked[field]++;
      const want = normalized(field, expected[field]);
      const have = normalized(field, got[field]);
      if (want === have) {
        this.hits[field]++;
      } else {
        this.mismatches.push({
          text,
          field,
          expected: expected[field],
          got: got[field],
        });
      }
    }
  }
}

function zeroed(): Record<ComparedField, number> {
  return {
    intent: 0,
    productSizeKg: 0,
    quantity: 0,
    address: 0,
    paymentMethod: 0,
    changeFor: 0,
    customerName: 0,
  };
}

function parsePartial(content: string): Partial<Extraction> {
  try {
    const parsed = extractionSchema.partial().safeParse(JSON.parse(content));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

function plain(v: unknown): string {
  return typeof v === 'string'
    ? v
        .normalize('NFD')
        .replace(/\p{Diacritic}/gu, '')
        .replace(/[.,]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase()
    : JSON.stringify(v ?? null);
}

/**
 * Forma comparável. Endereço conta como certo quando rua, número e bairro
 * batem (sem caixa e acento); complemento e referência não contam. Nome
 * também ignora caixa e acento.
 */
function normalized<F extends ComparedField>(
  field: F,
  value: Extraction[F] | undefined,
): string {
  if (field === 'address') {
    const a = addressSchema.safeParse(value);
    if (
      !a.success ||
      !a.data?.street ||
      !a.data.number ||
      !a.data.neighborhood
    ) {
      return 'incompleto';
    }
    return [a.data.street, a.data.number, a.data.neighborhood]
      .map(plain)
      .join('|');
  }
  if (field === 'quantity') return plain(value ?? 1);
  if (field === 'intent') {
    // O fluxo só muda com estas; as outras seguem pelos campos extraídos.
    return typeof value === 'string' && FLOW_INTENTS.has(value)
      ? value
      : 'dados';
  }
  return plain(value);
}

/** Intenções que mudam o rumo da conversa. */
const FLOW_INTENTS = new Set([
  'repeat_last',
  'confirm',
  'deny',
  'cancel',
  'human',
  'complaint',
]);

const addressSchema = extractionSchema.shape.address;
