import { useMemo, useEffect, useState, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { StudioIcon } from './StudioIcon';
import { FieldPanelIcon } from './FieldPanelIcon';

const labels = {
  field: 'Поле',
  robot: 'Робот',
  electronics: 'Электроника',
  program: 'Код',
  drawing: 'Рисунок',
};
export type Observation = keyof typeof labels;
type Page = Exclude<Observation, 'drawing'>;
export type Pair = [Observation, Observation];
const defaults: Record<Page, Pair> = {
  field: ['program', 'robot'],
  robot: ['field', 'electronics'],
  electronics: ['field', 'robot'],
  program: ['field', 'robot'],
};
const views = Object.keys(labels) as Observation[];
function load(key: string): Record<Page, Pair> {
  const result = { ...defaults };
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? '{}');
    for (const page of Object.keys(defaults) as Page[]) {
      const pair = stored?.[page];
      if (
        Array.isArray(pair) &&
        pair.length === 2 &&
        pair[0] !== pair[1] &&
        pair.every((v) => views.includes(v))
      )
        result[page] = [pair[0], pair[1]];
    }
  } catch {
    /* local storage disabled */
  }
  return result;
}
export function useObservationPair(projectId: string, page: Page, small: boolean) {
  const key = 'asa-lab:robotics:monitors:v1:' + projectId + (small ? ':mobile' : ':desktop');
  const [revision, renew] = useState(0);
  const [memory] = useState(() => new Map<string, Record<Page, Pair>>());
  const [only, focus] = useState<Observation | null>(null);
  useEffect(() => focus(null), [key, page]);
  const initial = useMemo(() => load(key), [key]);
  const prefs = memory.get(key) ?? initial;
  const pair = prefs[page];
  function store(next: Record<Page, Pair>) {
    memory.set(key, next);
    renew(revision + 1);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* keep this session */
    }
  }
  function choose(index: number, mode: Observation) {
    const next: Pair = [...pair];
    if (mode === next[1 - index]) next.reverse();
    else next[index] = mode;
    if (only) focus(mode);
    store({ ...prefs, [page]: next });
  }
  return {
    pair,
    only,
    focus,
    choose,
    reset: () => {
      focus(null);
      store(defaults);
    },
  };
}
function Icon({ kind }: { kind: Observation }) {
  return kind === 'robot' ? (
    <FieldPanelIcon name="robot" />
  ) : (
    <StudioIcon
      name={
        kind === 'field'
          ? 'catalog'
          : kind === 'drawing'
            ? 'pencil'
            : kind === 'program'
              ? 'code'
              : 'electronics'
      }
    />
  );
}

export function StudioChoice<T extends string>({
  kind,
  choose,
  children,
  render,
  options,
  label,
  caption,
  className,
  materials = false,
  disabled = false,
}: {
  kind: T;
  choose: (v: T) => void;
  children: ReactNode;
  render: (v: T) => ReactNode;
  options: readonly T[];
  label: string;
  caption: string;
  className: string;
  materials?: boolean;
  disabled?: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [pos, place] = useState<{ left: number; top: number }>();
  useEffect(() => {
    if (!pos) return;
    const close = (e: Event) => {
      if (!list.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node))
        place(undefined);
    };
    const dismiss = () => place(undefined);
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('resize', dismiss);
    list.current
      ?.querySelector<HTMLButtonElement>('button[aria-checked=true]')
      ?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [pos]);
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        className={className}
        ref={trigger}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={!!pos}
        onClick={() => {
          const rect = trigger.current!.getBoundingClientRect();
          place(
            pos
              ? undefined
              : {
                  left: Math.max(
                    6,
                    Math.min(rect.left, window.innerWidth - (materials ? 230 : 192)),
                  ),
                  top: Math.max(
                    6,
                    Math.min(rect.bottom + 4, window.innerHeight - (materials ? 345 : 232)),
                  ),
                },
          );
        }}
      >
        {children}
        <span aria-hidden="true">⌄</span>
      </button>
      {pos &&
        !disabled &&
        createPortal(
          <div
            className={materials ? 'studio-view-menu studio-material-menu' : 'studio-view-menu'}
            style={pos}
            role="menu"
            aria-label={caption}
            ref={list}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget) && e.relatedTarget !== trigger.current)
                place(undefined);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') {
                e.preventDefault();
                place(undefined);
                trigger.current?.focus();
              }
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const options = [...e.currentTarget.querySelectorAll('button')];
                options[
                  (options.indexOf(document.activeElement as HTMLButtonElement) +
                    (e.key === 'ArrowDown' ? 1 : -1) +
                    options.length) %
                    options.length
                ]?.focus();
              }
            }}
          >
            {options.map((v) => (
              <button
                key={v}
                type="button"
                role="menuitemradio"
                aria-checked={kind === v}
                onClick={() => {
                  place(undefined);
                  choose(v);
                  trigger.current?.focus();
                }}
              >
                {render(v)}
                {v === kind && <StudioIcon name="check" />}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
export function ObservationPicker({
  kind,
  choose,
}: {
  kind: Observation;
  choose: (kind: Observation) => void;
}) {
  const label = 'Содержимое окна · ' + labels[kind];
  return (
    <StudioChoice
      kind={kind}
      choose={choose}
      options={views}
      label={label}
      caption="Содержимое окна наблюдения"
      className="studio-view-picker"
      render={(v) => (
        <>
          <Icon kind={v} />
          {labels[v]}
        </>
      )}
    >
      <Icon kind={kind} />
    </StudioChoice>
  );
}
export function MonitorHeader({
  kind,
  choose,
  expand,
  focus,
  maximized,
  children,
  close,
  extra,
}: {
  kind: Observation;
  choose: (v: Observation) => void;
  expand: () => void;
  focus: () => void;
  maximized: boolean;
  close?: (() => void) | undefined;
  extra?: ReactNode;
  children?: ReactNode;
}) {
  const toggle = maximized ? 'Восстановить оба окна' : 'Свернуть окно';
  return (
    <div className="studio-monitor-header studio-observe-heading">
      <ObservationPicker kind={kind} choose={choose} />
      <div className="studio-watch-values">{children ?? labels[kind]}</div>
      {extra}
      {kind !== 'drawing' && (
        <button
          type="button"
          aria-label={'Сделать главным · ' + labels[kind]}
          title="Сделать главным"
          onClick={expand}
        >
          <StudioIcon name="expand" width={15} height={15} />
        </button>
      )}
      <button
        type="button"
        aria-label={close ? 'Свернуть поле' : toggle + ' · ' + labels[kind]}
        title={close ? 'Свернуть поле' : toggle}
        onClick={close ?? focus}
      >
        {maximized && !close ? '⊞' : '−'}
      </button>
    </div>
  );
}
