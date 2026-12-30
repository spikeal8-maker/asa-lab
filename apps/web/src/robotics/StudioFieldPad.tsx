import { keyLabel } from './studio-actions';
import { useLayoutEffect, useEffect, useRef, useState } from 'react';
const arrows = ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'];
const letters = ['KeyW', 'KeyA', 'KeyS', 'KeyD'];
function publish(pressed: Map<number, string>) {
  window.dispatchEvent(
    new CustomEvent('studio-field-keys', { detail: [...new Set(pressed.values())] }),
  );
}

// This is the lesson keyboard, including chords. The program itself decides
// which motors or joints to operate, just as with a physical keyboard.
export function StudioFieldPad({ keys }: { keys: readonly string[] }) {
  const [open, setOpen] = useState(true);
  const [hardware, setHardware] = useState<readonly string[]>([]);
  const layout = keys.some((k) => arrows.includes(k))
    ? arrows
    : letters.filter((k) => keys.includes(k)).length >= 2
      ? letters
      : [];
  const directions = layout.filter((k) => keys.includes(k));
  const others = keys.filter((k) => !directions.includes(k));
  const cross = directions.length > 1 && directions.includes(layout[0]!);
  const extras = [...(cross ? [] : directions), ...others];
  const [page, setPage] = useState(0);
  const perPage = cross ? 2 : 4;
  const pages = Math.ceil(extras.length / perPage);
  const current = page < pages ? page : 0;
  const visible = extras.slice(current * perPage, (current + 1) * perPage);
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
  useLayoutEffect(() => place(), [open, keys]);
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
      if (e.key === 'Escape' && !keys.includes('Escape')) setOpen(false);
    }
    function reflect(e: Event) {
      setHardware((e as CustomEvent<string[]>).detail);
    }
    if (!open) return;
    window.addEventListener('studio-held-keys', reflect);
    clear();
    window.addEventListener('keydown', escape);
    window.addEventListener('blur', clear);
    document.addEventListener('visibilitychange', clear);
    return () => {
      window.removeEventListener('studio-held-keys', reflect);
      held.clear();
      publish(held);
      window.removeEventListener('keydown', escape);
      window.removeEventListener('blur', clear);
      document.removeEventListener('visibilitychange', clear);
    };
  }, [open, keys]);
  function change(id: number, code?: string) {
    const held = pointers.current;
    if (code) held.set(id, code);
    else if (!held.delete(id)) return;
    publish(held);
    setDown([...held.values()]);
  }

  function control(code: string) {
    const arrow = arrows.indexOf(code);
    const label = keyLabel(code).replace(/^[↑←↓→] /, '');
    const active = hardware.includes(code) || down.includes(code);
    return (
      <button
        type="button"
        className="studio-pad-key"
        data-pad-code={code}
        data-dir={cross ? layout.indexOf(code) : -1}
        key={code}
        aria-label={label}
        aria-pressed={active}
        title={label + ' · удерживайте'}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          change(e.pointerId, code);
        }}
        onPointerMove={(e) => {
          if (!pointers.current.has(e.pointerId)) return;
          const el = document
            .elementFromPoint(e.clientX, e.clientY)
            ?.closest<HTMLElement>('[data-pad-code]');
          const next = el && panel.current?.contains(el) ? el.dataset.padCode : undefined;
          if (!next) {
            const area = panel.current?.getBoundingClientRect();
            if (
              !area ||
              e.clientX < area.left ||
              e.clientX > area.right ||
              e.clientY < area.top ||
              e.clientY > area.bottom
            )
              change(e.pointerId);
            return;
          }
          if (next !== pointers.current.get(e.pointerId)) change(e.pointerId, next);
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
        {arrow >= 0 ? (
          <svg
            width="23"
            height="23"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            style={{ transform: 'rotate(' + [0, -90, 180, 90][arrow] + 'deg)' }}
          >
            <path d="M12 19V5m-6 6 6-6 6 6" />
          </svg>
        ) : (
          label
        )}
      </button>
    );
  }
  return (
    <div
      ref={panel}
      className="studio-field-pad"
      role="group"
      aria-label="Клавиши программы"
      data-open={open}
      data-cross={cross}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="studio-pad-head">
        {open && (
          <button
            {...handle}
            type="button"
            data-pad-move="true"
            aria-label="Переместить пульт"
            title="Потяните или перемещайте стрелками"
          >
            <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
              {[4, 10, 16].map((x) => (
                <g key={x}>
                  <circle cx={x} cy="7" r="1.6" />
                  <circle cx={x} cy="13" r="1.6" />
                </g>
              ))}
            </svg>
          </button>
        )}
        {open && pages > 1 && (
          <button
            type="button"
            aria-label="Следующие клавиши"
            title="Следующие клавиши"
            onClick={() => {
              pointers.current.clear();
              publish(pointers.current);
              setDown([]);
              setPage((current + 1) % pages);
            }}
          >
            {current + 1}/{pages}
          </button>
        )}
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          aria-label={open ? 'Свернуть пульт' : 'Показать пульт'}
          title={open ? 'Свернуть пульт' : 'Показать пульт'}
        >
          <svg
            width="23"
            height="23"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            {open ? (
              <path d="m6 9 6 6 6-6" />
            ) : (
              <path d="M6 6h12q3 0 4 11c0 3-3 3-6-1H8c-3 4-6 4-6 1Q3 6 6 6Zm0 5h4m-2-2v4m7-1h.1M18 10h.1" />
            )}
          </svg>
        </button>
      </div>
      {open && cross && <div className="studio-pad-arrows">{directions.map(control)}</div>}
      {open && extras.length > 0 && (
        <div
          className="studio-pad-buttons"
          data-many={visible.length > 2 || (cross && visible.length > 1)}
        >
          {visible.map(control)}
        </div>
      )}
    </div>
  );
}
