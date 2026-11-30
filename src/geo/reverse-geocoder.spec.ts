import { describe, expect, it } from 'vitest';
import { NominatimGeocoder } from './reverse-geocoder.js';

/** Resposta do Nominatim como a vista em 2026-11-30 (centro de Teresina). */
const CENTRO = {
  address: {
    house_number: '3478',
    road: 'Avenida Miguel Rosa',
    suburb: 'Centro',
    city: 'Teresina',
    state: 'Piauí',
    postcode: '64001-490',
  },
};

function geocoder(body: unknown, status = 200) {
  const calls: URL[] = [];
  let clock = 0;
  const fetch: typeof globalThis.fetch = (input) => {
    calls.push(
      input instanceof URL
        ? input
        : new URL(typeof input === 'string' ? input : input.url),
    );
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  };
  const geo = new NominatimGeocoder({
    fetch,
    now: () => clock,
  });
  return {
    geo,
    calls,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('NominatimGeocoder', () => {
  it('rua, bairro, cidade e estado; ignora o número do vizinho', async () => {
    const { geo, calls } = geocoder(CENTRO);
    const place = await geo.lookup(-5.0892, -42.8016);
    expect(place).toEqual({
      street: 'Avenida Miguel Rosa',
      neighborhood: 'Centro',
      city: 'Teresina',
      state: 'Piauí',
      postalCode: '64001-490',
    });
    expect(calls[0]?.searchParams.get('accept-language')).toBe('pt-BR');
  });

  it('ponto sem rua ou sem bairro: null', async () => {
    const { geo } = geocoder({ address: { suburb: 'Centro' } });
    await expect(geo.lookup(-5.1, -42.8)).resolves.toBeNull();
  });

  it('erro do serviço: null, sem travar', async () => {
    const { geo } = geocoder({}, 503);
    await expect(geo.lookup(-5.1, -42.8)).resolves.toBeNull();
  });

  it('o mesmo ponto não consulta de novo', async () => {
    const { geo, calls, advance } = geocoder(CENTRO);
    await geo.lookup(-5.0892, -42.8016);
    advance(5000);
    await geo.lookup(-5.08921, -42.80161);
    expect(calls).toHaveLength(1);
  });

  it('acima de 1 consulta por segundo, não consulta (política do serviço)', async () => {
    const { geo, calls } = geocoder(CENTRO);
    await geo.lookup(-5.0892, -42.8016);
    await expect(geo.lookup(-5.2, -42.9)).resolves.toBeNull();
    expect(calls).toHaveLength(1);
  });
});
