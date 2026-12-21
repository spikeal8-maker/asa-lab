import { bindThreeDCardGestures } from '../three-d/three-d-card-gestures';

export type Handle = { dispose(): void; point?(x: number, y: number): void };
export type Mount = {
  (
    host: HTMLElement,
    document: unknown,
    options: {
      passive: boolean;
      ready(): void;
      unavailable(reason: 'empty' | 'failed'): void;
    },
  ): Handle;
  warm?: (document?: unknown) => (() => void) & { done: Promise<void> };
};

type Work = () => Promise<void>;
const pending = new Set<Work>();
let active = 0;
// Two authorised reads at most. Only one CAD worker computes the meshes.
// Leaving the viewport cancels a queued card, even when a scroll is rapid.
function pump() {
  while (active < 2 && pending.size) {
    const job = pending.values().next().value!;
    pending.delete(job);
    active++;
    void job()
      .catch(() => {})
      .finally(() => {
        active--;
        pump();
      });
  }
}

function fit(parent: HTMLElement, host: HTMLElement) {
  const image = parent.querySelector('img');
  function resize() {
    const w = parent.clientWidth,
      h = parent.clientHeight;
    if (!w || !h) return;
    const ratio =
      image?.naturalWidth && image.naturalHeight ? image.naturalWidth / image.naturalHeight : w / h;
    host.style.width = Math.min(w, h * ratio) + 'px';
    host.style.height = Math.min(h, w / ratio) + 'px';
  }
  const observer = new ResizeObserver(resize);
  observer.observe(parent);
  image?.addEventListener('load', resize);
  resize();
  return () => {
    observer.disconnect();
    image?.removeEventListener('load', resize);
  };
}

export function bindCadCard(
  parent: HTMLElement,
  host: HTMLElement,
  load: () => Promise<Mount>,
  read: (signal: AbortSignal) => Promise<unknown>,
) {
  let view: Handle | undefined, dropSize: (() => void) | undefined;
  let stopWarm: (() => void) | undefined;
  let visible = false,
    disposed = false,
    playing = false,
    warmed = false;
  let generation = 0,
    frame = 0,
    expiry = 0,
    timer = 0;
  let x = 0,
    y = 0,
    prevX = 0,
    prevY = 0,
    angle = 0,
    lastMove = 0;
  let data: Promise<unknown> | undefined;
  let request: AbortController | undefined;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const network = (
    navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }
  ).connection;
  const limited = network?.saveData || network?.effectiveType?.includes('2g');
  // Keep an in-flight request local to this one mounted card and revision.
  // The dialog still requests authorisation independently, even after a hover.
  function model(retry = true): Promise<unknown> {
    if (data) return data;
    const controller = (request = new AbortController());
    const { signal } = controller;
    // A stuck response must not hold a warm-up slot forever. Release the
    // slot even if a transport ignores abort or delivers a late response.
    const deadline = window.setTimeout(() => controller.abort(), 4000);
    const cancelled = new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
    const result = Promise.resolve()
      .then(() => (signal.aborted ? undefined : read(signal)))
      .catch(() => undefined);
    data = Promise.race([cancelled, result]).then((doc) => {
      clearTimeout(deadline);
      if (request !== controller) return;
      request = undefined;
      if (!doc || signal.aborted) {
        data = undefined;
        if (signal.aborted && retry && playing) return model(false);
        return;
      }
      expiry = window.setTimeout(() => {
        data = undefined;
      }, 12000);
      return doc;
    });
    return data;
  }
  function stop() {
    generation++;
    playing = false;
    cancelAnimationFrame(frame);
    dropSize?.();
    dropSize = undefined;
    view?.dispose();
    view = undefined;
    host.classList.remove('is-ready');
  }
  function sleep() {
    clearTimeout(timer);
    clearTimeout(expiry);
    pending.delete(warm);
    stopWarm?.();
    stopWarm = undefined;
    request?.abort();
    request = undefined;
    data = undefined;
    stop();
  }
  function shouldPrepare() {
    return visible && !disposed && !document.hidden && !reduced.matches && !limited && !playing;
  }
  async function warm() {
    if (!shouldPrepare() || warmed) return;
    const [mount, doc] = await Promise.all([load(), model()]);
    if (!doc || !shouldPrepare()) return;
    const release = mount.warm?.(doc);
    if (!release) return;
    stopWarm = release;
    await release.done;
    if (stopWarm === release) {
      warmed = true;
      stopWarm = undefined;
    }
  }
  function prepare() {
    if (!shouldPrepare()) return;
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!shouldPrepare()) return;
      pending.add(warm);
      pump();
    }, 120);
  }
  const observer =
    typeof IntersectionObserver === 'undefined'
      ? null
      : new IntersectionObserver(
          ([entry]) => {
            visible = entry.isIntersecting;
            if (!visible) sleep();
            else prepare();
          },
          { threshold: 0.05 },
        );
  observer?.observe(parent);
  const visibility = () => {
    if (document.hidden || reduced.matches) sleep();
    else prepare();
  };
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', sleep);
  reduced.addEventListener('change', visibility);
  function turn() {
    let last = performance.now();
    // Motion starts at the still image's pose. After a drag, ease into a
    // slow turn only while this mouse still owns the single active preview.
    function paint(t: number) {
      if (!playing || !view) return;
      frame = requestAnimationFrame(paint);
      const dt = t - last;
      if (dt < 32) return;
      last = t;
      if (t - lastMove > 320) angle += Math.min(64, dt) / 2900;
      const ease = Math.min(1, dt / 85);
      prevX += (x - prevX) * ease;
      prevY += (y - prevY) * ease;
      view.point?.(angle + prevX, prevY);
    }
    frame = requestAnimationFrame(paint);
  }
  let mouse = false;
  const detach = bindThreeDCardGestures(parent, {
    hoverDelay: 26,
    stop,
    point(u, v) {
      x = u;
      y = v;
      lastMove = performance.now();
      if (!mouse && view) view.point?.(x, y);
    },
    start(input) {
      clearTimeout(timer);
      pending.delete(warm);
      stop();
      mouse = input === 'pointer';
      playing = true;
      prevX = prevY = angle = 0;
      const id = generation;
      const alive = () => !disposed && id === generation && playing;
      void Promise.all([model(), load()])
        .then(([doc, mount]) => {
          if (!alive()) return;
          if (!doc || (doc as { kind?: unknown }).kind === 'drawing') {
            stop();
            return;
          }
          dropSize = fit(parent, host);
          view = mount(host, doc, {
            passive: true,
            ready() {
              if (!alive()) return;
              warmed = true;
              host.classList.add('is-ready');
              if (mouse) turn();
              else view?.point?.(x, y);
            },
            unavailable() {
              if (alive()) stop();
            },
          });
        })
        .catch(() => {
          if (alive()) stop();
        });
    },
  });
  return () => {
    disposed = true;
    detach();
    observer?.disconnect();
    sleep();
    window.removeEventListener('pagehide', sleep);
    document.removeEventListener('visibilitychange', visibility);
    reduced.removeEventListener('change', visibility);
  };
}
