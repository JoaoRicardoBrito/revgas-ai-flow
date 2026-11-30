/**
 * Pedido idêntico em poucos minutos (PRD seção 7, issue #14). Segunda linha
 * de defesa depois do ID único da mensagem: pega o cliente que pede de novo
 * achando que o primeiro não saiu, e a venda criada cujo turno falhou ao
 * gravar. A fonte da verdade é a RevGás, não a conversa.
 */
import type { Draft, TurnOutcome } from '../conversation.types.js';
import { sameAddress } from '../draft.js';
import { outcome, type TurnContext } from './handler.js';

export const DEFAULT_DUPLICATE_WINDOW_MINUTES = 10;

export const DUPLICATE_BUTTONS = [
  { id: 'duplicate:yes', label: 'Sim, outro pedido' },
  { id: 'duplicate:no', label: 'Não, só esse' },
];

export interface DuplicateOrder {
  saleId: number;
  minutesAgo: number;
}

/** Vendas olhadas: as mais recentes do cliente bastam para a janela. */
const RECENT_SALES = 5;
/** Relógios diferentes (nosso e da RevGás) podem destoar um pouco. */
const CLOCK_SKEW_MS = 60_000;

/**
 * Já existe venda igual desse cliente dentro da janela? Igual = mesmo
 * produto, mesma quantidade e mesmo endereço, e não cancelada. Cliente novo
 * não tem vendas. Janela 0 desliga a checagem.
 */
export async function findDuplicateOrder(
  draft: Draft,
  ctx: TurnContext,
): Promise<DuplicateOrder | null> {
  const customerId = draft.customer?.id;
  const { item, address } = draft;
  const windowMs =
    (ctx.settings?.duplicateWindowMinutes ?? DEFAULT_DUPLICATE_WINDOW_MINUTES) *
    60_000;
  if (!customerId || !item || !address || windowMs <= 0) return null;

  const now = (ctx.now ?? new Date()).getTime();
  for (const sale of await ctx.revgas.listRecentSales(
    customerId,
    RECENT_SALES,
  )) {
    if (sale.status === 'CANCEL' || !sale.createdAt || !sale.address) continue;
    const age = now - Date.parse(sale.createdAt);
    if (Number.isNaN(age) || age > windowMs || age < -CLOCK_SKEW_MS) continue;

    const [only] = sale.items;
    const same =
      sale.items.length === 1 &&
      only?.productId === item.productId &&
      only.quantity === item.quantity &&
      sameAddress(sale.address, address);
    if (same) {
      return {
        saleId: sale.id,
        minutesAgo: Math.max(0, Math.round(age / 60_000)),
      };
    }
  }
  return null;
}

/** Pergunta se quer outro igual. Ainda não cria nada. */
export function askDuplicate(
  draft: Draft,
  duplicate: DuplicateOrder,
): TurnOutcome {
  const when =
    duplicate.minutesAgo === 0
      ? 'agora há pouco'
      : `há ${duplicate.minutesAgo} min`;
  return outcome(
    'confirming',
    { ...draft, pendingDuplicate: duplicate, expecting: 'confirmation' },
    [
      {
        text: `Você já fez um pedido igual ${when} (pedido nº ${duplicate.saleId}). Quer fazer outro igual?`,
        buttons: DUPLICATE_BUTTONS,
      },
    ],
  );
}

/** "Não, só esse": vale o pedido que já existe. Nada novo é criado. */
export function keepExistingOrder(
  draft: Draft,
  duplicate: DuplicateOrder,
): TurnOutcome {
  return outcome(
    'closed',
    { ...draft, pendingDuplicate: null },
    [
      {
        text: `Certo! Vale o pedido nº ${duplicate.saleId}, que logo sai para entrega.`,
      },
    ],
    [
      {
        type: 'closed',
        status: 'canceled',
        reason: `pedido idêntico ao nº ${duplicate.saleId}`,
      },
    ],
  );
}
