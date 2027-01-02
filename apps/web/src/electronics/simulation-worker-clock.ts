import type { SimulationKernel } from './simulation-worker-kernel';
import {
  completeClockObservation,
  type ElectronicsSimulationWorkerResponse,
  type SimulationAdvanceRequest,
  type SimulationTimedAdvancePayload,
} from './simulation-worker-protocol';

const STEP = 25_000;
const LIMIT = 16;
type Ready = Extract<ElectronicsSimulationWorkerResponse, { ok: true; kind: 'advance' }>;

type Tick = { from: SimulationAdvanceRequest; reply: Ready };

export interface WorkerTime {
  now(): number;
  schedule(callback: () => void, delayMs: number): () => void;
}

const monotonic: WorkerTime = {
  now: () => performance.now(),
  schedule(callback, delay) {
    const id = setTimeout(callback, delay);
    return () => clearTimeout(id);
  },
};

/**
 * An isolated branch of the simulation, never the committed cursor. A blocked
 * editor cannot request the next step. While it is away the Worker can compute
 * already elapsed steps, but only a real matching request can release them.
 */
export class SimulationWorkerClock<Cache> {
  private steps: Tick[] = [];
  private cancel?: (() => void) | undefined;
  private epoch = 0;

  constructor(
    private readonly kernel: SimulationKernel<Cache>,
    private readonly time: WorkerTime = monotonic,
  ) {}

  interrupt(keepReady = false) {
    ++this.epoch;
    this.cancel?.();
    this.cancel = undefined;
    if (!keepReady) this.steps = [];
    return this.epoch;
  }

  take(request: SimulationAdvanceRequest): Ready | undefined {
    const first = this.steps[0];
    if (!first) return;
    const { from, reply } = first;
    const mid = request.requestedHorizonMicroseconds;
    const end = request.clockThroughMicroseconds;
    const second = end === undefined ? undefined : this.steps[1]?.reply;
    if (
      !request.liveClock ||
      request.preparedRequestId !== undefined ||
      (request.inputEvents !== undefined &&
        (!Array.isArray(request.inputEvents) || request.inputEvents.length !== 0)) ||
      request.document !== from.document ||
      request.generationId !== from.generationId ||
      request.projectSessionId !== from.projectSessionId ||
      request.protocolVersion !== from.protocolVersion ||
      request.engineRevision !== from.engineRevision ||
      mid !== from.requestedHorizonMicroseconds ||
      (end !== undefined && (!second || end !== second.advance.committedHorizonMicroseconds)) ||
      !this.kernel.sameState?.(from.state, request.state)
    ) {
      this.steps = [];
      return;
    }
    this.steps.splice(0, second ? 2 : 1);
    const computeMs = reply.metrics.computeMs + (second?.metrics.computeMs ?? 0);
    return {
      ...reply,
      requestId: request.requestId,
      advance: second ? { ...reply.advance, following: second.advance } : reply.advance,
      metrics: { ...reply.metrics, computeMs, preparedComputeMs: computeMs, pipelineHit: true },
    };
  }

  start(
    epoch: number,
    request: SimulationAdvanceRequest,
    last: SimulationTimedAdvancePayload,
    previousCache?: Cache,
  ) {
    if (
      epoch !== this.epoch ||
      !request.liveClock ||
      !this.kernel.sameState ||
      request.inputEvents?.length ||
      last.executionStatus !== 'ready' ||
      !last.result?.solved ||
      !last.result.quality?.passed ||
      last.state.lifecycle !== 'running' ||
      last.state.continuation?.clockProfileId !== 'electrothermal-v1' ||
      last.committedHorizonMicroseconds !== last.state.continuation.committedHorizonMicroseconds ||
      last.committedHorizonMicroseconds !== last.requestedHorizonMicroseconds ||
      last.ledTemporal?.components.length ||
      (!last.ledTemporal?.sevenSegments?.length &&
        !request.document.components.some((part) => part.componentTypeId === 'l298n-motor-driver'))
    )
      return;

    const { document, generationId, projectSessionId, protocolVersion, engineRevision } = request;
    const scan = !!last.ledTemporal?.sevenSegments?.length;
    const start = this.time.now();
    let prior = this.steps.at(-1)?.reply.advance ?? last;
    // Carried observations already elapsed. Restart timing at the private tail.
    const origin = prior.committedHorizonMicroseconds;
    let release: (() => void) | undefined;
    let cache: Cache;
    let unschedule: (() => void) | undefined;
    const current = () => epoch === this.epoch;
    const close = () => {
      unschedule?.();
      release?.();
      release = undefined;
    };
    this.cancel = close;
    const poll = async () => {
      if (!current()) return;
      const before = prior.committedHorizonMicroseconds;
      const next = before + STEP;
      const remaining = next - origin - Math.floor((this.time.now() - start) * 1000);
      if (!Number.isSafeInteger(next) || !Number.isSafeInteger(remaining)) return close();
      if (remaining > 0) {
        unschedule = this.time.schedule(run, Math.ceil(remaining / 1000));
        return;
      }
      if (!release) {
        cache = this.kernel.open();
        release = () => this.kernel.close(cache);
        if (previousCache !== undefined) this.kernel.handoff?.(previousCache, cache);
      }
      const from: SimulationAdvanceRequest = {
        kind: 'advance',
        document,
        generationId,
        projectSessionId,
        protocolVersion,
        engineRevision,
        requestId: request.requestId + '/private/' + next,
        requestedHorizonMicroseconds: next,
        state: prior.state,
      };
      const reply = await this.kernel.advance(from, current, cache);
      if (!current()) return;
      if (
        !reply?.ok ||
        reply.kind !== 'advance' ||
        reply.requestId !== from.requestId ||
        reply.generationId !== generationId ||
        reply.projectSessionId !== projectSessionId ||
        reply.protocolVersion !== protocolVersion ||
        !completeClockObservation(reply.advance, before, next, scan)
      )
        return close();
      this.steps.push({ from, reply });
      prior = reply.advance;
      if (this.steps.length === LIMIT) return close();
      // Yield to inbound input and stop messages even after a late timer.
      unschedule = this.time.schedule(
        run,
        Math.max(0, Math.ceil((next + STEP - origin) / 1000 - (this.time.now() - start))),
      );
    };
    const run = () => {
      void poll().catch(close);
    };
    // Give the ordinary 25 ms pump the first opportunity on a responsive host.
    unschedule = this.time.schedule(run, STEP / 1000 + 8);
  }
}
