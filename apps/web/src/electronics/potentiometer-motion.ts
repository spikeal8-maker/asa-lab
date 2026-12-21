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

export class PotentiometerMotion {
  private frame: number | undefined;
  private pending: number | undefined;
  private last: number | undefined;

  constructor(
    private readonly publish: (value: number) => void,
    private readonly committed?: () => number | undefined,
  ) {}

  private emit(value: number) {
    if (this.last === value) return;
    this.last = value;
    this.publish(value);
  }

  sample(position: number, coalesced: readonly number[] = []) {
    const latest = physicalStop(position) ?? position;
    if (!this.committed || this.committed() === undefined) {
      this.cancel();
      this.emit(latest);
      return;
    }
    let turn = physicalStop(position);
    if (turn === undefined) {
      for (const value of coalesced) turn = physicalStop(value) ?? turn;
    }
    if (turn !== undefined && turn !== this.last) {
      this.cancel();
      this.emit(turn);
      this.waitForObservation();
    }
    if (this.frame !== undefined) this.pending = latest;
    else this.emit(latest);
  }

  private waitForObservation() {
    // A frame already in flight at the turn may predate it. Wait for the
    // next observation as well, bounded even if the clock stops advancing.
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
      this.flush();
    };
    this.frame = requestAnimationFrame(check);
  }

  finish(position: number | null) {
    if (position === null) return;
    const latest = physicalStop(position) ?? position;
    if (this.frame !== undefined && latest !== this.last) this.pending = latest;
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
    publish: (position: number) => void,
    committed: () => number | undefined,
  ) {
    this.settle();
    const motion = new PotentiometerMotion(publish, committed);
    this.deferred = motion;
    this.drag = { pointerId: event.pointerId, component, bounds: trackStageBounds(stage), motion };
    stage.setPointerCapture(event.pointerId);
    const position = wiperPositionFromPointer(component, point);
    if (position !== null) motion.sample(position);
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
    const samples: number[] = [];
    if (points && points.length > 1) {
      for (const p of points) {
        if (p.pointerId !== event.pointerId) continue;
        const v = positionOf(p);
        if (v !== null) samples.push(v);
      }
    }
    const next = position ?? samples.at(-1);
    if (next !== undefined) drag.motion.sample(next, samples);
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
    drag.motion.finish(wiperPositionFromPointer(drag.component, world));
  }
}
