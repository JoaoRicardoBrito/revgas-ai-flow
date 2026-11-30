import { formatClock, formatDiff } from './timing';
import type { Phase } from './Stopwatch';

/** Régua de 0 a 5:00, com a marca do atendimento de hoje no fim. */
export function ProgressVsToday({
  elapsed,
  phase,
  baselineMs,
}: {
  elapsed: number;
  phase: Phase;
  baselineMs: number;
}) {
  const ratio = Math.min(1, elapsed / baselineMs);
  const beat = phase === 'sold' && elapsed < baselineMs;
  const baseline = formatClock(baselineMs).slice(0, 5);

  return (
    <div className={`progress ${beat ? 'beat' : ''}`}>
      <div
        className="rail"
        role="meter"
        aria-label="Tempo do pedido comparado aos 5 minutos de hoje"
        aria-valuemin={0}
        aria-valuemax={baselineMs / 1000}
        aria-valuenow={Math.round(elapsed / 1000)}
      >
        <span className="rail-fill" style={{ width: `${ratio * 100}%` }} />
        <span className="today" aria-hidden="true" />
      </div>
      <div className="scale">
        <span>00:00</span>
        {phase === 'sold' && (
          <strong className="diff">
            {formatDiff(elapsed, baselineMs)} vs. hoje
          </strong>
        )}
        <span>
          {baseline} <b>hoje</b>
        </span>
      </div>
    </div>
  );
}
