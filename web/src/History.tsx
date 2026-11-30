import { useRef } from 'react';
import type { Metrics } from './api';
import { useCountUp } from './motion';
import { formatClock, formatDiff } from './timing';

const OUTCOMES: Record<string, string> = {
  in_progress: 'em andamento',
  sale_created: 'vendido',
  abandoned: 'abandonado',
  handed_off: 'atendente',
  canceled: 'cancelado',
};

/** Pedidos da sessão: hora, cliente, tempo e diferença para hoje. */
export function History({
  metrics,
  failed,
  kinds,
}: {
  metrics: Metrics | undefined;
  failed: boolean;
  /** Tipo de cliente por conversa, visto por esta tela. */
  kinds: Record<string, string>;
}) {
  /** Os pedidos da primeira carga não "caem": só os que chegam depois. */
  const seen = useRef<Set<string> | null>(null);
  if (metrics && seen.current === null) {
    seen.current = new Set(metrics.orders.map((o) => o.conversationId));
  }

  const times = (metrics?.orders ?? [])
    .map((o) => o.totalMs)
    .filter((ms): ms is number => ms !== null);
  const average = useCountUp(metrics?.summary.averageTotalMs ?? null);
  const best = useCountUp(times.length ? Math.min(...times) : null);

  return (
    <section className="history" aria-label="Histórico de pedidos">
      <h2>Histórico</h2>
      {failed && <p className="muted">Não foi possível carregar.</p>}
      {metrics && metrics.orders.length === 0 && (
        <p className="muted">Nenhum pedido ainda.</p>
      )}
      <ol>
        {metrics?.orders.map((order) => {
          const fresh = !seen.current?.has(order.conversationId);
          seen.current?.add(order.conversationId);
          const diff =
            order.totalMs === null
              ? null
              : formatDiff(order.totalMs, metrics.baselineMs);
          return (
            <li key={order.conversationId} className={fresh ? 'drop' : ''}>
              <span className="num">
                {new Date(order.firstMessageAt).toLocaleTimeString('pt-BR', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
              <span>{kinds[order.conversationId] ?? '—'}</span>
              <span className="num strong">
                {order.totalMs === null
                  ? (OUTCOMES[order.outcome] ?? order.outcome)
                  : formatClock(order.totalMs)}
              </span>
              <span className={`num ${diff?.startsWith('−') ? 'beat' : ''}`}>
                {diff ?? ''}
              </span>
            </li>
          );
        })}
      </ol>
      {times.length > 0 && (
        <dl className="totals">
          <div>
            <dt>Média</dt>
            <dd className="num">{formatClock(average ?? 0)}</dd>
          </div>
          <div>
            <dt>Melhor</dt>
            <dd className="num">{formatClock(best ?? 0)}</dd>
          </div>
        </dl>
      )}
    </section>
  );
}
