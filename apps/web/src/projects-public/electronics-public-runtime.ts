import type {
  ClassroomElectronicsSimulation,
  ClassroomFreeElectronicsSimulation,
  ElectronicsSimulationArtifact,
  ElectronicsSimulationPayload,
} from '@asa-lab/contracts';
import type { SchematicComponent, SchematicDocument, SolveResult } from '../api';
import { flushSync } from 'react-dom';
import { ElectronicsLiveSimulationWorkerController } from '../electronics/live-simulation-worker-controller';
import { ElectronicsSimulationWorkerClient } from '../electronics/simulation-worker-client';
import { preflightFailure } from '../electronics/simulation-failure';
import {
  LedTemporalPresentation,
  classroomRequestedHorizon,
} from '../electronics/led-temporal-presentation';
import {
  NativeOpticalPresentation,
  createPendingOpticalObservation,
  matchingOpticalValues,
  opticalAssetLeasesReady,
  opticalFrameAssets,
  recordOpticalAssetReadiness,
  type NativeOpticalObservation,
  type PendingOpticalObservation,
} from '../electronics/native-optical-presentation';
import type { LedAssetReadiness } from '../electronics/ProductionComponentVisual';

export const PUBLIC_SIMULATION_BUDGET = Object.freeze({
  requestMs: 4000,
  sessionMs: 300000,
  inputsPerSecond: 30,
  inputsPerSession: 512,
  assetMs: 3000,
});

/** The payload is already validated. Reconstruct only allowlisted execution inputs. */
export function publicSimulationDocument(
  artifact: ElectronicsSimulationPayload,
): SchematicDocument {
  return {
    schemaVersion: 4,
    components: artifact.components.map(
      ({ visualProperties, pinIds, internalConnections, ...component }) => ({
        ...component,
        ...(pinIds ? { pinIds: [...pinIds] } : {}),
        ...(internalConnections
          ? { internalConnections: internalConnections.map(([a, b]): [string, string] => [a, b]) }
          : {}),
        stateProperties: {
          ...visualProperties,
          ...Object.fromEntries(
            Object.entries(component.stateProperties ?? {}).filter(
              ([key]) => key !== 'arduinoBlocks',
            ),
          ),
        },
      }),
    ),
    connections: artifact.connections.map(({ vertices, ...connection }) => ({
      ...connection,
      ...(vertices ? { vertices: vertices.map((point) => ({ ...point })) } : {}),
    })),
    viewport: { x: 0, y: 0, zoom: 1 },
    simulation: { running: false, maxIterations: artifact.solverIterations },
  };
}

interface PendingFrame extends PendingOpticalObservation {
  created: number;
  observation?: NativeOpticalObservation;
}

/** A transient playback host with no Project API, persistence, editor, or solver. */
export class PublicElectronicsRuntime {
  readonly port = new NativeOpticalPresentation();
  private readonly timeline = new LedTemporalPresentation();
  private readonly controller: ElectronicsLiveSimulationWorkerController;
  private active = false;
  private ready = false;
  private raf = 0;
  private started = 0;
  private offset = 0;
  private horizon = 0;
  private latest: SolveResult | null = null;
  private pending: PendingFrame | null = null;
  private inputWindow = 0;
  private inputWindowCount = 0;
  private inputCount = 0;
  private document: SchematicDocument;
  private readonly artifact: ElectronicsSimulationPayload;
  private readonly sessionId: string;
  private readonly classroom: boolean;
  constructor(
    source:
      | ElectronicsSimulationArtifact
      | ClassroomElectronicsSimulation
      | ClassroomFreeElectronicsSimulation,
    private readonly onStop: (message?: string, unavailable?: true) => void,
    controller = new ElectronicsLiveSimulationWorkerController(
      new ElectronicsSimulationWorkerClient(undefined, PUBLIC_SIMULATION_BUDGET.requestMs),
      'pointer',
    ),
  ) {
    const classroom = 'simulation' in source;
    this.classroom = classroom;
    this.artifact = classroom ? source.simulation : source;
    this.sessionId = classroom
      ? 'submissionId' in source
        ? 'classroom-submission:' + source.submissionId + ':' + source.projectVersionId
        : 'classroom-project:' + source.projectId + ':' + source.revision
      : 'publication:' + source.provenance.publicationId + ':' + source.provenance.revisionNumber;
    this.document = publicSimulationDocument(this.artifact);
    this.controller = controller;
    this.port.setBarrier((snapshot) => {
      const pending = this.pending;
      if (!this.active || !pending?.observation || snapshot.observation !== pending.observation)
        return;
      if (!opticalAssetLeasesReady(pending, true)) {
        // No partial native vector is committed; retain the prior complete frame.
        this.port.setObservation(snapshot.committed);
        delete pending.observation;
        return;
      }
      if (!this.timeline.acknowledgeFrame(pending.frame, performance.now() * 1000, true)) return;
      this.port.commit(pending.observation);
      this.port.setClock(pending.frame.atMicroseconds);
      this.pending = null;
    });
  }
  start(onReady?: () => void): void {
    if (this.active) return;
    this.active = true;
    this.started = performance.now();
    this.inputWindow = this.started;
    this.controller.start(this.sessionId, this.document, {
      onInitialReady: (offset) => {
        if (this.active && !this.ready) {
          this.offset = offset;
          this.ready = true;
          this.started = performance.now();
          onReady?.();
        }
      },
      readHostHorizonMicroseconds: () =>
        this.active && this.ready ? this.requestedHorizon() : null,
      onResult: (result, temporal) => {
        if (!this.active) return;
        if (preflightFailure(result)) {
          this.stop('Эту схему не удалось смоделировать.', true);
          return;
        }
        this.latest = result;
        if (temporal) this.timeline.accept(result, temporal, performance.now() * 1000);
        else this.timeline.acceptSnapshot(result, this.horizon);
      },
      onCommittedHorizon: (horizon) => {
        this.horizon = horizon;
      },
      onFailure: (failure) =>
        this.stop(
          'Моделирование остановлено: ' + failure.message,
          this.classroom ? true : undefined,
        ),
    });
    if (this.active) this.raf = requestAnimationFrame(this.tick);
  }
  private requestedHorizon(): number {
    return classroomRequestedHorizon(
      this.offset,
      (performance.now() - this.started) * 1000,
      this.timeline.presentedMicroseconds,
    );
  }
  private readonly tick = (): void => {
    if (!this.active) return;
    const now = performance.now();
    if (now - this.started >= PUBLIC_SIMULATION_BUDGET.sessionMs) {
      this.stop('Время просмотра истекло. Можно запустить схему снова.');
      return;
    }
    if (this.ready) this.controller.update(this.document, this.requestedHorizon());
    if (this.latest) {
      const frame = this.timeline.prepareInitialFrame() ?? this.timeline.prepareFrame(now * 1000);
      if (
        (this.pending && this.pending.frame !== frame) ||
        (!frame && !this.timeline.displayedFrame && this.port.getSnapshot().observation)
      ) {
        this.pending = null;
        this.port.setPreparation(null);
        this.port.setRollback(null);
        this.port.setObservation(
          this.timeline.displayedFrame ? this.port.getSnapshot().committed : null,
        );
      }
      if (this.pending) {
        if (now - this.pending.created > PUBLIC_SIMULATION_BUDGET.assetMs) {
          this.stop('Не удалось подготовить изображение компонента. Попробуйте снова.');
          return;
        }
        this.publishReady(this.pending);
      } else if (frame) {
        const assets = opticalFrameAssets(frame, this.latest, this.document);
        const displayed = this.port.getSnapshot().committed;
        if (displayed && matchingOpticalValues(displayed, frame, assets)) {
          // The same complete native vector is still mounted, as in the workbench.
          if (this.timeline.acknowledgeFrame(frame, now * 1000)) {
            if (
              displayed.result !== this.latest ||
              displayed.frame.atMicroseconds !== frame.atMicroseconds
            )
              this.port.setObservation({ ...displayed, frame, result: this.latest });
            this.port.setClock(frame.atMicroseconds);
          }
        } else {
          const pending: PendingFrame = {
            ...createPendingOpticalObservation(frame, this.latest, assets),
            created: now,
          };
          this.pending = pending;
          const prepare = () => {
            if (this.active && this.pending === pending && this.timeline.preparedFrame === frame)
              this.port.setPreparation({ token: frame.token, assets });
          };
          // Resident images can issue a fresh lease in this RAF. A real load
          // remains pending until a subsequent RAF and the joint layout barrier.
          if (assets.size) flushSync(prepare);
          else prepare();
          this.publishReady(pending);
        }
      }
    }
    if (this.active) this.raf = requestAnimationFrame(this.tick);
  };
  private publishReady(pending: PendingFrame): void {
    const ready = () =>
      this.active &&
      this.pending === pending &&
      !pending.observation &&
      this.timeline.preparedFrame === pending.frame &&
      this.timeline.canPublishDistinctFrame &&
      opticalAssetLeasesReady(pending);
    if (!ready()) return;
    const publish = () => {
      if (!ready()) return;
      pending.observation = {
        frame: pending.frame,
        result: pending.result,
        ledAssets: new Map(pending.readiness),
      };
      this.port.setRollback(this.port.getSnapshot().committed?.ledAssets ?? null);
      this.port.setObservation(pending.observation, true);
    };
    if (pending.assets.size) flushSync(publish);
    else publish();
  }
  readonly assetReadiness = (lease: LedAssetReadiness): void => {
    // A native load callback alone never advances the presentation clock.
    if (this.active) recordOpticalAssetReadiness(this.pending, lease);
  };
  input(
    componentId: string,
    patch: Pick<SchematicComponent, 'state' | 'wiperPosition'>,
  ): SchematicComponent | null {
    if (!this.active || !this.ready) return null;
    const source = this.document.components.find((c) => c.id === componentId);
    if (!source || !['button', 'switch', 'potentiometer'].includes(source.kind)) return null;
    if (
      patch.state !== undefined &&
      (typeof patch.state !== 'boolean' || source.kind === 'potentiometer')
    )
      return null;
    if (
      patch.wiperPosition !== undefined &&
      (source.kind !== 'potentiometer' ||
        !Number.isFinite(patch.wiperPosition) ||
        patch.wiperPosition < 0 ||
        patch.wiperPosition > 1)
    )
      return null;
    if (
      Object.entries(patch).every(
        ([key, value]) => source[key as keyof SchematicComponent] === value,
      )
    )
      return null;
    const now = performance.now();
    if (now - this.inputWindow >= 1000) {
      this.inputWindow = now;
      this.inputWindowCount = 0;
    }
    if (
      ++this.inputWindowCount > PUBLIC_SIMULATION_BUDGET.inputsPerSecond ||
      ++this.inputCount > PUBLIC_SIMULATION_BUDGET.inputsPerSession
    ) {
      // Cancel the entire generation (including queued press events). Never drop
      // a release while leaving a live Worker with a pressed input.
      this.stop('Слишком много действий. Запустите моделирование снова.');
      return null;
    }
    const updated = { ...source, ...patch };
    this.document = {
      ...this.document,
      components: this.document.components.map((c) => (c.id === componentId ? updated : c)),
    };
    this.controller.update(this.document, this.requestedHorizon());
    return updated;
  }
  stop(message?: string, unavailable?: true): void {
    if (!this.active) return;
    this.active = false;
    this.ready = false;
    cancelAnimationFrame(this.raf);
    this.controller.dispose();
    this.pending = null;
    this.latest = null;
    this.document = publicSimulationDocument(this.artifact);
    this.timeline.reset();
    this.port.setPreparation(null);
    this.port.setRollback(null);
    this.port.setObservation(null);
    this.port.setClock(0);
    if (unavailable) this.onStop(message, unavailable);
    else this.onStop(message);
  }
  dispose(): void {
    this.stop();
    this.controller.dispose();
    this.port.setBarrier(null);
  }
}
