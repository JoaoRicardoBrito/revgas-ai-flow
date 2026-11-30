import { describe, expect, it } from 'vitest';
import {
  compare,
  formatClock,
  formatDiff,
  formatDuration,
  markStep,
  onAnswer,
  onSend,
  stageTimes,
  stages,
} from './timing';

const answer = (step: string, conversationId = 'a') => ({
  conversationId,
  step,
  silenced: false,
});

describe('cronômetro do pedido (issue #17)', () => {
  it('conta da primeira mensagem até a venda', () => {
    const first = onAnswer(undefined, answer('confirming'), 1000, 1500);
    expect(first).toMatchObject({ startedAt: 1000, phase: 'running' });
    expect(onSend(first, 9000)).toBe(first);

    const sold = onAnswer(first, answer('sale_created'), 9000, 9400);
    expect(sold).toMatchObject({
      startedAt: 1000,
      phase: 'sold',
      stoppedAt: 9400,
    });
  });

  it('mensagem depois da venda não reinicia; outra conversa sim', () => {
    const sold = onAnswer(undefined, answer('sale_created'), 0, 400);

    expect(onAnswer(sold, answer('closed'), 5000, 5100)).toBe(sold);
    expect(onAnswer(sold, answer('confirming', 'b'), 6000, 6100)).toMatchObject(
      { startedAt: 6000, phase: 'running' },
    );
  });

  it('para sem venda quando a conversa vai para o atendente', () => {
    const stopped = onAnswer(undefined, answer('closed'), 0, 300);
    expect(stopped).toMatchObject({ phase: 'stopped', stoppedAt: 300 });
  });

  it('sessão expirada recomeça a contagem', () => {
    const first = onAnswer(undefined, answer('confirming'), 0, 100);
    const next = onAnswer(first, answer('confirming', 'b'), 9000, 9100);
    expect(next.startedAt).toBe(9000);
  });

  it('formata, compara com hoje e separa as etapas', () => {
    expect(formatDuration(820)).toBe('0,8 s');
    expect(formatDuration(185_000)).toBe('3 min 05 s');
    expect(formatDuration(59_990)).toBe('1 min 00 s');
    expect(compare(30_000, 300_000)).toBe(
      '90% menos que os 5 min 00 s de hoje',
    );
    expect(compare(360_000, 300_000)).toBe(
      '20% mais que os 5 min 00 s de hoje',
    );
    expect(
      stages({ totalMs: 1000, llmMs: 200, revgasMs: 300 }).map((s) => s.ms),
    ).toEqual([200, 300, 500]);
  });
});

describe('painel de chegadas', () => {
  it('mostra mm:ss,d com largura fixa', () => {
    expect(formatClock(0)).toBe('00:00,0');
    expect(formatClock(72_349)).toBe('01:12,3');
    expect(formatClock(-5)).toBe('00:00,0');
  });

  it('diferença para os 5 minutos de hoje', () => {
    expect(formatDiff(108_000, 300_000)).toBe('−3:12');
    expect(formatDiff(312_000, 300_000)).toBe('+0:12');
  });
});

describe('tempo por etapa', () => {
  it('soma o tempo de cada etapa até a venda', () => {
    let marks = markStep([], 'identifying', 0);
    marks = markStep(marks, 'collecting', 2_000);
    marks = markStep(marks, 'collecting', 5_000);
    marks = markStep(marks, 'confirming', 9_000);
    marks = markStep(marks, 'sale_created', 12_000);
    expect(marks).toHaveLength(4);
    expect(stageTimes(marks, 0, 20_000).map((s) => s.ms)).toEqual([
      2_000, 7_000, 3_000, 12_000,
    ]);
  });

  it('etapa pulada fica sem tempo; a atual conta até agora', () => {
    const marks = [
      { step: 'identifying', at: 0 },
      { step: 'confirming', at: 1_000 },
    ];
    expect(stageTimes(marks, 0, 4_000).map((s) => s.ms)).toEqual([
      1_000,
      null,
      3_000,
      null,
    ]);
  });
});
