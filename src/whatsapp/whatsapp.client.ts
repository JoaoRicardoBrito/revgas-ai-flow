import type { WhatsappContent } from './outbound.js';

const GRAPH_URL = 'https://graph.facebook.com/v26.0';
const TIMEOUT_MS = 10_000;

/** Só o status HTTP: a resposta da Meta pode repetir o telefone do cliente. */
export class WhatsappSendError extends Error {
  constructor(readonly status: number) {
    super(`WhatsApp recusou o envio (HTTP ${status})`);
    this.name = 'WhatsappSendError';
  }
}

export class WhatsappClient {
  constructor(
    private readonly options: {
      token: string;
      phoneNumberId: string;
      /** Trocável só em teste. */
      fetch?: typeof fetch;
    },
  ) {}

  async send(to: string, content: WhatsappContent): Promise<void> {
    const { token, phoneNumberId } = this.options;
    const send = this.options.fetch ?? fetch;
    const response = await send(`${GRAPH_URL}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        ...content,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new WhatsappSendError(response.status);
  }
}
