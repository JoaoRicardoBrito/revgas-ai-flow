import type { Ticket } from './ticket';

/** Resumo do pedido como cupom de balcão. */
export function OrderTicket({ ticket }: { ticket: Ticket }) {
  return (
    <div className="ticket">
      <dl>
        {ticket.rows.map((row, i) => (
          <div key={i} className={row.value ? '' : 'wide'}>
            <dt>
              {row.label}
              {row.note && <small>{row.note}</small>}
            </dt>
            {row.value && <dd>{row.value}</dd>}
          </div>
        ))}
      </dl>
      <p className="total">
        <span>Total</span>
        <strong className="num">{ticket.total}</strong>
      </p>
    </div>
  );
}
