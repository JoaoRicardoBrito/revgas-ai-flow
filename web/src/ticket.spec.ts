import { describe, expect, it } from 'vitest';
import { parseTicket } from './ticket';

const nbsp = ' ';

describe('cupom do pedido', () => {
  it('separa cabeçalho, itens, campos, total e rodapé', () => {
    const ticket = parseTicket(
      [
        'Oi, Maria! Mesmo pedido de sempre?',
        `2x GLP 13KG (R$${nbsp}120,00 cada)`,
        'Entrega: Rua das Flores, 123 - Centro',
        'Pagamento na entrega: PIX',
        `Troco para R$${nbsp}300,00`,
        `Total: R$${nbsp}240,00`,
        'Ao confirmar, seu cadastro fica salvo.',
      ].join('\n'),
    );
    expect(ticket).toEqual({
      heading: ['Oi, Maria! Mesmo pedido de sempre?'],
      rows: [
        {
          label: '2x GLP 13KG',
          value: `R$${nbsp}240,00`,
          note: `R$${nbsp}120,00 cada`,
        },
        { label: 'Entrega', value: 'Rua das Flores, 123 - Centro' },
        { label: 'Pagamento na entrega', value: 'PIX' },
        { label: `Troco para R$${nbsp}300,00`, value: '' },
      ],
      total: `R$${nbsp}240,00`,
      footer: ['Ao confirmar, seu cadastro fica salvo.'],
    });
  });

  it('cabeçalho que termina em dois-pontos não vira campo', () => {
    const ticket = parseTicket('Confere o pedido:\nTotal: R$ 10,00');
    expect(ticket?.heading).toEqual(['Confere o pedido:']);
    expect(ticket?.rows).toEqual([]);
  });

  it('texto sem total não é cupom', () => {
    expect(parseTicket('Qual o endereço de entrega?')).toBeNull();
  });
});
