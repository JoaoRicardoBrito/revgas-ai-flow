/** Cronômetro do pedido (issue #17). Só funções puras, para testar. */

export interface OrderTimer {
  /** `performance` não serve: o valor é comparado entre renderizações. */
  startedAt: number;
  /** Null até a primeira resposta do servidor. */
  conversationId: string | null;
  phase: 'running' | 'sold' | 'stopped';
  stoppedAt: number | null;
}

export interface TurnAnswer {
  conversationId: string;
  step: string;
  silenced: boolean;
}

/** Ao enviar: o relógio de um pedido novo já começa antes da resposta. */
export function onSend(timer: OrderTimer | undefined, now: number): OrderTimer {
  if (timer?.phase === 'running') return timer;
  return {
    startedAt: now,
    conversationId: null,
    phase: 'running',
    stoppedAt: null,
  };
}

/**
 * Ao receber a resposta. `previous` é o cronômetro de antes do envio: depois
 * da venda (ou do atendente), mensagens da mesma conversa não o reiniciam.
 */
export function onAnswer(
  previous: OrderTimer | undefined,
  answer: TurnAnswer,
  sentAt: number,
  now: number,
): OrderTimer {
  const same = previous?.conversationId === answer.conversationId;
  if (previous && same && previous.phase !== 'running') return previous;

  const startedAt = previous && same ? previous.startedAt : sentAt;
  const sold = ['sale_created', 'dispatched', 'delivered'].includes(
    answer.step,
  );
  const stopped = !sold && (answer.silenced || answer.step === 'closed');
  return {
    startedAt,
    conversationId: answer.conversationId,
    phase: sold ? 'sold' : stopped ? 'stopped' : 'running',
    stoppedAt: sold || stopped ? now : null,
  };
}

/** `0,8 s`, `42,0 s`, `3 min 05 s`. */
export function formatDuration(ms: number): string {
  const tenths = Math.round(ms / 100);
  if (tenths < 600) return `${(tenths / 10).toFixed(1).replace('.', ',')} s`;
  const seconds = Math.round(ms / 1000);
  const rest = String(seconds % 60).padStart(2, '0');
  return `${Math.floor(seconds / 60)} min ${rest} s`;
}

/** Frase da comparação com o atendimento de hoje. */
export function compare(ms: number, baselineMs: number): string {
  const percent = Math.round((Math.abs(baselineMs - ms) / baselineMs) * 100);
  if (ms === baselineMs) return 'o mesmo tempo de hoje';
  const word = ms < baselineMs ? 'menos' : 'mais';
  return `${percent}% ${word} que os ${formatDuration(baselineMs)} de hoje`;
}

/**
 * Onde o tempo foi gasto. O que não é LLM nem RevGás é, principalmente, o
 * cliente lendo e respondendo.
 */
export function stages(order: {
  totalMs: number;
  llmMs: number;
  revgasMs: number;
}) {
  const rest = Math.max(0, order.totalMs - order.llmMs - order.revgasMs);
  return [
    { key: 'llm', label: 'LLM', ms: order.llmMs },
    { key: 'revgas', label: 'RevGás', ms: order.revgasMs },
    { key: 'rest', label: 'Cliente e demais', ms: rest },
  ];
}

/** Painel de chegadas: `01:12,3` (mm:ss,d). Sempre o mesmo número de dígitos. */
export function formatClock(ms: number): string {
  const tenths = Math.max(0, Math.floor(ms / 100));
  const minutes = Math.min(99, Math.floor(tenths / 600));
  const seconds = Math.floor((tenths % 600) / 10);
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${tenths % 10}`;
}

/** `−3:12` abaixo de hoje, `+0:12` acima. Sinal de menos tipográfico. */
export function formatDiff(ms: number, baselineMs: number): string {
  const diff = Math.round((ms - baselineMs) / 1000);
  const abs = Math.abs(diff);
  const sign = diff < 0 ? '−' : '+';
  return `${sign}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, '0')}`;
}

/** Quando a conversa entrou em cada etapa, visto pela tela. */
export interface StepMark {
  step: string;
  at: number;
}

/** Registra a etapa da resposta; repetir a mesma etapa não marca de novo. */
export function markStep(
  marks: StepMark[],
  step: string,
  at: number,
): StepMark[] {
  return marks.at(-1)?.step === step ? marks : [...marks, { step, at }];
}

const STAGES = [
  { key: 'identifying', label: 'Identificação' },
  { key: 'collecting', label: 'Coleta' },
  { key: 'confirming', label: 'Confirmação' },
] as const;

const SOLD_STEPS = ['sale_created', 'dispatched', 'delivered'];

export interface StageTime {
  key: string;
  label: string;
  /** Null: a conversa não passou por essa etapa (ainda). */
  ms: number | null;
}

/**
 * Tempo em cada etapa até a venda. `end` é o agora (relógio rodando) ou o
 * instante em que parou. "Venda criada" traz o tempo total até a venda.
 */
export function stageTimes(
  marks: StepMark[],
  startedAt: number,
  end: number,
): StageTime[] {
  const soldAt = marks.find((m) => SOLD_STEPS.includes(m.step))?.at ?? null;
  const limit = soldAt ?? end;
  const totals = new Map<string, number>();
  marks.forEach((mark, i) => {
    if (mark.at >= limit) return;
    const until = Math.min(marks[i + 1]?.at ?? end, limit);
    totals.set(mark.step, (totals.get(mark.step) ?? 0) + until - mark.at);
  });
  return [
    ...STAGES.map((s) => ({ ...s, ms: totals.get(s.key) ?? null })),
    {
      key: 'sale',
      label: 'Venda criada',
      ms: soldAt === null ? null : soldAt - startedAt,
    },
  ];
}
