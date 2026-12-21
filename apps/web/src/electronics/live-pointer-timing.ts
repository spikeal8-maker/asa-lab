import type { ElectronicsTimedInputEvent } from '@asa-lab/electronics/engine';
import type { SchematicDocument } from '../api';

// A human tap may start and end while one frame is in flight. Give the
// sketch time to sample both levels, including a short release debounce.
// Recorded engine inputs and host-driven, exact timelines stay untouched.
const BUTTON_LEVEL_MIN_US = 30_000;

/** Places unsent pointer edits on the input timeline of one live generation. */
export class LivePointerTiming {
  private wiperTravel: { receivedUs: number; direction: number } | undefined;
  private readonly lastButtonEdge = new Map<string, number>();

  clearTravel(): void {
    this.wiperTravel = undefined;
  }

  reset(): void {
    this.clearTravel();
    this.lastButtonEdge.clear();
  }

  retimed(events: readonly ElectronicsTimedInputEvent[]): void {
    for (const e of events) {
      if (e.operation === 'state' && this.lastButtonEdge.has(e.targetId))
        this.lastButtonEdge.set(e.targetId, e.atMicroseconds);
    }
  }

  place(
    previousDocument: SchematicDocument,
    document: SchematicDocument,
    events: ElectronicsTimedInputEvent[],
    pending: readonly ElectronicsTimedInputEvent[],
    windowMicroseconds: number,
    receivedUs?: number,
  ): ElectronicsTimedInputEvent[] {
    const eventAtMicroseconds = events[0]!.atMicroseconds;
    const edges = events.filter(
      (e) =>
        e.operation === 'state' &&
        document.components.some((c) => c.id === e.targetId && c.kind === 'button'),
    );
    let at = eventAtMicroseconds;
    for (const edge of edges) {
      const last = this.lastButtonEdge.get(edge.targetId);
      if (last !== undefined) at = Math.max(at, last + BUTTON_LEVEL_MIN_US);
    }
    // Two edits during one Worker request can share a held presentation
    // clock. Keep the measured time at a change of direction so a sampled
    // input can see the turn. Leave half the observation for the return.
    const next = events.length === 1 ? events[0] : undefined;
    const previous = pending.at(-1);
    const prior = this.wiperTravel;
    this.wiperTravel = undefined;
    if (
      next?.operation === 'wiperPosition' &&
      typeof next.payload === 'number' &&
      receivedUs !== undefined &&
      Number.isSafeInteger(receivedUs) &&
      receivedUs >= 0
    ) {
      const start =
        previousDocument.components.find((c) => c.id === next.targetId)?.wiperPosition ?? 0.5;
      const direction = Math.sign(next.payload - start);
      if (
        prior &&
        previous?.operation === 'wiperPosition' &&
        previous.targetId === next.targetId &&
        direction * prior.direction < 0 &&
        receivedUs > prior.receivedUs
      ) {
        const gap = Math.min(receivedUs - prior.receivedUs, Math.floor(windowMicroseconds / 2));
        const end = pending[0]!.atMicroseconds + windowMicroseconds - 1;
        at = Math.max(at, Math.min(previous.atMicroseconds + gap, end));
      }
      this.wiperTravel = { receivedUs, direction };
    }
    // One document edit is one simultaneous group, including other inputs.
    if (at !== eventAtMicroseconds) events = events.map((e) => ({ ...e, atMicroseconds: at }));
    for (const edge of edges) this.lastButtonEdge.set(edge.targetId, at);
    return events;
  }
}
