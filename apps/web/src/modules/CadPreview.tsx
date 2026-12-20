import { useEffect, useRef, useState, type ReactNode } from 'react';
import { call } from '../api-call';
import { bindThreeDCardGestures } from '../three-d/three-d-card-gestures';
import '../three-d/three-d-presentation.css';
import './cad-preview.css';

type Handle = { dispose(): void; point?(x: number, y: number): void };
type Outcome = 'empty' | 'failed' | 'loading' | 'ready';
type Mount = (
  container: HTMLElement,
  document: unknown,
  options: {
    passive: boolean;
    ready(): void;
    unavailable(reason: 'empty' | 'failed'): void;
  },
) => Handle;
declare global {
  interface Window {
    mountAsaCadPreview?: Mount;
  }
}
let loading: Promise<Mount> | undefined;
function load() {
  if (window.mountAsaCadPreview) return Promise.resolve(window.mountAsaCadPreview);
  if (!loading)
    loading = new Promise<Mount>((resolve, reject) => {
      const script = document.createElement('script');
      const finish = () => {
        clearTimeout(timer);
        script.remove();
        if (window.mountAsaCadPreview) resolve(window.mountAsaCadPreview);
        else reject(new Error('CAD preview unavailable'));
      };
      const timer = window.setTimeout(finish, 15000);
      script.onload = script.onerror = finish;
      script.src = '/cad/preview.js';
      document.head.append(script);
    }).finally(() => {
      loading = undefined;
    });
  return loading;
}

// A fast swipe in OrbitControls can suppress the next compatibility click.
// Only finish a stationary, single-finger tap on an explicit edit action.
// Long presses, scrolls, cancelled gestures and multi-touch remain native.
function bindEditorTap(scope: HTMLElement | null) {
  let tap: { button: HTMLElement; x: number; y: number; at: number } | undefined;
  function start(e: TouchEvent) {
    const point = e.touches[0];
    const button =
      e.target instanceof Element
        ? e.target.closest<HTMLElement>('.own-preview-editor,.work-preview-editor')
        : null;
    tap =
      button && e.touches.length === 1 && point
        ? { button, x: point.clientX, y: point.clientY, at: e.timeStamp }
        : undefined;
  }
  function cancel() {
    tap = undefined;
  }
  function end(e: TouchEvent) {
    const first = tap,
      point = e.changedTouches[0];
    cancel();
    if (
      !first ||
      !point ||
      !e.cancelable ||
      e.touches.length ||
      e.defaultPrevented ||
      e.timeStamp - first.at > 450 ||
      Math.hypot(first.x - point.clientX, first.y - point.clientY) > 7 ||
      !first.button.isConnected
    )
      return;
    e.preventDefault();
    first.button.click();
  }
  scope?.addEventListener('touchstart', start, { passive: true });
  scope?.addEventListener('touchcancel', cancel);
  scope?.addEventListener('touchend', end, { passive: false });
  return () => {
    scope?.removeEventListener('touchstart', start);
    scope?.removeEventListener('touchcancel', cancel);
    scope?.removeEventListener('touchend', end);
  };
}

export function CadPreview({
  document: model,
  fallback,
  onReady,
  onUnavailable,
}: {
  onReady?: () => void;
  onUnavailable?: () => void;
  document: unknown;
  fallback: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [state, set] = useState<Outcome>('loading');
  const [attempt, again] = useState(0);
  const notify = useRef({ onReady, onUnavailable });
  useEffect(() => {
    notify.current = { onReady, onUnavailable };
  }, [onReady, onUnavailable]);
  useEffect(() => {
    const node = host.current;
    if (!node) return;
    const unbind = bindEditorTap(node.closest<HTMLElement>('.work-preview'));
    let active = true,
      viewer: Handle | undefined;
    set('loading');
    const report = (outcome: Outcome) => {
      if (!active) return;
      set(outcome);
      if (outcome === 'ready') notify.current.onReady?.();
      else if (outcome !== 'loading') notify.current.onUnavailable?.();
    };
    void load()
      .then((mount) => {
        if (active)
          viewer = mount(node, model, {
            passive: false,
            ready: () => report('ready'),
            unavailable: report,
          });
      })
      .catch(() => report('failed'));
    return () => {
      active = false;
      unbind();
      viewer?.dispose();
    };
  }, [model, attempt]);
  const drawing = (model as { kind?: unknown })?.kind === 'drawing';
  return (
    <section
      className="cad-preview"
      data-state={state}
      aria-label={drawing ? 'Предпросмотр чертежа' : 'Предпросмотр модели'}
    >
      <div
        className="cad-preview-view"
        ref={host}
        hidden={state === 'failed' || state === 'empty'}
      />
      {state === 'loading' && <p role="status">Подготавливаем {drawing ? 'чертёж' : 'модель'}…</p>}
      {state === 'failed' && (
        <div className="cad-preview-fallback">
          {fallback}
          <button type="button" className="btn-secondary" onClick={() => again((n) => n + 1)}>
            Повторить загрузку
          </button>
        </div>
      )}
      {state === 'empty' && (
        <div className="cad-preview-fallback">
          {fallback}
          <p>В этой версии нет видимых тел.</p>
        </div>
      )}
      {state === 'ready' && !drawing && (
        <span className="cad-preview-tip">
          Вращайте мышью или пальцем · Двойное нажатие вернёт исходный вид
        </span>
      )}
    </section>
  );
}

type Source =
  | { kind: 'project'; id: string; version: string }
  | { kind: 'publication'; id: string; revisionId: string; revisionNo: number };
async function authorisedModel(source: Source, signal: AbortSignal) {
  if (source.kind === 'project') {
    const r = await call<{ moduleKey: string; projectId: string; document: unknown }>(
      `/api/projects/${encodeURIComponent(source.id)}/preview`,
      { signal },
    );
    if (r.ok && r.data.moduleKey === 'cad' && r.data.projectId === source.id)
      return r.data.document;
  } else {
    const { publicProjectsApi } = await import('../projects-public/api');
    const r = await publicProjectsApi.artifact(source.id, source.revisionId, signal);
    if (!r.ok) return;
    const a = r.data.artifact;
    if (
      a.schemaVersion === 9 &&
      a.viewerFamily === 'cad' &&
      a.provenance.publicationId === source.id &&
      a.provenance.revisionNumber === source.revisionNo
    )
      return a.document;
  }
  return undefined;
}

// A hover lease is shared with classic previews. When a card loses focus, also
// stop pending network and modelling work. Keep the still until the first frame.
export function CadHover({ source, children }: { source: Source; children: ReactNode }) {
  const element = useRef<HTMLDivElement>(null),
    stage = useRef<HTMLDivElement>(null);
  const { id, kind } = source;
  const version = source.kind === 'project' ? source.version : source.revisionId;
  const revisionNo = source.kind === 'publication' ? source.revisionNo : 0;
  useEffect(() => {
    const parent = element.current,
      host = stage.current;
    if (!parent || !host) return;
    let controller: AbortController | undefined, view: Handle | undefined;
    let u = 0,
      v = 0,
      frame = 0;
    const stop = () => {
      cancelAnimationFrame(frame);
      controller?.abort();
      view?.dispose();
      view = undefined;
      host.classList.remove('is-ready');
    };
    const events = bindThreeDCardGestures(parent, {
      stop,
      point(x, y) {
        u = x;
        v = y;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => view?.point?.(x, y));
      },
      start() {
        stop();
        const { signal } = (controller = new AbortController());
        const src: Source =
          kind === 'project'
            ? { kind, id, version }
            : { kind, id, revisionId: version, revisionNo };
        void authorisedModel(src, signal)
          .then(async (model) => {
            if (!model || signal.aborted) return;
            const mount = await load();
            if (signal.aborted) return;
            view = mount(host, model, {
              passive: true,
              ready() {
                if (signal.aborted) return;
                view?.point?.(u, v);
                host.classList.add('is-ready');
              },
              unavailable() {
                if (!signal.aborted) stop();
              },
            });
          })
          .catch(() => {
            if (!signal.aborted) stop();
          });
      },
    });
    return () => {
      events();
      stop();
    };
  }, [kind, id, version, revisionNo]);
  return (
    <div className="three-d-hover-preview" ref={element} data-testid="cad-hover">
      {children}
      <div aria-hidden="true" className="three-d-hover-live cad-preview-hover" ref={stage} />
    </div>
  );
}
