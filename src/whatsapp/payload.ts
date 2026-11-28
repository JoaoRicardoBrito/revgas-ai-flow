import { z } from 'zod';
import type { IncomingMessage } from '../conversation/conversation.service.js';

/**
 * Só o que usamos do webhook. Campos a mais são ignorados: a Meta acrescenta
 * novidades sem avisar.
 */
const envelopeSchema = z.object({
  object: z.literal('whatsapp_business_account'),
  entry: z.array(
    z.object({
      changes: z.array(
        z.object({
          value: z.object({
            metadata: z.object({ phone_number_id: z.string() }).optional(),
            /** Ausente em avisos de entrega e leitura (`statuses`). */
            messages: z.array(z.unknown()).optional(),
          }),
        }),
      ),
    }),
  ),
});

const base = { id: z.string().min(1), from: z.string().regex(/^\d{8,15}$/) };
const choice = z.object({ id: z.string().min(1).max(200) });

const messageSchema = z.discriminatedUnion('type', [
  z.object({
    ...base,
    type: z.literal('text'),
    text: z.object({ body: z.string() }),
  }),
  z.object({
    ...base,
    type: z.literal('interactive'),
    interactive: z.object({
      button_reply: choice.optional(),
      list_reply: choice.optional(),
    }),
  }),
  z.object({
    ...base,
    type: z.literal('location'),
    location: z.object({
      latitude: z.number(),
      longitude: z.number(),
      name: z.string().optional(),
      address: z.string().optional(),
    }),
  }),
]);

/** Mesmo limite do simulador. */
const MAX_TEXT = 1000;

export type Content = Pick<IncomingMessage, 'text' | 'buttonId' | 'location'>;

export interface WhatsappMessage {
  /** wamid: base da idempotência no reenvio do webhook. */
  id: string;
  /** Como a Meta mandou: é para onde a resposta volta. */
  from: string;
  content: Content;
}

/**
 * Mensagens de cliente para o nosso número. Áudio, imagem, avisos de entrega e
 * formatos desconhecidos ficam de fora.
 */
export function parseWebhook(
  body: unknown,
  phoneNumberId: string,
): WhatsappMessage[] {
  const envelope = envelopeSchema.safeParse(body);
  if (!envelope.success) return [];

  const values = envelope.data.entry.flatMap((e) =>
    e.changes.map((c) => c.value),
  );
  return values
    .filter((v) => v.metadata?.phone_number_id === phoneNumberId)
    .flatMap((v) => v.messages ?? [])
    .flatMap((raw) => {
      const parsed = messageSchema.safeParse(raw);
      if (!parsed.success) return [];
      const content = contentOf(parsed.data);
      const { id, from } = parsed.data;
      return content ? [{ id, from, content }] : [];
    });
}

function contentOf(
  message: z.infer<typeof messageSchema>,
): Content | undefined {
  if (message.type === 'text') {
    const text = message.text.body.trim().slice(0, MAX_TEXT);
    return text ? { text } : undefined;
  }
  if (message.type === 'interactive') {
    const { button_reply, list_reply } = message.interactive;
    const reply = button_reply ?? list_reply;
    return reply ? { buttonId: reply.id } : undefined;
  }
  const { latitude, longitude, name, address } = message.location;
  // Só um local com endereço escrito vai ao extrator; o nome sozinho não.
  const written = address
    ? [name, address].filter(Boolean).join(', ').slice(0, MAX_TEXT)
    : undefined;
  return { location: { latitude, longitude, address: written } };
}

/**
 * Telefone usado para achar o cliente no cadastro. A Meta costuma mandar
 * celular brasileiro sem o nono dígito (`55 86 8888-7777`), e a RevGás guarda
 * com ele.
 */
export function customerPhone(from: string): string {
  return from.replace(/^(55\d{2})([6-9]\d{7})$/, '$19$2');
}
