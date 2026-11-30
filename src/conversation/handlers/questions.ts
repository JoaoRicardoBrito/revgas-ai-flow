/**
 * Perguntas do cliente no meio do pedido: prazo de entrega, quais botijões
 * existem e preço. O bot responde e volta para onde a conversa estava, sem
 * perder o que já foi dito e sem contar como "não entendi". Também trata o
 * "não sei o endereço", que pede a localização.
 *
 * Preço e modelos vêm do catálogo (API + tabela de preços), nunca do LLM.
 * O prazo é regra da revenda (DELIVERY_ESTIMATE): sem ele, o bot não promete.
 */
import type { Intent } from '../../llm/extraction.schema.js';
import { findBySize, offered, type CatalogProduct } from '../catalog.js';
import type {
  SessionState,
  Signal,
  TurnOutcome,
} from '../conversation.types.js';
import { missingFields, money } from '../draft.js';
import { currentQuestion, HUMAN_BUTTON, nothingExtracted } from './degraded.js';
import { handoff, loadOffer, outcome, type TurnContext } from './handler.js';

/** Prazo usado no modo mock quando DELIVERY_ESTIMATE não está definido. */
export const DEMO_DELIVERY_ESTIMATE = '30 a 50 minutos';

export type Question = 'ask_delivery_time' | 'ask_products' | 'ask_price';

const QUESTIONS: readonly string[] = [
  'ask_delivery_time',
  'ask_products',
  'ask_price',
] satisfies Intent[];

function isQuestion(intent: string): intent is Question {
  return QUESTIONS.includes(intent);
}

export function questionOf(signal: Signal): Question | null {
  return isQuestion(signal.intent) ? signal.intent : null;
}

/**
 * Responde a pergunta e segue a conversa:
 *
 * - primeira mensagem: identifica o cliente normalmente (recorrente já vê o
 *   pedido de sempre) e a resposta vem antes;
 * - coletando dados, com algo útil na mensagem ("quanto tá o de 13?"): usa
 *   o dado, como um pedido, e responde antes;
 * - nos outros casos: responde e repete a pergunta da etapa, sem mudar nada.
 */
export async function answerQuestion(
  question: Question,
  state: SessionState,
  signal: Signal,
  ctx: TurnContext,
  run: (signal: Signal) => Promise<TurnOutcome>,
): Promise<TurnOutcome> {
  const answer = await answerText(question, signal, ctx);
  const hasData =
    signal.extraction !== null && !nothingExtracted(signal.extraction);

  if (
    state.step === 'identifying' ||
    (state.step === 'collecting' && hasData)
  ) {
    const result = await run({
      ...signal,
      intent: hasData ? 'order' : 'greeting',
    });
    const [first, ...rest] = result.replies;
    if (!first) return { ...result, replies: [{ text: answer }] };
    return {
      ...result,
      replies: [{ ...first, text: `${answer}\n${first.text}` }, ...rest],
    };
  }

  const next = await currentQuestion(state, ctx);
  return outcome(state.step, state.draft, [
    next.text ? { ...next, text: `${answer}\n${next.text}` } : { text: answer },
  ]);
}

export const ASK_LOCATION =
  'Sem problema! Mande a sua localização pelo WhatsApp (no clipe, opção "Localização") que eu guardo o ponto para o entregador.';

/**
 * "Não sei o endereço" (antes da venda). Pede a localização em vez de
 * tratar como fora do assunto. Se o cliente já mandou a localização ou
 * repete que não sabe, passa para o atendente, que recebe o que já foi
 * dito (e o ponto no mapa) e combina a entrega.
 */
export async function answerUnknownAddress(
  state: SessionState,
  signal: Signal,
  ctx: TurnContext,
  run: (signal: Signal) => Promise<TurnOutcome>,
): Promise<TurnOutcome> {
  const { draft } = state;
  if (draft.pendingLocation || draft.addressUnknown) {
    return {
      ...handoff(draft, 'cliente não sabe o endereço'),
      replies: [
        {
          text: draft.pendingLocation
            ? 'Sem problema. Vou te passar para um atendente, que já recebe a sua localização e combina a entrega com você.'
            : 'Sem problema. Vou te passar para um atendente, que combina a entrega com você. Ele já recebe o que você me disse.',
        },
      ],
    };
  }

  const hasData =
    signal.extraction !== null && !nothingExtracted(signal.extraction);
  if (state.step === 'identifying' || hasData) {
    const result = await run({
      ...signal,
      intent: hasData ? 'order' : 'greeting',
    });
    // Recorrente: o endereço de sempre já veio do cadastro.
    if (!missingFields(result.draft).includes('address')) return result;
    const [first, ...rest] = result.replies;
    return {
      ...result,
      draft: { ...result.draft, addressUnknown: true },
      replies: first
        ? [{ ...first, text: `${ASK_LOCATION}\n${first.text}` }, ...rest]
        : [{ text: ASK_LOCATION }],
    };
  }

  const marked = { ...draft, addressUnknown: true };
  // Falta outra coisa antes do endereço (ex.: o produto): pergunta também.
  if (missingFields(draft)[0] !== 'address') {
    const next = await currentQuestion(state, ctx);
    return outcome(state.step, marked, [
      { ...next, text: `${ASK_LOCATION}\n${next.text}` },
    ]);
  }
  return outcome(state.step, { ...marked, expecting: 'address' }, [
    { text: ASK_LOCATION, buttons: [HUMAN_BUTTON] },
  ]);
}

async function answerText(
  question: Question,
  signal: Signal,
  ctx: TurnContext,
): Promise<string> {
  if (question === 'ask_delivery_time') {
    const estimate = ctx.settings?.deliveryEstimate;
    return estimate
      ? `A entrega costuma levar ${estimate} depois que o pedido é confirmado.`
      : 'O prazo depende da fila de entregas da revenda agora. Se quiser, chamo um atendente para confirmar.';
  }

  const { catalog } = await loadOffer(ctx);
  const size = signal.extraction?.productSizeKg ?? null;
  if (question === 'ask_price' && size !== null) {
    const product = findBySize(catalog, size);
    if (product && product.unitValue !== null) {
      return `O ${product.description} está ${money(product.unitValue)}.`;
    }
    return `No momento não temos botijão de ${size} kg. ${listProducts(offered(catalog))}`;
  }
  return listProducts(offered(catalog));
}

function listProducts(products: CatalogProduct[]): string {
  if (products.length === 0) {
    return 'No momento estamos sem botijão à venda.';
  }
  const items = products.map(
    (p) => `${p.description} por ${money(p.unitValue ?? 0)}`,
  );
  const last = items.pop();
  return items.length
    ? `Temos ${items.join(', ')} e ${last}.`
    : `Temos ${last}.`;
}
