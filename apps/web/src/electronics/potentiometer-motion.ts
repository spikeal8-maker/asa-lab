import type { PointerEvent } from 'react';
import type { SchematicComponent } from '../api';
import { catalogEntry, componentPointPosition } from './component-catalog';
import {
  clientToWorld,
  potentiometerWiperPosition,
  type Point,
  type Viewport,
} from './workbench-geometry';
import { STAGE_HEIGHT, STAGE_WIDTH } from './workbench-model';

// Browsers can merge the physical stop and the start of the return into
// one move. Only schedule actual pointer samples here. The Worker owns time.
const physicalStop = (n: number) => (n <= 1e-5 ? 0 : n >= 1 - 1e-5 ? 1 : undefined);

// A continuous pointer drag can send several positions between two electrical
// observations. Keep one trailing sample for at most one 25 ms observation
// interval plus the next paint. Physical stops and releases take precedence.
// This never changes timestamps or drops events already admitted by the Worker.
const DRAG_SAMPLE_MS = 25;

type KnobSample = { position: number; at: number };
function sampleAt(time?: number) {
  const now = performance.now();
  return time !== undefined && Number.isFinite(time) && time > 0 && time <= now ? time : now;
}

export class PotentiometerMotion {
  private frame: number | undefined;
  private pending: KnobSample | undefined;
  private last: number | undefined;
  private nextSampleAt = -Infinity;
  private holdingStop = false;
  private readonly queuedStops: KnobSample[] = [];

  constructor(
    private readonly publish: (value: number, at: number) => void,
    private readonly committed?: () => number | undefined,
  ) {}

  private emit({ position: value, at }: KnobSample, continuous = false) {
    if (this.last === value) return;
    this.last = value;
    const now = performance.now();
    // Otherwise every 25 ms window rounds up to two 60 Hz paints. Carry
    // only a bounded paint delay, never replay a backlog or shorten a stop.
    const late = now - this.nextSampleAt;
    const credit =
      continuous && late >= 0 && late < DRAG_SAMPLE_MS ? Math.min(late, DRAG_SAMPLE_MS / 2) : 0;
    this.nextSampleAt = now + DRAG_SAMPLE_MS - credit;
    this.publish(value, at);
  }

  sample(
    position: number,
    coalesced: readonly (number | KnobSample)[] = [],
    at = performance.now(),
  ) {
    const latest = { position: physicalStop(position) ?? position, at };
    if (!this.committed || this.committed() === undefined) {
      this.cancel();
      this.emit(latest);
      return;
    }
    // A single native event can span both sides of the knob's dead zone.
    // Two synchronous publishes in that event would collapse to one React edit.
    let started = false;
    for (let i = 0; i <= coalesced.length; i++) {
      const point = coalesced[i];
      const input =
        point === undefined ? latest : typeof point === 'number' ? { position: point, at } : point;
      const stop = physicalStop(input.position);
      if (stop === undefined || stop === (this.queuedStops.at(-1)?.position ?? this.last)) continue;
      if (!started && !this.queuedStops.length) {
        this.cancel();
        this.emit({ position: stop, at: input.at });
        this.waitForObservation();
        started = true;
      } else {
        // Keep both extremes and the final direction without a growing backlog
        // when a noisy pointer oscillates across the gap faster than a frame.
        if (this.queuedStops.length === 2) this.queuedStops.pop();
        else this.queuedStops.push({ position: stop, at: input.at });
      }
    }

    if (this.frame !== undefined) this.pending = latest;
    else if (latest.position !== this.last && performance.now() < this.nextSampleAt) {
      this.pending = latest;
      const publish = () => {
        if (performance.now() < this.nextSampleAt) {
          this.frame = requestAnimationFrame(publish);
          return;
        }
        this.frame = undefined;
        const next = this.pending;
        this.pending = undefined;
        if (next !== undefined) this.emit(next, true);
      };
      this.frame = requestAnimationFrame(publish);
    } else this.emit(latest);
  }

  private waitForObservation() {
    // A frame already in flight at the turn may predate it. Wait for the
    // next observation as well, bounded even if the clock stops advancing.
    this.holdingStop = true;
    let previous = this.committed?.();
    let observations = 0;
    const start = performance.now();
    const check = () => {
      const now = this.committed?.();
      if (now !== previous) observations++;
      previous = now;
      const elapsed = performance.now() - start;
      if (now !== undefined && elapsed < 100 && (observations < 2 || elapsed < 45)) {
        this.frame = requestAnimationFrame(check);
        return;
      }
      this.frame = undefined;
      const stop = this.queuedStops.shift();
      if (stop !== undefined) {
        this.emit(stop);
        this.waitForObservation();
        return;
      }
      this.flush();
    };
    this.frame = requestAnimationFrame(check);
  }

  finish(position: number | null, at = performance.now()) {
    if (position === null) return;
    const latest = { position: physicalStop(position) ?? position, at };
    if (this.holdingStop && (latest.position !== this.last || this.queuedStops.length))
      this.pending = latest;
    else {
      this.cancel();
      this.emit(latest);
    }
  }

  flush() {
    const next = this.pending;
    this.cancel();
    if (next !== undefined) this.emit(next);
  }

  cancel() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.pending = undefined;
    this.holdingStop = false;
    this.queuedStops.length = 0;
  }
}

// Reading layout on every pointermove forces SVG layout in the middle of a
// paint. Reuse the captured stage bounds only for the duration of this drag.
export function trackStageBounds(stage: SVGSVGElement) {
  let rect: DOMRect | undefined;
  const invalidate = () => {
    rect = undefined;
  };
  const observer =
    typeof ResizeObserver === 'function' ? new ResizeObserver(invalidate) : undefined;
  observer?.observe(stage);
  window.addEventListener('scroll', invalidate, true);
  window.addEventListener('resize', invalidate);
  return {
    read: () => (rect ??= stage.getBoundingClientRect()),
    release: () => {
      observer?.disconnect();
      window.removeEventListener('scroll', invalidate, true);
      window.removeEventListener('resize', invalidate);
    },
  };
}

function wiperPositionFromPointer(component: SchematicComponent, point: Point): number | null {
  const entry = catalogEntry(component);
  if (!entry) return null;
  const center = componentPointPosition(
    component,
    component.position,
    {
      xMm: entry.physicalSizeMm.width / 2,
      yMm: entry.physicalSizeMm.height * 0.45,
    },
    component.rotation ?? 0,
  );
  if (!center) return null;
  return potentiometerWiperPosition(center, point, component.rotation ?? 0);
}

// One captured gesture owns the sampled coordinates and the last pending
// release. Preserve a completed release before the next gesture, but
// never transfer a deferred sample to a new project or simulation.
export class PotentiometerGesture {
  private drag:
    | {
        pointerId: number;
        component: SchematicComponent;
        bounds: ReturnType<typeof trackStageBounds>;
        motion: PotentiometerMotion;
      }
    | undefined;
  private deferred: PotentiometerMotion | undefined;

  settle() {
    if (!this.drag) this.deferred?.flush();
    this.cancel();
  }

  cancel = () => {
    this.drag?.bounds.release();
    this.drag = undefined;
    this.deferred?.cancel();
    this.deferred = undefined;
  };

  start(
    stage: SVGSVGElement,
    event: PointerEvent<SVGCircleElement>,
    component: SchematicComponent,
    point: Point,
    publish: (position: number, at: number) => void,
    committed: () => number | undefined,
  ) {
    this.settle();
    const motion = new PotentiometerMotion(publish, committed);
    this.deferred = motion;
    this.drag = { pointerId: event.pointerId, component, bounds: trackStageBounds(stage), motion };
    stage.setPointerCapture(event.pointerId);
    const position = wiperPositionFromPointer(component, point);
    if (position !== null) motion.sample(position, [], sampleAt(event.timeStamp));
  }

  move(event: PointerEvent<SVGSVGElement>, viewport: Viewport): boolean {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) return false;
    const bounds = drag.bounds.read();
    const positionOf = (p: { clientX: number; clientY: number }) =>
      wiperPositionFromPointer(
        drag.component,
        clientToWorld(p.clientX, p.clientY, bounds, viewport, STAGE_WIDTH, STAGE_HEIGHT),
      );
    const position = positionOf(event);
    const points = event.nativeEvent?.getCoalescedEvents?.();
    const samples: KnobSample[] = [];
    if (points?.length) {
      for (const p of points) {
        if (p.pointerId !== event.pointerId) continue;
        const v = positionOf(p);
        if (v !== null) samples.push({ position: v, at: sampleAt(p.timeStamp) });
      }
    }
    const next = position === null ? samples.at(-1) : { position, at: sampleAt(event.timeStamp) };
    if (next !== undefined) drag.motion.sample(next.position, samples, next.at);
    return true;
  }

  finish(event: PointerEvent<SVGSVGElement>, viewport: Viewport) {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.type === 'pointercancel') {
      this.cancel();
      return;
    }
    const world = clientToWorld(
      event.clientX,
      event.clientY,
      drag.bounds.read(),
      viewport,
      STAGE_WIDTH,
      STAGE_HEIGHT,
    );
    drag.bounds.release();
    this.drag = undefined;
    drag.motion.finish(wiperPositionFromPointer(drag.component, world), sampleAt(event.timeStamp));
  }
}
