import type { Scenario } from './api';

const SCENARIOS: { scenario: Scenario; label: string; done: string }[] = [
  {
    scenario: 'out_of_stock',
    label: 'Zerar estoque do P13',
    done: 'Cenário: P13 sem estoque.',
  },
  {
    scenario: 'payment_declined',
    label: 'Recusar próximo pagamento',
    done: 'Cenário: o próximo pagamento será recusado.',
  },
  {
    scenario: 'normal',
    label: 'Voltar ao normal',
    done: 'Cenário: estoque e pagamento normais.',
  },
];

/** Controles do apresentador (issue #20). Fechados por padrão. */
export function DemoControls({
  disabled,
  onScenario,
}: {
  disabled: boolean;
  onScenario: (scenario: Scenario, done: string) => void;
}) {
  return (
    <details className="demo-controls">
      <summary>Roteiro da demo</summary>
      <div className="keys">
        {SCENARIOS.map((s) => (
          <button
            key={s.scenario}
            type="button"
            className="key"
            disabled={disabled}
            onClick={() => onScenario(s.scenario, s.done)}
          >
            {s.label}
          </button>
        ))}
      </div>
    </details>
  );
}
