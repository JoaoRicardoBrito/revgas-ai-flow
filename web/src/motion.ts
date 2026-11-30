import { useEffect, useState } from 'react';

/** Quem pediu menos movimento não vê animação nenhuma. */
export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Conta de 0 até o valor, uma vez por valor novo (≈ Count Up). */
export function useCountUp(target: number | null, durationMs = 600) {
  const [value, setValue] = useState(target);

  useEffect(() => {
    if (target === null || prefersReducedMotion()) {
      setValue(target);
      return undefined;
    }
    const start = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, (now - start) / durationMs);
      setValue(target * (1 - (1 - t) ** 3));
      if (t < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [target, durationMs]);

  return value;
}
