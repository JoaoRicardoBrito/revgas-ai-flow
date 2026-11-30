/** Issue #14: duplicados e falhas (PRD seção 7). */
import { describe, expect, it } from 'vitest';
import { SEED } from '../revgas/fake/seed.js';
import { emptyDraft, type SessionState } from './conversation.types.js';
import { MAX_API_FAILURES, runTurn, signalFromMedia } from './state-machine.js';
import { fakeRevgas, fullAddress, LLM_DOWN, said, tapped } from './testing.js';

const RECURRING = SEED.recurringCustomer.phone;
const NEW_PHONE = '5586966660000';
const start: SessionState = { step: 'identifying', draft: emptyDraft() };

function setup(contact: string = RECURRING, windowMinutes?: number) {
  const { fake, revgas, catalog } = fakeRevgas();
  const ctx = {
    revgas,
    catalog,
    contact,
    settings: { cpfRequired: false, duplicateWindowMinutes: windowMinutes },
  };
  return { fake, ctx };
}

const ids = (reply: { buttons?: { id: string }[] } | undefined) =>
  reply?.buttons?.map((b) => b.id) ?? [];

/** Cliente novo já perguntado: produto, endereço, pagamento e nome em aberto. */
async function newCustomerAsking() {
  const s = setup(NEW_PHONE);
  const asking = await runTurn(start, said({ intent: 'greeting' }), s.ctx);
  return { ...s, asking };
}

/** Recorrente com a venda criada. */
async function sold(ctx: ReturnType<typeof setup>['ctx']) {
  const summary = await runTurn(start, said({ intent: 'repeat_last' }), ctx);
  const sale = await runTurn(summary, tapped('confirm'), ctx);
  return { summary, sale };
}

describe('pedido idêntico em poucos minutos pede confirmação', () => {
  it('o mesmo pedido de novo: pergunta antes de criar outra venda', async () => {
    const { ctx, fake } = setup();
    const first = await sold(ctx);
    const firstId = first.sale.draft.saleId;
    const salesBefore = fake.sales.length;

    const again = await runTurn(start, said({ intent: 'repeat_last' }), ctx);
    const ask = await runTurn(again, tapped('confirm'), ctx);

    expect(ask.step).toBe('confirming');
    expect(ask.replies[0]?.text).toMatch(
      new RegExp(`Você já fez um pedido igual .* \\(pedido nº ${firstId}\\)`),
    );
    expect(ids(ask.replies[0])).toEqual(['duplicate:yes', 'duplicate:no']);
    expect(ask.draft.pendingDuplicate).toMatchObject({ saleId: firstId });
    expect(fake.sales).toHaveLength(salesBefore);
  });

  it('"Sim, outro pedido" cria a segunda venda', async () => {
    const { ctx, fake } = setup();
    await sold(ctx);
    const salesBefore = fake.sales.length;
    const again = await runTurn(start, said({ intent: 'repeat_last' }), ctx);
    const ask = await runTurn(again, tapped('confirm'), ctx);

    const result = await runTurn(ask, tapped('duplicate:yes'), ctx);

    expect(result.step).toBe('sale_created');
    expect(fake.sales).toHaveLength(salesBefore + 1);
    expect(result.draft.pendingDuplicate).toBeNull();
  });

  it('"sim" digitado também vale como confirmação', async () => {
    const { ctx, fake } = setup();
    await sold(ctx);
    const salesBefore = fake.sales.length;
    const again = await runTurn(start, said({ intent: 'repeat_last' }), ctx);
    const ask = await runTurn(again, tapped('confirm'), ctx);

    const result = await runTurn(ask, said({ intent: 'confirm' }), ctx);

    expect(result.step).toBe('sale_created');
    expect(fake.sales).toHaveLength(salesBefore + 1);
  });

  it('"Não, só esse" não cria nada e registra o motivo', async () => {
    const { ctx, fake } = setup();
    const first = await sold(ctx);
    const salesBefore = fake.sales.length;
    const again = await runTurn(start, said({ intent: 'repeat_last' }), ctx);
    const ask = await runTurn(again, tapped('confirm'), ctx);

    const result = await runTurn(ask, tapped('duplicate:no'), ctx);

    expect(result.step).toBe('closed');
    expect(result.replies[0]?.text).toMatch(
      new RegExp(`Vale o pedido nº ${first.sale.draft.saleId}`),
    );
    expect(result.events).toEqual([
      {
        type: 'closed',
        status: 'canceled',
        reason: `pedido idêntico ao nº ${first.sale.draft.saleId}`,
      },
    ]);
    expect(fake.sales).toHaveLength(salesBefore);
  });

  it('só depois de confirmar a pergunta: não repete a pergunta no mesmo pedido', async () => {
    const { ctx } = setup();
    await sold(ctx);
    const again = await runTurn(start, said({ intent: 'repeat_last' }), ctx);
    const ask = await runTurn(again, tapped('confirm'), ctx);

    const result = await runTurn(ask, tapped('duplicate:yes'), ctx);

    expect(result.draft.duplicateConfirmed).toBe(true);
  });

  it('produto, quantidade ou endereço diferentes não disparam a pergunta', async () => {
    const { ctx, fake } = setup();
    await sold(ctx);
    const salesBefore = fake.sales.length;

    const otherProduct = await runTurn(
      await runTurn(start, said({ intent: 'repeat_last' }), ctx),
      said({ intent: 'change_product', productSizeKg: 20 }),
      ctx,
    );
    const a = await runTurn(otherProduct, tapped('confirm'), ctx);

    expect(a.step).toBe('sale_created');
    expect(fake.sales).toHaveLength(salesBefore + 1);

    const twoUnits = await runTurn(
      await runTurn(start, said({ intent: 'repeat_last' }), ctx),
      said({ intent: 'order', quantity: 2 }),
      ctx,
    );
    const b = await runTurn(twoUnits, tapped('confirm'), ctx);
    expect(b.step).toBe('sale_created');

    const otherAddress = await runTurn(
      await runTurn(start, said({ intent: 'repeat_last' }), ctx),
      said({ intent: 'change_address', address: fullAddress }),
      ctx,
    );
    const c = await runTurn(otherAddress, tapped('confirm'), ctx);
    expect(c.step).toBe('sale_created');
  });

  it('fora da janela de tempo não pergunta', async () => {
    const { ctx, fake } = setup();
    await sold(ctx);
    const later = { ...ctx, now: new Date(Date.now() + 11 * 60_000) };
    const salesBefore = fake.sales.length;

    const again = await runTurn(start, said({ intent: 'repeat_last' }), later);
    const result = await runTurn(again, tapped('confirm'), later);

    expect(result.step).toBe('sale_created');
    expect(fake.sales).toHaveLength(salesBefore + 1);
  });

  it('pedido anterior cancelado não conta como igual', async () => {
    const { ctx, fake } = setup();
    const first = await sold(ctx);
    fake.setSaleStatus(first.sale.draft.saleId ?? 0, 'CANCEL');

    const again = await runTurn(start, said({ intent: 'repeat_last' }), ctx);
    const result = await runTurn(again, tapped('confirm'), ctx);

    expect(result.step).toBe('sale_created');
  });

  it('DUPLICATE_ORDER_WINDOW_MINUTES=0 desliga a checagem', async () => {
    const { ctx, fake } = setup(RECURRING, 0);
    await sold(ctx);
    const calls = fake.requests.length;

    const again = await runTurn(start, said({ intent: 'repeat_last' }), ctx);
    const result = await runTurn(again, tapped('confirm'), ctx);

    expect(result.step).toBe('sale_created');
    expect(
      fake.requests
        .slice(calls)
        .filter((r) => r.path === '/sales' && r.method === 'GET').length,
    ).toBe(1); // só a consulta do "último pedido", não a de duplicado
  });

  it('cliente novo não tem pedido anterior para comparar', async () => {
    const { ctx, fake } = setup(NEW_PHONE);
    const summary = await runTurn(
      start,
      said({
        productSizeKg: 13,
        address: fullAddress,
        paymentMethod: 'pix',
        customerName: 'Ana',
      }),
      ctx,
    );
    const callsBefore = fake.requests.length;

    const result = await runTurn(summary, tapped('confirm'), ctx);

    expect(result.step).toBe('sale_created');
    expect(
      fake.requests
        .slice(callsBefore)
        .some((r) => r.method === 'GET' && r.path === '/sales'),
    ).toBe(false);
  });

  it('mudar o pedido depois da pergunta descarta a pergunta', async () => {
    const { ctx } = setup();
    await sold(ctx);
    const again = await runTurn(start, said({ intent: 'repeat_last' }), ctx);
    const ask = await runTurn(again, tapped('confirm'), ctx);

    const changed = await runTurn(
      ask,
      said({ intent: 'change_product', productSizeKg: 45 }),
      ctx,
    );

    expect(changed.draft.pendingDuplicate).toBeNull();
    expect(changed.draft.item?.description).toBe('GLP 45KG');
  });

  it('RevGás fora ao checar duplicado: não cria a venda às cegas', async () => {
    const { ctx, fake } = setup();
    await sold(ctx);
    const again = await runTurn(start, said({ intent: 'repeat_last' }), ctx);
    const salesBefore = fake.sales.length;
    fake.failNext(2, 500, { method: 'GET', path: '/sales' });

    const result = await runTurn(again, tapped('confirm'), ctx);

    expect(result.step).toBe('confirming');
    expect(fake.sales).toHaveLength(salesBefore);
  });
});

async function atSummary() {
  const s = setup();
  const summary = await runTurn(start, said({ intent: 'repeat_last' }), s.ctx);
  return { ...s, summary };
}

describe('falha da API da RevGás: avisa, mantém a conversa, tenta de novo ou atendente', () => {
  it('uma falha passageira de consulta se recupera sozinha, sem o cliente notar', async () => {
    const { ctx, fake, summary } = await atSummary();
    fake.failNext(1, 500, { method: 'GET', path: '/products' });

    const result = await runTurn(summary, tapped('change'), ctx);

    expect(result.replies[0]?.text).toMatch(/O que você quer mudar/);
    expect(result.draft.apiFailures).toBe(0);
  });

  it('primeira falha: avisa e guarda o pedido', async () => {
    const { ctx, fake, summary } = await atSummary();
    fake.failNext(2, 500, { method: 'GET', path: '/products' });

    const result = await runTurn(summary, tapped('change'), ctx);

    expect(result.step).toBe('confirming');
    expect(result.draft.item).toEqual(summary.draft.item);
    expect(result.draft.apiFailures).toBe(1);
    expect(result.replies[0]?.text).toMatch(/Seu pedido está guardado/);
    expect(ids(result.replies[0])).toEqual(['human']);
  });

  it(`na ${MAX_API_FAILURES}ª falha seguida, passa para o atendente`, async () => {
    const { ctx, fake, summary } = await atSummary();
    fake.failNext(4, 500, { method: 'GET', path: '/products' });
    const first = await runTurn(summary, tapped('change'), ctx);

    const second = await runTurn(first, tapped('change'), ctx);

    expect(second.step).toBe('closed');
    expect(second.events).toEqual([
      { type: 'handoff', reason: 'RevGás indisponível' },
    ]);
    expect(second.replies[0]?.text).toMatch(/instável agora/);
  });

  it('um turno bem-sucedido no meio zera a contagem', async () => {
    const { ctx, fake, summary } = await atSummary();
    fake.failNext(2, 500, { method: 'GET', path: '/products' });
    const first = await runTurn(summary, tapped('change'), ctx);
    const recovered = await runTurn(first, tapped('change'), ctx);
    expect(recovered.draft.apiFailures).toBe(0);
    fake.failNext(2, 500, { method: 'GET', path: '/products' });

    const again = await runTurn(recovered, tapped('change'), ctx);

    expect(again.step).toBe('confirming');
    expect(again.draft.apiFailures).toBe(1);
  });

  it('timeout também conta como falha da RevGás', async () => {
    const { ctx, fake, summary } = await atSummary();
    fake.failNext(1, 503, { method: 'GET', path: '/products' });
    fake.failNext(1, 503, { method: 'GET', path: '/products' });

    const result = await runTurn(summary, tapped('change'), ctx);

    expect(result.draft.apiFailures).toBe(1);
  });
});

describe('Groq fora do ar ou no limite: o pedido segue em botões', () => {
  it('não conta como "não entendi" nem manda para o atendente por insistência', async () => {
    const { ctx, asking } = await newCustomerAsking();

    let state = asking;
    for (let i = 0; i < 4; i++) {
      state = await runTurn(state, LLM_DOWN, ctx);
      expect(state.step).toBe('collecting');
      expect(state.draft.misunderstandings).toBe(0);
    }

    expect(state.replies[0]?.text).toMatch(
      /No momento só consigo ler os botões/,
    );
  });

  it('mostra os botões de produto e o atendente', async () => {
    const { ctx, asking } = await newCustomerAsking();

    const result = await runTurn(asking, LLM_DOWN, ctx);

    expect(ids(result.replies[0])).toEqual([
      `product:${SEED.products.p13}`,
      `product:${SEED.products.p20}`,
      `product:${SEED.products.p45}`,
      'human',
    ]);
  });

  it('o pedido anda só com toques até faltar um dado digitado', async () => {
    const { ctx, asking } = await newCustomerAsking();
    const product = await runTurn(
      asking,
      tapped(`product:${SEED.products.p13}`),
      ctx,
    );
    const payment = await runTurn(product, tapped('payment:PIX'), ctx);
    expect(payment.draft.payment).toBe('PIX');

    // Falta endereço e nome: só texto resolve, e o LLM está fora.
    const result = await runTurn(payment, LLM_DOWN, ctx);

    expect(result.step).toBe('collecting');
    expect(result.replies[0]?.text).toMatch(/preciso de um texto digitado/);
    expect(ids(result.replies[0])).toEqual(['human']);
  });

  it('no resumo, os botões Confirmar, Alterar e Cancelar continuam valendo', async () => {
    const { ctx } = setup();
    const summary = await runTurn(start, said({ intent: 'repeat_last' }), ctx);

    const result = await runTurn(summary, LLM_DOWN, ctx);

    expect(result.step).toBe('confirming');
    expect(ids(result.replies[0])).toEqual(['confirm', 'change', 'cancel']);
    const done = await runTurn(result, tapped('confirm'), ctx);
    expect(done.step).toBe('sale_created');
  });

  it('a primeira mensagem de recorrente funciona sem LLM', async () => {
    const { ctx } = setup();

    const result = await runTurn(start, LLM_DOWN, ctx);

    expect(result.step).toBe('confirming');
    expect(result.replies[0]?.text).toMatch(/Mesmo pedido de sempre\?/);
  });

  it('depois da venda: menu com cancelar, trocar produto e atendente', async () => {
    const { ctx } = setup();
    const { sale } = await sold(ctx);

    const result = await runTurn(sale, LLM_DOWN, ctx);

    expect(result.step).toBe('sale_created');
    expect(ids(result.replies[0])).toEqual([
      'cancel',
      'sale_menu:product',
      'human',
    ]);
    expect(result.draft.misunderstandings).toBe(0);
  });

  it('o menu pós-venda leva ao cancelamento e à troca de produto', async () => {
    const { ctx } = setup();
    const { sale } = await sold(ctx);

    const cancel = await runTurn(sale, tapped('cancel'), ctx);
    const change = await runTurn(sale, tapped('sale_menu:product'), ctx);

    expect(cancel.draft.pendingCancel).toBe(true);
    expect(ids(cancel.replies[0])).toContain('cancel_motive:keep');
    expect(ids(change.replies[0])[0]).toMatch(/^product:/);
  });

  it('com o motivo do cancelamento em aberto, repete os motivos', async () => {
    const { ctx } = setup();
    const { sale } = await sold(ctx);
    const asking = await runTurn(sale, tapped('cancel'), ctx);

    const result = await runTurn(asking, LLM_DOWN, ctx);

    expect(ids(result.replies[0])).toContain('cancel_motive:keep');
    expect(result.draft.pendingCancel).toBe(true);
  });
});

describe('áudio, imagem e afins', () => {
  it.each([
    ['audio', /Não consigo ouvir áudios/],
    ['image', /Não consigo abrir imagens, vídeos ou arquivos/],
    ['video', /Não consigo abrir imagens, vídeos ou arquivos/],
    ['document', /Não consigo abrir imagens, vídeos ou arquivos/],
    ['sticker', /Não consigo ler figurinhas/],
  ] as const)(
    '%s: avisa e repete a pergunta com botões',
    async (kind, text) => {
      const { ctx, asking } = await newCustomerAsking();

      const result = await runTurn(asking, signalFromMedia(kind), ctx);

      expect(result.step).toBe('collecting');
      expect(result.replies[0]?.text).toMatch(text);
      expect(ids(result.replies[0])).toContain('human');
      expect(result.draft.misunderstandings).toBe(1);
    },
  );

  it('a segunda mídia seguida passa para o atendente', async () => {
    const { ctx, asking } = await newCustomerAsking();
    const once = await runTurn(asking, signalFromMedia('audio'), ctx);

    const twice = await runTurn(once, signalFromMedia('image'), ctx);

    expect(twice.step).toBe('closed');
    expect(twice.events).toEqual([
      { type: 'handoff', reason: 'mídia que o bot não lê' },
    ]);
  });

  it('uma mensagem entendida no meio zera a contagem', async () => {
    const { ctx, asking } = await newCustomerAsking();
    const once = await runTurn(asking, signalFromMedia('audio'), ctx);
    const understood = await runTurn(once, said({ productSizeKg: 13 }), ctx);

    const again = await runTurn(understood, signalFromMedia('audio'), ctx);

    expect(again.step).toBe('collecting');
  });

  it('na primeira mensagem, avisa e segue com a identificação', async () => {
    const { ctx } = setup();

    const result = await runTurn(start, signalFromMedia('audio'), ctx);

    expect(result.step).toBe('confirming');
    expect(result.replies[0]?.text).toMatch(/^Não consigo ouvir áudios\./);
    expect(result.replies[0]?.text).toMatch(/Mesmo pedido de sempre\?/);
  });

  it('no resumo, repete o resumo', async () => {
    const { ctx } = setup();
    const summary = await runTurn(start, said({ intent: 'repeat_last' }), ctx);

    const result = await runTurn(summary, signalFromMedia('audio'), ctx);

    expect(result.step).toBe('confirming');
    expect(ids(result.replies[0])).toEqual(['confirm', 'change', 'cancel']);
  });

  it('depois da venda, mostra o menu', async () => {
    const { ctx } = setup();
    const { sale } = await sold(ctx);

    const result = await runTurn(sale, signalFromMedia('image'), ctx);

    expect(result.step).toBe('sale_created');
    expect(ids(result.replies[0])).toContain('human');
  });
});

const offTopic = () => said({ intent: 'other' });

describe('fora do assunto', () => {
  it('diz que só atende gás e repete a pergunta, com o atendente', async () => {
    const { ctx, asking } = await newCustomerAsking();

    const result = await runTurn(asking, offTopic(), ctx);

    expect(result.step).toBe('collecting');
    expect(result.replies[0]?.text).toMatch(
      /só atendo pedidos de gás de cozinha/,
    );
    expect(ids(result.replies[0])).toContain('human');
    expect(result.draft.misunderstandings).toBe(1);
  });

  it('na segunda vez seguida, passa para o atendente', async () => {
    const { ctx, asking } = await newCustomerAsking();
    const once = await runTurn(asking, offTopic(), ctx);

    const twice = await runTurn(once, offTopic(), ctx);

    expect(twice.step).toBe('closed');
    expect(twice.events).toEqual([
      { type: 'handoff', reason: 'assunto fora de gás' },
    ]);
  });

  it('"other" com dados úteis não é fora do assunto', async () => {
    const { ctx, asking } = await newCustomerAsking();

    const result = await runTurn(
      asking,
      said({ intent: 'other', productSizeKg: 13 }),
      ctx,
    );

    expect(result.replies[0]?.text).not.toMatch(/só atendo pedidos de gás/);
    expect(result.draft.item?.description).toBe('GLP 13KG');
  });

  it('no resumo, repete o resumo', async () => {
    const { ctx } = setup();
    const summary = await runTurn(start, said({ intent: 'repeat_last' }), ctx);

    const result = await runTurn(summary, offTopic(), ctx);

    expect(result.step).toBe('confirming');
    expect(result.replies[0]?.text).toMatch(/só atendo pedidos de gás/);
    expect(ids(result.replies[0])).toEqual(['confirm', 'change', 'cancel']);
  });

  it('na primeira mensagem, avisa e segue com a identificação', async () => {
    const { ctx } = setup(NEW_PHONE);

    const result = await runTurn(start, offTopic(), ctx);

    expect(result.step).toBe('collecting');
    expect(result.replies[0]?.text).toMatch(/^Eu só atendo pedidos de gás/);
    expect(result.replies[0]?.text).toMatch(/Vou anotar seu pedido/);
  });

  it('depois da venda, "obrigado" não recebe a resposta de fora do assunto', async () => {
    const { ctx } = setup();
    const { sale } = await sold(ctx);

    const result = await runTurn(sale, offTopic(), ctx);

    expect(result.replies[0]?.text).not.toMatch(/só atendo pedidos de gás/);
    expect(result.replies[0]?.text).toMatch(/já está registrado/);
  });
});
