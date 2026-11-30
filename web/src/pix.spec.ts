import { describe, expect, it } from 'vitest';
import { parsePix } from './pix';

describe('Pix copia e cola na mensagem', () => {
  it('separa o código do texto em volta', () => {
    const code =
      '00020126610014br.gov.bcb.pix0139pix-demonstracao@revgas-ai-flow.invalid5204000053039865406120.005802BR5922DEMONSTRACAO NAO PAGAR6008TERESINA6304ABCD';
    expect(
      parsePix(
        `Pix copia e cola (DEMONSTRAÇÃO):\n${code}\nNa entrega, o entregador confirma.`,
      ),
    ).toEqual({
      heading: 'Pix copia e cola (DEMONSTRAÇÃO):',
      code,
      footer: 'Na entrega, o entregador confirma.',
    });
  });

  it('mensagem sem código não é Pix', () => {
    expect(parsePix('Pedido nº 1002 registrado!')).toBeNull();
  });
});
