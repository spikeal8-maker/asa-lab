import { acquireHoverPreview } from './hover-preview-lease';

type Preview = {
  start: (input: 'pointer' | 'touch') => void;
  point: (x: number, y: number) => void;
  hoverDelay?: number;
  stop: () => void;
};

/** Hover uses the whole card. Touch rotation starts only on its image, so
 * the title and gutters still scroll the horizontal shelves on Home. */
export function bindThreeDCardGestures(element: HTMLElement, preview: Preview) {
  const card = element.closest<HTMLElement>('.public-project-card,.project-card') ?? element;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const listeners = new AbortController();
  const { signal } = listeners;
  let release: (() => void) | null = null;
  let timer = 0;
  let yaw = 0;
  let suppressClick = false;
  let touch: { id: number; x: number; y: number; initial: number; rotating: boolean } | null = null;

  function stop() {
    window.clearTimeout(timer);
    timer = 0;
    touch = null;
    yaw = 0;
    if (!release) return;
    release();
    release = null;
    preview.stop();
  }
  function start(input: 'pointer' | 'touch') {
    if (release || motion.matches || document.hidden) return;
    release = acquireHoverPreview(stop);
    preview.start(input);
  }
  function hover(event: PointerEvent) {
    if (event.pointerType === 'touch' || touch || motion.matches || document.hidden) return;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const clamp = (value: number) => Math.max(-1, Math.min(1, value));
    yaw = clamp((2 * (event.clientX - rect.left)) / rect.width - 1);
    const pitch = clamp((2 * (event.clientY - rect.top)) / rect.height - 1);
    preview.point(yaw, pitch);
    // A card can mount under the cursor while the list is loading. A move
    // then arrives without an enter. Do not restart the delay on every move.
    scheduleHover();
  }
  function scheduleHover() {
    if (timer || release) return;
    timer = window.setTimeout(() => {
      timer = 0;
      start('pointer');
    }, preview.hoverDelay ?? 180);
  }
  function down(event: PointerEvent) {
    suppressClick = false;
    if (event.pointerType !== 'touch' || motion.matches || document.hidden) return;
    if (!event.isPrimary || !(event.target instanceof Node && element.contains(event.target))) {
      stop();
      return;
    }
    window.clearTimeout(timer);
    timer = 0;
    touch = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      initial: yaw,
      rotating: false,
    };
  }
  function move(event: PointerEvent) {
    if (event.pointerType !== 'touch') return hover(event);
    if (!touch || event.pointerId !== touch.id) return;
    const dx = event.clientX - touch.x;
    const dy = event.clientY - touch.y;
    if (!touch.rotating) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
      if (Math.abs(dx) <= Math.abs(dy)) return stop();
      touch.rotating = true;
      suppressClick = true;
      start('touch');
    }
    // hoverCameraDirection uses pi/5 per unit. One image width turns 180°.
    yaw = touch.initial + (5 * dx) / Math.max(1, element.getBoundingClientRect().width);
    preview.point(yaw, 0);
  }
  function up(event: PointerEvent) {
    if (!touch || event.pointerId !== touch.id) return;
    if (!touch.rotating) return stop();
    touch = null;
    // Touch generates pointerleave immediately, often before the model loads.
    timer = window.setTimeout(stop, 4000);
  }
  card.addEventListener('pointerenter', hover, { signal });
  card.addEventListener('pointermove', move, { signal });
  card.addEventListener('pointerdown', down, { signal });
  card.addEventListener('pointerup', up, { signal });
  card.addEventListener('pointercancel', stop, { signal });
  card.addEventListener(
    'pointerleave',
    (event) => {
      if (event.pointerType !== 'touch') stop();
    },
    { signal },
  );
  card.addEventListener(
    'click',
    (event) => {
      // Suppress only the compatibility click of this swipe. A keyboard click
      // has detail zero and the next physical press always goes through down().
      if (suppressClick && event.detail !== 0) {
        suppressClick = false;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      stop();
    },
    { capture: true, signal },
  );
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) stop();
    },
    { signal },
  );
  motion.addEventListener('change', stop, { signal });
  if (card.matches(':hover') && matchMedia('(hover: hover)').matches) scheduleHover();
  return () => {
    listeners.abort();
    stop();
  };
}
