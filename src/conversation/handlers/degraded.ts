/**
 * Quando o texto do cliente não vira dados (issue #14, PRD seção 7):
 *
 * - LLM fora do ar ou no limite: o pedido continua só com botões. Não é
 *   culpa do cliente, então não conta como "não entendi";
 * - áudio, imagem e afins: pede texto ou botões;
 * - assunto fora de gás: diz que só atende gás e oferece o atendente.
 *
 * Áudio e fora do assunto contam como falha de entendimento: na segunda
 * seguida, a conversa vai para o atendente.
 */
import type { Extraction } from '../../llm/extraction.schema.js';
import type {
  MediaKind,
  Reply,
  SessionState,
  Signal,
  Step,
  TurnOutcome,
} from '../conversation.types.js';
import { askFor, missingFields, summary } from '../draft.js';
import { askDuplicate } from './duplicate-order.js';
import { handoff, loadOffer, outcome, type TurnContext } from './handler.js';
import { askCancelMotive } from './sale-cancel.js';
import { SALE_CHANGE_BUTTONS } from './sale-change.js';

export type Degradation =
  | { kind: 'llm_down' }
  | { kind: 'media'; media: MediaKind }
  | { kind: 'off_topic' };

export const HUMAN_BUTTON = { id: 'human', label: 'Falar com atendente' };

/** O LLM entendeu a mensagem, mas não tirou nada dela. */
export function nothingExtracted(x: Extraction): boolean {
  return (
    x.productSizeKg === null &&
    x.productRelative === null &&
    x.quantity === null &&
    x.address === null &&
    x.paymentMethod === null &&
    x.changeFor === null &&
    x.customerName === null
  );
}

/** Esta mensagem precisa do tratamento de degradação? */
export function degradationOf(signal: Signal, step: Step): Degradation | null {
  if (signal.media) return { kind: 'media', media: signal.media };
  if (signal.llmUnavailable && !signal.button && !signal.location) {
    return { kind: 'llm_down' };
  }
  // Só até a venda: depois dela, "obrigado" e afins já têm resposta própria
  // nos handlers. Na primeira mensagem vale o aviso e segue a identificação.
  if (
    (step === 'identifying' ||
      step === 'collecting' ||
      step === 'confirming') &&
    signal.intent === 'other' &&
    signal.extraction &&
    nothingExtracted(signal.extraction)
  ) {
    return { kind: 'off_topic' };
  }
  return null;
}

function noticeOf(d: Degradation): string {
  switch (d.kind) {
    case 'llm_down':
      return 'No momento só consigo ler os botões.';
    case 'off_topic':
      return 'Eu só atendo pedidos de gás de cozinha. Posso continuar o seu pedido ou chamar um atendente.';
    case 'media':
      if (d.media === 'audio') {
        return 'Não consigo ouvir áudios. Pode escrever ou tocar em uma opção?';
      }
      if (d.media === 'sticker') {
        return 'Não consigo ler figurinhas. Pode escrever ou tocar em uma opção?';
      }
      return 'Não consigo abrir imagens, vídeos ou arquivos. Pode escrever ou tocar em uma opção?';
    default: {
      const unknown: never = d;
      throw new Error(`Degradação desconhecida: ${JSON.stringify(unknown)}`);
    }
  }
}

/**
 * A pergunta que a conversa está esperando agora, com os botões dela. Com
 * `d`, ajusta ao motivo (sem LLM, só o que tem botão).
 */
export async function currentQuestion(
  state: SessionState,
  ctx: TurnContext,
  d?: Degradation,
): Promise<Reply> {
  const { draft } = state;
  switch (state.step) {
    case 'collecting': {
      const offer = await loadOffer(ctx);
      const fields = missingFields(draft);
      if (d?.kind === 'llm_down') {
        // Sem LLM só dá para responder o que tem botão.
        const closed = fields.find((f) => f === 'product' || f === 'payment');
        if (!closed) {
          return {
            text: 'Para continuar preciso de um texto digitado, e não consigo ler agora. Quer que eu chame um atendente para anotar o resto?',
            buttons: [HUMAN_BUTTON],
          };
        }
        const ask = askFor(closed, draft, offer);
        return { ...ask, buttons: [...(ask.buttons ?? []), HUMAN_BUTTON] };
      }
      const ask = askFor(fields[0] ?? 'product', draft, offer);
      return { ...ask, buttons: [...(ask.buttons ?? []), HUMAN_BUTTON] };
    }
    case 'confirming': {
      if (draft.pendingDuplicate) {
        const [reply] = askDuplicate(draft, draft.pendingDuplicate).replies;
        if (reply) return reply;
      }
      return summary(draft, (await loadOffer(ctx)).paymentTypes);
    }
    case 'sale_created': {
      if (draft.pendingCancel) {
        const [reply] = (await askCancelMotive(draft, ctx)).replies;
        if (reply) return reply;
      }
      if (draft.pendingChange) {
        return {
          text: 'Confirma a alteração do pedido?',
          buttons: SALE_CHANGE_BUTTONS,
        };
      }
      return {
        text: `Seu pedido nº ${draft.saleId ?? ''} já está registrado e logo sai para entrega.`,
        buttons: [
          { id: 'cancel', label: 'Cancelar pedido' },
          { id: 'sale_menu:product', label: 'Trocar produto' },
          HUMAN_BUTTON,
        ],
      };
    }
    case 'dispatched':
      return { text: 'Seu pedido já está a caminho!', buttons: [HUMAN_BUTTON] };
    case 'delivered':
      return { text: 'Seu pedido já foi entregue.', buttons: [HUMAN_BUTTON] };
    default:
      return { text: '' };
  }
}

/**
 * Responde à mensagem que não virou dados. `normal` roda o handler da etapa
 * e serve para a primeira mensagem (identificação), que funciona sem LLM.
 */
export async function degradedTurn(
  state: SessionState,
  d: Degradation,
  ctx: TurnContext,
  normal: () => Promise<TurnOutcome>,
): Promise<TurnOutcome> {
  if (state.step === 'identifying' || state.step === 'closed') {
    const result = await normal();
    // Áudio e fora do assunto: avisa antes de seguir. Com o LLM fora, a
    // identificação já funciona só com o telefone.
    const [first, ...rest] = result.replies;
    if (d.kind === 'llm_down' || !first) return result;
    return {
      ...result,
      replies: [{ ...first, text: `${noticeOf(d)}\n${first.text}` }, ...rest],
    };
  }

  const counts = d.kind !== 'llm_down';
  const misunderstandings = state.draft.misunderstandings + (counts ? 1 : 0);
  if (counts && misunderstandings >= 2) {
    return handoff(
      state.draft,
      d.kind === 'media' ? 'mídia que o bot não lê' : 'assunto fora de gás',
    );
  }

  const question = await currentQuestion(state, ctx, d);
  return outcome(state.step, { ...state.draft, misunderstandings }, [
    { ...question, text: `${noticeOf(d)}\n${question.text}` },
  ]);
}
