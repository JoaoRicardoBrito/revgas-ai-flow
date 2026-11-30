import type { Button } from './api';

/** Respostas rápidas como teclas. Lista (mais de 3) em coluna. */
export function QuickReplies({
  buttons,
  list,
  disabled,
  onPick,
}: {
  buttons: Button[];
  list: boolean;
  disabled: boolean;
  onPick: (button: Button) => void;
}) {
  return (
    <div className={`keys ${list ? 'list' : ''}`}>
      {buttons.map((b) => (
        <button
          key={b.id}
          type="button"
          className="key"
          disabled={disabled}
          onClick={() => onPick(b)}
        >
          {b.label}
        </button>
      ))}
    </div>
  );
}
