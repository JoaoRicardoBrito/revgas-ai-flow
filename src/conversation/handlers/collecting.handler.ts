import { applySignal, askFor, missingField } from '../draft.js';
import {
  advance,
  canceledBeforeSale,
  loadOffer,
  misunderstood,
  noLastOrderNotice,
  outsideCoverage,
  type StepHandler,
} from './handler.js';

/** Falta algum dado: aplica o turno e pergunta o próximo campo. */
export const collectingHandler: StepHandler = async (state, signal, ctx) => {
  if (signal.intent === 'cancel')
    return canceledBeforeSale(state.draft, 'collecting');

  const offer = await loadOffer(ctx);
  const applied = applySignal(state.draft, signal, offer);
  if (applied.outsideCoverage) {
    return outsideCoverage(
      { ...applied.draft, misunderstandings: 0 },
      offer,
      applied.notices,
    );
  }
  const progressed =
    JSON.stringify(applied.draft) !== JSON.stringify(state.draft);

  if (
    !progressed &&
    applied.notices.length === 0 &&
    signal.intent === 'repeat_last'
  ) {
    // Pediu "o mesmo de sempre" no meio da coleta e não há o que repetir.
    return advance(applied.draft, offer, [noLastOrderNotice(applied.draft)]);
  }
  if (!progressed && applied.notices.length === 0) {
    const field = missingField(state.draft) ?? 'product';
    return misunderstood(state, askFor(field, state.draft, offer));
  }
  return advance(
    { ...applied.draft, misunderstandings: 0 },
    offer,
    applied.notices,
  );
};
