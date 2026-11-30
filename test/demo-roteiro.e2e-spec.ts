/**
 * Roteiro da apresentação, de ponta a ponta, pela mesma API HTTP que a tela
 * do simulador usa. O mock da RevGás reproduz as regras vistas na API real
 * (observação obrigatória, cidade e estado no cadastro, cancelamento 204,
 * cadastro repetido recusado). O Groq vira um LLM roteirizado e o mapa um
 * geocodificador falso: nada sai da máquina. O relógio é controlado, para a
 * entrega simulada andar sem espera.
 *
 * Se este teste quebrar, a demo quebra.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import type { HandleResult } from '../src/conversation/conversation.service.js';
import { STAGE_STARTS } from '../src/delivery/delivery-timeline.js';
import {
  REVERSE_GEOCODER,
  type ReverseGeocoder,
} from '../src/geo/reverse-geocoder.js';
import type { Extraction } from '../src/llm/extraction.schema.js';
import {
  LLM_CLIENT,
  LlmError,
  type JsonCompletion,
  type JsonCompletionRequest,
  type LlmClient,
} from '../src/llm/llm-client.js';
import { FakeRevgasApi } from '../src/revgas/fake/fake-revgas-api.js';
import { SEED } from '../src/revgas/fake/seed.js';

const NONE: Extraction = {
  intent: 'other',
  productSizeKg: null,
  productRelative: null,
  quantity: null,
  address: null,
  paymentMethod: null,
  changeFor: null,
  customerName: null,
};

const address = (
  street: string | null,
  number: string,
  neighborhood: string | null,
) => ({
  street,
  number,
  neighborhood,
  complement: null,
  landmark: null,
});

/** O que um LLM correto extrairia de cada frase do roteiro. */
const SCRIPT: Record<string, Partial<Extraction>> = {
  oi: { intent: 'greeting' },
  'quero um gás de 13': { intent: 'order', productSizeKg: 13 },
  'Carlos Miguel': { intent: 'order', customerName: 'Carlos Miguel' },
  'quero um gás de 13 na Rua Angélica 1651, Jóquei, pago no pix, sou Carlos Miguel':
    {
      intent: 'order',
      productSizeKg: 13,
      address: address('Rua Angélica', '1651', 'Jóquei'),
      paymentMethod: 'pix',
      customerName: 'Carlos Miguel',
    },
  'quanto tempo demora pra chegar?': { intent: 'ask_delivery_time' },
  'quais botijões vocês têm?': { intent: 'ask_products' },
  'quanto tá o de 13?': { intent: 'ask_price', productSizeKg: 13 },
  'não sei o endereço': { intent: 'unknown_address' },
  'não sei mesmo': { intent: 'unknown_address' },
  'quero cancelar o pedido': { intent: 'cancel' },
};

/** Frase fora do roteiro falha alto: o teste tem de anotar tudo. */
class ScriptedLlm implements LlmClient {
  readonly provider = 'roteiro';

  completeJson(call: JsonCompletionRequest): Promise<JsonCompletion> {
    const text =
      /<mensagem>\n([\s\S]*)\n<\/mensagem>/.exec(call.user)?.[1] ?? '';
    const answer = SCRIPT[text];
    if (!answer) {
      return Promise.reject(
        new LlmError('unavailable', `frase fora do roteiro: ${text}`),
      );
    }
    return Promise.resolve({
      content: JSON.stringify({ ...NONE, ...answer }),
      model: 'roteiro',
    });
  }
}

/** Como o OpenStreetMap respondeu para um ponto no Jóquei. */
const geocoder: ReverseGeocoder = {
  lookup: () =>
    Promise.resolve({
      street: 'Rua Angélica',
      neighborhood: 'Jóquei',
      city: 'Teresina',
      state: 'Piauí',
      postalCode: '64048-914',
    }),
};

const RECURRING = SEED.recurringCustomer.phone;

/** Avança o relógio falso (só o Date). */
function advance(ms: number): void {
  vi.setSystemTime(Date.now() + ms);
}
const PIX = /Pix copia e cola \(DEMONSTRAÇÃO/;

describe('roteiro da apresentação (e2e)', () => {
  let app: INestApplication<App>;
  let fake: FakeRevgasApi;

  beforeAll(async () => {
    // Só o Date é falso: o resto (I/O, timers do banco) segue real.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T13:00:00Z'));
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(LLM_CLIENT)
      .useValue(new ScriptedLlm())
      .overrideProvider(REVERSE_GEOCODER)
      .useValue(geocoder)
      .compile();
    app = moduleRef.createNestApplication();
    await app.listen(0, '127.0.0.1');
    fake = moduleRef.get(FakeRevgasApi);
    fake.latencyMs = 0;
  });

  afterAll(async () => {
    await app.close();
    vi.useRealTimers();
  });

  const server = () => request(app.getHttpServer());

  async function send(
    phone: string,
    message: { text: string } | { buttonId: string } | { location: object },
  ): Promise<HandleResult & { all: string }> {
    advance(3000); // O cliente lê e responde.
    const response = await server()
      .post('/simulator/messages')
      .set('Host', 'localhost')
      .send({ phone, messageId: randomUUID(), ...message })
      .expect(200);
    const result: HandleResult = response.body;
    return { ...result, all: result.replies.map((r) => r.text).join('\n') };
  }

  async function delivery(conversationId: string) {
    const response = await server()
      .get(`/simulator/deliveries/${conversationId}`)
      .set('Host', 'localhost')
      .expect(200);
    const body: {
      delivery: {
        stage: string;
        finished: boolean;
        messages: { courier?: boolean }[];
        courier: object | null;
      } | null;
    } = response.body;
    return body.delivery;
  }

  async function reset(phone: string) {
    await server()
      .post('/simulator/reset')
      .set('Host', 'localhost')
      .send({ phone })
      .expect(200);
  }

  it('1. recorrente: "oi", confirmar, Pix e entrega até a chegada', async () => {
    const offer = await send(RECURRING, { text: 'oi' });
    expect(offer.step).toBe('confirming');
    expect(offer.all).toMatch(/Mesmo pedido de sempre\?/);

    const sold = await send(RECURRING, { buttonId: 'confirm' });
    expect(sold.step).toBe('sale_created');
    expect(sold.all).toMatch(/registrado/);
    expect(sold.all).toMatch(PIX);

    expect((await delivery(sold.conversationId))?.stage).toBe(
      'awaiting_confirmation',
    );
    advance(STAGE_STARTS.on_the_way + 1000);
    const onTheWay = await delivery(sold.conversationId);
    expect(onTheWay?.stage).toBe('on_the_way');
    expect(onTheWay?.courier).not.toBeNull();
    expect(onTheWay?.messages.at(-1)?.courier).toBe(true);

    advance(STAGE_STARTS.arrived - STAGE_STARTS.on_the_way);
    const arrived = await delivery(sold.conversationId);
    expect(arrived?.finished).toBe(true);

    // Depois da chegada, o próximo "oi" é um pedido novo.
    const again = await send(RECURRING, { text: 'oi' });
    expect(again.conversationId).not.toBe(sold.conversationId);
    expect(again.step).toBe('confirming');
    await reset(RECURRING);
  });

  it('2. cliente novo: produto, Pix, localização, nome e "o número da casa é 1651"', async () => {
    const phone = '5586981110001';
    expect((await send(phone, { text: 'quero um gás de 13' })).step).toBe(
      'collecting',
    );
    await send(phone, { buttonId: 'payment:PIX' });
    const located = await send(phone, {
      location: { latitude: -5.07, longitude: -42.79 },
    });
    expect(located.all).toMatch(
      /Recebi sua localização: Rua Angélica, Jóquei\./,
    );

    const named = await send(phone, { text: 'Carlos Miguel' });
    expect(named.all).toMatch(/Você está na Rua Angélica, Jóquei\?/);

    const summary = await send(phone, { text: 'numero da casa é 1651' });
    expect(summary.step).toBe('confirming');
    expect(summary.all).toMatch(/Rua Angélica, 1651 - Jóquei/);

    const sold = await send(phone, { buttonId: 'confirm' });
    expect(sold.step).toBe('sale_created');
    expect(sold.all).toMatch(PIX);
    // Como a API real exige: cidade e estado, e observação não vazia.
    expect(fake.sales.at(-1)).toMatchObject({
      location: 'Rua Angélica',
      number: '1651',
      neighborhood: 'Jóquei',
      city: 'Teresina',
      state_federation: 'Piauí',
      observation: 'Pedido feito pelo atendente virtual',
    });
  });

  it('3. mesmo nome e endereço de outro telefone: reaproveita o cadastro', async () => {
    const customers = fake.customers.length;
    const phone = '5586981110002';
    const summary = await send(phone, {
      text: 'quero um gás de 13 na Rua Angélica 1651, Jóquei, pago no pix, sou Carlos Miguel',
    });
    expect(summary.step).toBe('confirming');
    const sold = await send(phone, { buttonId: 'confirm' });
    expect(sold.step).toBe('sale_created');
    expect(fake.customers).toHaveLength(customers);
  });

  it('4. perguntas: prazo, modelos e preço, sem "só atendo gás"', async () => {
    const phone = '5586981110003';
    const time = await send(phone, { text: 'quanto tempo demora pra chegar?' });
    expect(time.all).toMatch(/30 a 50 minutos/);
    const models = await send(phone, { text: 'quais botijões vocês têm?' });
    expect(models.all).toMatch(/Temos GLP 13KG por R\$/);
    const price = await send(phone, { text: 'quanto tá o de 13?' });
    expect(price.all).toMatch(/O GLP 13KG está R\$\s?120,00/);
    for (const answer of [time, models, price]) {
      expect(answer.all).not.toMatch(/só atendo|Não entendi/);
      expect(answer.step).not.toBe('closed');
    }
  });

  it('5. não sabe o endereço: pede localização, depois atendente; "Novo pedido" recomeça', async () => {
    const phone = '5586981110004';
    await send(phone, { text: 'quero um gás de 13' });
    const ask = await send(phone, { text: 'não sei o endereço' });
    expect(ask.all).toMatch(/Mande a sua localização/);

    const handoff = await send(phone, { text: 'não sei mesmo' });
    expect(handoff.step).toBe('closed');
    expect(handoff.all).toMatch(/atendente/);
    expect((await send(phone, { text: 'oi' })).silenced).toBe(true);

    await reset(phone);
    const fresh = await send(phone, { text: 'oi' });
    expect(fresh.silenced).toBe(false);
    expect(fresh.replies.length).toBeGreaterThan(0);
  });

  it('6. recorrente cancela depois de confirmar: sem entrega', async () => {
    advance(11 * 60_000); // Fora da janela de pedido repetido.
    await send(RECURRING, { text: 'oi' });
    const sold = await send(RECURRING, { buttonId: 'confirm' });
    expect(sold.step).toBe('sale_created');

    const motives = await send(RECURRING, { text: 'quero cancelar o pedido' });
    const motive = motives.replies
      .flatMap((r) => r.buttons ?? [])
      .find(
        (b) =>
          b.id.startsWith('cancel_motive:') && b.id !== 'cancel_motive:keep',
      );
    expect(motive).toBeDefined();
    const canceled = await send(RECURRING, { buttonId: motive?.id ?? '' });
    expect(canceled.step).toBe('closed');
    expect(canceled.all).toMatch(/cancelado/);
    expect(await delivery(sold.conversationId)).toBeNull();
  });
});
