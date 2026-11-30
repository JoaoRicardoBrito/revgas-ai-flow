/** Chama da RevGás, sozinha: avatar do contato e ícone da aba. */
export function Flame({ size = 24 }: { size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="currentColor"
        d="M12.6 1.5c.7 3.6-1 5.4-2.8 7.4C8.2 10.7 7 12.4 7 15a5 5 0 0 0 10 0c0-2.4-1.1-3.9-2.2-5.2-.4 1.5-1.1 2.4-2 2.8.7-4 .1-8.2-.2-11.1z"
      />
    </svg>
  );
}

/** Marca em texto, até termos o logo oficial: REV em chumbo, GÁS em laranja. */
export function Wordmark() {
  return (
    <span className="wordmark" role="img" aria-label="RevGás">
      <span className="rev">REV</span>
      <span className="gas">GÁS</span>
    </span>
  );
}
