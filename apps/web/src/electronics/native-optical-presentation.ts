import type { ComponentResult, SchematicDocument, SolveResult } from '../api';
import { sameOpticalFrame, type LedPresentationFrame } from './led-temporal-presentation';
import type { LedAssetReadiness } from './ProductionComponentVisual';
import { catalogEntry, visualAsset } from './component-catalog';
import { ordinaryLedVisualState } from './component-result-presentation';
import { clamp } from './workbench-geometry';

export interface NativeOpticalObservation {
  readonly result: SolveResult;
  readonly frame: LedPresentationFrame;
  readonly ledAssets: ReadonlyMap<string, LedAssetReadiness>;
}
export interface PendingOpticalObservation {
  readonly frame: LedPresentationFrame;
  readonly result: SolveResult;
  readonly assets: ReadonlyMap<string, string>;
  readonly readiness: Map<string, LedAssetReadiness>;
  readonly canAcknowledge?: () => boolean;
}

export function opticalFrameAssets(
  frame: Pick<LedPresentationFrame, 'brightness'>,
  solved: SolveResult,
  document: SchematicDocument | null,
) {
  const assets = new Map<string, string>();
  for (const component of document?.components ?? []) {
    if (component.kind !== 'led') continue;
    const entry = catalogEntry(component);
    if (!entry || entry.key !== 'led-5mm') continue;
    const electrical = solved.components.find((value) => value.componentId === component.id);
    const brightness = Math.round(
      clamp(frame.brightness.get(component.id) ?? electrical?.brightness ?? 0, 0, 100),
    );
    const state = ordinaryLedVisualState(electrical);
    const visualState =
      state === 'off' || state === 'lit' ? (brightness > 0 ? 'lit' : 'off') : state;
    assets.set(
      component.id,
      visualAsset(
        entry,
        {
          ...component,
          stateProperties: { ...component.stateProperties, ledBrightness: brightness },
        },
        visualState,
      ),
    );
  }
  return assets;
}

export function createPendingOpticalObservation(
  frame: LedPresentationFrame,
  result: SolveResult,
  assets: ReadonlyMap<string, string>,
  canAcknowledge?: () => boolean,
): PendingOpticalObservation {
  return { frame, result, assets, readiness: new Map(), ...(canAcknowledge && { canAcknowledge }) };
}

export function recordOpticalAssetReadiness(
  pending: PendingOpticalObservation | null,
  event: LedAssetReadiness,
): boolean {
  if (
    !pending ||
    event.token !== pending.frame.token ||
    event.asset !== pending.assets.get(event.componentId)
  )
    return false;
  if (event.status === 'ready' && event.isCurrent())
    pending.readiness.set(event.componentId, event);
  else pending.readiness.delete(event.componentId);
  return true;
}

export function opticalAssetLeasesReady(
  pending: PendingOpticalObservation,
  active = false,
): boolean {
  return [...pending.assets].every(([componentId, asset]) => {
    const lease = pending.readiness.get(componentId);
    return (
      lease?.status === 'ready' &&
      lease.token === pending.frame.token &&
      lease.componentId === componentId &&
      lease.asset === asset &&
      lease.isCurrent() &&
      (!active || lease.isActive())
    );
  });
}

/**
 * Per-session readiness of a joint optical frame. A cold SVG can load between
 * an elapsed offer and its next refresh. Retain the signal, never the right
 * to display that rejected frame. Its replacement needs a new sample and leases.
 */
export function createOpticalReadinessQueue(host: {
  active: () => boolean;
  pending: () => PendingOpticalObservation | null;
  publish: (candidate: PendingOpticalObservation) => void;
  clear: () => void;
  resample: () => void;
}) {
  let queued: PendingOpticalObservation | null = null;
  let waiting: PendingOpticalObservation | null = null;
  function cancel() {
    if (!waiting) return;
    waiting = null;
    host.clear();
  }

  return {
    cancel,
    get waiting() {
      return waiting !== null;
    },
    waitForAssets(candidate: PendingOpticalObservation) {
      if (opticalAssetLeasesReady(candidate)) return false;
      waiting = candidate;
      return true;
    },
    accept(event: LedAssetReadiness) {
      if (!host.active()) return;
      const candidate = host.pending() ?? waiting;
      if (!candidate || !recordOpticalAssetReadiness(candidate, event) || queued === candidate)
        return;
      queued = candidate;
      // Notifications from child layout must leave that stack before the
      // parent verifies all mounted images and commits or rolls back the frame.
      queueMicrotask(() => {
        if (queued !== candidate) return;
        queued = null;
        if (!host.active()) return;
        if (host.pending() === candidate) host.publish(candidate);
        else if (waiting === candidate && opticalAssetLeasesReady(candidate)) {
          const current = candidate.canAcknowledge?.();
          cancel();
          if (current) host.resample();
        }
      });
    },
  };
}

export function restorableOpticalObservation(
  previous: NativeOpticalObservation | null,
): NativeOpticalObservation | null {
  // A single stale native resource invalidates the whole joint rollback vector.
  return previous &&
    [...previous.ledAssets.values()].every((lease) => lease.status === 'ready' && lease.isCurrent())
    ? previous
    : null;
}

export function matchingOpticalValues(
  previous: NativeOpticalObservation,
  frame: LedPresentationFrame,
  assets: ReadonlyMap<string, string>,
): boolean {
  return (
    sameOpticalFrame(frame, previous.frame) &&
    matchingNativeAssets(previous.ledAssets, assets, true)
  );
}

export function needsNativePreparation(
  displayed: NativeOpticalObservation | null,
  prepared: { generation: number; assets: ReadonlyMap<string, string> } | null,
  generation: number,
  assets: ReadonlyMap<string, string>,
): boolean {
  if (!assets.size || (displayed && matchingNativeAssets(displayed.ledAssets, assets)))
    return false;
  return (
    prepared?.generation !== generation ||
    assets.size !== prepared.assets.size ||
    [...assets].some(([id, asset]) => prepared.assets.get(id) !== asset)
  );
}

export function matchingNativeAssets(
  leases: ReadonlyMap<string, LedAssetReadiness>,
  assets: ReadonlyMap<string, string>,
  active = false,
): boolean {
  return (
    leases.size === assets.size &&
    [...assets].every(([id, asset]) => {
      const lease = leases.get(id);
      return lease?.asset === asset && lease.isCurrent() && (!active || lease.isActive());
    })
  );
}

export interface NativeOpticalSnapshot {
  readonly observation: NativeOpticalObservation | null;
  readonly committed: NativeOpticalObservation | null;
  readonly preparation: {
    readonly token: string;
    readonly assets: ReadonlyMap<string, string>;
  } | null;
  readonly rollback: ReadonlyMap<string, LedAssetReadiness> | null;
}
export const EMPTY_NATIVE_OPTICAL_SNAPSHOT: NativeOpticalSnapshot = {
  observation: null,
  committed: null,
  preparation: null,
  rollback: null,
};
/** A mounted workbench owns one port. It never owns electrical time or native leases. */
export class NativeOpticalPresentation {
  private u = 0;
  private ls = new Set<() => void>();
  readonly readClock = () => this.u;
  readonly subscribeClock = (listener: () => void) => {
    this.ls.add(listener);
    return () => {
      this.ls.delete(listener);
    };
  };
  setClock(value: number) {
    if (this.u === value) return;
    this.u = value;
    for (const listener of [...this.ls]) listener();
  }
  private snapshot: NativeOpticalSnapshot = EMPTY_NATIVE_OPTICAL_SNAPSHOT;
  private listeners = new Set<() => void>();
  private layouts = new Map<string, NativeOpticalSnapshot>();
  private witnessedObservation: NativeOpticalObservation | null = null;
  private witnessTimer: number | null = null;

  private mountedVector(expected: NativeOpticalObservation): boolean {
    const { observation, committed } = this.snapshot;
    return (
      committed !== null &&
      observation === committed &&
      expected.ledAssets.size === committed.ledAssets.size &&
      sameOpticalFrame(expected.frame, committed.frame) &&
      (!committed.frame.sevenSegmentBrightness?.size ||
        [
          ...committed.frame.sevenSegmentBrightness.keys(),
          ...committed.frame.arduinoLStates.keys(),
        ].every((id) => this.layouts.get(id) === this.snapshot)) &&
      [...expected.ledAssets].every(
        ([id, lease]) =>
          committed.ledAssets.get(id) === lease && lease.isCurrent() && lease.isActive(),
      )
    );
  }

  // An all-dark time-zero baseline has no elapsed phase to preserve. Only
  // a committed, still active vector may yield its slot to the first edge.
  // This eligibility does not count as a paint or acknowledge the new frame.
  hasMountedDarkOrigin(): boolean {
    const { committed } = this.snapshot;
    if (!committed || window.document.visibilityState !== 'visible') return false;
    const { frame, ledAssets } = committed;
    return (
      frame.atMicroseconds === 0 &&
      ledAssets.size > 0 &&
      ledAssets.size === frame.brightness.size &&
      !frame.sevenSegmentBrightness?.size &&
      frame.arduinoLStates.size === 1 &&
      [...frame.arduinoLStates.values()].every((active) => !active) &&
      [...ledAssets.keys()].every((id) => frame.brightness.get(id) === 0) &&
      this.mountedVector(committed)
    );
  }

  canReplaceMountedFrame(displayed: NativeOpticalObservation | null): boolean {
    return (
      this.hasRenderWitness() ||
      (displayed?.frame.atMicroseconds === 0 && this.hasMountedDarkOrigin())
    );
  }

  hasRenderWitness(): boolean {
    return (
      this.witnessedObservation !== null &&
      window.document.visibilityState === 'visible' &&
      this.mountedVector(this.witnessedObservation)
    );
  }

  private cancelPendingWitness(): void {
    if (this.witnessTimer === null) return;
    window.clearTimeout(this.witnessTimer);
    this.witnessTimer = null;
  }

  clearRenderWitness(): void {
    this.cancelPendingWitness();
    this.witnessedObservation = null;
  }

  private scheduleRenderTask(run: () => void): void {
    const timer = window.setTimeout(() => {
      if (this.witnessTimer !== timer) return;
      this.witnessTimer = null;
      run();
    }, 0);
    this.witnessTimer = timer;
  }

  /** Call only at the end of the workbench's actual RAF callback. */
  witnessAfterAnimationFrame(
    retryDeferred?: () => void,
    isWaitingForWitness?: () => boolean,
    onVisible?: (frame: LedPresentationFrame) => void,
  ): void {
    this.cancelPendingWitness();
    if (this.hasRenderWitness()) return;
    const previous = this.snapshot.committed;
    if (
      !previous ||
      previous.frame.arduinoLStates.size !== 1 ||
      // Only a pure display scan or a discrete LED vector has a separate
      // between-refresh path. A mixed circuit must wait for joint RAF.
      Boolean(previous.ledAssets.size) === Boolean(previous.frame.sevenSegmentBrightness?.size) ||
      window.document.visibilityState !== 'visible'
    )
      return;
    // Observe the exact active native vector in a browser task after the RAF
    // batch. A later RAF cancels this task instead of crediting a missed slot.
    this.scheduleRenderTask(() => {
      if (window.document.visibilityState !== 'visible' || !this.mountedVector(previous)) return;
      this.witnessedObservation = previous;
      onVisible?.(previous.frame);
      if (retryDeferred && isWaitingForWitness?.()) {
        // Tasks already queued by this frame can still observe the prior SVG.
        // Retry the already accepted data in a separate task for the next slot.
        this.scheduleRenderTask(() => {
          if (this.hasRenderWitness()) retryDeferred();
        });
      }
    });
  }
  private resultMaps = new WeakMap<SolveResult, ReadonlyMap<string, ComponentResult>>();
  resultMap(observation = this.snapshot.committed): ReadonlyMap<string, ComponentResult> {
    if (!observation) return new Map();
    let map = this.resultMaps.get(observation.result);
    if (!map) {
      map = new Map(observation.result.components.map((c) => [c.componentId, c]));
      this.resultMaps.set(observation.result, map);
    }
    return map;
  }
  private barrier: ((snapshot: NativeOpticalSnapshot) => void) | null = null;
  readonly getSnapshot = () => this.snapshot;
  readonly getCommittedSnapshot = () => this.snapshot.committed;
  readonly getObservationSnapshot = () => this.snapshot.observation;
  // Preparation, proposal and rollback still go to every native layout
  // participant. Result selectors only consume the confirmed snapshot.
  private committedListeners = new Set<() => void>();
  readonly subscribeCommitted = (listener: () => void) => {
    this.committedListeners.add(listener);
    return () => {
      this.committedListeners.delete(listener);
    };
  };
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(patch: Partial<NativeOpticalSnapshot>) {
    if (
      Object.entries(patch).every(
        ([key, value]) => this.snapshot[key as keyof NativeOpticalSnapshot] === value,
      )
    )
      return;
    const previous = this.snapshot;
    const next = { ...previous, ...patch };
    this.snapshot = next;
    for (const listener of [...this.listeners]) listener();
    if (previous.committed !== next.committed && this.snapshot.committed === next.committed)
      for (const listener of [...this.committedListeners]) listener();
  }
  propose(
    observation: NativeOpticalObservation,
    rollback: NativeOpticalSnapshot['rollback'],
    assets?: ReadonlyMap<string, string>,
  ) {
    const { token } = observation.frame;
    const { preparation } = this.snapshot;
    this.update({
      observation,
      rollback,
      preparation: assets?.size && preparation?.token !== token ? { token, assets } : preparation,
    });
  }
  /** Skip a separate preparation render only for a complete resident vector. */
  withResidentAssets(candidate: PendingOpticalObservation, publish: () => void): boolean {
    const { committed, observation, rollback } = this.snapshot;
    const { assets, frame, readiness } = candidate;
    // A normal RAF may keep its preparation through a later load or a
    // suspended layout. Only a synchronous elapsed offer can borrow slots.
    if (
      !candidate.canAcknowledge ||
      !committed ||
      committed !== observation ||
      rollback ||
      !assets.size ||
      assets.size !== committed.ledAssets.size ||
      readiness.size
    )
      return false;
    const finish: (() => void)[] = [];
    let complete = false;
    try {
      for (const [id, asset] of assets) {
        const owner = committed.ledAssets.get(id);
        if (!owner || owner.componentId !== id || owner.status !== 'ready') return false;
        const held = owner.reserve?.({ token: frame.token, asset });
        if (!held) return false;
        finish.push(held.finish);
        readiness.set(id, held.lease);
      }
      complete = true;
      publish();
      return true;
    } finally {
      for (const release of finish) release();
      if (!complete) readiness.clear();
    }
  }
  setObservation(observation: NativeOpticalObservation | null, proposed = false) {
    if (!observation) this.clearRenderWitness();
    this.update({ observation, ...(proposed ? {} : { committed: observation }) });
  }
  /** Warm hidden LED images. Only a later timed frame can acquire a display lease. */
  preparePreflightAssets(
    result: SolveResult,
    document: SchematicDocument,
    nextSequence: () => number,
  ) {
    if (!result.solved || !result.quality?.passed) return;
    const lit = new Map<string, number>();
    for (const component of result.components)
      if (component.brightness !== undefined && component.brightness > 0)
        lit.set(component.componentId, component.brightness);
    if (!lit.size) return;
    const assets = opticalFrameAssets({ brightness: lit }, result, document);
    for (const id of assets.keys()) if (!lit.has(id)) assets.delete(id);
    if (assets.size) this.setPreparation({ token: `preflight:${nextSequence()}`, assets });
  }

  private assetsAlreadyMounted(assets: ReadonlyMap<string, string>): boolean {
    const { committed, observation, rollback } = this.snapshot;
    if (!committed || committed !== observation || rollback || !assets.size) return false;
    for (const [id, asset] of assets) {
      const lease = committed.ledAssets.get(id);
      if (
        lease?.status !== 'ready' ||
        lease.componentId !== id ||
        !lease.isCurrent() ||
        (lease.asset !== asset && !lease.isResident?.(asset))
      )
        return false;
    }
    return true;
  }
  setPreparation(preparation: NativeOpticalSnapshot['preparation']) {
    // Only speculative requests can reuse hidden images. Every display token
    // still goes through native readiness, joint layout and acknowledgement.
    if (
      preparation?.token.startsWith('native:') &&
      !this.snapshot.preparation?.token.startsWith('native:') &&
      this.assetsAlreadyMounted(preparation.assets)
    )
      return;
    this.update({ preparation });
  }
  setRollback(rollback: NativeOpticalSnapshot['rollback']) {
    this.update({ rollback });
  }
  commit(observation: NativeOpticalObservation) {
    if (this.snapshot.observation === observation) {
      this.clearRenderWitness();
      this.update({ committed: observation, rollback: null });
    }
  }
  setBarrier(barrier: ((snapshot: NativeOpticalSnapshot) => void) | null) {
    if (!barrier) this.clearRenderWitness();
    this.barrier = barrier;
  }
  rendered(componentId: string, snapshot: NativeOpticalSnapshot) {
    if (this.snapshot === snapshot) this.layouts.set(componentId, snapshot);
    return () => {
      if (this.layouts.get(componentId) === snapshot) this.layouts.delete(componentId);
    };
  }
  afterLayout(snapshot: NativeOpticalSnapshot) {
    if (this.snapshot !== snapshot) return;
    const frame = snapshot.observation?.frame;
    if (
      frame &&
      [
        ...snapshot.observation!.ledAssets.keys(),
        ...frame.arduinoLStates.keys(),
        ...(frame.sevenSegmentBrightness?.keys() ?? []),
      ].some((id) => this.layouts.get(id) !== snapshot)
    )
      return;
    this.barrier?.(snapshot);
  }
}
