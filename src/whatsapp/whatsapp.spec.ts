import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type {
  HandleResult,
  IncomingMessage,
} from '../conversation/conversation.service.js';
import { toWhatsapp, type WhatsappContent } from './outbound.js';
import { customerPhone, parseWebhook } from './payload.js';
import { isValidSignature } from './signature.js';
import { WhatsappClient, WhatsappSendError } from './whatsapp.client.js';
import { WhatsappService } from './whatsapp.service.js';

const webhook = (...messages: object[]) => ({
  object: 'whatsapp_business_account',
  entry: [
    {
      changes: [
        { value: { metadata: { phone_number_id: 'nosso' }, messages } },
      ],
    },
  ],
});
const from = '558699990001';

const options = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: `id:${i}`,
    label: `Opção ${i}`,
  }));

const result = (text: string): HandleResult => ({
  conversationId: 'c',
  duplicate: false,
  silenced: false,
  step: 'collecting',
  replies: [{ text }],
});

describe('assinatura do webhook (issue #18)', () => {
  const body = Buffer.from('{"a":1}');
  const header = `sha256=${createHmac('sha256', 'segredo').update(body).digest('hex')}`;

  it('aceita só o HMAC do corpo cru com o App Secret', () => {
    expect(isValidSignature(body, header, 'segredo')).toBe(true);
    expect(isValidSignature(body, header, 'outro')).toBe(false);
    expect(isValidSignature(Buffer.from('{"a":2}'), header, 'segredo')).toBe(
      false,
    );
    expect(isValidSignature(body, undefined, 'segredo')).toBe(false);
    expect(isValidSignature(undefined, header, 'segredo')).toBe(false);
  });
});

describe('leitura do webhook', () => {
  it('entende texto, botão, lista e localização', () => {
    const messages = parseWebhook(
      webhook(
        { id: '1', from, type: 'text', text: { body: ' quero um gás ' } },
        {
          id: '2',
          from,
          type: 'interactive',
          interactive: { button_reply: { id: 'confirm', title: 'Confirmar' } },
        },
        {
          id: '3',
          from,
          type: 'interactive',
          interactive: { list_reply: { id: 'payment:PIX', title: 'Pix' } },
        },
        {
          id: '4',
          from,
          type: 'location',
          location: { latitude: -5, longitude: -42 },
        },
      ),
      'nosso',
    );

    expect(messages.map((m) => m.content)).toEqual([
      { text: 'quero um gás' },
      { buttonId: 'confirm' },
      { buttonId: 'payment:PIX' },
      { location: { latitude: -5, longitude: -42, address: undefined } },
    ]);
  });

  it('ignora áudio, avisos de entrega, outro número e lixo', () => {
    const text = { id: '1', from, type: 'text', text: { body: 'oi' } };
    expect(
      parseWebhook(webhook({ id: '2', from, type: 'audio' }), 'nosso'),
    ).toEqual([]);
    expect(parseWebhook(webhook(), 'nosso')).toEqual([]);
    expect(parseWebhook(webhook(text), 'de-outra-revenda')).toEqual([]);
    expect(parseWebhook({ qualquer: 'coisa' }, 'nosso')).toEqual([]);
  });

  it('devolve o nono dígito a celular brasileiro, e só a celular', () => {
    expect(customerPhone('558699990001')).toBe('5586999990001');
    expect(customerPhone('5586999990001')).toBe('5586999990001');
    expect(customerPhone('558632220000')).toBe('558632220000');
    expect(customerPhone('14155550000')).toBe('14155550000');
  });
});

describe('envio', () => {
  it('texto, botões com título curto e lista com até 10 linhas', () => {
    expect(toWhatsapp({ text: 'oi' })).toEqual([
      { type: 'text', text: { body: 'oi' } },
    ]);

    const [buttons] = toWhatsapp({
      text: 'Escolha',
      presentation: 'buttons',
      buttons: [{ id: 'a', label: 'Um rótulo comprido demais para botão' }],
    });
    expect(buttons).toMatchObject({
      interactive: {
        type: 'button',
        action: {
          buttons: [{ reply: { id: 'a', title: 'Um rótulo comprido…' } }],
        },
      },
    });

    const [list] = toWhatsapp({
      text: 'Escolha',
      presentation: 'list',
      buttons: options(12),
    });
    const rows = JSON.stringify(list).match(/"id:\d+"/g);
    expect(rows).toHaveLength(10);
    expect(rows?.at(-1)).toBe('"id:11"');
  });

  it('texto longo demais vai antes, e os botões depois', () => {
    const sent = toWhatsapp({
      text: 'x'.repeat(1500),
      presentation: 'buttons',
      buttons: options(1),
    });
    expect(sent.map((m) => m.type)).toEqual(['text', 'interactive']);
  });

  it('chama a Cloud API com o token e não repete a resposta no erro', async () => {
    const calls: [unknown, RequestInit | undefined][] = [];
    let status = 200;
    const client = new WhatsappClient({
      token: 'token-de-teste',
      phoneNumberId: 'nosso',
      fetch: async (url, init) => {
        calls.push([url, init]);
        return new Response(`erro para ${from}`, { status });
      },
    });
    const content: WhatsappContent = { type: 'text', text: { body: 'oi' } };

    await client.send(from, content);
    expect(calls[0]?.[0]).toBe(
      'https://graph.facebook.com/v26.0/nosso/messages',
    );
    expect(calls[0]?.[1]?.headers).toMatchObject({
      Authorization: 'Bearer token-de-teste',
    });

    status = 400;
    const error: unknown = await client.send(from, content).catch((e) => e);
    expect(error).toBeInstanceOf(WhatsappSendError);
    expect(String(error)).not.toContain(from);
  });
});

describe('fila por contato', () => {
  it('usa o canal whatsapp, responde em ordem e sobrevive a uma falha', async () => {
    const received: IncomingMessage[] = [];
    const sent: string[] = [];
    const service = new WhatsappService(
      {
        handleIncoming: async (message) => {
          received.push(message);
          // A primeira demora mais: sem fila, a segunda passaria na frente.
          if (message.externalId === '1') {
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          if (message.externalId === '2') throw new Error('falhou');
          return result(message.externalId);
        },
      },
      {
        send: async (to, content) => {
          sent.push(
            `${to}:${content.type === 'text' ? content.text.body : ''}`,
          );
        },
      },
    );
    const logged = vi.fn();
    Reflect.set(service, 'logger', { error: logged });

    for (const id of ['1', '2', '3']) {
      service.accept({ id, from, content: { text: 'oi' } });
    }
    await service.drain();

    expect(received[0]).toMatchObject({
      channel: 'whatsapp',
      contact: '5586999990001',
      text: 'oi',
    });
    // A resposta volta para o número como a Meta mandou.
    expect(sent).toEqual([`${from}:1`, `${from}:3`]);
    expect(logged).toHaveBeenCalledWith('Falha ao tratar mensagem: Error');
  });
});
