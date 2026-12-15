import { useEffect, useRef, useState } from 'react';
const keys = [
  ['ArrowUp', 'Вверх', 0],
  ['ArrowLeft', 'Влево', -90],
  ['ArrowDown', 'Вниз', 180],
  ['ArrowRight', 'Вправо', 90],
  ['Space', 'Пробел', 0],
] as const;
function publish(pressed: Map<number, string>) {
  window.dispatchEvent(
    new CustomEvent('studio-field-keys', { detail: [...new Set(pressed.values())] }),
  );
}

// This is the lesson keyboard, including chords. The program itself decides
// which motors or joints to operate, just as with a physical keyboard.
export function StudioFieldPad({ running }: { running: boolean }) {
  const [open, setOpen] = useState(false);
  const [down, setDown] = useState<string[]>([]);
  const pointers = useRef(new Map<number, string>());
  useEffect(() => {
    const held = pointers.current;
    function clear() {
      held.clear();
      publish(held);
      setDown([]);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    clear();
    if (!open) return;
    window.addEventListener('keydown', escape);
    window.addEventListener('blur', clear);
    document.addEventListener('visibilitychange', clear);
    return () => {
      held.clear();
      publish(held);
      window.removeEventListener('keydown', escape);
      window.removeEventListener('blur', clear);
      document.removeEventListener('visibilitychange', clear);
    };
  }, [open, running]);
  function change(id: number, code?: string) {
    const held = pointers.current;
    if (code) held.set(id, code);
    else if (!held.delete(id)) return;
    publish(held);
    setDown([...held.values()]);
  }
  return (
    <div
      className="studio-field-pad"
      role="group"
      aria-label="Управление программой"
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        type="button"
        aria-label="Экранные клавиши"
        aria-expanded={open}
        title="Экранные клавиши"
        onClick={() => setOpen(!open)}
      >
        <svg
          viewBox="0 0 24 24"
          width="19"
          height="19"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <rect x="2" y="5" width="20" height="14" rx="3" />
          <path d="M6 9h.2M10 9h.2M14 9h.2M18 9h.2M6 12h.2M10 12h.2M14 12h.2M18 12h.2M8 15h8" />
        </svg>
      </button>
      {open && (
        <div className="studio-field-keys">
          {keys.map(([code, label, angle]) => (
            <button
              type="button"
              key={code}
              aria-label={label}
              aria-pressed={down.includes(code)}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                change(e.pointerId, code);
              }}
              onPointerUp={(e) => change(e.pointerId)}
              onLostPointerCapture={(e) => change(e.pointerId)}
              onPointerCancel={(e) => change(e.pointerId)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!e.repeat) change(-1, code);
                }
              }}
              onKeyUp={(e) => {
                if (e.key === 'Enter' || e.key === ' ') change(-1);
              }}
              onBlur={() => change(-1)}
            >
              {code === 'Space' ? (
                label
              ) : (
                <svg
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  style={{ transform: 'rotate(' + angle + 'deg)' }}
                >
                  <path d="M12 19V5m-6 6 6-6 6 6" />
                </svg>
              )}
            </button>
          ))}
          {!running && <small>Для блока «Клавиша нажата»</small>}
        </div>
      )}
    </div>
  );
}
