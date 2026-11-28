import { createHmac, timingSafeEqual } from 'node:crypto';

/** Comparação em tempo constante, para não revelar o segredo aos poucos. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Confere o `X-Hub-Signature-256` da Meta: HMAC-SHA256 do corpo **cru** com o
 * App Secret. Sem isso, qualquer um que ache o túnel manda pedidos.
 */
export function isValidSignature(
  rawBody: Buffer | undefined,
  header: string | undefined,
  appSecret: string,
): boolean {
  if (!rawBody || !header) return false;
  const expected = createHmac('sha256', appSecret)
    .update(rawBody)
    .digest('hex');
  return safeEqual(header, `sha256=${expected}`);
}
