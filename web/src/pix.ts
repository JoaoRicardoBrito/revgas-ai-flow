/**
 * Acha o Pix copia e cola fictício na mensagem do bot (servidor:
 * `src/payments/pix-demo.ts`). Todo BR Code começa com `000201`.
 */

export interface PixMessage {
  heading: string;
  code: string;
  footer: string;
}

/** O nome do recebedor tem espaços ("DEMONSTRACAO NAO PAGAR"). */
const BR_CODE = /^000201.{20,}$/;

export function parsePix(text: string): PixMessage | null {
  const lines = text.split('\n').map((l) => l.trim());
  const at = lines.findIndex((l) => BR_CODE.test(l));
  if (at < 0) return null;
  return {
    heading: lines.slice(0, at).join('\n'),
    code: lines[at] ?? '',
    footer: lines.slice(at + 1).join('\n'),
  };
}
