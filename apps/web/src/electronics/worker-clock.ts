import type {
  ElectronicsTimedInputEvent,
  ElectronicsLedTemporalObservation,
} from '@asa-lab/electronics/engine';
import type { SchematicDocument } from '../api';
import {
  classroomRequestedHorizon,
  type LedTemporalPresentation,
} from './led-temporal-presentation';
import type { SimulationPacing } from './simulation-pacing';
import type {
  RuntimeComponentOverride,
  RuntimeComponentOverrides,
} from './workbench-runtime-controls';
import type { ElectronicsLiveSimulationWorkerController } from './live-simulation-worker-controller';

interface ClockSource {
  enabled(): boolean;
  elapsed(): number | null;
  wiperTime(componentId: string): number | undefined;
  wiperOrder(componentId: string): number | undefined;
}

// The read-only viewer shares the controller but never imports the editor
// clock or its mutable pointer history. Each editor run owns a new timeline.
export function createLiveHostClock(source: ClockSource) {
  return {
    ...source,
    gestures: new GestureTimeline(),
    // Merge adjacent idle editor ticks. The next 10 ms poll retains the
    // actual elapsed time, and an intervening gesture dispatches immediately.
    waitForPoll: (document: SchematicDocument, gap: number) =>
      gap < 20_000 &&
      source.enabled() &&
      document.components.some(
        (c) => c.kind === 'seven-segment' || c.componentTypeId === 'l298n-motor-driver',
      ) &&
      !document.components.some((c) => c.kind === 'led'),
    window: (scan: boolean, offset: number, mid: number, step: number) =>
      clockWindow(source, scan, offset, mid, step),
  };
}
export type LiveHostClock = ReturnType<typeof createLiveHostClock>;

export type RuntimeGesture = RuntimeComponentOverride & {
  readonly sampledAt?: number;
  readonly order?: number;
};

/** Session time and the visible cursor have separate owners. Read the
 * visible limit only for discrete optics and explicit playback rates. */
export class WorkbenchClock {
  startedAt: number | null = null;
  offset = 0;
  mode: 'scan' | boolean = false;
  private order = 0;
  overrides: RuntimeComponentOverrides = {};

  constructor(
    private readonly pace: SimulationPacing,
    private readonly display: LedTemporalPresentation,
    private readonly worker: { readonly current: ElectronicsLiveSimulationWorkerController | null },
  ) {}

  reset() {
    this.startedAt = null;
    this.mode = false;
  }

  read = (privateWork = false): number | null => {
    const startedAt = this.startedAt;
    if (startedAt === null) return null;
    if (this.pace.explicit) {
      const committed = this.worker.current?.committedHorizonMicroseconds ?? 0;
      const horizon = this.pace.horizon(Math.round(window.performance.now() * 1000), committed);
      return horizon === null
        ? null
        : this.offset +
            (this.mode === true
              ? horizon
              : Math.max(
                  committed,
                  Math.min(horizon, this.display.presentedMicroseconds + 50_000),
                ));
    }
    const elapsed = Math.max(0, Math.round((window.performance.now() - startedAt) * 1000));
    return this.mode || privateWork
      ? this.offset + elapsed
      : classroomRequestedHorizon(this.offset, elapsed, this.display.presentedMicroseconds);
  };

  session(active: () => boolean): LiveHostClock {
    return createLiveHostClock({
      enabled: () => active() && !!this.mode && !this.pace.explicit,
      elapsed: () => this.read(true),
      wiperOrder: (id) => (this.overrides[id] as RuntimeGesture | undefined)?.order,
      wiperTime: (id) => {
        const start = this.startedAt;
        const sample = this.overrides[id] as RuntimeGesture | undefined;
        if (
          this.mode !== 'scan' ||
          start === null ||
          sample?.sampledAt === undefined ||
          sample.sampledAt < start
        )
          return;
        return Math.round((sample.sampledAt - start) * 1000);
      },
    });
  }

  observe(profile: string | undefined, history?: ElectronicsLedTemporalObservation) {
    if (!history) {
      this.mode =
        profile === 'dc-inputs-v1' || profile === 'rc-inputs-v2' || profile === 'electrothermal-v1';
      return;
    }
    // A continuous scan can consume history independently of the last paint.
    this.mode =
      profile === 'electrothermal-v1' &&
      !!history.sevenSegments?.length &&
      !history.components.length
        ? 'scan'
        : false;
  }

  gesture(
    id: string,
    wiperPosition: number,
    sampledAt: number,
    doc?: SchematicDocument | null,
  ): RuntimeGesture {
    // Distinct samples may carry the same DOM timestamp.
    const order = ++this.order;
    if (
      doc &&
      this.startedAt !== null &&
      sampledAt >= this.startedAt &&
      this.mode === 'scan' &&
      !this.pace.explicit
    )
      this.worker.current?.sampleWiper(
        doc,
        id,
        wiperPosition,
        Math.round((sampledAt - this.startedAt) * 1000),
        order,
      );
    return { wiperPosition, sampledAt, order };
  }
}

function clockWindow(clock: ClockSource, scan: boolean, offset: number, mid: number, step: number) {
  const elapsed = clock.enabled() ? clock.elapsed() : null;
  const wall = elapsed !== null && Number.isSafeInteger(elapsed) ? elapsed - offset : 0;
  const next = mid + step;
  // Cover a stalled UI with up to two private pairs of elapsed observations.
  // A shorter backlog can only fund a single private motor step.
  const warmThrough =
    wall >= next + 4 * step
      ? next + 4 * step
      : wall >= next + 2 * step
        ? next + 2 * step
        : !scan && wall >= next + step
          ? next + step
          : undefined;
  const clockEnd =
    warmThrough !== undefined
      ? next
      : scan && wall - mid >= 8_000
        ? Math.min(wall, next)
        : undefined;
  return { warmThrough, clockEnd };
}

/** The live input timeline is per generation. It is never serialized into the project. */
class GestureTimeline {
  private readonly liveWipers = new Map<string, { position: number; order: number }>();
  private lastGesture: { id: string; sample: number; placed: number; atStop: boolean } | undefined;
  reset() {
    this.liveWipers.clear();
    this.reanchor();
  }
  reanchor() {
    this.lastGesture = undefined;
  }
  acknowledge(events: ElectronicsTimedInputEvent[], clock?: ClockSource) {
    // The canvas can render an older position while a newer gesture is already
    // on the input timeline. Acknowledge the render without sending it twice.
    if (this.liveWipers.size && events.length)
      events = events.filter((event) => {
        if (event.operation !== 'wiperPosition') return true;
        const sent = this.liveWipers.get(event.targetId);
        if (!sent) return true;
        const order = clock?.wiperOrder(event.targetId);
        if (order !== undefined && order < sent.order) return false;
        this.liveWipers.delete(event.targetId);
        return event.payload !== sent.position;
      });
    return events;
  }
  // Bound the initial lead, then limit each gap separately. A shared
  // ceiling collapses the third and later turns of a queued drag to 1 µs.
  place(
    at: number,
    id: string,
    committed: number,
    windowUs: number,
    earliest: number,
    position: unknown,
  ) {
    const previous = this.lastGesture;
    const spacing =
      previous?.id === id && previous.placed > committed
        ? // A real pause at a mechanical stop can span an entire delivery.
          // Never lengthen short taps or invent a hold for coincident samples.
          Math.min(
            Math.max(0, at - previous.sample),
            previous.atStop ? 2 * windowUs : Math.floor(windowUs / 2),
          )
        : 0;
    const placed = Math.max(
      committed + 1,
      earliest,
      Math.min(at, committed + 2 * windowUs + 1),
      previous && spacing ? previous.placed + spacing : 0,
    );
    this.lastGesture = { id, sample: at, placed, atStop: position === 0 || position === 1 };
    return placed;
  }
  admit(
    document: SchematicDocument,
    id: string,
    position: number,
    at: number,
    order: number,
    clock: ClockSource,
    offset: number,
  ) {
    if (
      !Number.isSafeInteger(at) ||
      at < 0 ||
      !Number.isFinite(position) ||
      position < 0 ||
      position > 1
    )
      return;
    const knob = document.components.find((c) => c.id === id);
    const previous = this.liveWipers.get(id);
    if (
      knob?.kind !== 'potentiometer' ||
      (previous?.position ?? knob.wiperPosition ?? 0.5) === position ||
      (previous && previous.order >= order)
    )
      return;
    const host = clock.elapsed();
    if (host === null || !Number.isSafeInteger(host) || host - offset < at) return;
    this.liveWipers.set(id, { position, order });
    return host - offset;
  }
}
