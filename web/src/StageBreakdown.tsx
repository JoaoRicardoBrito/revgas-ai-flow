import { formatDuration, type StageTime } from './timing';

/** Onde o tempo do pedido foi gasto, etapa por etapa. */
export function StageBreakdown({
  stages,
  current,
}: {
  stages: StageTime[];
  /** Etapa em que a conversa está agora, se o relógio roda. */
  current: string | null;
}) {
  return (
    <section className="stages" aria-label="Tempo por etapa">
      <h2>Por etapa</h2>
      <ol>
        {stages.map((s) => (
          <li
            key={s.key}
            className={`${s.key === current ? 'current' : ''} ${
              s.key === 'sale' && s.ms !== null ? 'done' : ''
            }`}
          >
            <span>{s.label}</span>
            <span className="dots" aria-hidden="true" />
            <span className="num">
              {s.ms === null ? '—' : formatDuration(s.ms)}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
