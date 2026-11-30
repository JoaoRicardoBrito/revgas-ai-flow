import { describe, expect, it } from 'vitest';
import {
  deliveryStatus,
  distanceMeters,
  SHOP_POINT,
  STAGE_STARTS,
} from './delivery-timeline.js';

const sold = new Date('2026-11-30T12:00:00Z');
const after = (ms: number) => new Date(sold.getTime() + ms);
const near = { latitude: -5.08, longitude: -42.79 };

const at = (ms: number, destination: typeof near | null = near) =>
  deliveryStatus({
    saleId: 1001,
    saleCreatedAt: sold,
    now: after(ms),
    destination,
  });

describe('entrega simulada', () => {
  it('logo após a venda: aguardando confirmação, sem motoboy', () => {
    const s = at(1000);
    expect(s.stage).toBe('awaiting_confirmation');
    expect(s.steps.map((st) => st.name)).toEqual([
      'Aguardando confirmação',
      'Procurando motoboy',
      'Motoboy a caminho',
      'Chegada',
    ]);
    expect(s.steps.every((st) => !st.done)).toBe(true);
    expect(s.courier).toBeNull();
    expect(s.messages).toEqual([]);
  });

  it('confirmada: avisa e procura motoboy', () => {
    const s = at(STAGE_STARTS.finding_courier + 1);
    expect(s.stage).toBe('finding_courier');
    expect(s.steps[0]).toMatchObject({ name: 'Pedido confirmado', done: true });
    expect(s.messages.map((m) => m.id)).toEqual(['1001:confirmed']);
  });

  it('a caminho: manda a localização e o motoboy sai da revenda', () => {
    const s = at(STAGE_STARTS.on_the_way + 1);
    expect(s.stage).toBe('on_the_way');
    expect(s.messages.at(-1)).toMatchObject({
      id: '1001:on_the_way',
      courier: true,
    });
    expect(
      distanceMeters(s.courier?.position ?? near, SHOP_POINT),
    ).toBeLessThan(5);
  });

  it('o motoboy se aproxima do cliente', () => {
    const middle = STAGE_STARTS.on_the_way + 15_000;
    const early = at(middle - 5_000).courier?.remainingMeters ?? 0;
    const later = at(middle + 5_000).courier?.remainingMeters ?? 0;
    expect(later).toBeLessThan(early);
  });

  it('chegou: anuncia, para no endereço e termina', () => {
    const s = at(STAGE_STARTS.arrived + 1);
    expect(s.finished).toBe(true);
    expect(s.courier?.remainingMeters).toBe(0);
    expect(s.steps.every((st) => st.done)).toBe(true);
    expect(s.messages.at(-1)?.text).toMatch(/chegou/);
  });

  it('sem ponto do cliente, ou longe demais: destino perto da revenda', () => {
    const far = { latitude: -23.55, longitude: -46.63 }; // São Paulo
    for (const destination of [null, far]) {
      const s = at(1000, destination);
      expect(distanceMeters(SHOP_POINT, s.destination)).toBeLessThan(3000);
    }
  });

  it('o mesmo instante dá o mesmo estado', () => {
    expect(at(20_000)).toEqual(at(20_000));
  });
});
