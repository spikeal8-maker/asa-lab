import { ELECTRONICS_CLASSROOM_LOOKAHEAD_MICROSECONDS } from './led-temporal-presentation';

export const SIMULATION_RATES = [
  0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
] as const;
export type SimulationPacePhase = 'running' | 'pausing' | 'paused';

/** One deadline per editor session. Timers may run behind an entire React
 * commit, so the real refresh can service a due wake before painting. */
export class ArduinoHostWake {
  private pending: { deadline: number; fire: () => void } | null = null;

  dispatchDue(
    clock?: {
      readonly confirmedIdleUntilMicroseconds: number | undefined;
      readonly committedHorizonMicroseconds: number;
    } | null,
  ): void {
    const wake = this.pending;
    if (!wake) return;
    const late = window.performance.now() - wake.deadline;
    if (late < 0) return;
    // Leave intermediate polls of a confirmed sleeping Uno on their own timer.
    // Avoid cloning the circuit inside a paint. Always service the final two
    // windows here, including when a stalled tab has exhausted the slack.
    const idle = clock?.confirmedIdleUntilMicroseconds;
    if (
      clock &&
      idle !== undefined &&
      idle - clock.committedHorizonMicroseconds >
        1.5 * ELECTRONICS_CLASSROOM_LOOKAHEAD_MICROSECONDS + late * 1000
    )
      return;
    wake.fire();
  }

  arm(startedAt: number | null, due: number, presented: number, dispatch: () => void) {
    if (
      startedAt === null ||
      due > presented + ELECTRONICS_CLASSROOM_LOOKAHEAD_MICROSECONDS ||
      this.pending
    )
      return null;
    const deadline = startedAt + due / 1000;
    const remaining = deadline - window.performance.now();
    const cancel = () => {
      if (this.pending !== wake) return;
      this.pending = null;
      window.clearTimeout(timer);
    };
    const wake = {
      deadline,
      fire: () => {
        if (this.pending !== wake) return;
        cancel();
        dispatch();
      },
    };
    // A deadline may have passed since admission. Still give the controller
    // an asynchronous turn to register ownership and read actual host demand.
    const timer = window.setTimeout(wake.fire, Math.max(0, Math.ceil(remaining)));
    this.pending = wake;
    return cancel;
  }
}

/** Session-only host adapter. It never changes a document or canonical continuation. */
export class SimulationPacing {
  private state = { rate: 1, lastNonZero: 1, phase: 'running' as SimulationPacePhase };
  private listeners = new Set<() => void>();
  private anchor = { wall: 0, model: 0 };
  private changed = false;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly read = () => this.state;
  get explicit(): boolean {
    return this.changed;
  }
  request(rate: number): boolean {
    if (!(SIMULATION_RATES as readonly number[]).includes(rate)) return false;
    this.changed = true;
    this.publish({
      rate,
      lastNonZero: rate || this.state.lastNonZero,
      phase: rate === 0 ? 'pausing' : 'running',
    });
    return true;
  }
  reset(): void {
    this.anchor = { wall: 0, model: 0 };
    this.changed = this.state.rate !== 1;
  }
  reanchor(committed: number, wall: number): void {
    this.anchor = { wall, model: committed };
  }
  settlePause(): void {
    if (this.state.rate === 0 && this.state.phase !== 'paused')
      this.publish({ ...this.state, phase: 'paused' });
  }
  horizon(wall: number, committed: number): number | null {
    return this.state.rate === 0
      ? null
      : Math.max(
          committed,
          this.anchor.model + Math.floor(Math.max(0, wall - this.anchor.wall) * this.state.rate),
        );
  }
  private publish(state: typeof this.state): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}
