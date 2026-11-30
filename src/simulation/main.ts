/* oxlint-disable no-console -- o terminal é a saída do simulador */
/**
 * Simulador de pedidos em lote: roda centenas de conversas com clientes
 * fictícios contra o núcleo real da conversa, com a RevGás simulada e o
 * banco em memória. Nada sai da máquina, exceto no modo --groq.
 *
 *   npm run simulate                      # 120 pedidos, LLM roteirizado
 *   npm run simulate -- --pedidos 300 --semente 7
 *   npm run simulate -- --groq --pedidos 30   # texto vai ao Groq de verdade
 *
 * Opções: --pedidos N, --semente N, --groq, --saida <arquivo.md>,
 * --latencia-api <ms por requisição>, --latencia-llm <ms por chamada>.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ConversationService } from '../conversation/conversation.service.js';
import { DEMO_DELIVERY_ESTIMATE } from '../conversation/handlers/questions.js';
import { fakeRevgas } from '../conversation/testing.js';
import { ConversationStore } from '../database/conversation.store.js';
import { connectDatabase } from '../database/database.js';
import {
  GROQ_DEFAULT_MODEL,
  GroqLlmClient,
} from '../llm/groq/groq-llm-client.js';
import { MessageExtractor } from '../llm/message-extractor.js';
import { Customer, type SimEnv } from './customer.js';
import { SimulatedLlm } from './llm.js';
import { buildReport, printSummary, type OrderResult } from './report.js';
import { Rng } from './rng.js';
import {
  addRecurringCustomer,
  AMPLE_STOCK,
  randomPersona,
  SCENARIOS,
  type Outcome,
} from './scenarios.js';

const TTL_MS = 30 * 60_000;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      pedidos: { type: 'string', default: '120' },
      semente: { type: 'string', default: '1' },
      groq: { type: 'boolean', default: false },
      saida: { type: 'string' },
      'latencia-api': { type: 'string', default: '300' },
      'latencia-llm': { type: 'string', default: '800' },
    },
  });
  const orders = Number(values.pedidos);
  const seed = Number(values.semente);
  if (!Number.isInteger(orders) || orders < 1) {
    throw new Error('--pedidos precisa ser um inteiro positivo');
  }

  const groq = values.groq ? groqClient() : null;
  const llm = new SimulatedLlm(groq?.client ?? null);
  const connection = await connectDatabase(); // PGlite em memória, sempre.
  const store = new ConversationStore(connection.db);
  // Cache do catálogo como em produção (120 s).
  const { fake, revgas, catalog } = fakeRevgas({ ttlMs: 120_000 });
  for (const [id, quantity] of Object.entries(AMPLE_STOCK)) {
    fake.setStock(Number(id), quantity);
  }
  const service = new ConversationService(
    store,
    new MessageExtractor(llm),
    revgas,
    catalog,
    {
      ttlMs: TTL_MS,
      pixDemo: true,
      duplicateWindowMinutes: 10,
      deliveryEstimate: DEMO_DELIVERY_ESTIMATE,
    },
  );
  const rng = new Rng(seed);
  const env: SimEnv = {
    service,
    store,
    fake,
    catalog,
    llm,
    rng,
    apiLatencyMs: Number(values['latencia-api']),
    llmLatencyMs: Number(values['latencia-llm']),
    realLlm: groq !== null,
  };

  console.log(
    `Simulando ${orders} pedidos (semente ${seed}, LLM ${groq ? `Groq ${groq.model}` : 'roteirizado'})...`,
  );
  const started = performance.now();
  const results: OrderResult[] = [];
  // Os pedidos chegam espalhados ao longo do dia (relógio virtual).
  let arrival = Date.now();
  for (let i = 0; i < orders; i++) {
    arrival += rng.between(1, 6) * 60_000;
    const scenario = rng.weighted(SCENARIOS);
    const phone = `5586${String(90_000_000 + i).padStart(9, '0')}`;
    const persona = randomPersona(rng, phone, scenario);
    if (scenario.kind === 'recorrente') {
      addRecurringCustomer(fake, rng, persona, 50_000 + i);
    }
    const customer = new Customer(env, persona, new Date(arrival));
    let error: string | null = null;
    try {
      await scenario.run(customer, env);
    } catch (e) {
      error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    }
    results.push({
      index: i + 1,
      scenario,
      customer,
      error,
      diverged: error?.startsWith('Divergence') ?? false,
      outcome: 'em andamento',
    });
    if ((i + 1) % 25 === 0) console.log(`  ${i + 1}/${orders}`);
  }

  // Quem parou de responder vira abandono, como o expirador faz em produção.
  await service.expireIdle(new Date(arrival + 2 * TTL_MS));
  for (const result of results) {
    result.outcome = await outcomeOf(result, store);
  }

  // Só as vendas criadas nesta rodada (o histórico do seed tem outros IDs).
  const sales = fake.sales.filter((s) => s.id >= 1000 && s.id < 5_000_000);
  const report = buildReport({
    results,
    seed,
    llm,
    groqModel: groq?.model ?? null,
    apiLatencyMs: env.apiLatencyMs,
    llmLatencyMs: env.llmLatencyMs,
    sales,
    realSeconds: (performance.now() - started) / 1000,
  });
  const file = resolve(
    values.saida ??
      `relatorios/simulacao-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.md`,
  );
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, report.markdown);
  printSummary(report);
  console.log(`\nRelatório completo: ${file}`);
  await connection.close();
}

async function outcomeOf(
  result: OrderResult,
  store: ConversationStore,
): Promise<Outcome> {
  if (result.error && !result.diverged) return 'erro';
  const id = result.customer.conversationId;
  const metrics = id ? await store.getMetrics(id) : undefined;
  const fromMetrics: Record<string, Outcome> = {
    sale_created: 'venda',
    handed_off: 'atendente',
    canceled: 'cancelado',
    abandoned: 'abandono',
    in_progress: 'em andamento',
  };
  const outcome = metrics
    ? (fromMetrics[metrics.outcome] ?? 'em andamento')
    : 'em andamento';
  if (result.diverged && !result.scenario.expected.includes(outcome)) {
    return 'desvio';
  }
  return outcome;
}

/** Só a chave e o modelo do Groq saem do .env; banco e RevGás nunca. */
function groqClient(): { client: GroqLlmClient; model: string } {
  try {
    process.loadEnvFile('.env');
  } catch {
    // Sem .env: vale o que estiver no ambiente.
  }
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new Error('--groq precisa de GROQ_API_KEY no .env');
  const model = process.env.GROQ_MODEL || GROQ_DEFAULT_MODEL;
  return { client: new GroqLlmClient({ apiKey, model }), model };
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
