import './game-hub.css';

const symbols = {
  bot: 'M12 3v4 M5 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2 M8 12v1 M16 12v1 M10 16h4',
  online: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M2 12h20 M12 2c-6 6-6 14 0 20 6-6 6-14 0-20',
  local:
    'M12 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M1 20a7 6 0 0 1 14 0 M16 4a4 4 0 0 1 0 8 M17 15q5 0 6 5',
};
export function GameMode({
  mode,
  title,
  detail,
  onClick,
}: {
  mode: keyof typeof symbols;
  title: string;
  detail: string;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      className={'game-mode game-mode-' + mode}
      aria-label={title}
      onClick={onClick}
    >
      <svg
        viewBox="0 0 24 24"
        width="24"
        height="24"
        stroke="currentColor"
        fill="none"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={symbols[mode]} />
      </svg>
      <span>
        <strong>{title}</strong>
        <small>{detail}</small>
      </span>
      <span aria-hidden="true">→</span>
    </button>
  );
}
