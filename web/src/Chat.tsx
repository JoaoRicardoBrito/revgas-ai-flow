import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  currentLocation,
  type DeliveryStatus,
  type Outgoing,
  type Reply,
} from './api';
import { CourierMap } from './CourierMap';
import { OrderTicket } from './OrderTicket';
import { parsePix } from './pix';
import { PixCard } from './PixCard';
import { QuickReplies } from './QuickReplies';
import { parseTicket } from './ticket';

export interface Entry {
  from: 'customer' | 'bot' | 'system';
  reply: Reply;
  /** Mensagem com a localização do motoboy (entrega simulada). */
  courier?: boolean;
}

const SUGGESTIONS = ['oi', 'quero o de sempre', 'quero um P13'];

/** Conversa estilo comanda: mensagens, respostas rápidas e campo. */
export function Chat({
  entries,
  busy,
  ready,
  notice,
  delivery,
  onSend,
}: {
  entries: Entry[];
  busy: boolean;
  /** Entrega simulada em andamento, para o mapa do motoboy. */
  delivery: DeliveryStatus | null;
  /** Há cliente selecionado. */
  ready: boolean;
  notice: string | null;
  onSend: (message: Outgoing, shown: string) => void;
}) {
  const [text, setText] = useState('');
  const [locating, setLocating] = useState(false);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [entries.length]);

  async function shareLocation() {
    setLocating(true);
    try {
      const { point, real } = await currentLocation();
      onSend(
        { location: point },
        real
          ? '📍 Localização enviada'
          : '📍 Localização de demonstração (centro de Teresina)',
      );
    } finally {
      setLocating(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const typed = text.trim();
    if (!typed || busy || !ready) return;
    setText('');
    onSend({ text: typed }, typed);
  }

  /** Só a última resposta do bot mantém as teclas ativas. */
  const lastBot = entries.findLastIndex((e) => e.from === 'bot');
  const hasText = text.trim().length > 0;

  return (
    <>
      <div className="messages" aria-live="polite">
        {notice && <p className="system">{notice}</p>}
        {!notice && entries.length === 0 && (
          <div className="empty">
            <p>Comece um pedido como o cliente faria:</p>
            <div className="keys">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  className="key"
                  disabled={busy || !ready}
                  onClick={() => onSend({ text: s }, s)}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {entries.map((entry, i) => (
          <Message
            key={i}
            entry={entry}
            keys={i === lastBot}
            busy={busy}
            delivery={delivery}
            onSend={onSend}
          />
        ))}
        <div ref={end} />
      </div>

      <form className="composer" onSubmit={submit}>
        <button
          type="button"
          className="locate"
          aria-label="Enviar localização"
          title="Enviar localização"
          aria-busy={locating}
          disabled={busy || !ready || locating}
          onClick={() => void shareLocation()}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 21s-6.5-6.2-6.5-11.2a6.5 6.5 0 0 1 13 0C18.5 14.8 12 21 12 21z" />
            <circle cx="12" cy="9.8" r="2.3" />
          </svg>
        </button>
        <input
          aria-label="Mensagem"
          placeholder="Escreva como o cliente…"
          maxLength={1000}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          type="submit"
          className={`send ${hasText ? 'arrow' : ''}`}
          aria-label="Enviar"
          disabled={busy || !ready || !hasText}
        >
          {hasText ? (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 12h15m-6-6 6 6-6 6" />
            </svg>
          ) : (
            'Enviar'
          )}
        </button>
      </form>
    </>
  );
}

function Message({
  entry,
  keys,
  busy,
  delivery,
  onSend,
}: {
  entry: Entry;
  keys: boolean;
  busy: boolean;
  delivery: DeliveryStatus | null;
  onSend: (message: Outgoing, shown: string) => void;
}) {
  const { reply } = entry;
  if (entry.from !== 'bot') {
    return (
      <div className={`msg ${entry.from}`}>
        <p>{reply.text}</p>
      </div>
    );
  }

  const ticket = parseTicket(reply.text);
  const pix = ticket ? null : parsePix(reply.text);
  return (
    <div className="msg bot">
      {pix ? (
        <PixCard pix={pix} />
      ) : ticket ? (
        <>
          {ticket.heading.length > 0 && <p>{ticket.heading.join('\n')}</p>}
          <OrderTicket ticket={ticket} />
          {ticket.footer.length > 0 && (
            <p className="muted">{ticket.footer.join('\n')}</p>
          )}
        </>
      ) : (
        <p>{reply.text}</p>
      )}
      {entry.courier && delivery?.courier && <CourierMap delivery={delivery} />}
      {keys && reply.buttons && (
        <QuickReplies
          buttons={reply.buttons}
          list={reply.presentation === 'list'}
          disabled={busy}
          onPick={(b) => onSend({ buttonId: b.id }, b.label)}
        />
      )}
    </div>
  );
}
