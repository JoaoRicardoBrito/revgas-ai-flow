import { useEffect, useState } from 'react';
import type { OrderTiming } from './api';
import { formatClock, type OrderTimer } from './timing';

export type Phase = 'idle' | OrderTimer['phase'];

/** Tempo do pedido: relógio da tela, trocado pelo do servidor na venda. */
export function useElapsed(
  timer: OrderTimer | undefined,
  order: OrderTiming | undefined,
) {
  const [now, setNow] = useState(() => Date.now());
  const running = timer?.phase === 'running';

  useEffect(() => {
    if (!running) return undefined;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(tick);
  }, [running]);

  const measured = timer?.phase === 'sold' ? (order?.totalMs ?? null) : null;
  const end = timer?.stoppedAt ?? now;
  const elapsed = timer ? (measured ?? Math.max(0, end - timer.startedAt)) : 0;
  const phase: Phase = timer?.phase ?? 'idle';
  return { elapsed, end, phase };
}

const STATUS: Record<Phase, string> = {
  idle: 'O relógio começa no primeiro oi',
  running: 'Pedido em andamento',
  sold: 'Venda criada',
  stopped: 'Parado sem venda',
};

/**
 * Painel de chegadas. Os dígitos viram (split-flap) só quando o relógio
 * começa ou para; enquanto roda, só trocam.
 */
export function Stopwatch({
  elapsed,
  phase,
  compact = false,
}: {
  elapsed: number;
  phase: Phase;
  compact?: boolean;
}) {
  /** Só dígitos, dois-pontos e vírgula: dividir por caractere é seguro. */
  const chars = formatClock(elapsed).split('');

  return (
    <div className={`stopwatch phase-${phase} ${compact ? 'compact' : ''}`}>
      <p className="status">
        <span className="status-mark" aria-hidden="true" />
        {STATUS[phase]}
      </p>
      <p className="digits" role="timer" aria-label="Tempo do pedido">
        {/* A chave troca na mudança de fase: remonta e anima uma vez. */}
        <span key={phase} className={phase === 'idle' ? '' : 'flap'}>
          {chars.map((c, i) => (
            <span
              key={i}
              className={/\d/.test(c) ? 'cell' : 'sep'}
              style={{ animationDelay: `${i * 25}ms, 0ms` }}
            >
              {c}
            </span>
          ))}
        </span>
      </p>
    </div>
  );
}
