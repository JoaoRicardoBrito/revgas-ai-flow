import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { WhatsappService } from '../src/whatsapp/whatsapp.service.js';

// O ambiente é lido quando o AppModule é importado. Valores só de teste.
vi.hoisted(() => {
  process.env['WHATSAPP_TOKEN'] = 'token-de-teste';
  process.env['WHATSAPP_PHONE_NUMBER_ID'] = 'numero-de-teste';
  process.env['WHATSAPP_VERIFY_TOKEN'] = 'verificacao-de-teste';
  process.env['WHATSAPP_APP_SECRET'] = 'segredo-de-teste';
});

describe('webhook do WhatsApp (e2e, issue #18)', () => {
  let app: INestApplication<App>;
  const sent: string[] = [];

  beforeAll(async () => {
    // Nada sai para a Meta durante o teste.
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent.push(typeof init.body === 'string' ? init.body : '');
      return new Response('{}');
    });
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    // oxlint-disable-next-line typescript/no-unsafe-class-instance-assignment -- o Nest tipa as opções como classe
    app = moduleRef.createNestApplication({ rawBody: true });
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllGlobals();
  });

  const verify = (token: string) =>
    request(app.getHttpServer()).get('/whatsapp/webhook').query({
      'hub.mode': 'subscribe',
      'hub.verify_token': token,
      'hub.challenge': '12345',
    });

  const deliver = (payload: string, secret = 'segredo-de-teste') =>
    request(app.getHttpServer())
      .post('/whatsapp/webhook')
      .set('Host', 'exemplo.trycloudflare.com')
      .set('Content-Type', 'application/json')
      .set(
        'X-Hub-Signature-256',
        `sha256=${createHmac('sha256', secret).update(payload).digest('hex')}`,
      )
      .send(payload);

  const message = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: 'numero-de-teste' },
              messages: [
                {
                  id: `wamid.${randomUUID()}`,
                  // Cliente recorrente do mock, sem o nono dígito.
                  from: '558699990001',
                  type: 'interactive',
                  interactive: { button_reply: { id: 'repeat' } },
                },
              ],
            },
          },
        ],
      },
    ],
  });

  it('devolve o challenge só com o token certo', async () => {
    const ok = await verify('verificacao-de-teste').expect(200);
    expect(ok.text).toBe('12345');
    await verify('errado').expect(403);
  });

  it('recusa assinatura errada', async () => {
    await deliver(message, 'outro-segredo').expect(401);
    expect(sent).toEqual([]);
  });

  it('responde 200, acha o cliente e envia botões; reenvio não repete', async () => {
    await deliver(message).expect(200);
    await app.get(WhatsappService).drain();

    expect(sent.length).toBeGreaterThan(0);
    expect(sent.join()).toContain('Mesmo pedido de sempre?');
    expect(sent.join()).toContain('"type":"button"');
    const count = sent.length;

    await deliver(message).expect(200);
    await app.get(WhatsappService).drain();
    expect(sent).toHaveLength(count);
  });
});
