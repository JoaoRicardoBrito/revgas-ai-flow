import type { ReactNode } from 'react';
import { Bike, House, Store } from 'lucide-react';
import type { DeliveryStatus, Point } from './api';

const WIDTH = 320;
const HEIGHT = 170;
const PAD = 28;

/**
 * Localização do motoboy, como a que o WhatsApp mostra: revenda, rota,
 * cliente e a moto se movendo. Desenho próprio (sem serviço de mapa); o
 * link abre o ponto no OpenStreetMap.
 */
export function CourierMap({ delivery }: { delivery: DeliveryStatus }) {
  const { courier, shop, destination, finished } = delivery;
  if (!courier) return null;

  const project = projector([shop, destination, courier.position]);
  const from = project(shop);
  const to = project(destination);
  const moto = project(courier.position);
  const osm = `https://www.openstreetmap.org/?mlat=${courier.position.latitude}&mlon=${courier.position.longitude}#map=17/${courier.position.latitude}/${courier.position.longitude}`;

  return (
    <figure className="courier-map">
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={
          finished
            ? 'O motoboy chegou ao seu endereço'
            : `Motoboy a ${formatMeters(courier.remainingMeters)} do seu endereço`
        }
      >
        <defs>
          <pattern
            id="grid"
            width="24"
            height="24"
            patternUnits="userSpaceOnUse"
          >
            <path d="M 24 0 L 0 0 0 24" className="grid" />
          </pattern>
        </defs>
        <rect width={WIDTH} height={HEIGHT} fill="url(#grid)" />
        <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} className="route" />
        <line
          x1={from.x}
          y1={from.y}
          x2={moto.x}
          y2={moto.y}
          className="done"
        />
        <Pin at={from} label="Revenda">
          <Store />
        </Pin>
        <Pin at={to} label="Você" home>
          <House />
        </Pin>
        <g
          className="moto"
          style={{ transform: `translate(${moto.x}px, ${moto.y}px)` }}
        >
          <circle r="15" />
          <Bike x={-9} y={-9} width={18} height={18} />
        </g>
      </svg>
      <figcaption>
        <span>
          <strong>{courier.name}</strong> · {courier.vehicle}
        </span>
        <span className="eta">
          {finished
            ? 'Chegou'
            : `Faltam ${formatMeters(courier.remainingMeters)}`}
        </span>
        <a href={osm} target="_blank" rel="noreferrer">
          Abrir no mapa
        </a>
      </figcaption>
    </figure>
  );
}

function Pin({
  at,
  label,
  home = false,
  children,
}: {
  at: { x: number; y: number };
  label: string;
  home?: boolean;
  children: ReactNode;
}) {
  return (
    <g
      className={home ? 'pin home' : 'pin'}
      transform={`translate(${at.x} ${at.y})`}
    >
      <circle r="13" />
      <g transform="translate(-8 -8) scale(0.667)">{children}</g>
      <text y="27" textAnchor="middle">
        {label}
      </text>
    </g>
  );
}

/** Lat/lon para o desenho, mantendo a proporção. */
function projector(points: Point[]) {
  const lats = points.map((p) => p.latitude);
  const lons = points.map((p) => p.longitude);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);
  const span = Math.max(maxLat - minLat, maxLon - minLon, 1e-4);
  const scale = Math.min(WIDTH - 2 * PAD, HEIGHT - 2 * PAD - 14) / span;
  const offsetX = (WIDTH - (maxLon - minLon) * scale) / 2;
  const offsetY = (HEIGHT - 14 - (maxLat - minLat) * scale) / 2;
  return (p: Point) => ({
    x: offsetX + (p.longitude - minLon) * scale,
    // Norte para cima.
    y: offsetY + (maxLat - p.latitude) * scale,
  });
}

function formatMeters(m: number): string {
  return m >= 1000
    ? `${(m / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} km`
    : `${Math.max(0, Math.round(m / 10) * 10)} m`;
}
