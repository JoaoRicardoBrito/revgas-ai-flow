/* oxlint-disable no-console -- o terminal é a saída do simulador */
/** Relatório da simulação: resumo no terminal e Markdown completo. */
import type { FakeSale } from '../revgas/fake/fake-revgas-api.js';
import type { Customer } from './customer.js';
import { COMPARED_FIELDS, type SimulatedLlm } from './llm.js';
import type { Outcome, Scenario } from './scenarios.js';

export interface OrderResult {
  index: number;
  scenario: Scenario;
  customer: Customer;
  error: string | null;
  diverged: boolean;
  outcome: Outcome;
}

interface ScenarioRow {
  scenario: Scenario;
  count: number;
  asExpected: number;
  outcomes: Map<Outcome, number>;
  avgTurns: number;
  saleMedianS: number | null;
  saleP90S: number | null;
  misunderstood: number;
  offTopicReplies: number;
  questions: { asked: number; answered: number };
}

export interface Report {
  markdown: string;
  rows: ScenarioRow[];
  totals: {
    orders: number;
    asExpected: number;
    outcomes: Map<Outcome, number>;
    saleAvgS: number | null;
    saleMedianS: number | null;
    saleP90S: number | null;
    botPerTurnMs: number;
  };
}

const BASELINE_S = 5 * 60;
const NOT_UNDERSTOOD = /Não entendi/;
const OFF_TOPIC = /Eu só atendo pedidos de gás/;
const PAYMENT_LABELS: Record<string, string> = {
  PIX: 'Pix',
  MONEY: 'Dinheiro',
  CARTAO_DE_CREDITO: 'Cartão de crédito',
  CARTAO_DE_DEBITO: 'Cartão de débito',
};

export function buildReport(input: {
  results: OrderResult[];
  seed: number;
  llm: SimulatedLlm;
  groqModel: string | null;
  apiLatencyMs: number;
  llmLatencyMs: number;
  sales: FakeSale[];
  realSeconds: number;
}): Report {
  const { results } = input;
  const rows = groupByScenario(results);
  const saleTimes = results
    .map((r) => r.customer.saleSeconds)
    .filter((s): s is number => s !== null);
  const turns = results.reduce((sum, r) => sum + r.customer.turns, 0);
  const botMs = results.reduce((sum, r) => sum + r.customer.botMs, 0);
  const totals = {
    orders: results.length,
    asExpected: results.filter(isExpected).length,
    outcomes: countOutcomes(results),
    saleAvgS: average(saleTimes),
    saleMedianS: percentile(saleTimes, 0.5),
    saleP90S: percentile(saleTimes, 0.9),
    botPerTurnMs: turns ? botMs / turns : 0,
  };

  const md: string[] = [];
  md.push(`# Simulação de ${results.length} pedidos`, '');
  md.push(
    `- **Data:** ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    `- **Semente:** ${input.seed} (a mesma semente repete a rodada)`,
    `- **LLM:** ${input.groqModel ? `Groq, ${input.groqModel} (chamadas reais)` : `roteirizado, ${input.llmLatencyMs} ms por chamada`}`,
    `- **RevGás:** simulada, ${input.apiLatencyMs} ms por requisição; banco em memória`,
    `- **Tempo real da rodada:** ${input.realSeconds.toFixed(1)} s`,
    '',
  );

  md.push('## Resumo', '');
  md.push(
    '| Métrica | Valor |',
    '|---|---|',
    `| Pedidos simulados | ${totals.orders} |`,
    `| Terminaram como esperado | ${totals.asExpected} (${pct(totals.asExpected, totals.orders)}) |`,
    ...[...totals.outcomes].map(
      ([o, n]) => `| ${capitalize(o)} | ${n} (${pct(n, totals.orders)}) |`,
    ),
    `| Tempo até a venda: média | ${fmtS(totals.saleAvgS)} |`,
    `| Tempo até a venda: mediana | ${fmtS(totals.saleMedianS)} |`,
    `| Tempo até a venda: 90% dos pedidos em até | ${fmtS(totals.saleP90S)} |`,
    `| Hoje, com atendente | ${fmtS(BASELINE_S)} |`,
    `| Ganho na mediana | ${totals.saleMedianS ? `${Math.round((1 - totals.saleMedianS / BASELINE_S) * 100)}% mais rápido` : '-'} |`,
    `| Tempo do bot por resposta | ${(totals.botPerTurnMs / 1000).toFixed(2)} s |`,
    `| Mensagens do cliente por pedido | ${(turns / Math.max(results.length, 1)).toFixed(1)} |`,
    '',
  );
  md.push(
    'O tempo até a venda vai da primeira mensagem do cliente à resposta que confirma o pedido. Inclui o cliente lendo (1,5 s + 0,03 s por caractere), digitando (cerca de 4 caracteres por segundo) e tocando botões (1,5 a 4 s), mais o tempo do bot.',
    '',
  );

  md.push('## Por cenário', '');
  md.push(
    '| Cenário | Pedidos | Como esperado | Finais | Mensagens | Mediana até a venda | 90% até | "Não entendi" | "Só atendo gás" | Pergunta respondida |',
    '|---|---|---|---|---|---|---|---|---|---|',
  );
  for (const row of rows) {
    md.push(
      `| ${row.scenario.label} | ${row.count} | ${pct(row.asExpected, row.count)} | ${[
        ...row.outcomes,
      ]
        .map(([o, n]) => `${o} ${n}`)
        .join(
          ', ',
        )} | ${row.avgTurns.toFixed(1)} | ${fmtS(row.saleMedianS)} | ${fmtS(row.saleP90S)} | ${row.misunderstood} | ${row.offTopicReplies} | ${row.questions.asked ? `${row.questions.answered}/${row.questions.asked}` : '-'} |`,
    );
  }
  md.push('');

  md.push('## Vendas criadas', '');
  md.push(...distribution('Forma de pagamento', paymentsOf(input.sales)));
  md.push(...distribution('Produto', productsOf(input.sales)));

  if (input.groqModel) {
    md.push('## Precisão do LLM', '');
    md.push(
      'Cada mensagem do cliente tem a extração esperada; aqui, quanto o modelo acertou campo a campo. Na intenção, só conta como erro o que muda o rumo da conversa (repetir, confirmar, negar, cancelar, atendente, reclamação); quantidade vazia vale 1.',
      '',
      '| Campo | Acertos |',
      '|---|---|',
      ...COMPARED_FIELDS.map(
        (f) =>
          `| ${f} | ${input.llm.hits[f]}/${input.llm.checked[f]} (${pct(input.llm.hits[f], input.llm.checked[f])}) |`,
      ),
      '',
      `Espera por limite do plano: ${(input.llm.waitedMs / 1000).toFixed(0)} s (não entra no tempo dos pedidos).`,
      '',
    );
    const mismatches = input.llm.mismatches.slice(0, 25);
    if (mismatches.length) {
      md.push('| Mensagem | Campo | Esperado | Veio |', '|---|---|---|---|');
      for (const m of mismatches) {
        md.push(
          `| ${cell(m.text)} | ${m.field} | ${cell(JSON.stringify(m.expected))} | ${cell(JSON.stringify(m.got))} |`,
        );
      }
      md.push('');
    }
  }

  const problems = results.filter((r) => !isExpected(r));
  md.push('## Problemas', '');
  if (problems.length === 0) {
    md.push('Todos os pedidos terminaram como esperado.', '');
  } else {
    md.push(
      `${problems.length} pedido(s) terminaram diferente do esperado. Até 2 conversas por cenário:`,
      '',
    );
    const shown = new Map<string, number>();
    for (const r of problems) {
      const n = shown.get(r.scenario.id) ?? 0;
      if (n >= 2) continue;
      shown.set(r.scenario.id, n + 1);
      md.push(
        `### Pedido ${r.index}: ${r.scenario.label}`,
        '',
        `Esperado: ${r.scenario.expected.join(' ou ')}. Final: **${r.outcome}**.${r.error ? ` Erro: \`${r.error}\`` : ''}`,
        '',
        '```text',
        ...r.customer.transcript.map(
          (l) =>
            `[${String(l.t).padStart(4)} s] ${l.who === 'cliente' ? 'Cliente' : 'Bot    '}: ${l.text.replace(/\n/g, '\n                 ')}`,
        ),
        '```',
        '',
      );
    }
  }

  md.push('## Exemplos de conversa', '');
  const examples = new Set<string>();
  for (const r of results) {
    if (examples.has(r.scenario.id) || !isExpected(r)) continue;
    examples.add(r.scenario.id);
    md.push(
      `<details><summary>${r.scenario.label} (${r.outcome}${r.customer.saleSeconds ? `, ${fmtS(r.customer.saleSeconds)}` : ''})</summary>`,
      '',
      '```text',
      ...r.customer.transcript.map(
        (l) =>
          `[${String(l.t).padStart(4)} s] ${l.who === 'cliente' ? 'Cliente' : 'Bot    '}: ${l.text.replace(/\n/g, '\n                 ')}`,
      ),
      '```',
      '',
      '</details>',
      '',
    );
  }

  return { markdown: md.join('\n'), rows, totals };
}

export function printSummary(report: Report): void {
  const { totals, rows } = report;
  console.log('');
  console.log(
    `Pedidos: ${totals.orders} | como esperado: ${totals.asExpected} (${pct(totals.asExpected, totals.orders)})`,
  );
  console.log(
    `Finais: ${[...totals.outcomes].map(([o, n]) => `${o} ${n}`).join(', ')}`,
  );
  console.log(
    `Até a venda: mediana ${fmtS(totals.saleMedianS)}, média ${fmtS(totals.saleAvgS)}, 90% em até ${fmtS(totals.saleP90S)} (hoje: ${fmtS(BASELINE_S)})`,
  );
  console.log('');
  console.table(
    rows.map((r) => ({
      cenário: r.scenario.label,
      pedidos: r.count,
      esperado: pct(r.asExpected, r.count),
      mediana: fmtS(r.saleMedianS),
      'não entendi': r.misunderstood,
      'só gás': r.offTopicReplies,
      pergunta: r.questions.asked
        ? `${r.questions.answered}/${r.questions.asked}`
        : '',
    })),
  );
}

function groupByScenario(results: OrderResult[]): ScenarioRow[] {
  const groups = new Map<string, OrderResult[]>();
  for (const r of results) {
    groups.set(r.scenario.id, [...(groups.get(r.scenario.id) ?? []), r]);
  }
  return [...groups.values()]
    .map((group) => {
      const [first] = group;
      if (!first) throw new Error('Grupo vazio');
      const times = group
        .map((r) => r.customer.saleSeconds)
        .filter((s): s is number => s !== null);
      const botLines = group.flatMap((r) =>
        r.customer.transcript.filter((l) => l.who === 'bot'),
      );
      const asked = group.filter((r) => r.customer.questionAnswered !== null);
      return {
        scenario: first.scenario,
        count: group.length,
        asExpected: group.filter(isExpected).length,
        outcomes: countOutcomes(group),
        avgTurns:
          group.reduce((sum, r) => sum + r.customer.turns, 0) / group.length,
        saleMedianS: percentile(times, 0.5),
        saleP90S: percentile(times, 0.9),
        misunderstood: botLines.filter((l) => NOT_UNDERSTOOD.test(l.text))
          .length,
        offTopicReplies: botLines.filter((l) => OFF_TOPIC.test(l.text)).length,
        questions: {
          asked: asked.length,
          answered: asked.filter((r) => r.customer.questionAnswered).length,
        },
      };
    })
    .toSorted((a, b) => b.count - a.count);
}

function isExpected(r: OrderResult): boolean {
  return r.scenario.expected.includes(r.outcome);
}

function countOutcomes(results: OrderResult[]): Map<Outcome, number> {
  const counts = new Map<Outcome, number>();
  for (const r of results)
    counts.set(r.outcome, (counts.get(r.outcome) ?? 0) + 1);
  return new Map([...counts].toSorted((a, b) => b[1] - a[1]));
}

function paymentsOf(sales: FakeSale[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const sale of sales) {
    for (const p of sale.payments) {
      const label = PAYMENT_LABELS[p.payment_type] ?? p.payment_type;
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
  }
  return counts;
}

function productsOf(sales: FakeSale[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const sale of sales) {
    for (const p of sale.products) {
      counts.set(
        p.product_description,
        (counts.get(p.product_description) ?? 0) + p.quantity,
      );
    }
  }
  return counts;
}

function distribution(title: string, counts: Map<string, number>): string[] {
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  return [
    `| ${title} | Quantidade |`,
    '|---|---|',
    ...[...counts]
      .toSorted((a, b) => b[1] - a[1])
      .map(([k, n]) => `| ${k} | ${n} (${pct(n, total)}) |`),
    '',
  ];
}

function average(values: number[]): number | null {
  return values.length
    ? values.reduce((a, b) => a + b, 0) / values.length
    : null;
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].toSorted((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? null;
}

function pct(n: number, total: number): string {
  return total ? `${Math.round((n / total) * 100)}%` : '-';
}

function fmtS(seconds: number | null): string {
  if (seconds === null) return '-';
  const s = Math.round(seconds);
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}
