/**
 * Endereço a partir de um ponto no mapa. O cliente manda a localização do
 * WhatsApp e o bot descobre a rua e o bairro, para pedir só o número.
 *
 * Falha, demora ou ponto sem rua: devolve null e a conversa segue pedindo
 * o endereço escrito, como antes. Nunca trava o pedido.
 */
import { z } from 'zod';

export interface Place {
  street: string;
  neighborhood: string;
  city?: string;
  state?: string;
  postalCode?: string;
}

/** Token de injeção do geocodificador no Nest (trocável nos testes). */
export const REVERSE_GEOCODER = Symbol('REVERSE_GEOCODER');

export interface ReverseGeocoder {
  lookup(latitude: number, longitude: number): Promise<Place | null>;
}

/** Sem geocodificação (testes, ou desligado por REVERSE_GEOCODING=false). */
export const NO_GEOCODER: ReverseGeocoder = {
  lookup: () => Promise.resolve(null),
};

export const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/reverse';

const nominatimResponse = z.object({
  address: z
    .object({
      road: z.string().optional(),
      pedestrian: z.string().optional(),
      suburb: z.string().optional(),
      neighbourhood: z.string().optional(),
      quarter: z.string().optional(),
      city_district: z.string().optional(),
      city: z.string().optional(),
      town: z.string().optional(),
      village: z.string().optional(),
      municipality: z.string().optional(),
      state: z.string().optional(),
      postcode: z.string().optional(),
    })
    .optional(),
});

export interface NominatimOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** A política do Nominatim pede no máximo 1 requisição por segundo. */
  minIntervalMs?: number;
  now?: () => number;
}

/**
 * OpenStreetMap (Nominatim): gratuito e sem chave. Política de uso: até 1
 * requisição por segundo, com identificação do aplicativo, e cache. O
 * ponto vai para o OpenStreetMap; o texto do cliente, não.
 */
export class NominatimGeocoder implements ReverseGeocoder {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly minIntervalMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, Place | null>();
  private lastRequestAt = Number.NEGATIVE_INFINITY;

  constructor(options: NominatimOptions = {}) {
    this.baseUrl = options.baseUrl ?? NOMINATIM_URL;
    this.fetchFn = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 4000;
    this.minIntervalMs = options.minIntervalMs ?? 1000;
    this.now = options.now ?? (() => Date.now());
  }

  async lookup(latitude: number, longitude: number): Promise<Place | null> {
    // ~10 m: o mesmo ponto não consulta de novo.
    const key = `${latitude.toFixed(4)},${longitude.toFixed(4)}`;
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;

    // Acima do limite, não espera: segue sem o endereço (o pedido não para).
    if (this.now() - this.lastRequestAt < this.minIntervalMs) return null;
    this.lastRequestAt = this.now();

    const url = new URL(this.baseUrl);
    url.search = new URLSearchParams({
      format: 'jsonv2',
      lat: String(latitude),
      lon: String(longitude),
      addressdetails: '1',
      'accept-language': 'pt-BR',
    }).toString();
    let place: Place | null;
    try {
      const response = await this.fetchFn(url, {
        headers: { 'User-Agent': 'revgas-ai-flow/0.1 (prototipo academico)' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) return null;
      const parsed = nominatimResponse.safeParse(await response.json());
      place = parsed.success ? toPlace(parsed.data.address) : null;
    } catch {
      return null; // Rede, timeout ou JSON inválido: sem endereço.
    }
    this.cache.set(key, place);
    return place;
  }
}

function toPlace(
  a: z.infer<typeof nominatimResponse>['address'],
): Place | null {
  if (!a) return null;
  const street = a.road ?? a.pedestrian;
  const neighborhood =
    a.suburb ?? a.neighbourhood ?? a.quarter ?? a.city_district;
  if (!street || !neighborhood) return null;
  const city = a.city ?? a.town ?? a.village ?? a.municipality;
  return {
    street,
    neighborhood,
    ...(city ? { city } : {}),
    ...(a.state ? { state: a.state } : {}),
    ...(a.postcode ? { postalCode: a.postcode } : {}),
  };
}
