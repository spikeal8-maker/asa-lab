import { lessonKeys } from '@asa-lab/robotics/document';
import { useLayoutEffect, useEffect, useRef, useState } from 'react';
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
  const [extraKey, setExtraKey] = useState('KeyA');
  const panel = useRef<HTMLDivElement>(null);
  const position = useRef<{ x: number; y: number } | undefined>(undefined);
  const drag = useRef<{
    id: number;
    startX: number;
    startY: number;
    dx: number;
    dy: number;
    moved: boolean;
  } | null>(null);
  const ignoreClick = useRef(false);
  function place(x?: number, y?: number) {
    const node = panel.current,
      area = node?.parentElement;
    if (!node || !area) return;
    const rect = area.getBoundingClientRect();
    const maxX = Math.max(0, area.clientWidth - node.offsetWidth - 8);
    const maxY = Math.max(0, area.clientHeight - node.offsetHeight - 8);
    const point = position.current;
    if (!point && x === undefined) return;
    const left = Math.max(4, Math.min(maxX, x === undefined ? point!.x * maxX : x - rect.left));
    const top = Math.max(4, Math.min(maxY, y === undefined ? point!.y * maxY : y - rect.top));
    if (x !== undefined)
      position.current = { x: left / Math.max(4, maxX), y: top / Math.max(4, maxY) };
    Object.assign(node.style, {
      left: left + 'px',
      top: top + 'px',
      bottom: 'auto',
      right: 'auto',
    });
  }
  useLayoutEffect(() => {
    const node = panel.current,
      area = node?.parentElement;
    if (!node || !area) return;
    let storedKey = '';
    function restore() {
      if (!area || !node || !area.clientWidth || !area.clientHeight) return;
      const key = 'asa.studio.fieldPad.' + (area.clientWidth < 540 ? 'small' : 'large');
      if (storedKey !== key) {
        storedKey = key;
        position.current = undefined;
        node.style.left = node.style.top = node.style.bottom = node.style.right = '';
        try {
          const data = JSON.parse(localStorage.getItem(key) ?? 'null');
          if (data && [data.x, data.y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1))
            position.current = data;
        } catch {
          /* The pad can still move in a private window. */
        }
      }
      place();
    }
    restore();
    if (typeof ResizeObserver === 'undefined') return;
    const resize = new ResizeObserver(restore);
    resize.observe(node);
    resize.observe(area);
    return () => resize.disconnect();
  }, []);
  useLayoutEffect(() => place(), [open, running]);
  function save() {
    const area = panel.current?.parentElement;
    if (!area || !position.current) return;
    try {
      localStorage.setItem(
        'asa.studio.fieldPad.' + (area.clientWidth < 540 ? 'small' : 'large'),
        JSON.stringify(position.current),
      );
    } catch {
      /* Optional preference. */
    }
  }
  const handle = {
    onPointerDown(e: React.PointerEvent<HTMLButtonElement>) {
      if (e.button !== 0 || drag.current) return;
      const rect = panel.current!.getBoundingClientRect();
      ignoreClick.current = false;
      drag.current = {
        id: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        dx: e.clientX - rect.left,
        dy: e.clientY - rect.top,
        moved: false,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
      e.stopPropagation();
    },
    onPointerMove(e: React.PointerEvent<HTMLButtonElement>) {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 4) return;
      d.moved = true;
      place(e.clientX - d.dx, e.clientY - d.dy);
    },
    onLostPointerCapture(e: React.PointerEvent<HTMLButtonElement>) {
      if (drag.current?.id !== e.pointerId) return;
      ignoreClick.current = drag.current.moved;
      if (drag.current.moved) save();
      drag.current = null;
    },
    onKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
      if (!e.key.startsWith('Arrow')) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = panel.current!.getBoundingClientRect();
      const step = e.shiftKey ? 32 : 8;
      place(
        rect.left + step * (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')),
        rect.top + step * (Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')),
      );
      save();
    },
  };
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
      ref={panel}
      data-open={open}
      role="group"
      aria-label="Управление программой"
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="studio-pad-head">
        <button
          {...handle}
          type="button"
          aria-label="Экранные клавиши"
          aria-expanded={open}
          title="Экранные клавиши · потяните, чтобы переместить"
          onClick={(e) => {
            if (e.detail && ignoreClick.current) {
              ignoreClick.current = false;
              return;
            }
            setOpen(!open);
          }}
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
          <button
            type="button"
            {...handle}
            aria-label="Переместить экранные клавиши"
            title="Потяните или перемещайте стрелками"
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="1.75"
              aria-hidden="true"
            >
              <path d="M3 12h18m-9-9v18M6 9l-3 3 3 3m12-6 3 3-3 3M9 6l3-3 3 3M9 18l3 3 3-3" />
            </svg>
          </button>
        )}
      </div>
      {open && (
        <div className="studio-field-keys">
          {[...keys, [extraKey, extraKey.replace(/^(?:Key|Digit)/, ''), 0] as const].map(
            ([code, label, angle]) => (
              <button
                type="button"
                key={code}
                className={
                  code === 'Space'
                    ? 'studio-pad-space'
                    : code === extraKey
                      ? 'studio-pad-extra'
                      : undefined
                }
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
                {code === 'Space' || code === extraKey ? (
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
            ),
          )}
          <select
            aria-label="Дополнительная клавиша"
            title="Назначить клавишу"
            value={extraKey}
            onChange={(e) => {
              for (const [id, code] of pointers.current) if (code === extraKey) change(id);
              setExtraKey(e.target.value);
            }}
          >
            {lessonKeys
              .filter((code) => !code.startsWith('Arrow') && code !== 'Space')
              .map((code) => (
                <option key={code} value={code}>
                  {code.replace(/^(?:Key|Digit)/, '')}
                </option>
              ))}
          </select>
          {!running && <small>Для блока «Клавиша нажата»</small>}
        </div>
      )}
    </div>
  );
}
