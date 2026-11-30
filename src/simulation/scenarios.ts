/**
 * Cenários de pedido. Cada um é um tipo de cliente com um comportamento;
 * o peso diz quanto ele aparece numa rodada. `expected` lista os finais
 * aceitáveis: outro final é um problema e entra no relatório.
 */
import { SEED } from '../revgas/fake/seed.js';
import type { FakeRevgasApi } from '../revgas/fake/fake-revgas-api.js';
import { DEMO_PRICES_BY_KG } from '../conversation/catalog.js';
import type {
  Customer,
  PaymentCode,
  Persona,
  PersonaAddress,
  SimEnv,
} from './customer.js';
import type { Rng } from './rng.js';

export type Outcome =
  | 'venda'
  | 'atendente'
  | 'cancelado'
  | 'abandono'
  | 'em andamento'
  | 'desvio'
  | 'erro';

export type CustomerKind = 'recorrente' | 'novo';

export interface Scenario {
  id: string;
  label: string;
  weight: number;
  kind: CustomerKind;
  expected: Outcome[];
  run(c: Customer, env: SimEnv): Promise<void>;
}

/** Botão do produto e estoque usados nos cenários de falta. */
const P45 = SEED.products.p45;
export const AMPLE_STOCK = { 10: 1000, 11: 200, 12: 50 } as const;

function setStock(env: SimEnv, productId: number, quantity: number): void {
  env.fake.setStock(productId, quantity);
  env.catalog.invalidate();
}

/** Recorrente abre a conversa; o bot já oferece o último pedido. */
async function greet(c: Customer, env: SimEnv): Promise<void> {
  const text = env.rng.pick(['oi', 'boa tarde', 'bom dia', 'olá']);
  await c.say(text, { intent: 'greeting' });
}

export const SCENARIOS: Scenario[] = [
  // ---- Cliente recorrente ------------------------------------------------
  {
    id: 'recorrente-mesmo-de-sempre',
    label: 'Recorrente: "o mesmo de sempre"',
    weight: 12,
    kind: 'recorrente',
    expected: ['venda'],
    async run(c, env) {
      if (env.rng.chance(0.5)) {
        await c.say(
          env.rng.pick(['o mesmo de sempre', 'oi, manda o de sempre']),
          { intent: 'repeat_last' },
        );
      } else {
        await greet(c, env);
      }
      await c.fillMissing();
      await c.confirm();
    },
  },
  {
    id: 'recorrente-so-botoes',
    label: 'Recorrente com o LLM fora do ar (só botões)',
    weight: 5,
    kind: 'recorrente',
    expected: ['venda'],
    async run(c) {
      await c.sayWithLlmDown('oi, quero o gás');
      await c.confirm();
    },
  },
  {
    id: 'recorrente-troca-pagamento',
    label: 'Recorrente troca a forma de pagamento no resumo',
    weight: 6,
    kind: 'recorrente',
    expected: ['venda'],
    async run(c, env) {
      await greet(c, env);
      await c.tap('change');
      await c.tap('change:payment');
      await c.answer('payment');
      await c.fillMissing();
      await c.confirm();
    },
  },
  {
    id: 'recorrente-outro-produto',
    label: 'Recorrente pede outro tamanho e quantidade',
    weight: 5,
    kind: 'recorrente',
    expected: ['venda'],
    async run(c) {
      const { kg, quantity } = c.persona;
      await c.say(`oi, hoje quero ${quantity} de ${kg}kg`, {
        productSizeKg: kg,
        quantity,
      });
      await c.fillMissing();
      await c.confirm();
    },
  },
  {
    id: 'recorrente-outro-endereco',
    label: 'Recorrente manda para outro endereço',
    weight: 4,
    kind: 'recorrente',
    expected: ['venda'],
    async run(c) {
      const a = c.persona.address;
      await c.say(
        `manda um de 13 pro meu trabalho: ${a.street}, ${a.number}, ${a.neighborhood}`,
        {
          productSizeKg: 13,
          address: { ...a, complement: null, landmark: null },
        },
      );
      await c.fillMissing();
      await c.confirm();
    },
  },
  {
    id: 'recorrente-cancela-depois',
    label: 'Recorrente confirma e cancela depois',
    weight: 4,
    kind: 'recorrente',
    expected: ['cancelado'],
    async run(c, env) {
      await greet(c, env);
      await c.confirm();
      c.idle(env.rng.between(60, 300));
      await c.say(
        env.rng.pick([
          'quero cancelar, comprei em outro lugar',
          'cancela o pedido por favor',
        ]),
        { intent: 'cancel' },
      );
      await c.tap('cancel_motive:');
    },
  },
  {
    id: 'recorrente-sem-estoque',
    label: 'Sem estoque: pede 5 de 45 kg, só há 3',
    weight: 4,
    kind: 'recorrente',
    expected: ['venda'],
    async run(c, env) {
      setStock(env, P45, 3);
      try {
        await c.say('quero 5 botijões de 45kg', {
          productSizeKg: 45,
          quantity: 5,
        });
        await c.say('então manda 3 de 45', { productSizeKg: 45, quantity: 3 });
        await c.fillMissing();
        await c.confirm();
      } finally {
        setStock(env, P45, AMPLE_STOCK[P45]);
      }
    },
  },
  {
    id: 'recorrente-produto-acabou',
    label: 'Produto acabou: troca por outro',
    weight: 3,
    kind: 'recorrente',
    expected: ['venda'],
    async run(c, env) {
      setStock(env, P45, 0);
      try {
        await c.say('tem gás de 45? quero um', { productSizeKg: 45 });
        // O bot oferece outro botijão ou, para recorrente, o pedido de sempre.
        if (c.step === 'collecting')
          await c.tap(`product:${SEED.products.p13}`);
        await c.fillMissing();
        await c.confirm();
      } finally {
        setStock(env, P45, AMPLE_STOCK[P45]);
      }
    },
  },

  // ---- Cliente novo ------------------------------------------------------
  {
    id: 'novo-tudo-numa-mensagem',
    label: 'Novo: manda tudo numa mensagem',
    weight: 10,
    kind: 'novo',
    expected: ['venda'],
    async run(c) {
      const { text, x } = c.fullOrderPhrase();
      await c.say(text, x);
      await c.fillMissing(true);
      await c.confirm();
    },
  },
  {
    id: 'novo-passo-a-passo',
    label: 'Novo: responde uma coisa por vez',
    weight: 8,
    kind: 'novo',
    expected: ['venda'],
    async run(c, env) {
      await c.say(env.rng.pick(['oi', 'boa noite', 'quero pedir gás']), {
        intent: 'greeting',
      });
      await c.fillMissing();
      await c.confirm();
    },
  },
  {
    id: 'novo-nao-sabe-endereco',
    label: 'Novo não sabe o endereço: manda a localização',
    weight: 5,
    kind: 'novo',
    expected: ['venda'],
    async run(c, env) {
      const product = c.phrase('product');
      await c.say(product.text, product.x);
      await c.say('não sei o nome da rua, me mudei faz pouco tempo', {
        intent: 'unknown_address',
      });
      c.questionAnswered = /localização/.test(c.lastText);
      if (c.step !== 'collecting') return;
      await c.shareLocation();
      c.idle(env.rng.between(40, 120)); // Pergunta ao vizinho.
      await c.fillMissing();
      await c.confirm();
    },
  },
  {
    id: 'novo-sem-endereco-nenhum',
    label: 'Novo não sabe o endereço e não manda localização',
    weight: 3,
    kind: 'novo',
    expected: ['atendente'],
    async run(c) {
      await c.say('quero um gás de 13', { productSizeKg: 13 });
      await c.say('não sei o endereço', { intent: 'unknown_address' });
      c.questionAnswered = /localização/.test(c.lastText);
      if (c.step === 'collecting') {
        await c.say('não sei mesmo, é perto do mercadinho', {
          intent: 'unknown_address',
          address: {
            street: null,
            number: null,
            neighborhood: null,
            complement: null,
            landmark: 'perto do mercadinho',
          },
        });
      }
      if (c.has('human')) await c.tap('human');
    },
  },
  {
    id: 'novo-dinheiro-troco',
    label: 'Novo paga em dinheiro e pede troco',
    weight: 4,
    kind: 'novo',
    expected: ['venda'],
    async run(c) {
      const { text, x } = c.fullOrderPhrase();
      await c.say(text, x);
      await c.fillMissing(true);
      await c.confirm();
    },
  },
  {
    id: 'novo-pagamento-recusado',
    label: 'Pagamento recusado: troca para Pix',
    weight: 5,
    kind: 'novo',
    expected: ['venda'],
    async run(c, env) {
      const { text, x } = c.fullOrderPhrase();
      await c.say(text, x);
      await c.fillMissing(true);
      env.fake.declinePayment(1);
      await c.confirm();
      if (c.step === 'sale_created') return;
      c.persona.payment = 'PIX';
      c.persona.changeFor = null;
      await c.fillMissing();
      await c.confirm();
    },
  },
  {
    id: 'novo-desiste-no-resumo',
    label: 'Novo desiste no resumo',
    weight: 3,
    kind: 'novo',
    expected: ['cancelado'],
    async run(c) {
      const { text, x } = c.fullOrderPhrase();
      await c.say(text, x);
      await c.fillMissing(true);
      await c.tap('cancel');
    },
  },
  {
    id: 'novo-abandona',
    label: 'Novo para de responder no meio',
    weight: 4,
    kind: 'novo',
    expected: ['abandono'],
    async run(c, env) {
      const product = c.phrase('product');
      await c.say(product.text, product.x);
      if (env.rng.chance(0.5)) await c.answer('address');
      // E some.
    },
  },

  // ---- Perguntas e desvios ------------------------------------------------
  {
    id: 'pergunta-modelos',
    label: 'Pergunta quais botijões existem antes de pedir',
    weight: 6,
    kind: 'novo',
    expected: ['venda'],
    async run(c, env) {
      await c.say(
        env.rng.pick([
          'quais botijões vocês têm?',
          'que tamanhos de gás tem?',
          'vocês têm quais modelos de botijão?',
        ]),
        { intent: 'ask_products' },
      );
      c.questionAnswered =
        /13\s?kg/i.test(c.lastScreen) && /45\s?kg/i.test(c.lastScreen);
      await c.fillMissing();
      await c.confirm();
    },
  },
  {
    id: 'pergunta-prazo',
    label: 'Pergunta quanto tempo demora a entrega',
    weight: 6,
    kind: 'recorrente',
    expected: ['venda'],
    async run(c, env) {
      await c.say(
        env.rng.pick([
          'quanto tempo demora pra chegar?',
          'em quanto tempo vocês entregam?',
          'demora muito a entrega hoje?',
        ]),
        { intent: 'ask_delivery_time' },
      );
      c.questionAnswered = /\bminutos?\b|\bhoras?\b|\bmin\b/i.test(c.lastText);
      await c.fillMissing();
      await c.confirm();
    },
  },
  {
    id: 'pergunta-preco',
    label: 'Pergunta o preço antes de pedir',
    weight: 4,
    kind: 'novo',
    expected: ['venda'],
    async run(c, env) {
      const kg = c.persona.kg;
      await c.say(
        env.rng.pick([`quanto tá o gás de ${kg}?`, `qual o preço do P${kg}?`]),
        { intent: 'ask_price', productSizeKg: kg },
      );
      c.questionAnswered = /R\$/.test(c.lastScreen);
      await c.fillMissing();
      await c.confirm();
    },
  },
  {
    id: 'fora-do-assunto',
    label: 'Pergunta de outro assunto e depois pede gás',
    weight: 3,
    kind: 'novo',
    expected: ['venda'],
    async run(c, env) {
      await c.say(
        env.rng.pick([
          'vocês vendem água mineral?',
          'tem carvão aí?',
          'vocês consertam fogão?',
        ]),
        { intent: 'other' },
      );
      await c.fillMissing();
      await c.confirm();
    },
  },
  {
    id: 'audio',
    label: 'Manda áudio e depois escreve',
    weight: 2,
    kind: 'recorrente',
    expected: ['venda'],
    async run(c) {
      await c.sendMedia('audio');
      await c.fillMissing();
      await c.confirm();
    },
  },
  {
    id: 'pede-atendente',
    label: 'Pede para falar com uma pessoa',
    weight: 4,
    kind: 'novo',
    expected: ['atendente'],
    async run(c, env) {
      await c.say('oi', { intent: 'greeting' });
      await c.say(
        env.rng.pick([
          'quero falar com um atendente',
          'tem alguém de verdade aí?',
          'me passa pra uma pessoa',
        ]),
        { intent: 'human' },
      );
    },
  },
  {
    id: 'reclamacao',
    label: 'Reclamação de pedido anterior',
    weight: 3,
    kind: 'recorrente',
    expected: ['atendente'],
    async run(c, env) {
      await c.say(
        env.rng.pick([
          'o gás de ontem veio vazando!',
          'pedi ontem e até agora nada',
          'me cobraram errado no último pedido',
        ]),
        { intent: 'complaint' },
      );
    },
  },
];

// ---- Clientes fictícios --------------------------------------------------

const FIRST_NAMES = [
  'Ana',
  'Bruno',
  'Carla',
  'Diego',
  'Elaine',
  'Fábio',
  'Gabriela',
  'Hugo',
  'Iara',
  'João',
  'Karina',
  'Lucas',
  'Marta',
  'Nilson',
  'Olga',
  'Paulo',
  'Raquel',
  'Sérgio',
  'Tânia',
  'Vítor',
];
const LAST_NAMES = [
  'Silva',
  'Souza',
  'Oliveira',
  'Lima',
  'Pereira',
  'Costa',
  'Rodrigues',
  'Almeida',
  'Nascimento',
  'Carvalho',
];
const STREETS = [
  'Rua das Acácias',
  'Rua Sete de Setembro',
  'Avenida Central',
  'Rua São Pedro',
  'Rua do Sol',
  'Travessa Boa Vista',
  'Rua Projetada 3',
  'Avenida das Palmeiras',
  'Rua Nova',
  'Rua da Paz',
];
const NEIGHBORHOODS = [
  'Centro',
  'Fátima',
  'Jóquei',
  'Ilhotas',
  'Dirceu',
  'Mocambinho',
  'São Cristóvão',
  'Horto',
  'Piçarra',
  'Cabral',
];

function randomAddress(rng: Rng): PersonaAddress {
  return {
    street: rng.pick(STREETS),
    number: String(rng.int(10, 2500)),
    neighborhood: rng.pick(NEIGHBORHOODS),
  };
}

function randomPayment(rng: Rng): PaymentCode {
  return rng.weighted([
    { code: 'PIX' as const, weight: 40 },
    { code: 'MONEY' as const, weight: 25 },
    { code: 'CARTAO_DE_CREDITO' as const, weight: 20 },
    { code: 'CARTAO_DE_DEBITO' as const, weight: 15 },
  ]).code;
}

export function randomPersona(
  rng: Rng,
  phone: string,
  scenario: Scenario,
): Persona {
  const kg = rng.weighted([
    { kg: 13 as const, weight: 80 },
    { kg: 20 as const, weight: 12 },
    { kg: 45 as const, weight: 8 },
  ]).kg;
  let payment = randomPayment(rng);
  let changeFor: number | null = null;
  if (scenario.id === 'novo-dinheiro-troco') payment = 'MONEY';
  if (scenario.id === 'novo-pagamento-recusado') {
    payment = rng.pick(['CARTAO_DE_CREDITO', 'CARTAO_DE_DEBITO'] as const);
  }
  if (payment === 'MONEY' && rng.chance(0.6)) {
    changeFor = rng.pick([50, 100, 150, 200]);
    const price = DEMO_PRICES_BY_KG[kg] ?? 0;
    if (changeFor < price) changeFor = Math.ceil(price / 50) * 50 + 50;
  }
  return {
    phone,
    name: `${rng.pick(FIRST_NAMES)} ${rng.pick(LAST_NAMES)}`,
    kg,
    quantity:
      scenario.id === 'recorrente-outro-produto'
        ? rng.int(2, 3)
        : rng.chance(0.08)
          ? 2
          : 1,
    address: randomAddress(rng),
    payment,
    changeFor,
    prefersButtons: rng.chance(0.5),
  };
}

/**
 * Cadastra um cliente recorrente no fake, com uma venda entregue há alguns
 * dias. O endereço do perfil vira o "de sempre"; o cenário de outro
 * endereço usa um diferente.
 */
export function addRecurringCustomer(
  fake: FakeRevgasApi,
  rng: Rng,
  persona: Persona,
  id: number,
): void {
  const template = fake.customers.find(
    (c) => c.id === SEED.recurringCustomer.id,
  );
  const lastSale = fake.sales.find((s) => s.id === SEED.lastSaleOfRecurring);
  if (!template || !lastSale) throw new Error('Seed do fake mudou');
  const home = randomAddress(rng);
  const daysAgo = rng.int(7, 60);
  const at = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
  const lastPayment = randomPayment(rng);
  const kg = rng.weighted([
    { kg: 13, weight: 85 },
    { kg: 20, weight: 10 },
    { kg: 45, weight: 5 },
  ]).kg;
  const productId = { 13: 10, 20: 11, 45: 12 }[kg] ?? 10;
  const price = DEMO_PRICES_BY_KG[kg] ?? 120;

  fake.customers.push({
    ...structuredClone(template),
    id,
    name: persona.name,
    phones: [persona.phone],
    cpf: null,
    location: home.street,
    number: home.number,
    neighborhood: home.neighborhood,
    complement: null,
    landmark: null,
    last_sale: at,
    credit_limit: null,
    tag_description: null,
  });
  fake.sales.push({
    ...structuredClone(lastSale),
    id: id * 100,
    customer_id: id,
    customer_name: persona.name,
    location: home.street,
    number: home.number,
    neighborhood: home.neighborhood,
    complement: null,
    landmark: null,
    total: price,
    products: [
      {
        id: id * 100,
        product_id: productId,
        product_description: `GLP ${kg}KG`,
        quantity: 1,
        value: price,
        discount: 0,
      },
    ],
    payments: [{ id: id * 100, payment_type: lastPayment, value: price }],
    logs: [{ id: id * 100, sale_id: id * 100, status: 'OPEN', created_at: at }],
    created_at: at,
    delivered_at: at,
  });
}
