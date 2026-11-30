import type { DeliveryStatus } from './api';
import { OrderTracking } from './components/ui/order-tracking';

const time = new Intl.DateTimeFormat('pt-BR', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** Rastreio da entrega simulada, depois da venda. */
export function DeliveryTracking({ delivery }: { delivery: DeliveryStatus }) {
  const current = delivery.steps.findIndex((s) => !s.done);
  const steps = delivery.steps.map((s, i) => ({
    name: s.name,
    isCompleted: s.done,
    timestamp:
      s.done && s.at
        ? time.format(new Date(s.at))
        : i === current
          ? 'Agora'
          : 'Aguardando',
  }));
  return (
    <section aria-label="Entrega do pedido">
      <h2>Entrega · pedido nº {delivery.saleId}</h2>
      <OrderTracking steps={steps} />
      <p className="delivery-note">
        Entrega simulada para a demonstração, em ritmo acelerado.
      </p>
    </section>
  );
}
