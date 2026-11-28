import type { Button, Reply } from '../conversation/conversation.types.js';

/** Limites da Cloud API para mensagens de texto e interativas. */
const LIMITS = {
  text: 4096,
  interactiveBody: 1024,
  buttonTitle: 20,
  rows: 10,
  rowTitle: 24,
  rowDescription: 72,
};

/** Corpo curto quando o texto não cabe na mensagem interativa. */
const PICK = 'Escolha uma opção:';

export type WhatsappContent =
  | { type: 'text'; text: { body: string } }
  | { type: 'interactive'; interactive: Record<string, unknown> };

/** Uma resposta do núcleo vira uma ou duas mensagens do WhatsApp. */
export function toWhatsapp(reply: Reply): WhatsappContent[] {
  const buttons = reply.buttons ?? [];
  if (buttons.length === 0) return [textMessage(reply.text)];

  const fits = reply.text.length <= LIMITS.interactiveBody;
  const body = { text: fits ? reply.text : PICK };
  const interactive =
    reply.presentation === 'list'
      ? list(body, buttons)
      : replyButtons(body, buttons);
  const message: WhatsappContent = { type: 'interactive', interactive };
  return fits ? [message] : [textMessage(reply.text), message];
}

function textMessage(text: string): WhatsappContent {
  return { type: 'text', text: { body: cut(text, LIMITS.text) } };
}

function replyButtons(body: { text: string }, buttons: Button[]) {
  return {
    type: 'button',
    body,
    action: {
      buttons: buttons.map((b) => ({
        type: 'reply',
        reply: { id: b.id, title: cut(b.label, LIMITS.buttonTitle) },
      })),
    },
  };
}

function list(body: { text: string }, buttons: Button[]) {
  // Passou do limite: corta opções do meio e mantém a última (o atendente).
  const shown =
    buttons.length > LIMITS.rows
      ? [...buttons.slice(0, LIMITS.rows - 1), ...buttons.slice(-1)]
      : buttons;
  return {
    type: 'list',
    body,
    action: {
      button: 'Ver opções',
      sections: [
        {
          rows: shown.map((b) => ({
            id: b.id,
            title: cut(b.label, LIMITS.rowTitle),
            // O que não coube no título aparece inteiro embaixo.
            ...(b.label.length > LIMITS.rowTitle
              ? { description: cut(b.label, LIMITS.rowDescription) }
              : {}),
          })),
        },
      ],
    },
  };
}

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}
