/**
 * Entrega simulada para a demonstração: depois da venda, o pedido passa por
 * confirmação, busca de motoboy, trajeto e chegada, num tempo acelerado.
 * Tudo aqui é fictício (motoboy, placa, rota); a RevGás real não é tocada.
 *
 * Função pura do tempo: o mesmo instante dá sempre o mesmo estado, então a
 * tela pode perguntar quantas vezes quiser.
 */

export type DeliveryStage =
  'awaiting_confirmation' | 'finding_courier' | 'on_the_way' | 'arrived';

export interface Point {
  latitude: number;
  longitude: number;
}

/** Quando cada etapa começa, em ms depois da venda. Ritmo de demonstração. */
export const STAGE_STARTS: Readonly<Record<DeliveryStage, number>> = {
  awaiting_confirmation: 0,
  finding_courier: 6_000,
  on_the_way: 14_000,
  arrived: 44_000,
};

const STAGES: readonly DeliveryStage[] = [
  'awaiting_confirmation',
  'finding_courier',
  'on_the_way',
  'arrived',
];

/** Motoboy fictício. */
export const COURIER = { name: 'Carlos', vehicle: 'Moto · QRS-1A23' } as const;

/** Revenda de demonstração no centro de Teresina. */
export const SHOP_POINT: Point = { latitude: -5.0919, longitude: -42.8034 };

/** Acima disso, o ponto do cliente não é usado na rota de demonstração. */
const MAX_ROUTE_METERS = 15_000;

export interface DeliveryStep {
  stage: DeliveryStage;
  name: string;
  /** Quando a etapa foi alcançada; null se ainda não. */
  at: string | null;
  done: boolean;
}

export interface DeliveryMessage {
  /** Uma por etapa: a tela usa para não repetir. */
  id: string;
  text: string;
  /** Mensagem com a localização do motoboy. */
  courier?: boolean;
}

export interface DeliveryStatus {
  saleId: number;
  stage: DeliveryStage;
  steps: DeliveryStep[];
  messages: DeliveryMessage[];
  /** Só a caminho e na chegada. */
  courier: {
    name: string;
    vehicle: string;
    position: Point;
    remainingMeters: number;
  } | null;
  shop: Point;
  destination: Point;
  /** Chegou: a tela para de perguntar. */
  finished: boolean;
}

const STEP_NAMES: Readonly<
  Record<DeliveryStage, { pending: string; done: string }>
> = {
  awaiting_confirmation: {
    pending: 'Aguardando confirmação',
    done: 'Pedido confirmado',
  },
  finding_courier: {
    pending: 'Procurando motoboy',
    done: 'Motoboy encontrado',
  },
  on_the_way: { pending: 'Motoboy a caminho', done: 'Motoboy a caminho' },
  arrived: { pending: 'Chegada', done: 'Motoboy chegou' },
};

export function deliveryStatus(input: {
  saleId: number;
  saleCreatedAt: Date;
  now: Date;
  /** Ponto do cliente (localização ou cadastro); sem ele, um ponto perto. */
  destination: Point | null;
}): DeliveryStatus {
  const { saleId, saleCreatedAt, now } = input;
  const elapsed = Math.max(0, now.getTime() - saleCreatedAt.getTime());
  const stage: DeliveryStage =
    STAGES.findLast((s) => elapsed >= STAGE_STARTS[s]) ??
    'awaiting_confirmation';
  const reached = (s: DeliveryStage) => elapsed >= STAGE_STARTS[s];
  const atOf = (s: DeliveryStage) =>
    new Date(saleCreatedAt.getTime() + STAGE_STARTS[s]).toISOString();
  // Ponto do cliente longe demais da revenda de demonstração (ex.: GPS de
  // outra cidade): a rota fica num destino perto, para o mapa fazer sentido.
  const destination =
    input.destination &&
    distanceMeters(SHOP_POINT, input.destination) <= MAX_ROUTE_METERS
      ? input.destination
      : nearby(SHOP_POINT, saleId);

  // Cada etapa está "feita" quando a próxima começou; a chegada, ao chegar.
  const steps: DeliveryStep[] = STAGES.map((s, i) => {
    const next = STAGES[i + 1];
    const done = next ? reached(next) : reached(s);
    return {
      stage: s,
      name: done ? STEP_NAMES[s].done : STEP_NAMES[s].pending,
      at: reached(s) ? atOf(s) : null,
      done,
    };
  });

  const messages: DeliveryMessage[] = [];
  if (reached('finding_courier')) {
    messages.push({
      id: `${saleId}:confirmed`,
      text: `A revenda confirmou o seu pedido nº ${saleId}. Já estamos procurando um motoboy.`,
    });
  }
  if (reached('on_the_way')) {
    messages.push({
      id: `${saleId}:on_the_way`,
      text: `Seu pedido saiu para entrega! O motoboy ${COURIER.name} (${COURIER.vehicle}) está a caminho. Acompanhe a localização dele:`,
      courier: true,
    });
  }
  if (reached('arrived')) {
    messages.push({
      id: `${saleId}:arrived`,
      text: `O motoboy ${COURIER.name} chegou! Ele está na frente do seu endereço com o seu gás.`,
    });
  }

  let courier: DeliveryStatus['courier'] = null;
  if (reached('on_the_way')) {
    const trip = STAGE_STARTS.arrived - STAGE_STARTS.on_the_way;
    const progress = Math.min(1, (elapsed - STAGE_STARTS.on_the_way) / trip);
    const position = along(SHOP_POINT, destination, progress);
    courier = {
      ...COURIER,
      position,
      remainingMeters: Math.round(distanceMeters(position, destination)),
    };
  }

  return {
    saleId,
    stage,
    steps,
    messages,
    courier,
    shop: SHOP_POINT,
    destination,
    finished: reached('arrived'),
  };
}

/** Rota com uma curva, para o motoboy não andar em linha reta. */
function along(from: Point, to: Point, t: number): Point {
  const eased = t * t * (3 - 2 * t);
  // Desvio lateral que some nas pontas.
  const bend = Math.sin(Math.PI * eased) * 0.15;
  const dLat = to.latitude - from.latitude;
  const dLon = to.longitude - from.longitude;
  return {
    latitude: from.latitude + dLat * eased - dLon * bend,
    longitude: from.longitude + dLon * eased + dLat * bend,
  };
}

/** Destino de demonstração a uns 1,5 km da revenda, estável por venda. */
function nearby(p: Point, seed: number): Point {
  const angle = ((seed * 137) % 360) * (Math.PI / 180);
  return {
    latitude: p.latitude + Math.sin(angle) * 0.012,
    longitude: p.longitude + Math.cos(angle) * 0.012,
  };
}

export function distanceMeters(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * rad) *
      Math.cos(b.latitude * rad) *
      Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}
