import { describe, expect, it } from 'vitest';
import { SEED } from '../revgas/fake/seed.js';
import {
  emptyDraft,
  type SessionState,
  type TurnOutcome,
} from './conversation.types.js';
import { runTurn } from './state-machine.js';
import { fakeRevgas, said, tapped } from './testing.js';

const NEW_PHONE = '5586988880000';
const POINT = { latitude: -5.09, longitude: -42.8 };

function setup(options: { contact?: string; deliveryEstimate?: string } = {}) {
  const { revgas, catalog } = fakeRevgas();
  const ctx = {
    revgas,
    catalog,
    contact: options.contact ?? SEED.recurringCustomer.phone,
    settings: {
      cpfRequired: false,
      deliveryEstimate: options.deliveryEstimate,
    },
  };
  const start: SessionState = { step: 'identifying', draft: emptyDraft() };
  return { ctx, start };
}

const text = (result: TurnOutcome) =>
  result.replies.map((r) => r.text).join('\n');

describe('perguntas de prazo, modelos e preço', () => {
  it('cliente novo pergunta os modelos: lista com preço e segue o pedido', async () => {
    const { ctx, start } = setup({ contact: NEW_PHONE });
    const result = await runTurn(start, said({ intent: 'ask_products' }), ctx);
    expect(text(result)).toMatch(
      /^Temos GLP 13KG por R\$\s?120,00, GLP 20KG por R\$\s?180,00 e GLP 45KG por R\$\s?420,00\./,
    );
    expect(text(result)).not.toMatch(/só atendo/);
    expect(result.step).toBe('collecting');
  });

  it('recorrente pergunta o prazo: responde e já oferece o pedido de sempre', async () => {
    const { ctx, start } = setup({ deliveryEstimate: '30 a 50 minutos' });
    const result = await runTurn(
      start,
      said({ intent: 'ask_delivery_time' }),
      ctx,
    );
    expect(text(result)).toMatch(/costuma levar 30 a 50 minutos/);
    expect(result.step).toBe('confirming');
  });

  it('sem prazo configurado, não promete prazo', async () => {
    const { ctx, start } = setup();
    const result = await runTurn(
      start,
      said({ intent: 'ask_delivery_time' }),
      ctx,
    );
    expect(text(result)).toMatch(/depende da fila/);
    expect(text(result)).not.toMatch(/minutos/);
  });

  it('preço com peso, coletando: responde e já usa o produto', async () => {
    const { ctx, start } = setup({ contact: NEW_PHONE });
    const collecting = await runTurn(start, said({ intent: 'greeting' }), ctx);
    const result = await runTurn(
      collecting,
      said({ intent: 'ask_price', productSizeKg: 13 }),
      ctx,
    );
    expect(text(result)).toMatch(/^O GLP 13KG está R\$\s?120,00\./);
    expect(result.draft.item?.description).toBe('GLP 13KG');
  });

  it('preço no resumo: responde sem mudar o pedido', async () => {
    const { ctx, start } = setup();
    const offer = await runTurn(start, said({ intent: 'repeat_last' }), ctx);
    const result = await runTurn(
      offer,
      said({ intent: 'ask_price', productSizeKg: 45 }),
      ctx,
    );
    expect(text(result)).toMatch(/^O GLP 45KG está R\$\s?420,00\./);
    expect(result.step).toBe('confirming');
    expect(result.draft.item).toEqual(offer.draft.item);
    expect(result.replies[0]?.buttons?.map((b) => b.id)).toContain('confirm');
  });

  it('preço de um peso que não temos: avisa e lista os que temos', async () => {
    const { ctx, start } = setup({ contact: NEW_PHONE });
    const result = await runTurn(
      start,
      said({ intent: 'ask_price', productSizeKg: 8 }),
      ctx,
    );
    expect(text(result)).toMatch(/não temos botijão de 8 kg\. Temos GLP 13KG/);
  });

  it('perguntas seguidas não contam como "não entendi"', async () => {
    const { ctx, start } = setup({ contact: NEW_PHONE });
    const collecting = await runTurn(start, said({ intent: 'greeting' }), ctx);
    const once = await runTurn(
      collecting,
      said({ intent: 'ask_delivery_time' }),
      ctx,
    );
    const twice = await runTurn(once, said({ intent: 'ask_products' }), ctx);
    expect(twice.step).toBe('collecting');
    expect(twice.events).toEqual([]);
    expect(text(twice)).not.toMatch(/Não entendi|só atendo/);
  });

  it('"não sei o endereço": pede a localização, sem "só atendo gás"', async () => {
    const { ctx, start } = setup({ contact: NEW_PHONE });
    const collecting = await runTurn(start, said({ productSizeKg: 13 }), ctx);
    const result = await runTurn(
      collecting,
      said({ intent: 'unknown_address' }),
      ctx,
    );
    expect(result.step).toBe('collecting');
    expect(text(result)).toMatch(/^Sem problema! Mande a sua localização/);
    expect(text(result)).not.toMatch(/só atendo|Não entendi/);
    expect(result.draft.addressUnknown).toBe(true);
    expect(result.draft.item?.description).toBe('GLP 13KG');
  });

  it('não sabe o endereço e já mandou a localização: atendente', async () => {
    const { ctx, start } = setup({ contact: NEW_PHONE });
    const collecting = await runTurn(start, said({ productSizeKg: 13 }), ctx);
    const located = await runTurn(
      collecting,
      {
        ...tapped(''),
        intent: 'change_address',
        button: null,
        location: POINT,
      },
      ctx,
    );
    expect(located.draft.pendingLocation).toEqual(POINT);
    const result = await runTurn(
      located,
      said({ intent: 'unknown_address' }),
      ctx,
    );
    expect(result.step).toBe('closed');
    expect(result.events).toEqual([
      { type: 'handoff', reason: 'cliente não sabe o endereço' },
    ]);
    expect(text(result)).toMatch(/já recebe a sua localização/);
  });

  it('"o número da casa é 1651" depois da localização: monta o endereço, sem atendente', async () => {
    const { ctx, start } = setup({ contact: NEW_PHONE });
    const collecting = await runTurn(
      start,
      said({ productSizeKg: 13, paymentMethod: 'pix', customerName: 'Carlos' }),
      ctx,
    );
    const located = await runTurn(
      collecting,
      {
        ...tapped(''),
        intent: 'change_address',
        button: null,
        location: POINT,
        place: { street: 'Rua Angélica', neighborhood: 'Jóquei' },
      },
      ctx,
    );
    // Como o Groq fez de verdade: marcou "não sei o endereço", mas com o número.
    const result = await runTurn(
      located,
      said({
        intent: 'unknown_address',
        address: {
          street: null,
          number: '1651',
          neighborhood: null,
          complement: null,
          landmark: null,
        },
      }),
      ctx,
    );
    expect(result.events).toEqual([]);
    expect(result.step).toBe('confirming');
    expect(result.draft.address).toMatchObject({
      street: 'Rua Angélica',
      number: '1651',
      neighborhood: 'Jóquei',
    });
  });

  it('"não sei, é perto do mercadinho" (só referência) continua sendo não saber', async () => {
    const { ctx, start } = setup({ contact: NEW_PHONE });
    const first = await runTurn(
      start,
      said({ intent: 'unknown_address', productSizeKg: 13 }),
      ctx,
    );
    const second = await runTurn(
      first,
      said({
        intent: 'unknown_address',
        address: {
          street: null,
          number: null,
          neighborhood: null,
          complement: null,
          landmark: 'perto do mercadinho',
        },
      }),
      ctx,
    );
    expect(second.events).toEqual([
      { type: 'handoff', reason: 'cliente não sabe o endereço' },
    ]);
  });

  it('repete que não sabe o endereço, sem localização: atendente', async () => {
    const { ctx, start } = setup({ contact: NEW_PHONE });
    const first = await runTurn(
      start,
      said({ intent: 'unknown_address', productSizeKg: 13 }),
      ctx,
    );
    expect(text(first)).toMatch(/^Sem problema! Mande a sua localização/);
    const second = await runTurn(
      first,
      said({ intent: 'unknown_address' }),
      ctx,
    );
    expect(second.events).toEqual([
      { type: 'handoff', reason: 'cliente não sabe o endereço' },
    ]);
  });

  it('recorrente com endereço salvo: "não sei o endereço" não pede localização', async () => {
    const { ctx, start } = setup();
    const result = await runTurn(
      start,
      said({ intent: 'unknown_address' }),
      ctx,
    );
    expect(result.step).toBe('confirming');
    expect(text(result)).not.toMatch(/localização/);
  });

  it('depois da venda: responde o prazo e mostra as opções do pedido', async () => {
    const { ctx, start } = setup({ deliveryEstimate: '40 minutos' });
    const offer = await runTurn(start, said({ intent: 'repeat_last' }), ctx);
    const sold = await runTurn(offer, tapped('confirm'), ctx);
    const result = await runTurn(
      sold,
      said({ intent: 'ask_delivery_time' }),
      ctx,
    );
    expect(result.step).toBe('sale_created');
    expect(text(result)).toMatch(/costuma levar 40 minutos/);
    expect(text(result)).toMatch(/já está registrado/);
  });
});
