/**
 * Linha do tempo do pedido (adaptado do OrderTracking do shadcn). Mesmas
 * props; o visual vem do CSS do projeto (`.order-tracking` em styles.css),
 * não do Tailwind. A primeira etapa não concluída aparece como "agora".
 */
import { forwardRef, type HTMLAttributes } from 'react';
import { CheckCircle2, Circle } from 'lucide-react';
import { cn } from '../../lib/utils';

export interface OrderTrackingProps extends HTMLAttributes<HTMLDivElement> {
  steps: {
    name: string;
    timestamp: string;
    isCompleted: boolean;
  }[];
}

export const OrderTracking = forwardRef<HTMLDivElement, OrderTrackingProps>(
  ({ steps, className, ...props }, ref) => {
    const current = steps.findIndex((s) => !s.isCompleted);
    return (
      <div ref={ref} className={cn('order-tracking', className)} {...props}>
        {steps.length > 0 ? (
          <ol>
            {steps.map((step, index) => (
              <li
                key={step.name}
                className={cn(
                  step.isCompleted && 'done',
                  index === current && 'current',
                )}
                aria-current={index === current ? 'step' : undefined}
              >
                <div className="ot-rail" aria-hidden="true">
                  {step.isCompleted ? (
                    <CheckCircle2 className="ot-mark" />
                  ) : (
                    <Circle className="ot-mark" />
                  )}
                  {index < steps.length - 1 && (
                    <span
                      className={cn(
                        'ot-line',
                        steps[index + 1]?.isCompleted && 'filled',
                      )}
                    />
                  )}
                </div>
                <div className="ot-text">
                  <p className="ot-name">{step.name}</p>
                  <p className="ot-time">{step.timestamp}</p>
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="ot-empty">Este pedido ainda não tem rastreio.</p>
        )}
      </div>
    );
  },
);
OrderTracking.displayName = 'OrderTracking';
