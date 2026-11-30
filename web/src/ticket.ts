/**
 * Lê o resumo do pedido que o bot manda em texto e o separa em linhas de
 * cupom. Só apresentação: se o texto não tiver "Total:", não é cupom.
 */

export interface TicketRow {
  label: string;
  value: string;
  /** Detalhe embaixo da linha, ex.: "R$ 120,00 cada". */
  note?: string;
}

export interface Ticket {
  heading: string[];
  rows: TicketRow[];
  total: string;
  footer: string[];
}

const ITEM = /^(\d+)x (.+) \((R\$\s?[\d.,]+) cada\)$/;
const FIELD = /^([^:]{2,40}): (.+)$/;
const TOTAL = /^Total: (.+)$/;

export function parseTicket(text: string): Ticket | null {
  const lines = text.split('\n').map((l) => l.trim());
  const totalAt = lines.findIndex((l) => TOTAL.test(l));
  if (totalAt < 0) return null;

  const heading: string[] = [];
  const rows: TicketRow[] = [];
  for (const line of lines.slice(0, totalAt)) {
    const item = ITEM.exec(line);
    const field = FIELD.exec(line);
    if (item) {
      const [, qty = '1', name = '', unit = ''] = item;
      rows.push({
        label: `${qty}x ${name}`,
        value: money(Number(qty) * parseMoney(unit)),
        note: `${unit} cada`,
      });
    } else if (field && !line.endsWith(':')) {
      rows.push({ label: field[1] ?? '', value: field[2] ?? '' });
    } else if (rows.length === 0) {
      heading.push(line);
    } else {
      rows.push({ label: line, value: '' });
    }
  }
  return {
    heading,
    rows,
    total: TOTAL.exec(lines[totalAt] ?? '')?.[1] ?? '',
    footer: lines.slice(totalAt + 1).filter(Boolean),
  };
}

function parseMoney(text: string): number {
  return Number(text.replace(/[^\d,]/g, '').replace(',', '.'));
}

function money(value: number): string {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}
