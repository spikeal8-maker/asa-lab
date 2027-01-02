import { useAnchoredMenu } from './studio-code-ui';
import {
  lazy,
  Suspense,
  useState,
  useRef,
  useLayoutEffect,
  type ComponentProps,
  type RefObject,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { StudioInstruments } from './RobotAssemblyPanel';
import { StudioIcon } from './StudioIcon';
import { PenDrawing } from './studio-pen';
import {
  names,
  loadWindows,
  saveWindows,
  stackWindows,
  type Kind,
  type Rect,
} from './studio-window-layout';
const Spatial = lazy(() => import('./RobotFieldSpatialView'));
const clamp = (n: number, a: number, b: number) => Math.min(Math.max(a, n), b);
export function windowBounds(box: Rect, width: number, height: number) {
  const w = clamp(box.w, 224, Math.max(1, width - 12)),
    h = clamp(box.h, 146, Math.max(1, height - 12));
  return { w, h, x: clamp(box.x, 6, width - 6 - w), y: clamp(box.y, 6, height - h - 6) };
}
type Content = ComponentProps<typeof StudioInstruments> & {
  grid: boolean;
  guides: import('./studio-field-display').FieldGuides;
};
function Pane({
  kind,
  raise,
  close,
  data,
  index,
  frame,
  width,
  height,
  commit,
}: {
  frame: Rect;
  width: number;
  height: number;
  commit: (rect: Rect) => void;
  kind: Kind;
  raise: () => void;
  close: () => void;
  data: Content;
  index: number;
}) {
  const drag = useRef<{ start: Rect; x: number; y: number; id: number } | null>(null);
  const [preview, setPreview] = useState<Rect>();
  const rect = windowBounds(preview ?? frame, width, height);
  function move(box: Rect) {
    const bounded = windowBounds(box, width, height);
    if (drag.current) setPreview(bounded);
    else commit(bounded);
  }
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
      onLostPointerCapture(e: PointerEvent<HTMLButtonElement>) {
        if (e.pointerId !== drag.current?.id) return;
        if (preview) commit(preview);
        setPreview(undefined);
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
              showGrid={kind === 'field' && data.grid}
              guides={data.guides}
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
  anchor,
  data,
  open,
  hide,
  visible,
  projectId,
  restoreLayout,
  precision,
}: {
  projectId: string;
  precision?: { active: boolean; toggle: () => void } | undefined;
  restoreLayout?: (() => void) | undefined;
  anchor: RefObject<HTMLButtonElement | null>;
  data: Content;
  open: boolean;
  hide: () => void;
  visible: boolean;
}) {
  const list = useAnchoredMenu<HTMLDivElement>(open, anchor, hide);
  const [layout, update] = useState(() => {
    const saved = loadWindows(projectId);
    return stackWindows(saved, saved.items);
  });
  const layer = useRef<HTMLDivElement>(null);
  const [{ width, height }, measure] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = layer.current!;
    function resize() {
      measure({ width: el.clientWidth, height: el.clientHeight });
    }
    resize();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', resize);
      return () => window.removeEventListener('resize', resize);
    }
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const { items } = layout;
  const size = width <= 900 ? 'compact' : 'desktop';
  const previous = useRef(layout);
  useLayoutEffect(() => {
    if (previous.current !== layout) saveWindows(projectId, layout);
    previous.current = layout;
  }, [layout, projectId]);
  const change = (next: Kind[]) => update((old) => stackWindows(old, next));
  return (
    <div ref={layer} className="studio-window-layer" hidden={!visible}>
      {open && (
        <>
          <button
            type="button"
            aria-label="Закрыть выбор окон"
            onClick={hide}
            className="studio-window-dismiss"
          />
          <div
            ref={list}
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
            {precision && (
              <button
                type="button"
                aria-pressed={precision.active}
                title="Координаты, строгая привязка к сетке и инструменты для разметки поля"
                onClick={() => {
                  precision.toggle();
                  hide();
                }}
              >
                <StudioIcon name="tune" />
                Точная разметка
              </button>
            )}
            {restoreLayout && (
              <button type="button" onClick={restoreLayout}>
                <StudioIcon name="fit" />
                Восстановить расположение панелей
              </button>
            )}
            {items.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  update(stackWindows({ items: [], desktop: {}, compact: {} }, items));
                  hide();
                }}
              >
                <StudioIcon name="undo" />
                Сбросить позиции
              </button>
            )}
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
            width={width}
            height={height}
            frame={layout[size][kind]!}
            commit={(rect) => update((old) => ({ ...old, [size]: { ...old[size], [kind]: rect } }))}
            close={() => change(items.filter((k) => k !== kind))}
            raise={() => {
              if (index !== items.length - 1) change([...items.filter((k) => k !== kind), kind]);
            }}
          />
        ))}
    </div>
  );
}
