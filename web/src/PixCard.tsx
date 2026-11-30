import qrcode from 'qrcode-generator';
import { useEffect, useMemo, useState } from 'react';
import type { PixMessage } from './pix';

/**
 * QR e botão de copiar do Pix fictício. O QR guarda o mesmo código da
 * mensagem, que nenhum banco aceita (chave `.invalid` e CRC invertido).
 */
export function PixCard({ pix }: { pix: PixMessage }) {
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null);

  useEffect(() => {
    if (!copied) return undefined;
    const reset = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(reset);
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(pix.code);
      setCopied('ok');
    } catch {
      setCopied(copyWithSelection(pix.code) ? 'ok' : 'fail');
    }
  }

  return (
    <div className="pix">
      {pix.heading && <p>{pix.heading}</p>}
      <div className="pix-card">
        <QrCode data={pix.code} />
        <div className="pix-side">
          <span className="pix-tag">Demonstração · não pague</span>
          <code className="pix-code">{pix.code}</code>
          <button
            type="button"
            className="key copy"
            onClick={() => void copy()}
          >
            {copied === 'ok' ? 'Copiado' : 'Copiar código Pix'}
          </button>
          <span
            className={`pix-status ${copied === 'fail' ? 'fail' : ''}`}
            role="status"
          >
            {copied === 'ok' && 'Código copiado. Cole no app do banco.'}
            {copied === 'fail' &&
              'Não deu para copiar. Selecione o código e copie.'}
          </span>
        </div>
      </div>
      {pix.footer && <p className="muted">{pix.footer}</p>}
    </div>
  );
}

/**
 * Plano B quando a API de área de transferência recusa (página sem foco,
 * navegador antigo ou sem contexto seguro).
 */
function copyWithSelection(text: string): boolean {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  try {
    // Obsoleto, mas é o único caminho que resta quando o de cima falha.
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

function QrCode({ data }: { data: string }) {
  /** Um caminho SVG só, com um quadrado por módulo escuro. */
  const { size, path } = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(data);
    qr.make();
    const count = qr.getModuleCount();
    let d = '';
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (qr.isDark(row, col)) d += `M${col} ${row}h1v1h-1z`;
      }
    }
    return { size: count, path: d };
  }, [data]);

  const quiet = 2;
  return (
    <svg
      className="qr"
      viewBox={`${-quiet} ${-quiet} ${size + quiet * 2} ${size + quiet * 2}`}
      role="img"
      aria-label="QR code do Pix de demonstração"
      shapeRendering="crispEdges"
    >
      <rect
        x={-quiet}
        y={-quiet}
        width={size + quiet * 2}
        height={size + quiet * 2}
        className="qr-bg"
      />
      <path d={path} className="qr-dots" />
    </svg>
  );
}
