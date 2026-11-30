import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import type { HandleResult } from '../src/conversation/conversation.service.js';
import { SEED } from '../src/revgas/fake/seed.js';

describe('simulador de chat (e2e, issue #16)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
  });

  const post = (body: object) =>
    request(app.getHttpServer())
      .post('/simulator/messages')
      .set('Host', 'localhost')
      .send(body);

  const tap = async (buttonId: string) => {
    const response = await post({
      phone: SEED.recurringCustomer.phone,
      messageId: randomUUID(),
      buttonId,
    }).expect(200);
    const result: HandleResult = response.body;
    return result;
  };

  const control = (path: string, body: object) =>
    request(app.getHttpServer())
      .post(`/simulator/${path}`)
      .set('Host', 'localhost')
      .send(body);

  it('prepara os casos do roteiro e reinicia o atendimento', async () => {
    const phone = SEED.recurringCustomer.phone;
    const restart = () => control('reset', { phone }).expect(200);
    const scenario = (name: string) =>
      control('scenario', { scenario: name }).expect(204);

    await scenario('out_of_stock');
    const empty = await tap('repeat');
    expect(JSON.stringify(empty.replies)).toContain('em falta');

    await scenario('normal');
    await restart();
    await scenario('payment_declined');
    await tap('repeat');
    const declined = await tap('confirm');
    expect(JSON.stringify(declined.replies)).toContain('não foi aceito');

    expect((await tap('human')).step).toBe('closed');
    expect((await tap('repeat')).replies).toEqual([]);
    await restart();
    expect((await tap('repeat')).step).toBe('confirming');

    await restart();
    await control('scenario', { scenario: 'outro' }).expect(400);
  });

  it('cliente recorrente pede com botões, sem LLM nem conta paga', async () => {
    const offer = await tap('repeat');
    expect(offer.replies.length).toBeGreaterThan(0);

    const sold = await tap('confirm');
    expect(sold.step).toBe('sale_created');
  });

  it('depois da venda, a entrega simulada começa aguardando confirmação', async () => {
    const before = await request(app.getHttpServer())
      .get(`/simulator/deliveries/${randomUUID()}`)
      .set('Host', 'localhost')
      .expect(200);
    expect(before.body).toEqual({ delivery: null });

    const recurring = SEED.recurringCustomer.phone;
    await post({
      phone: recurring,
      messageId: randomUUID(),
      buttonId: 'repeat',
    });
    const sold = await post({
      phone: recurring,
      messageId: randomUUID(),
      buttonId: 'confirm',
    }).expect(200);
    const result: HandleResult = sold.body;
    expect(result.step).toBe('sale_created');

    const response = await request(app.getHttpServer())
      .get(`/simulator/deliveries/${result.conversationId}`)
      .set('Host', 'localhost')
      .expect(200);
    expect(response.body.delivery).toMatchObject({
      stage: 'awaiting_confirmation',
      finished: false,
    });
  });

  it('entrega: só na própria máquina e com ID válido', async () => {
    await request(app.getHttpServer())
      .get('/simulator/deliveries/nao-e-uuid')
      .set('Host', 'localhost')
      .expect(400);
    await request(app.getHttpServer())
      .get(`/simulator/deliveries/${randomUUID()}`)
      .set('Host', 'exemplo.trycloudflare.com')
      .expect(404);
  });

  it('"Novo pedido" tira o silêncio do atendente e recomeça', async () => {
    const phone = '5586977776666';
    await post({ phone, messageId: randomUUID(), buttonId: 'human' }).expect(
      200,
    );
    const silenced = await post({
      phone,
      messageId: randomUUID(),
      text: 'oi',
    }).expect(200);
    const muted: HandleResult = silenced.body;
    expect(muted.silenced).toBe(true);

    await request(app.getHttpServer())
      .post('/simulator/reset')
      .set('Host', 'localhost')
      .send({ phone })
      .expect(200, { closed: 1 });

    const fresh = await post({
      phone,
      messageId: randomUUID(),
      text: 'oi',
    }).expect(200);
    const result: HandleResult = fresh.body;
    expect(result.silenced).toBe(false);
    expect(result.replies.length).toBeGreaterThan(0);
  });

  it('aceita localização, como a do WhatsApp', async () => {
    const phone = '5586977770000';
    await post({ phone, messageId: randomUUID(), text: 'oi' }).expect(200);
    const response = await post({
      phone,
      messageId: randomUUID(),
      location: { latitude: -5.0892, longitude: -42.8016 },
    }).expect(200);
    const result: HandleResult = response.body;
    expect(result.replies.map((r) => r.text).join('\n')).toMatch(
      /Recebi sua localização/,
    );
  });

  it('recusa localização junto com texto ou fora do intervalo', async () => {
    const phone = SEED.recurringCustomer.phone;
    await post({
      phone,
      messageId: randomUUID(),
      text: 'oi',
      location: { latitude: -5, longitude: -42 },
    }).expect(400);
    await post({
      phone,
      messageId: randomUUID(),
      location: { latitude: 120, longitude: -42 },
    }).expect(400);
  });

  it('recusa telefone inválido ou mensagem sem conteúdo', async () => {
    await post({ phone: 'abc', messageId: randomUUID(), text: 'oi' }).expect(
      400,
    );
    await post({
      phone: SEED.recurringCustomer.phone,
      messageId: randomUUID(),
    }).expect(400);
  });

  it('não responde a quem chega por túnel ou proxy', async () => {
    await request(app.getHttpServer())
      .get('/simulator/profiles')
      .set('Host', 'exemplo.trycloudflare.com')
      .expect(404);
  });
});
