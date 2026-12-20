import {
  lazy,
  Suspense,
  useState,
  useRef,
  useLayoutEffect,
  type ComponentProps,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { StudioInstruments } from './RobotAssemblyPanel';
import { StudioIcon } from './StudioIcon';
import { PenDrawing } from './studio-pen';
const Spatial = lazy(() => import('./RobotFieldSpatialView'));
const names = { field: 'Поле', robot: 'Робот', sensors: 'Датчики', pen: 'Рисунок пера' };
type Kind = keyof typeof names;
type Rect = { x: number; y: number; w: number; h: number };
const clamp = (n: number, a: number, b: number) => Math.min(Math.max(a, n), b);
export function windowBounds(box: Rect, width: number, height: number) {
  const w = clamp(box.w, 224, Math.max(1, width - 12)),
    h = clamp(box.h, 146, Math.max(1, height - 12));
  return { w, h, x: clamp(box.x, 6, width - 6 - w), y: clamp(box.y, 6, height - h - 6) };
}
type Content = ComponentProps<typeof StudioInstruments>;
function Pane({
  kind,
  raise,
  close,
  data,
  index,
}: {
  kind: Kind;
  raise: () => void;
  close: () => void;
  data: Content;
  index: number;
}) {
  const node = useRef<HTMLElement>(null);
  const [rect, set] = useState<Rect>({
    x: 28 + (index % 2) * 382,
    y: 32 + Math.floor(index / 2) * 290 + index * 16,
    w: 366,
    h: kind === 'sensors' ? 224 : 278,
  });
  const drag = useRef<{ start: Rect; x: number; y: number; id: number } | null>(null);
  function move(box: Rect) {
    const el = node.current?.parentElement;
    if (!el) return;
    set(windowBounds(box, el.clientWidth, el.clientHeight));
  }
  useLayoutEffect(() => {
    const el = node.current!.parentElement!;
    const observer = new ResizeObserver(() =>
      set((old) => windowBounds(old, el.clientWidth, el.clientHeight)),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  function handle(resize = false) {
    const update = (start: Rect, dx: number, dy: number) =>
      move(
        resize
          ? { ...start, w: start.w + dx, h: start.h + dy }
          : { ...start, x: start.x + dx, y: start.y + dy },
      );
    return {
      onPointerDown(e: PointerEvent<HTMLButtonElement>) {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { start: rect, x: e.clientX, y: e.clientY, id: e.pointerId };
      },
      onPointerMove(e: PointerEvent<HTMLButtonElement>) {
        const d = drag.current;
        if (d && d.id === e.pointerId) update(d.start, e.clientX - d.x, e.clientY - d.y);
      },
      onLostPointerCapture() {
        drag.current = null;
      },
      onKeyDown(e: KeyboardEvent) {
        if (!e.key.startsWith('Arrow')) return;
        e.preventDefault();
        e.stopPropagation();
        const n = e.shiftKey ? 32 : 8;
        update(
          rect,
          e.key === 'ArrowLeft' ? -n : e.key === 'ArrowRight' ? n : 0,
          e.key === 'ArrowUp' ? -n : e.key === 'ArrowDown' ? n : 0,
        );
      },
    };
  }
  const { world, state, assembly, distance } = data;
  return (
    <section
      ref={node}
      role="region"
      aria-label={'Окно «' + names[kind] + '»'}
      className="studio-float"
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h, zIndex: index + 1 }}
      onFocusCapture={raise}
      onPointerDownCapture={raise}
    >
      <div className="studio-float-bar">
        <button
          type="button"
          {...handle()}
          title="Переместите за заголовок или стрелками"
          aria-label={'Переместить окно «' + names[kind] + '»'}
        >
          <StudioIcon name="split" />
          {names[kind]}
        </button>
        <button type="button" onClick={close} aria-label={'Закрыть окно «' + names[kind] + '»'}>
          ×
        </button>
      </div>
      <div className="studio-float-view">
        {kind === 'pen' ? (
          <PenDrawing
            state={state}
            width={world.field.widthMeters * 1000}
            height={world.field.heightMeters * 1000}
          />
        ) : kind === 'sensors' ? (
          <StudioInstruments {...data} inline />
        ) : (
          <Suspense fallback={<span>Подготовка 3D…</span>}>
            <Spatial
              world={world}
              state={state}
              studioAssembly={assembly}
              distance={distance}
              subject={kind}
              view="orbit"
              showGrid={kind === 'field'}
              active
            />
          </Suspense>
        )}
      </div>
      <button
        type="button"
        {...handle(true)}
        className="studio-float-size"
        aria-label={'Изменить размер окна «' + names[kind] + '»'}
      >
        <StudioIcon name="expand" />
      </button>
    </section>
  );
}

export function StudioWindows({
  data,
  open,
  hide,
  visible,
}: {
  data: Content;
  open: boolean;
  hide: () => void;
  visible: boolean;
}) {
  const [items, change] = useState<Kind[]>([]);
  return (
    <div className="studio-window-layer" hidden={!visible}>
      {open && (
        <>
          <button
            type="button"
            aria-label="Закрыть выбор окон"
            onClick={hide}
            className="studio-window-dismiss"
          />
          <div
            className="studio-window-list"
            role="group"
            aria-label="Дополнительные окна"
            onKeyDown={(e) => {
              if (e.key === 'Escape') hide();
            }}
          >
            {(Object.keys(names) as Kind[]).map((kind) => (
              <button
                type="button"
                key={kind}
                aria-pressed={items.includes(kind)}
                onClick={() => {
                  change(items.includes(kind) ? items.filter((k) => k !== kind) : [...items, kind]);
                  hide();
                }}
              >
                <StudioIcon
                  name={
                    kind === 'sensors'
                      ? 'gauge'
                      : kind === 'pen'
                        ? 'track'
                        : kind === 'robot'
                          ? 'chassis'
                          : 'top'
                  }
                />
                {names[kind]}
              </button>
            ))}
          </div>
        </>
      )}
      {visible &&
        items.map((kind, index) => (
          <Pane
            key={kind}
            kind={kind}
            data={data}
            index={index}
            close={() => change(items.filter((k) => k !== kind))}
            raise={() => {
              if (index !== items.length - 1) change([...items.filter((k) => k !== kind), kind]);
            }}
          />
        ))}
    </div>
  );
}
