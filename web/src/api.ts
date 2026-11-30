export interface Profile {
  label: string;
  phone: string;
}

export interface Button {
  id: string;
  label: string;
}

export interface Reply {
  text: string;
  buttons?: Button[];
  presentation?: 'buttons' | 'list';
}

export interface Answer {
  conversationId: string;
  step: string;
  replies: Reply[];
  /** Com atendente: o bot não responde. */
  silenced: boolean;
}

export interface Point {
  latitude: number;
  longitude: number;
}

export type Outgoing =
  { text: string } | { buttonId: string } | { location: Point };

/** Centro de Teresina: usado quando o navegador não dá a localização. */
export const DEMO_POINT: Point = { latitude: -5.0892, longitude: -42.8016 };

/**
 * Localização real do computador (o navegador pede permissão). Sem
 * permissão, sem sinal ou demorando: o ponto de demonstração.
 */
export function currentLocation(): Promise<{ point: Point; real: boolean }> {
  const fallback = { point: DEMO_POINT, real: false };
  if (!('geolocation' in navigator)) return Promise.resolve(fallback);
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      ({ coords }) =>
        resolve({
          point: { latitude: coords.latitude, longitude: coords.longitude },
          real: true,
        }),
      () => resolve(fallback),
      { timeout: 8000, maximumAge: 60_000 },
    );
  });
}

async function request(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(path, init);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response;
}

export async function fetchProfiles(): Promise<Profile[]> {
  const response = await request('/simulator/profiles');
  const profiles: Profile[] = await response.json();
  return profiles;
}

export async function sendMessage(
  phone: string,
  message: Outgoing,
): Promise<Answer> {
  const response = await request('/simulator/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      phone,
      messageId: crypto.randomUUID(),
      ...message,
    }),
  });
  const answer: Answer = await response.json();
  return answer;
}

export type Scenario = 'out_of_stock' | 'payment_declined' | 'normal';

function postJson(path: string, body: object): Promise<Response> {
  return request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export async function setScenario(scenario: Scenario): Promise<void> {
  await postJson('/simulator/scenario', { scenario });
}

/** Resposta de `GET /metrics` (issue #15). */
export interface OrderTiming {
  conversationId: string;
  outcome: string;
  firstMessageAt: string;
  turns: number;
  totalMs: number | null;
  llmMs: number;
  revgasMs: number;
}

export interface Metrics {
  baselineMs: number;
  summary: { sales: number; averageTotalMs: number | null };
  orders: OrderTiming[];
}

export async function fetchMetrics(): Promise<Metrics> {
  const response = await request('/metrics?limit=20');
  const metrics: Metrics = await response.json();
  return metrics;
}

/** Resposta de `GET /simulator/deliveries/:id`: entrega simulada. */
export interface DeliveryStatus {
  saleId: number;
  stage: 'awaiting_confirmation' | 'finding_courier' | 'on_the_way' | 'arrived';
  steps: { stage: string; name: string; at: string | null; done: boolean }[];
  messages: { id: string; text: string; courier?: boolean }[];
  courier: {
    name: string;
    vehicle: string;
    position: Point;
    remainingMeters: number;
  } | null;
  shop: Point;
  destination: Point;
  finished: boolean;
}

export async function fetchDelivery(
  conversationId: string,
): Promise<DeliveryStatus | null> {
  const response = await request(
    `/simulator/deliveries/${encodeURIComponent(conversationId)}`,
  );
  const body: { delivery: DeliveryStatus | null } = await response.json();
  return body.delivery;
}

/** Encerra a conversa deste telefone no servidor, para recomeçar. */
export async function resetConversation(phone: string): Promise<void> {
  await request('/simulator/reset', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phone }),
  });
}
