import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { ConversationStore } from '../database/conversation.store.js';
import {
  connectDatabase,
  type DatabaseConnection,
} from '../database/database.js';
import { conversations, messages } from '../database/schema.js';
import { eq } from 'drizzle-orm';
import type { Extraction } from '../llm/extraction.schema.js';
import {
  LlmError,
  type JsonCompletion,
  type JsonCompletionRequest,
  type LlmClient,
} from '../llm/llm-client.js';
import { MessageExtractor } from '../llm/message-extractor.js';
import { SEED } from '../revgas/fake/seed.js';
import {
  ConversationService,
  houseNumber,
  type IncomingMessage,
} from './conversation.service.js';
import { NO_GEOCODER, type ReverseGeocoder } from '../geo/reverse-geocoder.js';
import { fakeRevgas, fullAddress, NO_DATA } from './testing.js';

/** LLM que responde por texto exato; texto desconhecido = fora do ar. */
class LookupLlm implements LlmClient {
  readonly provider = 'lookup';
  calls = 0;
  /** Tudo o que foi enviado ao LLM. */
  readonly sent: string[] = [];

  constructor(private readonly answers: Record<string, Partial<Extraction>>) {}

  completeJson(request: JsonCompletionRequest): Promise<JsonCompletion> {
    this.calls++;
    this.sent.push(request.system, request.user);
    const text =
      /<mensagem>\n([\s\S]*)\n<\/mensagem>/.exec(request.user)?.[1] ?? '';
    const answer = this.answers[text];
    if (!answer) return Promise.reject(new LlmError('unavailable', 'fora'));
    return Promise.resolve({
      content: JSON.stringify({ ...NO_DATA, intent: 'order', ...answer }),
      model: 'lookup',
    });
  }
}

const TTL_MS = 30 * 60_000;
const t0 = new Date('2026-11-27T12:00:00Z');
const at = (seconds: number) => new Date(t0.getTime() + seconds * 1000);

let connection: DatabaseConnection;
let store: ConversationStore;

beforeAll(async () => {
  connection = await connectDatabase();
  store = new ConversationStore(connection.db);
});

afterAll(async () => {
  await connection.close();
});

beforeEach(async () => {
  await connection.db.delete(conversations);
});

function setup(
  options: {
    cpfRequired?: boolean;
    fakeClock?: Date;
    geocoder?: ReverseGeocoder;
    pixDemo?: boolean | 'simulator';
  } = {},
) {
  const fakeClock = options.fakeClock;
  const { fake, revgas, catalog } = fakeRevgas(
    {},
    fakeClock ? { now: () => fakeClock } : {},
  );
  const llm = new LookupLlm({
    'quero um P13 na rua nova 45, fátima, no pix, sou Ana Teste': {
      productSizeKg: 13,
      address: fullAddress,
      paymentMethod: 'pix',
      customerName: 'Ana Teste',
    },
    'quero um P13, cpf [cpf]': { productSizeKg: 13 },
    'Rua Nova, 45 - Fátima': { intent: 'change_address', address: fullAddress },
    'o mesmo de sempre': { intent: 'repeat_last' },
    'quero um P13 na rua nova 45, fátima, no pix': {
      productSizeKg: 13,
      address: fullAddress,
      paymentMethod: 'pix',
    },
    'Ana Teste': { customerName: 'Ana Teste' },
    'quero um P13 no pix, sou Ana Teste': {
      productSizeKg: 13,
      paymentMethod: 'pix',
      customerName: 'Ana Teste',
    },
    cancela: { intent: 'cancel' },
  });
  const service = new ConversationService(
    store,
    new MessageExtractor(llm),
    revgas,
    catalog,
    {
      ttlMs: TTL_MS,
      cpfRequired: options.cpfRequired ?? false,
      // Turno instantâneo, para os horários esperados serem exatos.
      clock: () => 0,
      ...(options.geocoder ? { geocoder: options.geocoder } : {}),
      ...(options.pixDemo !== undefined ? { pixDemo: options.pixDemo } : {}),
    },
  );
  let seq = 0;
  const send = (
    contact: string,
    content: Pick<IncomingMessage, 'text' | 'buttonId' | 'location' | 'media'>,
    when: Date,
  ) => {
    const message: IncomingMessage = {
      channel: 'whatsapp',
      contact,
      externalId: `wamid.${++seq}`,
      at: when,
      ...content,
    };
    return { message, result: service.handleIncoming(message) };
  };
  return { fake, llm, service, send };
}

const RECURRING = SEED.recurringCustomer.phone;

describe('ConversationService', () => {
  it('recorrente: dois toques do "oi" até a venda, com métricas', async () => {
    const { send, llm, fake } = setup();

    const offer = await send(RECURRING, { text: 'o mesmo de sempre' }, at(0))
      .result;
    expect(offer.step).toBe('confirming');
    const done = await send(RECURRING, { buttonId: 'confirm' }, at(8)).result;

    expect(done.step).toBe('sale_created');
    expect(llm.calls).toBe(1); // botão não passa pelo LLM
    const metrics = await store.getMetrics(done.conversationId);
    expect(metrics).toMatchObject({
      firstMessageAt: at(0),
      saleCreatedAt: at(8),
      turns: 2,
      outcome: 'sale_created',
      revgasSaleId: fake.sales.at(-1)?.id,
    });
  });

  it('novo: coleta na mesma conversa e grava etapa e rascunho', async () => {
    const { send, fake } = setup();
    const phone = '5586977776666';

    const ask = await send(
      phone,
      { text: 'quero um P13 na rua nova 45, fátima, no pix' },
      at(0),
    ).result;
    expect(ask.step).toBe('collecting');
    const stored = await store.getConversation(ask.conversationId);
    expect(stored?.step).toBe('collecting');
    expect(stored?.collected).toMatchObject({
      expecting: 'name',
      payment: 'PIX',
    });

    await send(phone, { text: 'Ana Teste' }, at(20)).result;
    const done = await send(phone, { buttonId: 'confirm' }, at(30)).result;

    expect(done.step).toBe('sale_created');
    expect(fake.customers.some((c) => c.name === 'Ana Teste')).toBe(true);
    expect(
      (await store.getConversation(done.conversationId))?.revgasCustomerId,
    ).toBe(fake.customers.at(-1)?.id);
  });

  it('reenvio do mesmo ID não processa de novo nem cria segunda venda', async () => {
    const { service, send, fake } = setup();
    await send(RECURRING, { text: 'o mesmo de sempre' }, at(0)).result;
    const { message, result } = send(RECURRING, { buttonId: 'confirm' }, at(5));
    await result;
    const salesAfterFirst = fake.sales.length;

    const again = await service.handleIncoming({ ...message, at: at(6) });

    expect(again).toMatchObject({ duplicate: true, replies: [] });
    expect(fake.sales).toHaveLength(salesAfterFirst);
  });

  it('LLM fora do ar: responde com botões em vez de travar', async () => {
    const { send } = setup();

    const result = await send(
      '5586911112222',
      { text: 'texto que o LLM não conhece' },
      at(0),
    ).result;

    expect(result.step).toBe('collecting');
    expect(result.replies[0]?.buttons?.length).toBeGreaterThan(0);
  });

  it('sessão parada além do TTL vira abandono e a próxima mensagem abre outra', async () => {
    const { send } = setup();
    const phone = '5586933334444';
    const first = await send(
      phone,
      { text: 'quero um P13 na rua nova 45, fátima, no pix' },
      at(0),
    ).result;

    const later = await send(phone, { text: 'o mesmo de sempre' }, at(31 * 60))
      .result;

    expect(later.conversationId).not.toBe(first.conversationId);
    expect((await store.getConversation(first.conversationId))?.status).toBe(
      'abandoned',
    );
    expect((await store.getMetrics(first.conversationId))?.outcome).toBe(
      'abandoned',
    );
  });

  it('expireIdle encerra sessões paradas: abandono sem venda, concluída com venda', async () => {
    const { service, send } = setup();
    const noSale = await send('5586955556666', { text: 'Ana Teste' }, at(0))
      .result;
    await send(RECURRING, { text: 'o mesmo de sempre' }, at(0)).result;
    const sold = await send(RECURRING, { buttonId: 'confirm' }, at(5)).result;

    const expired = await service.expireIdle(at(40 * 60));

    expect(expired).toBe(2);
    expect((await store.getConversation(noSale.conversationId))?.status).toBe(
      'abandoned',
    );
    expect((await store.getConversation(sold.conversationId))?.status).toBe(
      'completed',
    );
  });

  it('com atendente, o bot registra e fica em silêncio', async () => {
    const { send } = setup();
    const phone = '5586977778888';
    const handed = await send(phone, { buttonId: 'human' }, at(0)).result;
    expect(handed.step).toBe('closed');

    const after = await send(phone, { text: 'alô?' }, at(30)).result;

    expect(after).toMatchObject({
      silenced: true,
      replies: [],
      conversationId: handed.conversationId,
    });
    expect((await store.getMetrics(handed.conversationId))?.turns).toBe(2);
  });

  it('cancelar antes da venda encerra e registra cancelamento', async () => {
    const { send } = setup();
    const phone = '5586999998888';
    await send(
      phone,
      { text: 'quero um P13 na rua nova 45, fátima, no pix' },
      at(0),
    ).result;

    const canceled = await send(phone, { text: 'cancela' }, at(10)).result;

    expect(canceled.step).toBe('closed');
    const conversation = await store.getConversation(canceled.conversationId);
    expect(conversation?.status).toBe('completed');
    const metrics = await store.getMetrics(canceled.conversationId);
    expect(metrics?.outcome).toBe('canceled');
    expect(metrics?.cancelReason).toBe(
      'desistiu antes da venda (coletando dados)',
    );
  });

  it('despacho avisado pela revenda muda a etapa', async () => {
    const { service, send } = setup();
    await send(RECURRING, { text: 'o mesmo de sempre' }, at(0)).result;
    const sold = await send(RECURRING, { buttonId: 'confirm' }, at(5)).result;

    const replies = await service.notifyDispatched(
      sold.conversationId,
      at(300),
    );

    expect(replies[0]?.text).toMatch(/saiu para entrega/);
    expect((await store.getConversation(sold.conversationId))?.step).toBe(
      'dispatched',
    );
  });

  it('mensagens simultâneas do mesmo contato são processadas em ordem', async () => {
    const { send, fake } = setup();
    await send(RECURRING, { text: 'o mesmo de sempre' }, at(0)).result;
    const salesBefore = fake.sales.length;

    const results = await Promise.all([
      send(RECURRING, { buttonId: 'confirm' }, at(5)).result,
      send(RECURRING, { buttonId: 'confirm' }, at(5)).result,
    ]);

    expect(results.map((r) => r.step)).toEqual([
      'sale_created',
      'sale_created',
    ]);
    expect(fake.sales).toHaveLength(salesBefore + 1);
  });

  it('não grava CPF, endereço nem texto em log (não há log no turno)', async () => {
    const { send } = setup();
    const writes: string[] = [];
    const spy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        writes.push(String(chunk));
        return true;
      });
    try {
      await send(
        '5586900001111',
        { text: 'quero um P13 na rua nova 45, fátima, no pix' },
        at(0),
      ).result;
    } finally {
      spy.mockRestore();
    }

    expect(writes.join('')).not.toMatch(/Rua Nova|Fátima|5586900001111/);
  });
});

async function bodies(): Promise<string[]> {
  const rows = await connection.db
    .select({ body: messages.body })
    .from(messages);
  return rows.map((r) => r.body);
}

describe('ConversationService: CPF (issue #8)', () => {
  const CPF = '529.982.247-25'; // fictício
  const order = 'quero um P13 na rua nova 45, fátima, no pix, sou Ana Teste';

  it('a resposta ao pedido de CPF não passa pelo LLM', async () => {
    const { send, llm, fake } = setup({ cpfRequired: true });
    const phone = '5586944443333';
    const ask = await send(phone, { text: order }, at(0)).result;
    expect(ask.replies[0]?.text).toMatch(/CPF/);
    const callsBefore = llm.calls;

    const summary = await send(phone, { text: CPF }, at(10)).result;
    expect(summary.step).toBe('confirming');
    expect(llm.calls).toBe(callsBefore);

    await send(phone, { buttonId: 'confirm' }, at(20)).result;
    expect(fake.customers.at(-1)?.cpf).toBe('52998224725');
    expect(llm.sent.join('\n')).not.toMatch(/529\.?982\.?247-?25/);
  });

  it('CPF no meio de outra mensagem é trocado por [cpf] antes do LLM', async () => {
    const { send, llm } = setup();

    await send('5586944442222', { text: `quero um P13, cpf ${CPF}` }, at(0))
      .result;

    expect(llm.sent.join('\n')).toContain('quero um P13, cpf [cpf]');
    expect(llm.sent.join('\n')).not.toMatch(/529\.?982\.?247-?25/);
  });

  it('a mensagem gravada no banco tem o CPF mascarado', async () => {
    const { send } = setup({ cpfRequired: true });
    const phone = '5586944441111';
    await send(phone, { text: order }, at(0)).result;

    await send(phone, { text: `meu cpf é ${CPF}` }, at(10)).result;

    const stored = await bodies();
    expect(stored).toContain('meu cpf é ***.***.***-25');
    expect(stored.join('\n')).not.toMatch(/529\.?982\.?247-?25/);
  });

  it('o rascunho gravado não guarda o CPF depois do cadastro', async () => {
    const { send } = setup({ cpfRequired: true });
    const phone = '5586944440000';
    await send(phone, { text: order }, at(0)).result;
    await send(phone, { text: CPF }, at(10)).result;

    const done = await send(phone, { buttonId: 'confirm' }, at(20)).result;

    const conversation = await store.getConversation(done.conversationId);
    expect(JSON.stringify(conversation?.collected)).not.toContain(
      '52998224725',
    );
  });
});

describe('ConversationService: localização (issue #11)', () => {
  it('localização com endereço escrito passa pelo extrator e grava só o marcador', async () => {
    const { send, llm } = setup();
    const phone = '5586933332222';
    await send(phone, { text: 'Ana Teste' }, at(0)).result;

    await send(
      phone,
      {
        location: {
          latitude: -5.09,
          longitude: -42.8,
          address: 'Rua Nova, 45 - Fátima',
        },
      },
      at(10),
    ).result;

    expect(llm.sent.join('\n')).toContain('Rua Nova, 45 - Fátima');
    const stored = await bodies();
    expect(stored).toContain('[localização]');
    expect(stored.join('\n')).not.toMatch(/-5\.09|-42\.8/);
  });

  it('localização sem endereço não chama o LLM', async () => {
    const { send, llm } = setup();
    const phone = '5586933331111';
    await send(phone, { text: 'Ana Teste' }, at(0)).result;
    const before = llm.calls;

    const result = await send(
      phone,
      { location: { latitude: -5.09, longitude: -42.8 } },
      at(10),
    ).result;

    expect(llm.calls).toBe(before);
    expect(result.replies[0]?.text).toMatch(/Recebi sua localização/);
  });

  it('localização com rua no mapa: pede só o número e monta o endereço', async () => {
    const geocoder: ReverseGeocoder = {
      lookup: () =>
        Promise.resolve({
          street: 'Rua Angélica',
          neighborhood: 'Fátima',
          city: 'Teresina',
          state: 'Piauí',
        }),
    };
    const { send, llm, fake } = setup({ geocoder });
    const phone = '5586933332222';
    await send(phone, { text: 'quero um P13 no pix, sou Ana Teste' }, at(0))
      .result;

    const located = await send(
      phone,
      { location: { latitude: -5.08, longitude: -42.79 } },
      at(10),
    ).result;
    const asked = located.replies.map((r) => r.text).join('\n');
    expect(asked).toMatch(/Recebi sua localização: Rua Angélica, Fátima\./);
    expect(asked).toMatch(
      /Você está na Rua Angélica, Fátima\? Me diga o número/,
    );

    const before = llm.calls;
    const summary = await send(phone, { text: '1651' }, at(20)).result;
    expect(llm.calls).toBe(before); // O número o código lê sozinho.
    expect(summary.step).toBe('confirming');
    expect(summary.replies[0]?.text).toMatch(/Rua Angélica, 1651 - Fátima/);

    await send(phone, { buttonId: 'confirm' }, at(30)).result;
    const created = fake.sales.at(-1);
    expect(created).toMatchObject({
      location: 'Rua Angélica',
      number: '1651',
      neighborhood: 'Fátima',
      city: 'Teresina',
    });
    expect(created?.lat).toBeCloseTo(-5.08);
  });

  it('o mapa não achou a rua: pede o endereço completo, como antes', async () => {
    const { send } = setup({ geocoder: NO_GEOCODER });
    const phone = '5586933333333';
    await send(phone, { text: 'quero um P13 no pix, sou Ana Teste' }, at(0))
      .result;
    const located = await send(
      phone,
      { location: { latitude: -5.08, longitude: -42.79 } },
      at(10),
    ).result;
    expect(located.replies.map((r) => r.text).join('\n')).toMatch(
      /Recebi sua localização\.\n.*rua, o número e o bairro/,
    );
  });
});

/** Pix de demonstração: pedido recorrente de dois toques num canal. */
const PIX = /Pix copia e cola \(DEMONSTRAÇÃO/;

async function orderWithPix(
  service: ConversationService,
  channel: 'simulator' | 'whatsapp',
  contact: string,
) {
  const message = (n: number, buttonId: string) => ({
    channel,
    contact,
    externalId: `${channel}-${contact}-${n}`,
    at: at(n),
    buttonId,
  });
  await service.handleIncoming(message(0, 'repeat'));
  const sold = await service.handleIncoming(message(5, 'confirm'));
  expect(sold.step).toBe('sale_created');
  return sold.replies.map((r) => r.text).join('\n');
}

describe('Pix de demonstração por canal', () => {
  it('API real na revenda de teste: Pix no simulador, nunca no WhatsApp', async () => {
    const simulator = setup({ pixDemo: 'simulator' }).service;
    expect(await orderWithPix(simulator, 'simulator', RECURRING)).toMatch(PIX);
    const whatsapp = setup({ pixDemo: 'simulator' }).service;
    expect(await orderWithPix(whatsapp, 'whatsapp', RECURRING)).not.toMatch(
      PIX,
    );
  });

  it('RevGás simulada: Pix em todo canal', async () => {
    const { service } = setup({ pixDemo: true });
    expect(await orderWithPix(service, 'whatsapp', RECURRING)).toMatch(PIX);
  });

  it('API real fora da revenda de teste: sem Pix', async () => {
    const { service } = setup({ pixDemo: false });
    expect(await orderWithPix(service, 'simulator', RECURRING)).not.toMatch(
      PIX,
    );
  });
});

describe('houseNumber', () => {
  it.each([
    ['1651', '1651'],
    ['nº 45', '45'],
    ['número 12', '12'],
    ['casa 12B', '12B'],
    [' 300. ', '300'],
    ['numero da casa é 1651', '1651'],
    ['o número é 1651', '1651'],
    ['é 1651', '1651'],
    ['número da residência: 22', '22'],
  ])('"%s" vira %s', (text, number) => {
    expect(houseNumber(text)).toBe(number);
  });

  it.each(['Rua Nova 45', 'quero 2', 'Ana Teste', '1651 Ana'])(
    '"%s" não é só o número',
    (text) => {
      expect(houseNumber(text)).toBeNull();
    },
  );
});

async function withSale() {
  const s = setup();
  await s.send(RECURRING, { text: 'o mesmo de sempre' }, at(0)).result;
  const sold = await s.send(RECURRING, { buttonId: 'confirm' }, at(5)).result;
  return { ...s, sold };
}

describe('ConversationService: cancelamento (issue #12)', () => {
  it('cancelar a venda grava o motivo escolhido nas métricas', async () => {
    const { send, sold, fake } = await withSale();

    const ask = await send(RECURRING, { text: 'cancela' }, at(20)).result;
    expect(ask.replies[0]?.buttons?.map((b) => b.id)).toContain(
      'cancel_motive:2',
    );
    const done = await send(RECURRING, { buttonId: 'cancel_motive:2' }, at(30))
      .result;

    expect(done.step).toBe('closed');
    const metrics = await store.getMetrics(sold.conversationId);
    expect(metrics).toMatchObject({
      outcome: 'canceled',
      cancelReason: 'Pedido duplicado',
      canceledAt: at(30),
      // O tempo do pedido não muda por cancelar depois.
      saleCreatedAt: at(5),
    });
    expect(fake.sales.at(-1)).toMatchObject({
      status: 'CANCEL',
      cancel_motive_id: 2,
    });
    expect((await store.getConversation(sold.conversationId))?.status).toBe(
      'completed',
    );
  });

  it('despacho pela revenda muda a etapa salva e manda cancelamento ao atendente', async () => {
    const { send, sold, fake } = await withSale();
    fake.dispatchSale(fake.sales.at(-1)?.id ?? 0);

    const result = await send(RECURRING, { text: 'cancela' }, at(20)).result;

    expect(result.step).toBe('closed');
    const metrics = await store.getMetrics(sold.conversationId);
    expect(metrics).toMatchObject({ handedOff: true, outcome: 'sale_created' });
    expect(fake.sales.at(-1)?.status).not.toBe('CANCEL');
  });

  it('entrega pela revenda grava a etapa delivered, e a conversa segue aberta', async () => {
    const { send, sold, fake } = await withSale();
    fake.deliverSale(fake.sales.at(-1)?.id ?? 0);

    const result = await send(RECURRING, { text: 'cancela' }, at(20)).result;

    expect(result.step).toBe('delivered');
    const conversation = await store.getConversation(sold.conversationId);
    expect(conversation).toMatchObject({ step: 'delivered', status: 'active' });
    expect((await store.getMetrics(sold.conversationId))?.outcome).toBe(
      'sale_created',
    );
  });

  it('venda cancelada pela revenda fecha a conversa e registra o motivo', async () => {
    const { send, sold, fake } = await withSale();
    fake.setSaleStatus(fake.sales.at(-1)?.id ?? 0, 'CANCEL');

    const result = await send(RECURRING, { text: 'oi' }, at(20)).result;

    expect(result.step).toBe('closed');
    const metrics = await store.getMetrics(sold.conversationId);
    expect(metrics).toMatchObject({
      outcome: 'canceled',
      cancelReason: 'cancelada pela revenda',
    });
  });
});

describe('ConversationService: resiliência (issue #14)', () => {
  it('turno que falha depois de gravar a mensagem: o reenvio é processado, não descartado', async () => {
    const { send, service, fake } = setup({ fakeClock: t0 });
    await send(RECURRING, { text: 'o mesmo de sempre' }, at(0)).result;
    const spy = vi
      .spyOn(store, 'saveState')
      .mockRejectedValueOnce(new Error('banco fora'));
    const first = send(RECURRING, { buttonId: 'confirm' }, at(5));

    await expect(first.result).rejects.toThrow('banco fora');
    spy.mockRestore();
    // A venda chegou a ser criada na RevGás antes de o banco falhar.
    const salesAfterFailure = fake.sales.length;
    const retried = await service.handleIncoming({
      ...first.message,
      at: at(6),
    });

    expect(retried.duplicate).toBe(false);
    // O reenvio não cria a segunda venda: o pedido idêntico é pego.
    expect(retried.replies[0]?.text).toMatch(
      /Você já fez um pedido igual agora há pouco/,
    );
    expect(fake.sales).toHaveLength(salesAfterFailure);

    const kept = await send(RECURRING, { buttonId: 'duplicate:no' }, at(10))
      .result;
    expect(kept.step).toBe('closed');
    expect(fake.sales).toHaveLength(salesAfterFailure);
  });

  it('a mensagem do reenvio fica gravada uma vez só e os turnos não contam em dobro', async () => {
    const { send, service } = setup({ fakeClock: t0 });
    const offer = await send(RECURRING, { text: 'o mesmo de sempre' }, at(0))
      .result;
    vi.spyOn(store, 'saveState').mockRejectedValueOnce(new Error('banco fora'));
    const first = send(RECURRING, { buttonId: 'confirm' }, at(5));
    await first.result.catch(() => undefined);
    vi.restoreAllMocks();

    await service.handleIncoming({ ...first.message, at: at(6) });

    const rows = await connection.db
      .select()
      .from(messages)
      .where(eq(messages.externalId, first.message.externalId));
    expect(rows).toHaveLength(1);
    expect((await store.getMetrics(offer.conversationId))?.turns).toBe(2);
  });

  it('o mesmo ID repetido sem falha continua sendo descartado', async () => {
    const { send, service, fake } = setup();
    await send(RECURRING, { text: 'o mesmo de sempre' }, at(0)).result;
    const first = send(RECURRING, { buttonId: 'confirm' }, at(5));
    await first.result;
    const sales = fake.sales.length;

    const again = await service.handleIncoming({ ...first.message, at: at(6) });

    expect(again.duplicate).toBe(true);
    expect(fake.sales).toHaveLength(sales);
  });

  it('áudio: não chama o LLM, pede texto ou botões e grava só o marcador', async () => {
    const { send, llm } = setup();
    const phone = '5586944441234';
    await send(phone, { text: 'Ana Teste' }, at(0)).result;
    const calls = llm.calls;

    const result = await send(phone, { media: 'audio' }, at(10)).result;

    expect(llm.calls).toBe(calls);
    expect(result.step).toBe('collecting');
    expect(result.replies[0]?.text).toMatch(/Não consigo ouvir áudios/);
    expect((await bodies()).includes('[audio]')).toBe(true);
  });

  it('duas mídias seguidas passam para o atendente', async () => {
    const { send } = setup();
    const phone = '5586944441235';
    await send(phone, { text: 'Ana Teste' }, at(0)).result;
    await send(phone, { media: 'image' }, at(10)).result;

    const result = await send(phone, { media: 'sticker' }, at(20)).result;

    expect(result.step).toBe('closed');
    const conversation = await store.getConversation(result.conversationId);
    expect(conversation?.status).toBe('handed_off');
  });

  it('imagem com legenda vale pela legenda', async () => {
    const { send, llm } = setup();
    const calls = llm.calls;

    const result = await send(
      '5586944441236',
      {
        media: 'image',
        text: 'quero um P13 na rua nova 45, fátima, no pix',
      },
      at(0),
    ).result;

    expect(llm.calls).toBe(calls + 1);
    expect(result.replies[0]?.text).not.toMatch(/Não consigo/);
  });

  it('Groq fora do ar: o pedido segue em botões, sem passar para o atendente', async () => {
    const { send } = setup();
    const phone = '5586944441237';
    await send(phone, { text: 'texto que o LLM não conhece' }, at(0)).result;

    let last;
    for (let i = 1; i <= 4; i++) {
      last = await send(phone, { text: `outro texto ${i}` }, at(i * 10)).result;
      expect(last.step).toBe('collecting');
    }

    expect(last?.replies[0]?.text).toMatch(/só consigo ler os botões/);
    const product = await send(
      phone,
      { buttonId: `product:${SEED.products.p13}` },
      at(60),
    ).result;
    expect(product.replies[0]?.text).not.toMatch(/só consigo ler os botões/);
    const metrics = await store.getMetrics(product.conversationId);
    expect(metrics?.handedOff).toBe(false);
  });

  it('Groq no limite (429): não chama de novo até o retry-after e o pedido segue em botões', async () => {
    class RateLimitedLlm implements LlmClient {
      readonly provider = 'limited';
      calls = 0;

      completeJson(): Promise<JsonCompletion> {
        this.calls++;
        return Promise.reject(
          new LlmError('rate_limited', '429', { retryAfterMs: 600_000 }),
        );
      }
    }
    const { revgas, catalog } = fakeRevgas();
    const llm = new RateLimitedLlm();
    const service = new ConversationService(
      store,
      new MessageExtractor(llm, { now: () => 0 }),
      revgas,
      catalog,
      { ttlMs: TTL_MS, clock: () => 0 },
    );
    const phone = '5586944441238';
    const reply = (text: string, seconds: number) =>
      service.handleIncoming({
        channel: 'whatsapp',
        contact: phone,
        externalId: `rl.${seconds}`,
        at: at(seconds),
        text,
      });

    await reply('oi', 0);
    const second = await reply('quero gás', 10);
    const third = await reply('manda logo', 20);

    expect(llm.calls).toBe(1);
    expect(second.replies[0]?.text).toMatch(/só consigo ler os botões/);
    expect(third.step).toBe('collecting');
  });

  it('RevGás fora duas vezes seguidas: atendente, com o motivo nas métricas', async () => {
    const { send, fake } = setup();
    const offer = await send(RECURRING, { text: 'o mesmo de sempre' }, at(0))
      .result;
    fake.failNext(2, 500, { method: 'GET', path: '/products' });
    const first = await send(RECURRING, { buttonId: 'change' }, at(10)).result;
    expect(first.step).toBe('confirming');
    expect(first.replies[0]?.text).toMatch(/Seu pedido está guardado/);
    fake.failNext(2, 500, { method: 'GET', path: '/products' });

    const second = await send(RECURRING, { buttonId: 'change' }, at(20)).result;

    expect(second.step).toBe('closed');
    const metrics = await store.getMetrics(offer.conversationId);
    expect(metrics).toMatchObject({
      handedOff: true,
      handoffReason: 'RevGás indisponível',
    });
  });
});
