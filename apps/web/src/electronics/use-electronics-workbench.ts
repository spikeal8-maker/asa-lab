import { createSerialProjectionStore } from './serial-projection-store';
import { compactWorkbench, emptyInitialViewport, sceneViewport } from './scene-viewport';
import { ordinaryLedVisualState } from './component-result-presentation';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type PointerEvent,
  type WheelEvent,
} from 'react';
import { flushSync } from 'react-dom';
import type { ElectronicsHcSr04EnvironmentSample } from '@asa-lab/electronics/engine';
import { reportClientDiagnostic } from '../client-diagnostics';
import { useCanvasAnnotations } from './use-canvas-annotations';
import { ArduinoHostWake, SimulationPacing } from './simulation-pacing';
import {
  annotationOnlyDocumentChange,
  createAnnotationRuntimeDocumentSelector,
} from './workbench-annotations';
import type {
  ComponentResult,
  ProductionStateValue,
  SchematicComponent,
  SchematicDocument,
  SolveResult,
  Terminal,
} from '../api';
import {
  catalogEntry,
  familyById,
  familyForVariant,
  catalogCards,
  type CatalogCard,
  type CatalogEntry,
  renderedSize,
  selectedFamilyVariant,
  workbenchCatalog,
  type ComponentCategory,
  type ComponentVisualState,
} from './component-catalog';
import {
  clientToWorld,
  clamp,
  completeOrthogonalRoute,
  orthogonalDraftBends,
  gestureViewport,
  freeWirePoint,
  lockOrthogonalBend,
  lockOrthogonalPoint,
  resolveWireAssist,
  resolveWireVertexAssist,
  viewportViewBox,
  worldToClient,
  type Point,
  type Viewport,
  type WireAssistAxis,
  type WireVertexAssistTarget,
} from './workbench-geometry';
import { useWorkbenchButtonPresses } from './use-workbench-button-presses';
import { useWorkbenchProjectState } from './use-workbench-project-state';
import { LedTemporalPresentation, classroomRequestedHorizon } from './led-temporal-presentation';
import type { LedAssetPreparation, LedAssetReadiness } from './ProductionComponentVisual';
import {
  NativeOpticalPresentation,
  createPendingOpticalObservation,
  needsNativePreparation,
  matchingOpticalValues,
  opticalAssetLeasesReady,
  opticalFrameAssets,
  recordOpticalAssetReadiness,
  restorableOpticalObservation,
  type NativeOpticalObservation,
  type PendingOpticalObservation,
} from './native-optical-presentation';
import {
  addComponentToDocument,
  componentsBoundToBreadboard,
  connectTerminals,
  duplicateComponentInDocument,
  insertWireVertex,
  moveWireSegment,
  moveWireVertex,
  mirrorSelectionInDocument,
  reconnectWireEndpoint,
  removeWireVertex,
  removeSelectedWireBends,
  removeSelectionFromDocument,
  rotateSelectionInDocument,
  sceneBounds,
  snapComponentToBreadboard,
  terminalPositionInDocument,
  routeSelectedWireOrthogonally,
  updateSelectedWireColor,
  updateSelectionName,
  updateSelectionProperties,
  updateSelectionValue,
  updateSelectionVariant,
  liIonHolders,
} from './workbench-document';
import { diagnosticsGroupedByComponent } from './diagnostic-presentation';
import {
  DEFAULT_VIEWPORT,
  MAX_ZOOM,
  MIN_ZOOM,
  STAGE_HEIGHT,
  STAGE_WIDTH,
  type CatalogPlacement,
  type ComponentDrag,
  type EndpointDrag,
  type MarqueeDrag,
  type PanDrag,
  type SegmentDrag,
  nextComponentSelection,
  type Selection,
  type TerminalRef,
  type VertexDrag,
} from './workbench-model';
import { calculateLiveSimulation } from './live-simulation';
import { PotentiometerGesture } from './potentiometer-motion';
import { useStoppedLedWarmup, useStoppedSimulationPreflight } from './stopped-simulation-preflight';
import type {
  ElectronicsLiveSimulationWorkerController,
  LiveSimulationInputBudget,
} from './live-simulation-worker-controller';
import { loadSimulationWorkerController } from './load-simulation-worker-controller';
import { createSimulationStartup } from './simulation-startup-budget';
import {
  circuitStateMessage,
  SimulationFailure,
  simulationFailureMessage,
  type SimulationStatusMessage,
} from './simulation-failure';
import { unlockPiezoAudio, usePiezoAudio } from './use-piezo-audio';
import {
  applyRuntimeComponentOverrides,
  type RuntimeComponentOverride,
  type RuntimeComponentOverrides,
} from './workbench-runtime-controls';
import {
  createComponentDragPreview,
  createWireDragPreview,
  createVisualFrame,
  translatedDragDocument,
} from './workbench-drag-preview';
import { bindWorkbenchShortcuts, type WorkbenchShortcutActions } from './workbench-shortcuts';

function terminalRefKey(componentId: string, terminal: Terminal): string {
  return `${componentId}:${terminal}`;
}

const ELECTRONICS_VIEWPORT_PREFIX = 'asa-electronics-viewport:';
const WIRE_DRAG_THRESHOLD_PX = 5;
function isArduinoUno(component: SchematicComponent): boolean {
  return component.componentTypeId === 'arduino-uno' || component.variantId === 'arduino-uno';
}

type LiveOpticalObservation = NativeOpticalObservation;

export function readLocalElectronicsViewport(projectId: string): Viewport | null {
  try {
    const raw = window.localStorage.getItem(`${ELECTRONICS_VIEWPORT_PREFIX}${projectId}`);
    if (!raw) return null;
    const candidate = JSON.parse(raw) as Partial<Viewport>;
    if (
      !Number.isFinite(candidate.x) ||
      !Number.isFinite(candidate.y) ||
      !Number.isFinite(candidate.zoom)
    ) {
      return null;
    }
    return {
      x: Number(candidate.x),
      y: Number(candidate.y),
      zoom: clamp(Number(candidate.zoom), MIN_ZOOM, MAX_ZOOM),
    };
  } catch {
    return null;
  }
}

function writeLocalElectronicsViewport(projectId: string, viewport: Viewport): void {
  try {
    window.localStorage.setItem(
      `${ELECTRONICS_VIEWPORT_PREFIX}${projectId}`,
      JSON.stringify(viewport),
    );
  } catch {
    // A blocked/full localStorage must not disable canvas navigation.
  }
}

export type ElectronicsWorkbenchProjectHost = Pick<
  ReturnType<typeof useWorkbenchProjectState>,
  | 'project'
  | 'document'
  | 'serverRevision'
  | 'getCurrentDocument'
  | 'result'
  | 'versions'
  | 'status'
  | 'saveStatus'
  | 'saveError'
  | 'saveIssue'
  | 'localCopySaved'
  | 'exportEmergencyCopy'
  | 'saveBeforeLeave'
  | 'notice'
  | 'setNotice'
  | 'simulationRunning'
  | 'simulationStatus'
  | 'confirmSimulationStarted'
  | 'busy'
  | 'projectTitle'
  | 'setProjectTitle'
  | 'canUndo'
  | 'canRedo'
  | 'undo'
  | 'redo'
  | 'commitDocument'
  | 'saveNow'
  | 'toggleSimulation'
  | 'resetSimulation'
  | 'checkpoint'
  | 'renameProject'
> &
  Partial<Pick<ReturnType<typeof useWorkbenchProjectState>, 'simulationReadiness'>>;

export interface ElectronicsWorkbenchHostOptions {
  /** Only the full electronics editor can replace an empty scene with a build. */
  readonly allowAssemblies?: boolean;
  readonly runtimeInputEventLimit?: number;
  /** A local host has no diagnostics backend; ordinary editors keep reporting. */
  readonly reportSimulationDiagnostics?: boolean;
  /** Embedded editors may scope keyboard commands to their active editing page. */
  readonly keyboardShortcutsEnabled?: boolean;
}

export function useElectronicsWorkbench(projectId: string, userId: string, seatLearner = false) {
  const state = useWorkbenchProjectState(projectId, userId, seatLearner);
  return Object.assign(useWorkbenchCore(projectId, state, { allowAssemblies: true }), {
    departure: state.departure,
  });
}

/** Each host owns its document and persistence. */
export function useElectronicsWorkbenchHost(
  projectId: string,
  projectState: ElectronicsWorkbenchProjectHost,
  options: ElectronicsWorkbenchHostOptions = {},
) {
  // Embedded hosts render the Serial stream themselves, even on a yielded
  // advance with no frame. The project editor subscribes in its monitor only.
  const controller = useWorkbenchCore(projectId, projectState, options);
  const { subscribe, revision } = controller.serialStore;
  useSyncExternalStore(subscribe, revision, revision);
  return controller;
}

function useWorkbenchCore(
  projectId: string,
  projectState: ElectronicsWorkbenchProjectHost,
  options: ElectronicsWorkbenchHostOptions,
) {
  const runtimeInputEventLimit = options.runtimeInputEventLimit;
  const reportSimulationDiagnostics = options.reportSimulationDiagnostics !== false;
  const keyboardShortcutsEnabled = options.keyboardShortcutsEnabled !== false;
  const {
    project,
    document,
    serverRevision,
    getCurrentDocument,
    result: persistedResult,
    versions,
    status,
    saveStatus,
    saveError,
    saveIssue,
    localCopySaved,
    exportEmergencyCopy,
    saveBeforeLeave,
    notice,
    setNotice,
    simulationRunning,
    simulationStatus,
    confirmSimulationStarted,
    busy,
    projectTitle,
    setProjectTitle,
    canUndo,
    canRedo,
    undo: projectUndo,
    redo: projectRedo,
    commitDocument: projectCommitDocument,
    saveNow,
    toggleSimulation: toggleProjectSimulation,
    resetSimulation,
    checkpoint,
    renameProject,
  } = projectState;

  const documentMutationEpochRef = useRef(0);

  const markDocumentMutation = (): void => {
    documentMutationEpochRef.current += 1;
  };

  const commitDocument = (...args: Parameters<typeof projectCommitDocument>) => {
    // Runtime/environment inputs may remain live while modelling. Structural
    // entrypoints reject mutation until the user stops simulation.
    markDocumentMutation();
    return projectCommitDocument(...args);
  };

  const undo = () => {
    if (simulationRunning) {
      if (projectUndo(annotationOnlyDocumentChange)) markDocumentMutation();
      else structuralEditAllowed();
      return;
    }
    if (!structuralEditAllowed()) return;
    markDocumentMutation();
    return projectUndo();
  };

  const redo = () => {
    if (simulationRunning) {
      if (projectRedo(annotationOnlyDocumentChange)) markDocumentMutation();
      else structuralEditAllowed();
      return;
    }
    if (!structuralEditAllowed()) return;
    markDocumentMutation();
    return projectRedo();
  };

  const documentMutationEpoch = (): number => documentMutationEpochRef.current;

  type RuntimeGesture = RuntimeComponentOverride & {
    readonly sampledAt?: number;
    readonly order?: number;
  };
  // Pointer timestamps are not unique, especially when events are coalesced.
  const gestureOrder = useRef(0);
  const [runtimeOverrides, setRuntimeOverrides] = useState<RuntimeComponentOverrides>({});
  const committedOverrides = useRef(runtimeOverrides);
  const [runtimeInputBudget, setRuntimeInputBudget] = useState<LiveSimulationInputBudget | null>(
    null,
  );
  const runtimeInputBudgetRef = useRef<LiveSimulationInputBudget | null>(null);
  const annotationRuntimeSelector = useRef<ReturnType<
    typeof createAnnotationRuntimeDocumentSelector
  > | null>(null);
  if (!annotationRuntimeSelector.current)
    annotationRuntimeSelector.current = createAnnotationRuntimeDocumentSelector();
  const electricalDocument = annotationRuntimeSelector.current(document);
  const runtimeDocument = useMemo(
    () => applyRuntimeComponentOverrides(electricalDocument, simulationRunning, runtimeOverrides),
    [electricalDocument, runtimeOverrides, simulationRunning],
  );

  useEffect(() => {
    if (!simulationRunning) setRuntimeOverrides({});
  }, [simulationRunning]);

  const setRuntimeComponentOverride = useCallback(
    (componentId: string, patch: RuntimeGesture): void => {
      setRuntimeOverrides((current) => {
        const previous = current[componentId];
        if (
          patch.wiperPosition !== undefined &&
          patch.wiperPosition === previous?.wiperPosition &&
          patch.state === undefined &&
          !patch.stateProperties
        )
          return current;
        return {
          ...current,
          [componentId]: {
            ...previous,
            ...patch,
            ...(patch.stateProperties
              ? {
                  stateProperties: {
                    ...previous?.stateProperties,
                    ...patch.stateProperties,
                  },
                }
              : {}),
          },
        };
      });
    },
    [],
  );

  const simulationStartedAtRef = useRef<number | null>(null);
  const simulationHostOffsetMicrosecondsRef = useRef(0);
  const normalHostClockRef = useRef<boolean | 'scan'>(false);
  // Host demand is not a new electrical frame. Keep the clock out of React
  // state so a pending Worker does not redraw the whole editor every 10 ms.
  const requestedHorizonMicrosecondsRef = useRef(0);
  const [generationPending, setLocalPending] = useState(false);
  const { simulationReadiness } = projectState;
  const setGenerationPending = simulationReadiness?.setPending ?? setLocalPending;
  const [simulationMessage, setSimulationMessage] = useState<SimulationStatusMessage | null>(null);
  // The presenter belongs to this mounted workbench. Do not construct a new,
  // discarded history owner on every React render.
  const [ledPresentation] = useState(() => new LedTemporalPresentation());
  const [nativeOpticalPresentation] = useState(() => new NativeOpticalPresentation());
  const [simulationPacing] = useState(() => new SimulationPacing());
  const simulationPaceCommandRef = useRef<((rate: number) => void) | null>(null);
  const settleSimulationPauseRef = useRef<(() => void) | null>(null);
  function setSimulationRate(rate: number): void {
    if (!simulationPacing.request(rate)) return;
    if (simulationPaceCommandRef.current) simulationPaceCommandRef.current(rate);
    else if (rate === 0) simulationPacing.settlePause();
  }
  const setCommittedHorizonMicroseconds = (value: number) =>
    nativeOpticalPresentation.setClock(value);
  const setLiveObservation = (value: LiveOpticalObservation | null) =>
    nativeOpticalPresentation.setObservation(value);
  const setLedAssetPreparation = (
    value: ReturnType<NativeOpticalPresentation['getSnapshot']>['preparation'],
  ) => nativeOpticalPresentation.setPreparation(value);
  const setRollbackLedAssets = (value: ReadonlyMap<string, LedAssetReadiness> | null) =>
    nativeOpticalPresentation.setRollback(value);
  const ledAssetReadinessRef = useRef<((event: LedAssetReadiness) => void) | null>(null);
  const opticalPublicationRef = useRef<{
    readonly next: LiveOpticalObservation;
    readonly previous: LiveOpticalObservation | null;
    readonly pending: PendingOpticalObservation;
    acknowledge: (wallMicroseconds: number) => boolean;
    retry: (previous: LiveOpticalObservation | null) => void;
  } | null>(null);
  function finishNativeLayout(liveObservation: LiveOpticalObservation | null) {
    const publication = opticalPublicationRef.current;
    if (!publication || liveObservation !== publication.next) return;
    // This is a DOM-commit ACK, not a claim that the browser has painted. The
    // presenter permits another distinct vector on the next shared RAF, leaving
    // this RAF's native commit a paint opportunity before the next publication.
    if (
      opticalAssetLeasesReady(publication.pending, true) &&
      publication.acknowledge(Math.round(window.performance.now() * 1000))
    ) {
      opticalPublicationRef.current = null;
      nativeOpticalPresentation.commit(publication.next);
      settleSimulationPauseRef.current?.();
      // This state change is deliberate: native owners must receive a render
      // that retires the protected rollback lease even without another result.
      setRollbackLedAssets(null);
    } else {
      // The previous lease remains protected until this parent decision. If it
      // is itself invalid, clearing the entire LED/L vector is the safe fallback.
      const previous = restorableOpticalObservation(publication.previous);
      opticalPublicationRef.current = null;
      setRollbackLedAssets(null);
      publication.retry(previous);
      setLiveObservation(previous);
    }
  }
  useLayoutEffect(() => {
    nativeOpticalPresentation.setBarrier((snapshot) => {
      if (nativeOpticalPresentation.getSnapshot() === snapshot)
        finishNativeLayout(snapshot.observation);
    });
    return () => nativeOpticalPresentation.setBarrier(null);
  }, [nativeOpticalPresentation]);
  const liveResult = nativeOpticalPresentation.getSnapshot().committed?.result ?? null;
  const [serialStore] = useState(createSerialProjectionStore);
  const setArduinoSerialByBoard = serialStore.publish;
  const simulationWorkerRef = useRef<ElectronicsLiveSimulationWorkerController | null>(null);
  const simulationCommandRef = useRef<
    ((command: (controller: ElectronicsLiveSimulationWorkerController) => void) => void) | null
  >(null);
  const runtimeDocumentRef = useRef(runtimeDocument);
  const resetSimulationRef = useRef(resetSimulation);
  const setRuntimeHcSr04EnvironmentSample = useCallback(
    (componentId: string, sample: ElectronicsHcSr04EnvironmentSample): boolean => {
      const session = committedHostSessionRef.current;
      if (
        !simulationRunning ||
        !session?.active ||
        session.projectId !== projectId ||
        runtimeInputBudgetRef.current?.exhausted ||
        !sample ||
        (sample.kind !== 'echo' && sample.kind !== 'no-echo') ||
        (sample.kind === 'echo' &&
          (!Number.isFinite(sample.distanceMeters) ||
            sample.distanceMeters < 0.02 ||
            sample.distanceMeters > 4))
      )
        return false;
      const component = runtimeDocumentRef.current?.components.find(
        (item) => item.id === componentId,
      );
      const entry = component ? catalogEntry(component) : null;
      if (
        component?.componentTypeId !== 'ultrasonic-hc-sr04' ||
        !entry?.enabled ||
        !entry.simulationSupported ||
        entry.key !== component.componentTypeId
      )
        return false;
      const properties: Readonly<Record<string, ProductionStateValue>> =
        sample.kind === 'echo'
          ? { distanceMeters: sample.distanceMeters, echoAvailable: true }
          : { echoAvailable: false };
      setRuntimeOverrides((current) => {
        const previous = current[componentId];
        const echoAvailable =
          previous?.stateProperties?.echoAvailable ??
          component.stateProperties?.echoAvailable ??
          true;
        const distanceMeters =
          previous?.stateProperties?.distanceMeters ?? component.stateProperties?.distanceMeters;
        if (
          echoAvailable === (sample.kind === 'echo') &&
          (sample.kind === 'no-echo' || distanceMeters === sample.distanceMeters)
        )
          return current;
        // One override produces one same-time canonical input batch. The
        // scheduler observes its distance and availability together at Trig.
        // Compare with queued overrides, so multiple samples in one React batch
        // retain their call order instead of deduplicating against a stale render.
        return {
          ...current,
          [componentId]: {
            ...previous,
            stateProperties: { ...previous?.stateProperties, ...properties },
          },
        };
      });
      return true;
    },
    [projectId, simulationRunning],
  );
  const setRuntimeSensorDistance = useCallback(
    (componentId: string, distanceMeters: number): boolean => {
      const session = committedHostSessionRef.current;
      if (
        !simulationRunning ||
        !session?.active ||
        session.projectId !== projectId ||
        runtimeInputBudgetRef.current?.exhausted ||
        !Number.isFinite(distanceMeters) ||
        distanceMeters < 0.02 ||
        distanceMeters > 4
      )
        return false;
      const component = runtimeDocumentRef.current?.components.find(
        (item) => item.id === componentId,
      );
      const entry = component ? catalogEntry(component) : null;
      if (
        !component ||
        !entry?.enabled ||
        !entry.simulationSupported ||
        (component.componentTypeId !== 'ultrasonic-hc-sr04' &&
          component.componentTypeId !== 'ultrasonic-sensor') ||
        entry.key !== component.componentTypeId
      )
        return false;
      if (component.componentTypeId === 'ultrasonic-hc-sr04')
        return setRuntimeHcSr04EnvironmentSample(componentId, { kind: 'echo', distanceMeters });
      if (component.stateProperties?.distanceMeters === distanceMeters) return true;
      setRuntimeComponentOverride(componentId, { stateProperties: { distanceMeters } });
      return true;
    },
    [projectId, setRuntimeComponentOverride, setRuntimeHcSr04EnvironmentSample, simulationRunning],
  );
  const nativePreparationSourceIdentity = useMemo(
    () =>
      JSON.stringify(
        (runtimeDocument?.components ?? [])
          .filter(isArduinoUno)
          .map((component) => [component.id, component.stateProperties?.arduinoSource]),
      ),
    [runtimeDocument],
  );
  const nativePreparationSourceRef = useRef({
    identity: nativePreparationSourceIdentity,
  });
  const cancelNativePreparationRef = useRef<(() => void) | null>(null);
  const committedHostSessionRef = useRef<{
    projectId: string;
    running: boolean;
    active: boolean;
  } | null>(null);
  useLayoutEffect(() => {
    // A suspended render must not publish its document to the active timer.
    runtimeDocumentRef.current = runtimeDocument;
    committedOverrides.current = runtimeOverrides;
    resetSimulationRef.current = resetSimulation;
    if (nativePreparationSourceRef.current.identity !== nativePreparationSourceIdentity) {
      nativePreparationSourceRef.current = {
        identity: nativePreparationSourceIdentity,
      };
      cancelNativePreparationRef.current?.();
    }
  });
  useLayoutEffect(() => {
    // Suspense can detach/reveal layout effects without restarting the passive
    // interval. Keep the same logical run identity across that lifecycle.
    let session = committedHostSessionRef.current;
    if (!session || session.projectId !== projectId || session.running !== simulationRunning) {
      session = { projectId, running: simulationRunning, active: false };
      committedHostSessionRef.current = session;
    }
    session.active = simulationRunning;
    return () => {
      session.active = false;
    };
  }, [projectId, simulationRunning]);

  async function toggleSimulation(): Promise<void> {
    setSimulationMessage(null);
    setCommittedHorizonMicroseconds(0);
    await toggleProjectSimulation();
  }

  function clearDisplayedObservation(): void {
    setRollbackLedAssets(null);
    setLiveObservation(null);
  }

  function resetHostClock(): void {
    simulationStartedAtRef.current = null;
    normalHostClockRef.current = false;
    requestedHorizonMicrosecondsRef.current = 0;
    simulationPacing.reset();
  }

  function readHostHorizonMicroseconds(privateWork = false): number | null {
    const startedAt = simulationStartedAtRef.current;
    if (startedAt === null) return null;
    if (simulationPacing.explicit) {
      const committed = simulationWorkerRef.current?.committedHorizonMicroseconds ?? 0;
      const horizon = simulationPacing.horizon(
        Math.round(window.performance.now() * 1000),
        committed,
      );
      return horizon === null
        ? null
        : simulationHostOffsetMicrosecondsRef.current +
            (normalHostClockRef.current === true
              ? horizon
              : Math.max(
                  committed,
                  Math.min(horizon, ledPresentation.presentedMicroseconds + 50_000),
                ));
    }
    const elapsed = Math.max(0, Math.round((window.performance.now() - startedAt) * 1000));
    return normalHostClockRef.current || privateWork
      ? simulationHostOffsetMicrosecondsRef.current + elapsed
      : classroomRequestedHorizon(
          simulationHostOffsetMicrosecondsRef.current,
          elapsed,
          ledPresentation.presentedMicroseconds,
        );
  }

  function stopSimulationForCatalogPlacement(): void {
    if (!simulationRunning) return;
    simulationWorkerRef.current?.stop();
    resetSimulation();
    setRuntimeOverrides({});
    resetHostClock();
    setCommittedHorizonMicroseconds(0);
    setSimulationMessage(null);
    ledPresentation.reset();
    clearDisplayedObservation();
    setArduinoSerialByBoard({});
  }

  function structuralEditAllowed(): boolean {
    if (!simulationRunning) return true;
    setNotice('Моделирование запущено. Остановите его, чтобы изменить существующую схему.');
    return false;
  }

  useEffect(() => {
    if (!simulationRunning) {
      resetHostClock();
      setCommittedHorizonMicroseconds(0);
      ledPresentation.reset();
      clearDisplayedObservation();
      setArduinoSerialByBoard({});
      return;
    }

    // Initialization does not advance model time. The first complete time-zero
    // observation below starts this generation's host clock exactly once.
    resetHostClock();
    simulationHostOffsetMicrosecondsRef.current = 0;
    const session = committedHostSessionRef.current;
    let active = true;
    const interval = window.setInterval(() => {
      // Layout cleanup invalidates the old project/run before passive interval
      // cleanup, including a Stop or route commit while another render waits.
      if (!active || !session?.active || committedHostSessionRef.current !== session) return;
      const horizon = readHostHorizonMicroseconds();
      const currentDocument = runtimeDocumentRef.current;
      if (horizon !== null && currentDocument) {
        requestedHorizonMicrosecondsRef.current = horizon;
        simulationWorkerRef.current?.update(
          currentDocument,
          horizon,
          simulationPacing.explicit ? undefined : Math.round(window.performance.now() * 1000),
        );
      }
    }, 10);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [projectId, simulationRunning, simulationPacing]);

  useEffect(() => {
    let controller = simulationWorkerRef.current;
    if (!simulationRunning) {
      controller?.stop();
      return;
    }
    const initialDocument = runtimeDocumentRef.current;
    if (!initialDocument) return;
    ledPresentation.reset();
    clearDisplayedObservation();
    setArduinoSerialByBoard({});
    const session = committedHostSessionRef.current;
    let active = true;
    const currentSession = () => active && committedHostSessionRef.current === session;
    let latestResult: SolveResult | null = null;
    let latestResultDocument: SchematicDocument | null = null;
    let latestCommittedHorizon = 0;
    let opticsIdle = false;
    let lastCircuitMessage: SimulationStatusMessage | null = null;
    let pending: PendingOpticalObservation | null = null;
    let displayed: LiveOpticalObservation | null = null;
    let publishing = false;
    let elapsedWaitingForWitness = false;
    let animationFrame: number | null = null;
    let recordedReanchors = ledPresentation.reanchorCount;
    let queuedNativePreparation: { document: SchematicDocument } | null = null;
    let nativePreparation: { generation: number; assets: ReadonlyMap<string, string> } | null =
      null;
    let nativePreparationSequence = 0;
    let nativePreparationSource = nativePreparationSourceRef.current;
    const hostWake = new ArduinoHostWake();
    let initialReceipt: number | null = null;
    let hostTransitionPending = false;
    let paceTransition = 0;
    const settlePause = () => {
      if (!pending && !publishing && displayed && startup.confirmed) simulationPacing.settlePause();
    };
    settleSimulationPauseRef.current = settlePause;
    const changePace = (rate: number) => {
      if (!currentSession()) return;
      const transition = ++paceTransition;
      const wall = Math.round(window.performance.now() * 1000);
      ledPresentation.setPlaybackRate(rate, wall);
      if (rate === 0) {
        controller?.setPaused(true);
        cancelNativePreparation();
        settlePause();
      } else {
        hostTransitionPending = controller?.hasPendingAdvance ?? false;
        controller?.setPaused(false, (committed) => {
          if (transition === paceTransition) simulationPacing.reanchor(committed, wall);
        });
        if (!controller) simulationPacing.reanchor(latestCommittedHorizon, wall);
      }
    };
    simulationPaceCommandRef.current = changePace;
    const cancelNativePreparation = () => {
      queuedNativePreparation = null;
      if (nativePreparation) {
        nativePreparation = null;
        // Retire only the speculative token. A real pending/display/rollback
        // publication retains its existing ownership and cancellation path.
        setLedAssetPreparation(null);
      }
    };
    cancelNativePreparationRef.current = cancelNativePreparation;
    const cancelOpticalPublication = () => {
      nativeOpticalPresentation.clearRenderWitness();
      elapsedWaitingForWitness = false;
      pending = null;
      displayed = null;
      publishing = false;
      latestResult = null;
      latestResultDocument = null;
      latestCommittedHorizon = 0;
      queuedNativePreparation = null;
      nativePreparation = null;
      opticalPublicationRef.current = null;
      setRollbackLedAssets(null);
      setLedAssetPreparation(null);
    };
    const observeReanchor = () => {
      const count = ledPresentation.reanchorCount;
      if (count === recordedReanchors) return;
      recordedReanchors = count;
      const name = 'asa-electronics-led-playout-reanchor';
      window.performance.clearMarks?.(name);
      window.performance.mark?.(name, { detail: { count } });
    };
    let queuedReadiness: PendingOpticalObservation | null = null;
    const acceptAssetReadiness = (event: LedAssetReadiness) => {
      if (!currentSession()) return;
      if (!recordOpticalAssetReadiness(pending, event)) return;
      const candidate = pending;
      if (!candidate || queuedReadiness === candidate) return;
      queuedReadiness = candidate;
      // Native readiness can arrive during child render/layout. Leave that
      // stack before checking the same frame's leases and parent layout ACK.
      queueMicrotask(() => {
        if (queuedReadiness !== candidate) return;
        queuedReadiness = null;
        if (pending === candidate) publishReady(candidate);
      });
    };
    ledAssetReadinessRef.current = acceptAssetReadiness;
    const queueNativePreparation = () => {
      const document = latestResultDocument;
      if (
        !document ||
        (simulationPacing.read().rate === 0 && displayed !== null) ||
        pending ||
        publishing ||
        queuedNativePreparation?.document === document ||
        nativePreparationSource !== nativePreparationSourceRef.current
      )
        return;
      const ticket = { document };
      queuedNativePreparation = ticket;
      // Worker receipt can precede the visibility boundary by the whole
      // lookahead window. Start the real mounted request now, not after the
      // cursor reaches its edge. The microtask also leaves React layout/ACK
      // before flushing, and is invalidated by cancellation or a new source.
      queueMicrotask(() => {
        if (queuedNativePreparation !== ticket) return;
        queuedNativePreparation = null;
        const current = () =>
          currentSession() &&
          (simulationPacing.read().rate !== 0 || displayed === null) &&
          session?.active === true &&
          runtimeDocumentRef.current === document &&
          latestResultDocument === document &&
          nativePreparationSource === nativePreparationSourceRef.current &&
          !pending &&
          !publishing &&
          opticalPublicationRef.current === null &&
          ledPresentation.preparedFrame === null;
        if (!current() || !latestResult) return;
        const initial = ledPresentation.prepareInitialFrame();
        if (initial) {
          // A resident dark H0 need not consume the first real display RAF.
          // The same native leases and parent layout still own its sole ACK.
          const assets = opticalFrameAssets(initial, latestResult, document);
          const candidate = createPendingOpticalObservation(initial, latestResult, assets);
          pending = candidate;
          nativePreparation = null;
          flushSync(() => {
            if (
              currentSession() &&
              session?.active &&
              runtimeDocumentRef.current === document &&
              nativePreparationSource === nativePreparationSourceRef.current &&
              pending === candidate &&
              ledPresentation.preparedFrame === initial
            )
              setLedAssetPreparation({ token: initial.token, assets });
          });
          publishReady(candidate);
          return;
        }
        const frame = ledPresentation.nextNativeAssetFrameAt(
          Math.round(window.performance.now() * 1000),
        );
        if (!frame) return;
        const assets = opticalFrameAssets(frame, latestResult, document);
        if (!needsNativePreparation(displayed, nativePreparation, frame.generation, assets)) return;
        flushSync(() => {
          if (!current()) return;
          nativePreparation = { generation: frame.generation, assets };
          setLedAssetPreparation({
            token: `native:${frame.generation}:${++nativePreparationSequence}`,
            assets,
          });
        });
        // Native readiness for this token is intentionally not a display ACK.
        // The real RAF later requests a fresh lease for the same mounted node.
      });
    };
    const publish = (candidate: PendingOpticalObservation) => {
      const next: LiveOpticalObservation = {
        result: candidate.result,
        frame: candidate.frame,
        ledAssets: new Map(candidate.readiness),
      };
      publishing = true;
      opticalPublicationRef.current = {
        next,
        previous: displayed,
        pending: candidate,
        acknowledge: (wallMicroseconds) => {
          if (
            !currentSession() ||
            !session?.active ||
            pending !== candidate ||
            candidate.canAcknowledge?.() === false ||
            !ledPresentation.acknowledgeFrame(candidate.frame, wallMicroseconds, true)
          )
            return false;
          displayed = next;
          pending = null;
          publishing = false;
          queueNativePreparation();
          return true;
        },
        retry: (previous) => {
          displayed = previous;
          publishing = false;
        },
      };
      // Keep exactly the prior complete native vector alive until parent ACK.
      nativeOpticalPresentation.propose(next, displayed?.ledAssets ?? null);
    };
    const publishReady = (candidate: PendingOpticalObservation, ownsFrame?: () => boolean) => {
      const ready = () =>
        currentSession() &&
        session?.active === true &&
        nativePreparationSource === nativePreparationSourceRef.current &&
        !publishing &&
        pending === candidate &&
        ledPresentation.preparedFrame === candidate.frame &&
        ledPresentation.canPublishDistinctFrame &&
        opticalAssetLeasesReady(candidate) &&
        (!ownsFrame || ownsFrame());
      if (!ready()) return;
      // A flush may also commit a pending Stop/source change or Suspense work.
      // Recheck the exact pending frame and native leases inside publication;
      // the unchanged parent layout effect still owns ACK or whole-vector rollback.
      flushSync(() => {
        if (ready()) publish(candidate);
      });
    };
    const prepareNativeFrame = (
      candidate: PendingOpticalObservation,
      ownsFrame?: () => boolean,
    ) => {
      const { frame, assets } = candidate;
      flushSync(() => {
        if (
          currentSession() &&
          session?.active &&
          pending === candidate &&
          ledPresentation.preparedFrame === frame &&
          (!ownsFrame || ownsFrame())
        )
          setLedAssetPreparation({ token: frame.token, assets });
      });
      publishReady(candidate, ownsFrame);
    };
    const publishElapsedFrame = () => {
      elapsedWaitingForWitness = false;
      const result = latestResult;
      const canAcknowledge = () =>
        currentSession() &&
        session?.active === true &&
        !simulationPacing.explicit &&
        opticsIdle &&
        latestResult === result &&
        latestResultDocument === runtimeDocumentRef.current &&
        nativePreparationSource === nativePreparationSourceRef.current &&
        window.document.visibilityState === 'visible';
      const ownsFrame = () =>
        canAcknowledge() && nativeOpticalPresentation.canReplaceMountedFrame(displayed);
      if (!result || !displayed || pending || publishing || !canAcknowledge()) return;
      if (!ownsFrame()) {
        elapsedWaitingForWitness = true;
        return;
      }
      const frame = ledPresentation.prepareElapsedFrame(
        Math.round(window.performance.now() * 1000),
      );
      if (!frame) return;
      const assets = opticalFrameAssets(frame, result, runtimeDocumentRef.current);
      if (assets.size !== displayed.ledAssets.size) {
        ledPresentation.cancelElapsedFrame(frame);
        return;
      }
      const candidate = createPendingOpticalObservation(frame, result, assets, canAcknowledge);
      pending = candidate;
      nativePreparation = null;
      try {
        prepareNativeFrame(candidate, ownsFrame);
      } finally {
        if (pending === candidate) {
          pending = null;
          ledPresentation.cancelElapsedFrame(frame);
          if (publishing) {
            opticalPublicationRef.current = null;
            publishing = false;
            displayed = restorableOpticalObservation(displayed);
            flushSync(() => {
              setRollbackLedAssets(null);
              setLiveObservation(displayed);
            });
          }
          setLedAssetPreparation(null);
          settlePause();
        }
      }
    };
    const readLayoutClock = () => Math.round(window.performance.now() * 1000);
    const presentLeds = () => {
      if (!currentSession()) return;
      animationFrame = window.requestAnimationFrame(presentLeds);
      if (!session?.active) return;
      try {
        hostWake.dispatchDue();
        const wallMicroseconds = Math.round(window.performance.now() * 1000);
        const frame = ledPresentation.prepareFrame(
          wallMicroseconds,
          controller?.confirmedIdleUntilMicroseconds,
          true,
        );
        observeReanchor();
        if (!frame && ledPresentation.displayedFrame === null) {
          // Quality/nonfatal source loss or missing coverage can reset the
          // presenter when no asset is pending. Never leave its old vector lit.
          if (pending || displayed || publishing || nativePreparation || queuedNativePreparation) {
            pending = null;
            displayed = null;
            publishing = false;
            queuedNativePreparation = null;
            nativePreparation = null;
            opticalPublicationRef.current = null;
            setLedAssetPreparation(null);
            clearDisplayedObservation();
          }
          return;
        }
        if (publishing) return;
        if (pending) {
          if (frame !== pending.frame) {
            // Invalid/generation-changing data cancels the old token, never promotes it.
            pending = null;
            queuedNativePreparation = null;
            nativePreparation = null;
            setLedAssetPreparation(null);
            if (!frame) {
              displayed = null;
              clearDisplayedObservation();
              return;
            }
          } else {
            publishReady(pending);
            return;
          }
        }
        if (!frame || !latestResult) return;
        const assets = opticalFrameAssets(frame, latestResult, runtimeDocumentRef.current);
        if (displayed && matchingOpticalValues(displayed, frame, assets)) {
          // No visible value/resource changes: the already committed native vector
          // is a witness for this later time within the same solved held phase.
          if (ledPresentation.acknowledgeFrame(frame, wallMicroseconds)) {
            const changedResult = displayed.result !== latestResult;
            displayed = {
              ...displayed,
              frame,
              result: latestResult,
            };
            if (changedResult) setLiveObservation(displayed);
            queueNativePreparation();
          }
          return;
        }
        const candidate = createPendingOpticalObservation(frame, latestResult, assets);
        pending = candidate;
        nativePreparation = null;
        if (assets.size === 0) {
          setLedAssetPreparation({ token: frame.token, assets });
          publish(candidate);
          return;
        }
        // Resident native resources can issue their new lease in this layout.
        // A genuinely unready resource keeps the same pending frame for a later RAF.
        prepareNativeFrame(candidate);
      } finally {
        // Optical commit never flushes a queued whole-Workbench metric update.
        if (currentSession() && nativePreparationSource === nativePreparationSourceRef.current) {
          setCommittedHorizonMicroseconds(latestCommittedHorizon);
          hostWake.dispatchDue();
          nativeOpticalPresentation.witnessAfterAnimationFrame(
            publishElapsedFrame,
            () => elapsedWaitingForWitness,
            (visible) => ledPresentation.confirmVisiblePulse(visible, readLayoutClock()),
          );
          ledPresentation.finishOpticalFrame(
            Math.round(window.performance.now() * 1000),
            readLayoutClock,
          );
          if (displayed && displayed.frame.atMicroseconds > 0) startup.positiveRefresh();
        }
      }
    };
    animationFrame = window.requestAnimationFrame(presentLeds);
    // Only committed document updates and explicit user commands enter this
    // queue. Host ticks remain idle until the complete initial ready frame.
    const pendingCommands: Array<(worker: ElectronicsLiveSimulationWorkerController) => void> = [];
    const dispatch = (command: (worker: ElectronicsLiveSimulationWorkerController) => void) => {
      if (!currentSession()) return;
      if (controller) command(controller);
      else pendingCommands.push(command);
    };
    simulationCommandRef.current = dispatch;
    const fail = (failure: SimulationFailure) => {
      if (!currentSession()) return;
      startup.cancel();
      active = false;
      pendingCommands.length = 0;
      if (reportSimulationDiagnostics)
        reportClientDiagnostic('simulation_failed', 'electronics', {
          phase: 'simulation',
          category: failure.category,
          failureCode: failure.code,
        });
      setGenerationPending(false);
      resetHostClock();
      resetSimulationRef.current();
      ledPresentation.reset();
      cancelOpticalPublication();
      setLiveObservation(null);
      setArduinoSerialByBoard({});
      setSimulationMessage(simulationFailureMessage(failure));
    };
    const startup = createSimulationStartup({
      profile: import.meta.env.VITE_ASA_ELECTRONICS_STARTUP_PROFILE,
      current: currentSession,
      fail,
      showRunning() {
        setGenerationPending(false);
        confirmSimulationStarted();
      },
    });
    const start = (worker: ElectronicsLiveSimulationWorkerController) => {
      if (!currentSession()) return;
      controller = worker;
      simulationWorkerRef.current = worker;
      runtimeInputBudgetRef.current = null;
      setRuntimeInputBudget(null);
      worker.start(projectId, initialDocument, {
        ...(runtimeInputEventLimit === undefined
          ? {}
          : {
              inputEventLimit: runtimeInputEventLimit,
              onInputBudget: (budget: LiveSimulationInputBudget) => {
                if (!currentSession()) return;
                runtimeInputBudgetRef.current = budget;
                setRuntimeInputBudget(budget);
              },
            }),
        liveClock: {
          enabled: () =>
            currentSession() &&
            session?.active === true &&
            !!normalHostClockRef.current &&
            !simulationPacing.explicit,
          elapsed: () => readHostHorizonMicroseconds(true),
          wiperOrder: (id) => (committedOverrides.current[id] as RuntimeGesture | undefined)?.order,
          wiperTime: (id) => {
            const start = simulationStartedAtRef.current;
            const sample = committedOverrides.current[id] as RuntimeGesture | undefined;
            if (
              normalHostClockRef.current !== 'scan' ||
              start === null ||
              sample?.sampledAt === undefined ||
              sample.sampledAt < start
            )
              return;
            return Math.round((sample.sampledAt - start) * 1000);
          },
        },
        readHostHorizonMicroseconds: () => {
          return currentSession() && session?.active ? readHostHorizonMicroseconds() : null;
        },
        readPreparationHorizonMicroseconds: () =>
          currentSession() && session?.active && !simulationPacing.explicit
            ? readHostHorizonMicroseconds(true)
            : null,
        allowIdlePollCoalescing: () => opticsIdle && !!ledPresentation.displayedFrame,
        scheduleArduinoWake: (due, dispatch) =>
          hostWake.arm(
            currentSession() &&
              session?.active &&
              !normalHostClockRef.current &&
              !simulationPacing.explicit
              ? simulationStartedAtRef.current
              : null,
            due - simulationHostOffsetMicrosecondsRef.current,
            ledPresentation.presentedMicroseconds,
            () => currentSession() && session?.active && dispatch(),
          ),
        onGenerationPending: () => {
          if (!currentSession()) return;
          // A real Reset starts a new generation and receives a new budget.
          // The first generation keeps the deadline armed before module import.
          if (startup.confirmed) startup.arm();
          initialReceipt = null;
          simulationStartedAtRef.current = null;
          normalHostClockRef.current = false;
          lastCircuitMessage = null;
          setGenerationPending(true);
          setCommittedHorizonMicroseconds(0);
          const rate = simulationPacing.read().rate;
          ledPresentation.reset(rate);
          if (simulationPacing.explicit) {
            ledPresentation.setPlaybackRate(rate, Math.round(window.performance.now() * 1000));
            if (rate === 0) {
              simulationPacing.request(0);
              worker.setPaused(true);
            }
          }
          cancelOpticalPublication();
          // Source-only edits intentionally keep the controller generation,
          // and onResult does not identify the dispatch source. Until a real
          // Reset/Start establishes ownership again, disable speculative warm
          // work after any committed edit, including an A -> B -> A change.
          // The ordinary RAF display path and Worker semantics are unchanged.
          nativePreparationSource = nativePreparationSourceRef.current;
          setLiveObservation(null);
          setSimulationMessage(null);
        },
        onPreflightAssets: (result, document) => {
          if (
            !currentSession() ||
            !session?.active ||
            startup.confirmed ||
            displayed ||
            pending ||
            publishing ||
            nativePreparationSource !== nativePreparationSourceRef.current ||
            runtimeDocumentRef.current !== document ||
            simulationPacing.read().rate === 0
          )
            return;
          nativeOpticalPresentation.preparePreflightAssets(
            result,
            document,
            () => ++nativePreparationSequence,
          );
        },
        // Include Serial projection and Worker preparation in elapsed time, not preflight.
        onInitialReceipt: () => {
          initialReceipt = window.performance.now();
        },
        onInitialReady: (hostOffsetMicroseconds) => {
          if (!currentSession() || simulationStartedAtRef.current !== null) return;
          simulationHostOffsetMicrosecondsRef.current = hostOffsetMicroseconds;
          requestedHorizonMicrosecondsRef.current = hostOffsetMicroseconds;
          simulationStartedAtRef.current = initialReceipt ?? window.performance.now();
          if (simulationPacing.explicit)
            simulationPacing.reanchor(0, Math.round(simulationStartedAtRef.current * 1000));
        },
        onResult: (nextResult, ledTemporal, clockProfileId, earlierScans) => {
          if (!currentSession()) return;
          latestResult = nextResult;
          latestResultDocument = runtimeDocumentRef.current;
          if (ledTemporal) {
            // A scanned display carries its own contiguous segment history.
            // Pace it from the live session, not the last painted digit. Each
            // transport grant is still limited to two complete observations.
            // Discrete LEDs keep their phase-by-phase presentation ceiling.
            normalHostClockRef.current =
              clockProfileId === 'electrothermal-v1' &&
              !!ledTemporal.sevenSegments?.length &&
              !ledTemporal.components.length
                ? 'scan'
                : false;
            for (const [result, history] of earlierScans ?? [])
              ledPresentation.accept(result, history);
            opticsIdle =
              ledPresentation.accept(
                nextResult,
                ledTemporal,
                Math.round((initialReceipt ?? window.performance.now()) * 1000),
              ).size === 0;
          } else {
            opticsIdle = false;
            if (
              clockProfileId === 'electrothermal-events-v2' ||
              (clockProfileId === undefined &&
                runtimeDocumentRef.current?.components.some(isArduinoUno))
            ) {
              fail(
                new SimulationFailure(
                  'technical',
                  'invalid-response',
                  'Arduino observation omitted its accepted temporal history.',
                ),
              );
              return;
            }
            // Accepted generic profiles retain their original host clock. The
            // classroom pace/cap belongs to an event-history producer; an
            // unknown capability remains bounded until explicitly supported.
            normalHostClockRef.current =
              clockProfileId === 'dc-inputs-v1' ||
              clockProfileId === 'rc-inputs-v2' ||
              clockProfileId === 'electrothermal-v1';
            // Generic clock profiles (including mixed Arduino circuits) have
            // real canonical endpoints without event histories. Publish those
            // through the same RAF/native-asset barrier, without inventing samples.
            ledPresentation.acceptSnapshot(nextResult, latestCommittedHorizon);
          }
          observeReanchor();
          initialReceipt = null;
          const message = circuitStateMessage(nextResult, lastCircuitMessage);
          if (message !== lastCircuitMessage) {
            lastCircuitMessage = message;
            setSimulationMessage(message);
          }
          if (!startup.confirmed)
            startup.accept(
              !!ledTemporal?.components.length && !simulationPacing.explicit,
              !!nativeOpticalPresentation.getSnapshot().preparation?.assets.size,
              () => latestCommittedHorizon > 0,
            );
          if (ledTemporal && opticsIdle) queueMicrotask(publishElapsedFrame);
          queueNativePreparation();
        },
        onCommittedHorizon: (horizon) => {
          if (!currentSession()) return;
          latestCommittedHorizon = horizon;
          if (hostTransitionPending) {
            hostTransitionPending = false;
            simulationPacing.reanchor(horizon, Math.round(window.performance.now() * 1000));
          }
        },
        onSerialProjection: (serial) => {
          if (currentSession()) serialStore.accept(serial);
        },
        onFailure: fail,
      });
      for (const command of pendingCommands) {
        if (!currentSession()) break;
        command(worker);
      }
      pendingCommands.length = 0;
    };
    // Arm before loading a lazy controller, not after the first Worker response.
    startup.arm();
    setGenerationPending(true);
    if (controller) start(controller);
    else {
      void loadSimulationWorkerController()
        .then((Controller) => {
          if (currentSession()) start(new Controller(undefined, 'pointer'));
        })
        .catch(() =>
          fail(
            new SimulationFailure('technical', 'worker-start', 'Simulation module could not load.'),
          ),
        );
    }
    return () => {
      active = false;
      startup.cancel();
      if (animationFrame !== null) window.cancelAnimationFrame(animationFrame);
      pendingCommands.length = 0;
      ledPresentation.reset();
      cancelOpticalPublication();
      if (ledAssetReadinessRef.current === acceptAssetReadiness)
        ledAssetReadinessRef.current = null;
      if (cancelNativePreparationRef.current === cancelNativePreparation)
        cancelNativePreparationRef.current = null;
      if (simulationCommandRef.current === dispatch) simulationCommandRef.current = null;
      if (simulationPaceCommandRef.current === changePace) simulationPaceCommandRef.current = null;
      if (settleSimulationPauseRef.current === settlePause) settleSimulationPauseRef.current = null;
      controller?.stop();
    };
  }, [
    confirmSimulationStarted,
    projectId,
    reportSimulationDiagnostics,
    runtimeInputEventLimit,
    setGenerationPending,
    setNotice,
    simulationRunning,
  ]);

  useEffect(() => {
    if (!runtimeDocument || !simulationRunning) return;
    const horizon = requestedHorizonMicrosecondsRef.current;
    const receivedUs = simulationPacing.explicit
      ? undefined
      : Math.round(window.performance.now() * 1000);
    simulationCommandRef.current?.((worker) => worker.update(runtimeDocument, horizon, receivedUs));
  }, [runtimeDocument, simulationRunning, simulationPacing]);

  function sendArduinoSerialRx(boardId: string, text: string): void {
    if (!simulationRunning || !text) return;
    const horizon = requestedHorizonMicrosecondsRef.current;
    simulationCommandRef.current?.((worker) => worker.sendSerialRx(boardId, text, horizon));
  }

  const result = useMemo(
    () =>
      simulationRunning
        ? liveResult
        : calculateLiveSimulation(runtimeDocument, persistedResult, false, 0),
    [liveResult, persistedResult, runtimeDocument, simulationRunning],
  );
  usePiezoAudio(runtimeDocument, nativeOpticalPresentation, simulationRunning);

  const stoppedPreflight = useStoppedSimulationPreflight(
    projectId,
    document,
    !simulationRunning && status === 'ready',
  );

  useStoppedLedWarmup(document, stoppedPreflight.result);

  async function toggleSimulationWithAudio(): Promise<void> {
    if (!simulationRunning) {
      setRuntimeOverrides({});
      try {
        await unlockPiezoAudio();
      } catch {
        // Audio permission or hardware availability must never prevent the
        // electrical simulation from starting. The visual/frequency evidence
        // remains valid and a later user gesture may unlock the speakers.
      }
    }
    await toggleSimulation();
  }

  const [selection, setSelection] = useState<Selection>(null);
  const [clipboardSelection, setClipboardSelection] = useState<Selection>(null);
  const annotations = useCanvasAnnotations({
    document,
    selection,
    clipboard: clipboardSelection,
    setSelection,
    setClipboard: setClipboardSelection,
    getCurrentDocument,
    commit: commitDocument,
    notice: setNotice,
    nextId,
    center: visibleCenter,
    scale: () => {
      const rect = stageRef.current?.getBoundingClientRect();
      return rect && rect.width > 0 && rect.height > 0
        ? Math.min(
            STAGE_WIDTH / viewport.zoom / rect.width,
            STAGE_HEIGHT / viewport.zoom / rect.height,
          )
        : 1;
    },
  });
  const [pendingTerminal, setPendingTerminal] = useState<TerminalRef | null>(null);
  const [wireDraftVertices, setWireDraftVertices] = useState<readonly Point[]>([]);
  const [wirePreviewEnd, setWirePreviewEnd] = useState<Point | null>(null);
  const [wirePreviewVertices, setWirePreviewVertices] = useState<readonly Point[]>([]);
  const [wireGuide, setWireGuide] = useState<{
    readonly from: Point;
    readonly via?: Point;
    readonly to: Point;
  } | null>(null);
  const [activeWireColor, setActiveWireColor] = useState('#149447');
  const [orthogonalWireMode, setOrthogonalWireMode] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(true);
  const [libraryQuery, setLibraryQuery] = useState('');
  const [category, setCategory] = useState<ComponentCategory>('all');
  const [libraryView, setLibraryView] = useState<'grid' | 'list'>('grid');
  const [catalogPlacement, setCatalogPlacement] = useState<CatalogPlacement | null>(null);
  const [viewport, setViewport] = useState<Viewport>(DEFAULT_VIEWPORT);
  const [panning, setPanning] = useState(false);
  // A breadboard draws one invisible group per hole — several hundred of them —
  // and every one recomputes its world position when the board moves. They are
  // hover targets, so while something is being dragged they have nothing to do,
  // and not drawing them is the difference between the board following the
  // pointer and crawling after it.
  const [draggingComponents, setDraggingComponents] = useState(false);
  const [marquee, setMarquee] = useState<MarqueeDrag | null>(null);
  const [reconnectEndpoint, setReconnectEndpoint] = useState<'from' | 'to' | null>(null);
  // While an endpoint drag holds pointer capture on the stage, CSS :hover no
  // longer follows the pointer — the terminal under it never lights up. The
  // hover target is therefore tracked explicitly and applied as a class.
  const [reconnectHover, setReconnectHover] = useState<{
    componentId: string;
    terminal: Terminal;
  } | null>(null);

  const stageRef = useRef<SVGSVGElement>(null);
  const catalogPreviewRef = useRef<HTMLDivElement>(null);
  const catalogPlacementRef = useRef<CatalogPlacement | null>(null);
  const componentDragRef = useRef<ComponentDrag | null>(null);
  const dragPreviewRef = useRef<ReturnType<typeof createComponentDragPreview> | null>(null);
  const wireDragPreviewRef = useRef<ReturnType<typeof createWireDragPreview> | null>(null);
  const visualFrameRef = useRef<ReturnType<typeof createVisualFrame> | null>(null);
  if (!visualFrameRef.current) visualFrameRef.current = createVisualFrame();
  const touchPointsRef = useRef(new Map<number, Point>());
  const pinchRef = useRef<{
    ids: number[];
    center: Point;
    distance: number;
    viewport: Viewport;
  } | null>(null);
  const panDragRef = useRef<PanDrag | null>(null);
  // Where the view actually is while a pan is in flight, since React state is
  // deliberately not being updated for each frame of it.
  const panViewportRef = useRef<Viewport | null>(null);
  const vertexDragRef = useRef<VertexDrag | null>(null);
  const segmentDragRef = useRef<SegmentDrag | null>(null);
  const endpointDragRef = useRef<EndpointDrag | null>(null);
  const wireStartPressRef = useRef<{
    pointerId: number;
    source: TerminalRef;
    startClient: Point;
    dragging: boolean;
  } | null>(null);
  const suppressTerminalClickRef = useRef(false);
  const wireAssistAxisRef = useRef<WireAssistAxis | null>(null);
  const vertexAssistTargetRef = useRef<WireVertexAssistTarget | null>(null);
  const { actuatorPressRef, releaseButton, finishButtonPointer, pressButton } =
    useWorkbenchButtonPresses(
      projectId,
      simulationRunning,
      stageRef,
      setRuntimeOverrides,
      setComponentState,
    );
  const [knob] = useState(() => new PotentiometerGesture());
  const cancelKnob = knob.cancel;
  useLayoutEffect(() => cancelKnob, [cancelKnob, projectId, simulationRunning]);
  const spacePressedRef = useRef(false);
  const counterRef = useRef(0);
  const viewportProjectRef = useRef<string | null>(null);

  function clearDragPreview(): void {
    visualFrameRef.current?.cancel();
    dragPreviewRef.current?.restore();
    wireDragPreviewRef.current?.restore();
    dragPreviewRef.current = null;
    wireDragPreviewRef.current = null;
    if (stageRef.current) {
      delete stageRef.current.dataset['componentDragging'];
      delete stageRef.current.dataset['wireDragging'];
    }
  }

  function cancelInteraction(keepButtons = false): void {
    clearDragPreview();
    spacePressedRef.current = false;
    const stage = stageRef.current;
    const pointerIds = [
      wireStartPressRef.current?.pointerId,
      componentDragRef.current?.pointerId,
      vertexDragRef.current?.pointerId,
      segmentDragRef.current?.pointerId,
      panDragRef.current?.pointerId,
      ...touchPointsRef.current.keys(),
      ...(keepButtons ? [] : actuatorPressRef.current.keys()),
    ];
    componentDragRef.current = null;
    vertexDragRef.current = null;
    segmentDragRef.current = null;
    endpointDragRef.current = null;
    wireStartPressRef.current = null;
    suppressTerminalClickRef.current = false;
    cancelKnob();
    panDragRef.current = null;
    pinchRef.current = null;
    touchPointsRef.current.clear();
    setDraggingComponents(false);
    setPanning(false);
    setMarquee(null);
    setReconnectHover(null);
    wireAssistAxisRef.current = null;
    vertexAssistTargetRef.current = null;
    setWireGuide(null);
    const settled = panViewportRef.current;
    if (settled) applyViewport(settled);
    for (const id of pointerIds) {
      if (id !== undefined && stage?.hasPointerCapture(id)) stage.releasePointerCapture(id);
    }
    if (!keepButtons) for (const id of actuatorPressRef.current.keys()) releaseButton(id);
  }

  function componentDragDelta(drag: ComponentDrag, client: Point): Point {
    const stage = stageRef.current;
    if (
      stage &&
      drag.bounds &&
      Math.hypot(client.x - drag.startClient.x, client.y - drag.startClient.y) >= drag.dragThreshold
    ) {
      const world = clientToWorld(
        client.x,
        client.y,
        stage.getBoundingClientRect(),
        panViewportRef.current ?? viewport,
        STAGE_WIDTH,
        STAGE_HEIGHT,
      );
      // The panned field can contain saved parts outside the original grid.
      // Translate by the pointer motion without snapping them back into that grid.
      const delta = {
        x: world.x - drag.offset.x - drag.startedAt.x,
        y: world.y - drag.offset.y - drag.startedAt.y,
      };
      if ([delta.x, delta.y].every(Number.isFinite)) return delta;
    }
    return { x: 0, y: 0 };
  }

  function previewWire(
    source: NonNullable<ReturnType<typeof getCurrentDocument>>,
    next: typeof source,
    wireId: string,
  ): void {
    visualFrameRef.current?.schedule(() => {
      const stage = stageRef.current;
      if (!stage) return;
      wireDragPreviewRef.current ??= createWireDragPreview(stage, source, wireId);
      wireDragPreviewRef.current.draw(next);
    });
  }

  // A cancelled pointer, Escape, tab switch or route unmount cannot save a half gesture.
  const cancelInteractionRef = useRef(cancelInteraction);
  cancelInteractionRef.current = cancelInteraction;
  useEffect(() => {
    const cancel = () => {
      cancelInteractionRef.current();
      setCatalogPlacementState(null);
    };
    const hide = () => {
      if (globalThis.document.visibilityState === 'hidden') cancel();
    };
    window.addEventListener('blur', cancel);
    globalThis.document.addEventListener('visibilitychange', hide);
    return () => {
      clearDragPreview();
      componentDragRef.current = null;
      vertexDragRef.current = null;
      segmentDragRef.current = null;
      endpointDragRef.current = null;
      wireStartPressRef.current = null;
      suppressTerminalClickRef.current = false;
      cancelKnob();
      panDragRef.current = null;
      pinchRef.current = null;
      touchPointsRef.current.clear();
      catalogPlacementRef.current = null;
      window.removeEventListener('blur', cancel);
      globalThis.document.removeEventListener('visibilitychange', hide);
    };
  }, [projectId]);
  function nextId(prefix: string): string {
    counterRef.current += 1;
    return `${prefix}-${Date.now().toString(36)}-${counterRef.current}`;
  }

  function visibleCenter(): Point {
    const box = viewportViewBox(viewport, STAGE_WIDTH, STAGE_HEIGHT);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }

  function setCatalogPlacementState(next: CatalogPlacement | null): void {
    catalogPlacementRef.current = next;
    setCatalogPlacement(next);
  }

  function catalogPositionAtClient(clientX: number, clientY: number): Point | null {
    const stage = stageRef.current;
    if (!stage) return null;
    const rect = stage.getBoundingClientRect();
    if (
      clientX < rect.left ||
      clientX > rect.right ||
      clientY < rect.top ||
      clientY > rect.bottom
    ) {
      return null;
    }
    const pointer = clientToWorld(
      clientX,
      clientY,
      rect,
      panViewportRef.current ?? viewport,
      STAGE_WIDTH,
      STAGE_HEIGHT,
    );
    // addComponentToDocument accepts the centre and applies the size offset once.
    return pointer;
  }

  function applyViewport(next: Viewport): void {
    panViewportRef.current = null;
    setViewport(next);
    writeLocalElectronicsViewport(projectId, next);
  }

  /** Move the view during a drag without re-rendering the scene.
   *
   * Panning fires on every pointer move. Writing the viewport into the document
   * there rebuilt the whole document object per frame; putting it in React state
   * still re-rendered the entire stage — every component, wire and terminal —
   * for a change that only moves the window over them. Nothing inside the canvas
   * changes while panning, so the viewBox is written straight to the element and
   * the browser simply redraws what it already has.
   *
   * React learns the final position once, when the drag ends. Anything derived
   * from the viewport — the minimap, tooltip placement — is a frame behind during
   * the drag and correct the moment it stops.
   */
  function moveViewport(next: Viewport): void {
    panViewportRef.current = next;
    const stage = stageRef.current;
    if (!stage) {
      setViewport(next);
      return;
    }
    const box = viewportViewBox(next, STAGE_WIDTH, STAGE_HEIGHT);
    stage.setAttribute('viewBox', `${box.x} ${box.y} ${box.width} ${box.height}`);
  }

  function commitViewport(next: Viewport): void {
    writeLocalElectronicsViewport(projectId, next);
  }

  useEffect(() => {
    if (project && document && viewportProjectRef.current !== project.id) {
      viewportProjectRef.current = project.id;
      const stored = readLocalElectronicsViewport(project.id);
      const restored =
        document.components.length === 0 && !compactWorkbench()
          ? emptyInitialViewport()
          : (stored ??
            (document.components.length === 0
              ? emptyInitialViewport()
              : (document.viewport ?? DEFAULT_VIEWPORT)));
      // A document saved while the editor allowed a wider range would otherwise
      // reopen at a zoom the server will not accept back, and every save from
      // then on would fail for a reason the drawing does not explain.
      setViewport({ ...restored, zoom: clamp(restored.zoom, MIN_ZOOM, MAX_ZOOM) });
    }
  }, [document, project]);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(null), 2200);
    return () => window.clearTimeout(timeout);
  }, [notice, setNotice]);

  function addComponent(part: string | CatalogEntry, at?: Point): void {
    if (!document || simulationRunning) return;
    const entry = typeof part === 'string' ? catalogEntry(part) : part;
    if (!entry?.enabled) return;
    const placedCount = document.components.filter((component) => component.kind !== 'wire').length;
    const box = viewportViewBox(viewport, STAGE_WIDTH, STAGE_HEIGHT);
    const column = placedCount % 3;
    const row = Math.floor(placedCount / 3);
    const catalogPosition = {
      x: box.x + box.width * (0.17 + column * 0.22),
      y: box.y + 150 + row * 235,
    };
    const added = addComponentToDocument(
      document,
      entry,
      at ?? catalogPosition,
      nextId(entry.kind),
    );
    const placedDocument = at
      ? snapComponentToBreadboard(added.document, added.component.id)
      : added.document;
    const placedComponent = placedDocument.components.find(
      (component) => component.id === added.component.id,
    );
    const mounted = Object.keys(placedComponent?.holeBindings ?? {}).length > 0;
    commitDocument(
      placedDocument,
      mounted
        ? `${entry.label} установлен в отверстия макетки.`
        : `${entry.label} добавлен. Соедините выводы проводами.`,
    );
    setSelection({ kind: 'component', id: added.component.id, ids: [added.component.id] });
  }

  function addFamily(familyId: string, at?: Point): void {
    const family = familyById(familyId);
    if (!family?.enabled) return;
    addComponent(selectedFamilyVariant(family, null).componentTypeId, at);
  }

  function beginFamilyPlacement(
    card: CatalogCard,
    pointer?: { readonly pointerId: number; readonly clientX: number; readonly clientY: number },
  ): void {
    if (!card.variant.enabled) return;
    stopSimulationForCatalogPlacement();
    cancelInteraction();
    const next: CatalogPlacement = {
      entry: card.variant.entry,
      clientPoint: pointer ? { x: pointer.clientX, y: pointer.clientY } : null,
      startClientPoint: pointer ? { x: pointer.clientX, y: pointer.clientY } : null,
      pointerId: pointer?.pointerId ?? null,
      mode: pointer ? 'pointer' : 'keyboard',
    };
    setCatalogPlacementState(next);
    setSelection(null);
    setPendingTerminal(null);
    setWirePreviewEnd(null);
    setNotice(
      pointer
        ? `Перетащите «${card.label}» на рабочее поле и отпустите.`
        : `Выберите на поле место для детали «${card.label}».`,
    );
  }

  function moveFamilyPlacement(pointerId: number, clientX: number, clientY: number): void {
    const current = catalogPlacementRef.current;
    if (current?.mode !== 'pointer' || current.pointerId !== pointerId) return;
    catalogPlacementRef.current = {
      ...current,
      clientPoint: { x: clientX, y: clientY },
    };
    visualFrameRef.current?.schedule(syncCatalogPreview);
  }

  function syncCatalogPreview(): void {
    const node = catalogPreviewRef.current;
    const placing = catalogPlacementRef.current;
    const stage = stageRef.current;
    if (!node || !placing || !stage) return;
    node.style.visibility = placing.clientPoint ? 'visible' : 'hidden';
    if (!placing.clientPoint) return;
    const entry = placing.entry;
    const size = renderedSize(entry, entry.defaultRotation);
    const rect = stage.getBoundingClientRect();
    const zoom = (panViewportRef.current ?? viewport).zoom;
    const scale = Math.max(rect.width / STAGE_WIDTH, rect.height / STAGE_HEIGHT) * zoom;
    node.style.width = size.width * scale + 'px';
    node.style.height = size.height * scale + 'px';
    node.style.transform =
      'translate(' +
      placing.clientPoint.x +
      'px,' +
      placing.clientPoint.y +
      'px) translate(-50%, -50%)';
  }

  function selectFamilyByTouch(card: CatalogCard): void {
    beginFamilyPlacement(card);
    setLibraryOpen(false);
    setNotice('Компонент выбран. Коснитесь места на рабочем поле, куда его поставить.');
  }

  function finishFamilyPlacement(pointerId: number, clientX: number, clientY: number): void {
    const current = catalogPlacementRef.current;
    if (current?.mode !== 'pointer' || current.pointerId !== pointerId) return;
    const point = catalogPositionAtClient(clientX, clientY);
    const travel = current.startClientPoint
      ? Math.hypot(clientX - current.startClientPoint.x, clientY - current.startClientPoint.y)
      : Number.POSITIVE_INFINITY;
    if (!point) {
      // A phone tap cannot drag a part through the bottom sheet and onto a tiny
      // canvas reliably. A short tap therefore picks the part up, closes the
      // sheet and lets the learner tap the exact landing place next.
      if (compactWorkbench() && travel <= 12) {
        setCatalogPlacementState({
          ...current,
          clientPoint: null,
          startClientPoint: null,
          pointerId: null,
          mode: 'keyboard',
        });
        setLibraryOpen(false);
        setNotice('Компонент выбран. Коснитесь места на рабочем поле, куда его поставить.');
        return;
      }
      setCatalogPlacementState(null);
      setNotice('Размещение отменено: отпустите компонент над рабочим полем.');
      return;
    }
    setCatalogPlacementState(null);
    addComponent(current.entry, point);
    if (compactWorkbench()) setLibraryOpen(false);
  }

  function cancelFamilyPlacement(pointerId?: number): void {
    const current = catalogPlacementRef.current;
    if (!current || (pointerId !== undefined && current.pointerId !== pointerId)) return;
    setCatalogPlacementState(null);
    visualFrameRef.current?.cancel();
    setNotice('Размещение отменено.');
  }

  function placeCatalogComponent(event: PointerEvent<SVGSVGElement>): void {
    if (!catalogPlacement || catalogPlacement.mode !== 'keyboard' || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const { entry } = catalogPlacement;
    setCatalogPlacementState(null);
    const point = catalogPositionAtClient(event.clientX, event.clientY);
    if (point) addComponent(entry, point);
  }

  function duplicateSelected(): void {
    if (annotations.duplicate()) return;
    const currentDocument = getCurrentDocument();
    if (!currentDocument || selection?.kind !== 'component') return;
    if (!structuralEditAllowed()) return;
    const duplicated = duplicateComponentInDocument(currentDocument, selection);
    if (!duplicated) return;
    commitDocument(duplicated.document, 'Создана копия элемента.');
    const duplicatedIds = duplicated.components.map((component) => component.id);
    setSelection({
      kind: 'component',
      id: duplicated.component.id,
      ids: duplicatedIds,
    });
  }

  function copySelected(): void {
    if (annotations.copy()) return;
    if (selection?.kind !== 'component') return;
    setClipboardSelection({ ...selection, ids: [...selection.ids] });
    setNotice(selection.ids.length > 1 ? 'Компоненты скопированы.' : 'Компонент скопирован.');
  }

  function pasteCopied(): void {
    if (annotations.paste()) return;
    const currentDocument = getCurrentDocument();
    if (!currentDocument || clipboardSelection?.kind !== 'component') return;
    if (!structuralEditAllowed()) return;
    const duplicated = duplicateComponentInDocument(currentDocument, clipboardSelection);
    if (!duplicated) {
      setClipboardSelection(null);
      return;
    }
    commitDocument(duplicated.document, 'Копия вставлена.');
    const duplicatedIds = duplicated.components.map((component) => component.id);
    setSelection({ kind: 'component', id: duplicated.component.id, ids: duplicatedIds });
    setClipboardSelection({
      kind: 'component',
      id: duplicated.component.id,
      ids: duplicatedIds,
    });
  }

  function removeSelection(): void {
    if (annotations.remove()) return;
    const currentDocument = getCurrentDocument();
    if (!currentDocument || !selection) return;
    if (!structuralEditAllowed()) return;
    if (selection.kind === 'wire' && selection.vertexIndex !== undefined) {
      removeWireVertexAt(selection.id, selection.vertexIndex);
      return;
    }
    commitDocument(
      removeSelectionFromDocument(currentDocument, selection),
      selection.kind === 'wire' ? 'Провод удалён.' : 'Элемент удалён.',
    );
    setSelection(null);
  }

  function rotateSelected(): void {
    const currentDocument = getCurrentDocument();
    if (!currentDocument) return;
    if (!structuralEditAllowed()) return;
    const next = rotateSelectionInDocument(currentDocument, selection);
    if (next) commitDocument(next, 'Элемент повернут на 45° вокруг центра — провода обновлены.');
  }

  function mirrorSelected(axis: 'horizontal' | 'vertical'): void {
    const currentDocument = getCurrentDocument();
    if (!currentDocument) return;
    if (!structuralEditAllowed()) return;
    const next = mirrorSelectionInDocument(currentDocument, selection, axis);
    if (next)
      commitDocument(next, axis === 'horizontal' ? 'Элемент отражён.' : 'Элемент перевёрнут.');
  }

  function updateSelectedValue(value: number): void {
    if (!document || !structuralEditAllowed()) return;
    const next = updateSelectionValue(document, selection, value);
    if (next) commitDocument(next);
  }

  function updateSelectedResistanceValue(valueOhms: number, unit: string): void {
    if (!document || !Number.isFinite(valueOhms) || valueOhms < 0 || !structuralEditAllowed()) {
      return;
    }
    const withValue = updateSelectionValue(document, selection, valueOhms);
    if (!withValue) return;
    const withUnit = updateSelectionProperties(withValue, selection, { resistanceUnit: unit });
    commitDocument(withUnit ?? withValue);
  }

  function updateSelectedName(name: string): void {
    if (!document || !structuralEditAllowed()) return;
    const next = updateSelectionName(document, selection, name);
    if (next) commitDocument(next);
  }

  function setSelectedState(state: boolean): void {
    if (!runtimeDocument) return;
    if (!simulationRunning) {
      setNotice('Запустите моделирование, чтобы управлять кнопкой или переключателем.');
      return;
    }
    if (selection?.kind !== 'component') return;
    const component = runtimeDocument.components.find((item) => item.id === selection.id);
    if (!component || (component.kind !== 'switch' && component.kind !== 'button')) return;
    setRuntimeComponentOverride(component.id, { state });
  }

  function setComponentState(componentId: string, state: boolean, message?: string): void {
    if (!runtimeDocument || !simulationRunning) return;
    const component = runtimeDocument.components.find((item) => item.id === componentId);
    if (!component || (component.kind !== 'switch' && component.kind !== 'button')) return;
    const target = { kind: 'component' as const, id: componentId, ids: [componentId] };
    setSelection(target);
    setRuntimeComponentOverride(componentId, { state });
    void message;
  }

  function toggleComponentState(componentId: string): void {
    if (!document || !simulationRunning) {
      setNotice('Запустите моделирование, чтобы управлять компонентом.');
      return;
    }
    const component = runtimeDocument?.components.find((item) => item.id === componentId);
    if (!component || (component.kind !== 'switch' && component.kind !== 'button')) return;
    setComponentState(
      componentId,
      !component.state,
      component.state ? 'Контакт разомкнут.' : 'Контакт замкнут.',
    );
  }

  function setSelectedWiper(position: number): void {
    if (!runtimeDocument) return;
    if (!simulationRunning) {
      setNotice('Положение ручки изменяется во время моделирования.');
      return;
    }
    if (selection?.kind !== 'component' || !Number.isFinite(position)) return;
    const component = runtimeDocument.components.find((item) => item.id === selection.id);
    if (!component || component.kind !== 'potentiometer') return;
    knob.settle();
    setRuntimeComponentOverride(component.id, {
      wiperPosition: clamp(position, 0, 1),
      sampledAt: performance.now(),
      order: ++gestureOrder.current,
    });
  }

  function setSelectedMotorShaftLocked(shaftLocked: boolean): void {
    if (!runtimeDocument) return;
    if (!simulationRunning) {
      setNotice('Блокировка вала доступна во время моделирования.');
      return;
    }
    if (selection?.kind !== 'component') return;
    const component = runtimeDocument.components.find((item) => item.id === selection.id);
    if (
      !component ||
      (component.componentTypeId !== 'dc-motor' && component.componentTypeId !== 'gearmotor')
    )
      return;
    setRuntimeComponentOverride(component.id, { stateProperties: { shaftLocked } });
  }

  function setSelectedProperties(
    properties: Readonly<Record<string, string | number | boolean | readonly string[]>>,
    message?: string,
  ): void {
    if (!document) return;
    if (simulationRunning && selection?.kind === 'component') {
      const component = runtimeDocument?.components.find((item) => item.id === selection.id);
      const keys = Object.keys(properties);
      let persistentEnvironmentInput = false;
      let runtimeOnlyControl = false;

      if (component?.componentTypeId === 'temperature-sensor') {
        persistentEnvironmentInput = keys.every((key) => key === 'temperatureCelsius');
      } else if (component?.componentTypeId === 'soil-moisture-sensor') {
        persistentEnvironmentInput = keys.every((key) => key === 'moisturePercent');
      } else if (
        component?.componentTypeId === 'ultrasonic-sensor' ||
        component?.componentTypeId === 'ultrasonic-hc-sr04'
      ) {
        persistentEnvironmentInput = keys.every((key) => key === 'distanceMeters');
      } else if (component?.kind === 'photoresistor') {
        runtimeOnlyControl = keys.every((key) => key === 'illumination');
      } else if (
        component?.componentTypeId === 'dc-motor' ||
        component?.componentTypeId === 'gearmotor'
      ) {
        const torque = properties['outputLoadTorqueNewtonMeter'];
        if (
          keys.length !== 1 ||
          typeof torque !== 'number' ||
          !Number.isFinite(torque) ||
          torque < 0
        )
          return;
        runtimeOnlyControl = true;
      } else if (component?.componentTypeId === 'multimeter') {
        runtimeOnlyControl = keys.every((key) => key === 'meterRange' || key === 'measurementMode');
        if (
          runtimeOnlyControl &&
          keys.includes('measurementMode') &&
          properties['measurementMode'] !== 'dc-voltage' &&
          properties['measurementMode'] !== 'dc-current' &&
          properties['measurementMode'] !== 'resistance'
        )
          return;
      } else if (component?.componentTypeId === 'pir-sensor') {
        runtimeOnlyControl = keys.every((key) => key === 'motionDetected');
      } else if (component?.componentTypeId === 'oscilloscope') {
        runtimeOnlyControl = keys.every(
          (key) =>
            key === 'voltsPerDivision' ||
            key === 'timePerDivisionMs' ||
            key === 'triggerLevelVolt' ||
            key === 'displayEnabled',
        );
        if (runtimeOnlyControl) {
          for (const [key, value] of Object.entries(properties)) {
            if (key === 'displayEnabled') {
              if (typeof value !== 'boolean') return;
            } else if (
              typeof value !== 'number' ||
              !Number.isFinite(value) ||
              (key === 'voltsPerDivision' && (value <= 0 || value > 100)) ||
              (key === 'timePerDivisionMs' && (value <= 0 || value > 10_000)) ||
              (key === 'triggerLevelVolt' && (value < -100 || value > 100))
            ) {
              return;
            }
          }
        }
      }

      if (persistentEnvironmentInput) {
        const next = updateSelectionProperties(document, selection, properties);
        if (next) commitDocument(next, message);
        return;
      }
      if (runtimeOnlyControl) {
        setRuntimeComponentOverride(selection.id, { stateProperties: properties });
        return;
      }
    }
    if (!structuralEditAllowed()) return;
    const next = updateSelectionProperties(document, selection, properties);
    if (next) commitDocument(next, message);
  }

  function setSelectedL298nJumper(
    property: 'enaJumperInstalled' | 'enbJumperInstalled' | 'regulatorJumperInstalled',
    installed: boolean,
  ): void {
    if (!document || !structuralEditAllowed() || selection?.kind !== 'component') return;
    const selected = document.components.find((item) => item.id === selection.id);
    if (selected?.componentTypeId !== 'l298n-motor-driver') return;
    const pin =
      property === 'enaJumperInstalled' ? 'ENA' : property === 'enbJumperInstalled' ? 'ENB' : null;
    if (pin && installed) {
      const alreadyWired =
        document.connections.some(
          (connection) =>
            (connection.from.componentId === selected.id && connection.from.terminal === pin) ||
            (connection.to.componentId === selected.id && connection.to.terminal === pin),
        ) || Boolean(selected.holeBindings?.[pin]);
      if (alreadyWired) {
        setNotice('Перед установкой перемычки ' + pin + ' отключите провод PWM.');
        return;
      }
    }
    const previousPins = selected.pinIds ?? [];
    const pinIds = pin
      ? installed
        ? previousPins.filter((terminal) => terminal !== pin)
        : [...new Set([...previousPins, pin])]
      : previousPins;
    if (selected.stateProperties?.[property] === installed && pinIds.length === previousPins.length)
      return;
    commitDocument({
      ...document,
      components: document.components.map((item) =>
        item.id === selected.id
          ? {
              ...item,
              stateProperties: { ...item.stateProperties, [property]: installed },
              pinIds,
            }
          : item,
      ),
    });
  }

  function setMultimeterMeasurementMode(
    componentId: string,
    measurementMode: 'dc-voltage' | 'dc-current' | 'resistance',
  ): void {
    const component = runtimeDocument?.components.find((item) => item.id === componentId);
    if (!document || component?.componentTypeId !== 'multimeter') return;
    if (simulationRunning) {
      setRuntimeComponentOverride(componentId, { stateProperties: { measurementMode } });
      return;
    }
    commitDocument(
      {
        ...document,
        components: document.components.map((item) =>
          item.id === componentId
            ? {
                ...item,
                stateProperties: { ...item.stateProperties, measurementMode },
              }
            : item,
        ),
      },
      measurementMode === 'dc-current'
        ? 'Мультиметр переключён в режим тока.'
        : measurementMode === 'resistance'
          ? 'Мультиметр переключён в режим сопротивления.'
          : 'Мультиметр переключён в режим напряжения.',
    );
  }

  function setRegulatedPowerSupplyControls(
    componentId: string,
    patch: {
      readonly voltageSetpointVolt?: number;
      readonly currentLimitAmp?: number;
      readonly outputEnabled?: boolean;
    },
  ): void {
    const currentDocument = getCurrentDocument();
    if (!currentDocument) return;
    const component = currentDocument.components.find((item) => item.id === componentId);
    if (!component || component.componentTypeId !== 'regulated-power-supply') return;
    if (
      (patch.voltageSetpointVolt !== undefined && !Number.isFinite(patch.voltageSetpointVolt)) ||
      (patch.currentLimitAmp !== undefined && !Number.isFinite(patch.currentLimitAmp)) ||
      (patch.outputEnabled !== undefined && typeof patch.outputEnabled !== 'boolean')
    ) {
      return;
    }
    const normalized = {
      ...(patch.voltageSetpointVolt === undefined
        ? {}
        : { voltageSetpointVolt: clamp(patch.voltageSetpointVolt, 0, 30) }),
      ...(patch.currentLimitAmp === undefined
        ? {}
        : { currentLimitAmp: clamp(patch.currentLimitAmp, 0, 5) }),
      ...(patch.outputEnabled === undefined ? {} : { outputEnabled: patch.outputEnabled }),
    };
    // U/I are pupil settings. Only the live output switch is temporary; never
    // copy measured values or the other runtime overlays into the saved schema.
    const persisted = simulationRunning
      ? {
          ...(normalized.voltageSetpointVolt === undefined
            ? {}
            : { voltageSetpointVolt: normalized.voltageSetpointVolt }),
          ...(normalized.currentLimitAmp === undefined
            ? {}
            : { currentLimitAmp: normalized.currentLimitAmp }),
        }
      : normalized;
    if (simulationRunning && normalized.outputEnabled !== undefined) {
      setRuntimeComponentOverride(componentId, {
        stateProperties: { outputEnabled: normalized.outputEnabled },
      });
    }
    const unchanged =
      Object.entries(persisted).every(
        ([key, value]) => component.stateProperties?.[key] === value,
      ) &&
      (persisted.voltageSetpointVolt === undefined ||
        component.value === persisted.voltageSetpointVolt) &&
      (!('outputEnabled' in persisted) || component.state === persisted.outputEnabled);
    if (unchanged) return;
    commitDocument(
      {
        ...currentDocument,
        components: currentDocument.components.map((item) =>
          item.id === componentId
            ? {
                ...item,
                ...(persisted.voltageSetpointVolt === undefined
                  ? {}
                  : { value: persisted.voltageSetpointVolt }),
                ...(!('outputEnabled' in persisted) ? {} : { state: persisted.outputEnabled }),
                stateProperties: { ...item.stateProperties, ...persisted },
              }
            : item,
        ),
      },
      'Настройки лабораторного источника изменены.',
    );
  }

  function setSignalGeneratorControls(
    componentId: string,
    patch: {
      readonly waveform?: 'sine' | 'square' | 'triangle';
      readonly frequencyHz?: number;
      readonly amplitudeVpp?: number;
      readonly dcOffsetVolt?: number;
      readonly outputEnabled?: boolean;
    },
  ): void {
    if (!document || !runtimeDocument) return;
    const component = runtimeDocument.components.find((item) => item.id === componentId);
    if (!component || component.componentTypeId !== 'signal-generator') return;
    if (
      (patch.frequencyHz !== undefined && !Number.isFinite(patch.frequencyHz)) ||
      (patch.amplitudeVpp !== undefined && !Number.isFinite(patch.amplitudeVpp)) ||
      (patch.dcOffsetVolt !== undefined && !Number.isFinite(patch.dcOffsetVolt))
    ) {
      return;
    }
    const normalized = {
      ...(patch.waveform === undefined ? {} : { waveform: patch.waveform }),
      ...(patch.frequencyHz === undefined
        ? {}
        : { frequencyHz: clamp(patch.frequencyHz, 1, 1_000_000) }),
      ...(patch.amplitudeVpp === undefined
        ? {}
        : { amplitudeVpp: clamp(patch.amplitudeVpp, 0, 10) }),
      ...(patch.dcOffsetVolt === undefined
        ? {}
        : { dcOffsetVolt: clamp(patch.dcOffsetVolt, -5, 5) }),
      ...(patch.outputEnabled === undefined ? {} : { outputEnabled: patch.outputEnabled }),
    };
    if (simulationRunning) {
      setRuntimeComponentOverride(componentId, { stateProperties: normalized });
      return;
    }
    commitDocument(
      {
        ...document,
        components: document.components.map((item) =>
          item.id === componentId
            ? {
                ...item,
                ...(normalized.frequencyHz === undefined ? {} : { value: normalized.frequencyHz }),
                ...(normalized.outputEnabled === undefined
                  ? {}
                  : { state: normalized.outputEnabled }),
                stateProperties: { ...item.stateProperties, ...normalized },
              }
            : item,
        ),
      },
      'Настройки генератора сигналов изменены.',
    );
  }

  function updateArduinoProgram(
    componentId: string,
    properties: Readonly<Record<string, ProductionStateValue>>,
  ): void {
    // Merge input into the newest document, including edits made before this
    // render commits. The panel's render snapshot must not restore an older
    // source or overwrite another component's latest edit.
    const currentDocument = getCurrentDocument();
    if (!currentDocument) return;
    const component = currentDocument.components.find((item) => item.id === componentId);
    if (
      !component ||
      (component.componentTypeId !== 'arduino-uno' && component.variantId !== 'arduino-uno')
    ) {
      return;
    }
    // Initial Blockly publication may repeat an already saved program. Keep
    // its canonical reference clean; compare arrays by their persisted values.
    const unchanged = Object.entries(properties).every(([key, value]) => {
      const previous = component.stateProperties?.[key];
      if (Array.isArray(value)) {
        return (
          Array.isArray(previous) &&
          previous.length === value.length &&
          value.every((entry, index) => entry === previous[index])
        );
      }
      return previous === value;
    });
    if (unchanged) return;
    commitDocument({
      ...currentDocument,
      components: currentDocument.components.map((item) =>
        item.id === componentId
          ? { ...item, stateProperties: { ...item.stateProperties, ...properties } }
          : item,
      ),
    });
  }

  function resetArduinoRuntime(componentId: string): void {
    const component = document?.components.find((item) => item.id === componentId);
    if (!component || !isArduinoUno(component)) {
      return;
    }
    if (!simulationRunning) {
      setNotice('Запустите моделирование, чтобы перезапустить Arduino.');
      return;
    }
    const currentRuntimeDocument = runtimeDocumentRef.current;
    if (!currentRuntimeDocument) return;
    cancelKnob();
    resetHostClock();
    simulationHostOffsetMicrosecondsRef.current = 0;
    ledPresentation.reset();
    clearDisplayedObservation();
    simulationCommandRef.current?.((worker) => worker.restart(currentRuntimeDocument));
    setNotice('Arduino перезапущена: setup() и loop() выполняются сначала.');
  }

  function setSelectedVariant(variantId: string): void {
    if (!document || selection?.kind !== 'component') return;
    if (!structuralEditAllowed()) return;
    const family = familyForVariant(
      selectedComponent?.variantId ?? selectedComponent?.componentTypeId,
    );
    const pack = liIonHolders.find((item) => item.id === variantId);
    const entryId = pack?.holder ?? variantId;
    if (
      !family?.enabled ||
      !family.variants.some((variant) => variant.variantId === entryId && variant.enabled)
    ) {
      return;
    }
    const next = updateSelectionVariant(document, selection, variantId);
    if (next)
      commitDocument(
        next,
        `Выбран вариант ${pack?.label ?? selectedFamilyVariant(family, entryId).variantLabel}.`,
      );
  }

  function clearWireAssist(): void {
    wireAssistAxisRef.current = null;
    setWireGuide(null);
  }

  function setWireColor(color: string): void {
    if (selectedWire && !structuralEditAllowed()) return;
    setActiveWireColor(color);
    if (!document) return;
    const next = updateSelectedWireColor(document, selection, color);
    if (next) commitDocument(next);
  }

  function toggleWireRoute(): void {
    if (!structuralEditAllowed()) return;
    const nextMode = !orthogonalWireMode;
    setOrthogonalWireMode(nextMode);
    clearWireAssist();
    if (pendingStart && wirePreviewEnd) {
      // A mode change while drawing is preview-only until a real terminal is chosen.
      setWirePreviewVertices(
        nextMode
          ? completeOrthogonalRoute(pendingStart, wirePreviewEnd, wireDraftVertices)
          : wireDraftVertices,
      );
    }
    if (nextMode && document && selection?.kind === 'wire') {
      const next = routeSelectedWireOrthogonally(document, selection);
      if (next) {
        commitDocument(next, 'Провод проложен под 90°. Отмена вернёт прежние изгибы.');
        return;
      }
    }
    setNotice(
      nextMode
        ? 'Режим 90° включён. Участки идут по горизонтали или вертикали.'
        : 'Свободная прокладка. Существующие изгибы сохранены.',
    );
  }

  function removeWireBends(): void {
    if (!document) return;
    if (!structuralEditAllowed()) return;
    const next = removeSelectedWireBends(document, selection);
    if (next) commitDocument(next, 'Изгибы провода удалены.');
  }

  function beginReconnect(endpoint: 'from' | 'to'): void {
    if (selection?.kind !== 'wire') return;
    if (!structuralEditAllowed()) return;
    setReconnectEndpoint(endpoint);
    setReconnectHover(null);
    setWirePreviewEnd(null);
    setNotice('Выберите новый вывод для переподключения провода.');
  }

  function wireTerminalPoint(ref: TerminalRef): Point | null {
    if (!document) return null;
    const component = document.components.find((item) => item.id === ref.componentId);
    return component ? terminalPositionInDocument(document, component, ref.terminal) : null;
  }

  function clearPendingWire(): void {
    setPendingTerminal(null);
    setWireDraftVertices([]);
    setWirePreviewVertices([]);
    setWirePreviewEnd(null);
    setReconnectHover(null);
    clearWireAssist();
  }

  function beginWireAtTerminal(componentId: string, terminal: Terminal): void {
    if (!document) return;
    if (!structuralEditAllowed()) return;
    const source = { componentId, terminal };
    setSelection(null);
    setPendingTerminal(source);
    setWireDraftVertices([]);
    setWirePreviewVertices([]);
    setReconnectHover(null);
    clearWireAssist();
    setWirePreviewEnd(wireTerminalPoint(source));
    setNotice(
      'Ведите провод к цели. Щелчок добавляет точку, Shift фиксирует участок под 90°, Esc отменяет.',
    );
  }

  function finishWireDraft(start: Point, targetPoint: Point, forceOrthogonal: boolean) {
    if (orthogonalWireMode) return completeOrthogonalRoute(start, targetPoint, wireDraftVertices);
    return forceOrthogonal
      ? completeOrthogonalRoute(start, targetPoint, wireDraftVertices, 'last')
      : wireDraftVertices;
  }

  function commitPendingWireTo(
    target: TerminalRef,
    forceOrthogonal = false,
    sourceOverride?: TerminalRef,
  ): boolean {
    if (!document || !structuralEditAllowed()) {
      clearPendingWire();
      return false;
    }
    const source = sourceOverride ?? pendingTerminal;
    if (!source) return false;
    if (source.componentId === target.componentId && source.terminal === target.terminal) {
      clearPendingWire();
      setNotice('Прокладка провода отменена.');
      return false;
    }
    const sourcePoint = wireTerminalPoint(source);
    const targetPoint = wireTerminalPoint(target);
    if (!sourcePoint || !targetPoint) return false;
    const finalVertices = finishWireDraft(sourcePoint, targetPoint, forceOrthogonal);
    const connected = connectTerminals(
      document,
      source,
      target,
      nextId('wire'),
      activeWireColor,
      finalVertices,
    );
    if (connected.kind === 'duplicate') {
      clearPendingWire();
      setNotice('Эти выводы уже соединены.');
      return false;
    }
    commitDocument(connected.document, 'Провод добавлен.');
    setSelection({ kind: 'wire', id: connected.wire.id });
    clearPendingWire();
    return true;
  }

  function consumeTerminalClick(detail: number): boolean {
    // Keyboard activation has no preceding pointer press. A touch click may
    // arrive in a later task than pointerup, so only the click itself can
    // consume the pointer press that already started the wire.
    if (detail === 0) return false;
    if (!suppressTerminalClickRef.current) return false;
    suppressTerminalClickRef.current = false;
    return true;
  }

  function startWireTerminalPointer(
    event: PointerEvent<SVGElement>,
    componentId: string,
    terminal: Terminal,
  ): void {
    event.stopPropagation();
    if (pendingTerminal) {
      // The previous touch can end without a click (capture/cancellation).
      // Its suppression must not swallow this second terminal tap.
      suppressTerminalClickRef.current = false;
      return;
    }
    if (event.button !== 0 || !document || reconnectEndpoint) {
      return;
    }
    if (simulationRunning) {
      selectComponent(componentId, event.shiftKey);
      suppressTerminalClickRef.current = true;
      event.preventDefault();
      return;
    }
    // Terminal hit areas intentionally remain generous. On compact parts they
    // can cover almost the whole body, so Shift+click must still honor the
    // workbench multi-selection gesture instead of unexpectedly starting a wire.
    if (event.shiftKey) {
      selectComponent(componentId, true);
      suppressTerminalClickRef.current = true;
      event.preventDefault();
      return;
    }
    const source = terminalTargetAt(event.clientX, event.clientY) ?? { componentId, terminal };
    beginWireAtTerminal(source.componentId, source.terminal);
    wireStartPressRef.current = {
      pointerId: event.pointerId,
      source,
      startClient: { x: event.clientX, y: event.clientY },
      dragging: false,
    };
    suppressTerminalClickRef.current = true;
    stageRef.current?.setPointerCapture(event.pointerId);
  }

  function clickTerminal(
    componentId: string,
    terminal: Terminal,
    forceOrthogonal = false,
    pointer?: Point,
  ): void {
    if (!document) return;
    const resolved = pointer ? terminalTargetAt(pointer.x, pointer.y) : null;
    const target = resolved ?? { componentId, terminal };
    if (forceOrthogonal && !pendingTerminal && !reconnectEndpoint) {
      selectComponent(target.componentId, true);
      return;
    }
    if (!structuralEditAllowed()) return;
    if (reconnectEndpoint && selection?.kind === 'wire') {
      const next = reconnectWireEndpoint(document, selection.id, reconnectEndpoint, target);
      if (next) commitDocument(next, 'Конец провода переподключён.');
      setReconnectEndpoint(null);
      setReconnectHover(null);
      setWirePreviewEnd(null);
      return;
    }
    if (!pendingTerminal) {
      beginWireAtTerminal(target.componentId, target.terminal);
      return;
    }
    commitPendingWireTo(target, forceOrthogonal);
  }

  function selectComponent(componentId: string, additive = false): void {
    setSelection((current) => nextComponentSelection(current, componentId, additive));
  }

  function toWorld(event: PointerEvent | MouseEvent | DragEvent | WheelEvent): Point {
    const stage = stageRef.current;
    if (!stage) return { x: 0, y: 0 };
    return clientToWorld(
      event.clientX,
      event.clientY,
      stage.getBoundingClientRect(),
      panViewportRef.current ?? viewport,
      STAGE_WIDTH,
      STAGE_HEIGHT,
    );
  }

  function wireVertexDragPoint(
    wireId: string,
    vertexIndex: number,
    point: Point,
    clientPoint: Point,
    lockRightAngle: boolean,
    disableSoftAssist: boolean,
  ): Point {
    const freePoint = freeWirePoint(point);
    if (!document) return freePoint;
    const wire = document.connections.find((item) => item.id === wireId);
    if (!wire?.vertices?.[vertexIndex]) return freePoint;
    const fromComponent = document.components.find((item) => item.id === wire.from.componentId);
    const toComponent = document.components.find((item) => item.id === wire.to.componentId);
    const previous =
      wire.vertices[vertexIndex - 1] ??
      (fromComponent
        ? terminalPositionInDocument(document, fromComponent, wire.from.terminal)
        : null);
    const next =
      wire.vertices[vertexIndex + 1] ??
      (toComponent ? terminalPositionInDocument(document, toComponent, wire.to.terminal) : null);
    if (!previous || !next) return freePoint;

    if (lockRightAngle) {
      vertexAssistTargetRef.current = null;
      setWireGuide(null);
      return lockOrthogonalBend(previous, next, point);
    }

    const stage = stageRef.current;
    if (!stage || disableSoftAssist) {
      vertexAssistTargetRef.current = null;
      setWireGuide(null);
      return freePoint;
    }

    const rect = stage.getBoundingClientRect();
    const activeViewport = panViewportRef.current ?? viewport;
    const previousClient = worldToClient(previous, rect, activeViewport, STAGE_WIDTH, STAGE_HEIGHT);
    const nextClient = worldToClient(next, rect, activeViewport, STAGE_WIDTH, STAGE_HEIGHT);
    const assisted = resolveWireVertexAssist(
      previousClient,
      nextClient,
      clientPoint,
      vertexAssistTargetRef.current,
      disableSoftAssist,
    );
    vertexAssistTargetRef.current = assisted.target;
    if (!assisted.target) {
      setWireGuide(null);
      return freePoint;
    }

    const candidate =
      assisted.target === 'previous-x-next-y'
        ? { x: previous.x, y: next.y }
        : { x: next.x, y: previous.y };
    setWireGuide({ from: previous, via: candidate, to: next });
    return candidate;
  }

  function wireDraftPoint(
    anchor: Point,
    point: Point,
    clientPoint: Point,
    forceOrthogonal: boolean,
    disableSoftAssist: boolean,
  ): Point {
    if (forceOrthogonal) {
      clearWireAssist();
      return lockOrthogonalPoint(anchor, freeWirePoint(point));
    }

    const stage = stageRef.current;
    if (!stage || disableSoftAssist) {
      clearWireAssist();
      return freeWirePoint(point);
    }

    const rect = stage.getBoundingClientRect();
    const activeViewport = panViewportRef.current ?? viewport;
    const anchorClient = worldToClient(anchor, rect, activeViewport, STAGE_WIDTH, STAGE_HEIGHT);
    const assisted = resolveWireAssist(
      anchorClient,
      clientPoint,
      wireAssistAxisRef.current,
      disableSoftAssist,
    );
    wireAssistAxisRef.current = assisted.axis;
    if (!assisted.axis) {
      setWireGuide(null);
      return freeWirePoint(point);
    }

    const assistedPoint =
      assisted.axis === 'horizontal' ? { x: point.x, y: anchor.y } : { x: anchor.x, y: point.y };

    // The guide is drafting help, not another copy of the preview. Extend it in
    // screen space beyond both ends of the active segment so the dashed axis is
    // still visible when the solid wire preview lies on the same line.
    const guideExtensionPx = 24;
    const alignedClient =
      assisted.axis === 'horizontal'
        ? { x: clientPoint.x, y: anchorClient.y }
        : { x: anchorClient.x, y: clientPoint.y };
    const guideFromClient =
      assisted.axis === 'horizontal'
        ? {
            x: Math.min(anchorClient.x, alignedClient.x) - guideExtensionPx,
            y: anchorClient.y,
          }
        : {
            x: anchorClient.x,
            y: Math.min(anchorClient.y, alignedClient.y) - guideExtensionPx,
          };
    const guideToClient =
      assisted.axis === 'horizontal'
        ? {
            x: Math.max(anchorClient.x, alignedClient.x) + guideExtensionPx,
            y: anchorClient.y,
          }
        : {
            x: anchorClient.x,
            y: Math.max(anchorClient.y, alignedClient.y) + guideExtensionPx,
          };
    setWireGuide({
      from: clientToWorld(
        guideFromClient.x,
        guideFromClient.y,
        rect,
        activeViewport,
        STAGE_WIDTH,
        STAGE_HEIGHT,
      ),
      to: clientToWorld(
        guideToClient.x,
        guideToClient.y,
        rect,
        activeViewport,
        STAGE_WIDTH,
        STAGE_HEIGHT,
      ),
    });
    return assistedPoint;
  }

  function startComponentDrag(
    event: PointerEvent<SVGElement>,
    component: SchematicComponent,
  ): void {
    if (event.button !== 0 || pendingTerminal) return;
    if (event.shiftKey) {
      event.stopPropagation();
      return;
    }
    if (simulationRunning && component.kind === 'button') {
      // The stage registered this touch during capture. Once the button
      // owns it, the next finger can operate a second control independently.
      touchPointsRef.current.delete(event.pointerId);
      pressButton(event.pointerId, component.id);
      event.stopPropagation();
      event.preventDefault();
      return;
    }
    if (simulationRunning && component.kind === 'switch') {
      setSelection({ kind: 'component', id: component.id, ids: [component.id] });
      event.stopPropagation();
      event.preventDefault();
      return;
    }
    // Existing geometry is rigid while simulation runs. A normal component
    // press still selects it, but no drag state or pointer capture is created.
    if (simulationRunning) {
      setSelection({ kind: 'component', id: component.id, ids: [component.id] });
      event.stopPropagation();
      event.preventDefault();
      return;
    }
    if (!document) return;
    const point = toWorld(event);
    const selectedComponentIds =
      selection?.kind === 'component' && selection.ids.includes(component.id)
        ? selection.ids
        : [component.id];
    const componentIds = [
      ...new Set([
        ...selectedComponentIds,
        ...selectedComponentIds.flatMap((id) => {
          const selected = document?.components.find((item) => item.id === id);
          return selected?.kind === 'breadboard' && document
            ? componentsBoundToBreadboard(document, id)
            : [];
        }),
      ]),
    ];
    componentDragRef.current = {
      componentId: component.id,
      componentIds,
      pointerId: event.pointerId,
      offset: { x: point.x - component.position.x, y: point.y - component.position.y },
      startedAt: component.position,
      startedDocument: document,
      startClient: { x: event.clientX, y: event.clientY },
      bounds: sceneBounds({
        ...document,
        components: document.components.filter((part) => componentIds.includes(part.id)),
      }),
      dragThreshold: event.pointerType === 'touch' ? 8 : 3,
    };
    setDraggingComponents(true);
    if (stageRef.current) stageRef.current.dataset['componentDragging'] = 'true';
    stageRef.current?.setPointerCapture(event.pointerId);
    if (selection?.kind !== 'component' || !selection.ids.includes(component.id)) {
      setSelection({ kind: 'component', id: component.id, ids: [component.id] });
    }
    event.stopPropagation();
  }

  function startPotentiometerControl(
    event: PointerEvent<SVGCircleElement>,
    component: SchematicComponent,
  ): void {
    const stage = stageRef.current;
    if (!stage || event.button !== 0 || !simulationRunning) return;
    const gestureSession = committedHostSessionRef.current;
    knob.start(
      stage,
      event,
      component,
      toWorld(event),
      (wiperPosition, sampledAt) => {
        if (!gestureSession?.active || committedHostSessionRef.current !== gestureSession) return;
        const order = ++gestureOrder.current;
        const start = simulationStartedAtRef.current;
        const doc = runtimeDocumentRef.current;
        if (
          start !== null &&
          sampledAt >= start &&
          doc &&
          normalHostClockRef.current === 'scan' &&
          !simulationPacing.explicit
        )
          simulationWorkerRef.current?.sampleWiper(
            doc,
            component.id,
            wiperPosition,
            Math.round((sampledAt - start) * 1000),
            order,
          );
        setRuntimeComponentOverride(component.id, { wiperPosition, sampledAt, order });
      },
      () =>
        simulationPacing.explicit
          ? undefined
          : simulationWorkerRef.current?.committedHorizonMicroseconds,
    );
    if (
      selection?.kind !== 'component' ||
      selection.id !== component.id ||
      selection.ids.length !== 1
    )
      setSelection({ kind: 'component', id: component.id, ids: [component.id] });
    event.stopPropagation();
    event.preventDefault();
  }

  function startPan(event: PointerEvent<SVGSVGElement>): void {
    const target = event.target as Element;
    const onEmptyCanvas = target.classList.contains('workbench-grid-hit');
    const onExistingWire =
      target.classList.contains('workbench-wire-hit') ||
      target.classList.contains('workbench-wire-segment-hit');
    if (event.button === 0 && pendingTerminal && (onEmptyCanvas || onExistingWire)) {
      const rawPoint = toWorld(event);
      setWireDraftVertices((current) => {
        if (current.length >= 48 || !pendingStart) return current;
        // Shift locks just the new segment. Earlier free bends belong to the user.
        const bends = orthogonalWireMode ? orthogonalDraftBends(pendingStart, current) : current;
        const anchor = bends.at(-1) ?? pendingStart;
        const point = wireDraftPoint(
          anchor,
          rawPoint,
          { x: event.clientX, y: event.clientY },
          orthogonalWireMode || event.shiftKey,
          event.altKey,
        );
        const next = [...bends, point];
        setWirePreviewEnd(point);
        setWirePreviewVertices(next);
        clearWireAssist();
        return next;
      });
      setNotice(
        orthogonalWireMode || event.shiftKey
          ? 'Точка добавлена с фиксацией 90°. Продолжайте провод или выберите контакт.'
          : 'Точка изгиба добавлена. Shift или режим 90° фиксирует следующий участок.',
      );
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const shouldPan =
      event.button === 1 ||
      (event.button === 0 && (spacePressedRef.current || (onEmptyCanvas && !event.shiftKey)));
    if (!shouldPan) {
      if (event.button === 0 && onEmptyCanvas && event.shiftKey) {
        const start = toWorld(event);
        const next = {
          pointerId: event.pointerId,
          start,
          current: start,
          additive: true,
        };
        setMarquee(next);
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      return;
    }
    panDragRef.current = {
      pointerId: event.pointerId,
      startClient: { x: event.clientX, y: event.clientY },
      startViewport: panViewportRef.current ?? viewport,
    };
    setPanning(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    if (onEmptyCanvas && !event.shiftKey) setSelection(null);
    event.preventDefault();
  }

  function beginStagePointer(event: PointerEvent<SVGSVGElement>): void {
    if ((event.target as Element | null)?.closest?.('[data-canvas-annotation]')) return;
    if (event.pointerType === 'touch') {
      if (pinchRef.current && !pinchRef.current.ids.includes(event.pointerId)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      touchPointsRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touchPointsRef.current.size >= 2) {
        const points = [...touchPointsRef.current.entries()].slice(0, 2);
        const a = points[0];
        const b = points[1];
        if (!a || !b) return;
        const startViewport = panViewportRef.current ?? viewport;
        cancelInteraction(true);
        for (const [id, point] of points) {
          touchPointsRef.current.set(id, point);
          event.currentTarget.setPointerCapture(id);
        }
        pinchRef.current = {
          ids: points.map(([id]) => id),
          center: { x: (a[1].x + b[1].x) / 2, y: (a[1].y + b[1].y) / 2 },
          distance: Math.max(1, Math.hypot(a[1].x - b[1].x, a[1].y - b[1].y)),
          viewport: startViewport,
        };
        setCatalogPlacementState(null);
        setPendingTerminal(null);
        setWireDraftVertices([]);
        setWirePreviewEnd(null);
        setPanning(true);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }
    placeCatalogComponent(event);
  }

  // Pointer capture hides native event targets. Check the actual SVG fill in
  // local coordinates after fast screen-bounds rejection, then rank by centre.
  function terminalTargetAt(clientX: number, clientY: number): TerminalRef | null {
    const stage = stageRef.current;
    if (!stage) return null;
    const pointer = stage.createSVGPoint();
    pointer.x = clientX;
    pointer.y = clientY;
    const candidates = [
      ...stage.querySelectorAll<SVGGeometryElement>(
        '[data-terminal-component-id][data-terminal-id]',
      ),
    ]
      .flatMap((element) => {
        const componentId = element.dataset['terminalComponentId'];
        const terminal = element.dataset['terminalId'];
        if (!componentId || !terminal) return [];
        const rect = element.getBoundingClientRect();
        const radiusX = rect.width / 2;
        const radiusY = rect.height / 2;
        if (radiusX <= 0 || radiusY <= 0) return [];
        const dx = clientX - (rect.left + rect.right) / 2;
        const dy = clientY - (rect.top + rect.bottom) / 2;
        if (Math.abs(dx) > radiusX || Math.abs(dy) > radiusY) return [];
        const matrix = element.getScreenCTM();
        if (!matrix || !element.isPointInFill(pointer.matrixTransform(matrix.inverse()))) return [];
        return [
          {
            componentId,
            terminal: terminal as Terminal,
            distance: dx * dx + dy * dy,
          },
        ];
      })
      .sort(
        (a, b) =>
          a.distance - b.distance ||
          a.componentId.localeCompare(b.componentId) ||
          String(a.terminal).localeCompare(String(b.terminal)),
      );
    const first = candidates[0];
    return first ? { componentId: first.componentId, terminal: first.terminal } : null;
  }

  function updateWireDraftPreview(
    start: Point,
    world: Point,
    clientPoint: Point,
    forceOrthogonal: boolean,
    disableSoftAssist: boolean,
    target: TerminalRef | null,
  ): void {
    const targetPoint = target ? wireTerminalPoint(target) : null;
    if (targetPoint) {
      clearWireAssist();
      setWirePreviewEnd(targetPoint);
      setWirePreviewVertices(finishWireDraft(start, targetPoint, forceOrthogonal));
      return;
    }

    const bends = orthogonalWireMode
      ? orthogonalDraftBends(start, wireDraftVertices)
      : wireDraftVertices;
    const anchor = bends.at(-1) ?? start;
    setWirePreviewEnd(
      wireDraftPoint(anchor, world, clientPoint, forceOrthogonal, disableSoftAssist),
    );
    setWirePreviewVertices(bends);
  }

  function handlePointerMove(event: PointerEvent<SVGSVGElement>): void {
    const client = { x: event.clientX, y: event.clientY };
    if (touchPointsRef.current.has(event.pointerId))
      touchPointsRef.current.set(event.pointerId, client);
    const pinch = pinchRef.current;
    if (pinch) {
      const a = touchPointsRef.current.get(pinch.ids[0] as number);
      const b = touchPointsRef.current.get(pinch.ids[1] as number);
      if (a && b) {
        const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const zoom = clamp(
          (pinch.viewport.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.distance,
          MIN_ZOOM,
          MAX_ZOOM,
        );
        moveViewport(
          gestureViewport(
            pinch.viewport,
            pinch.center,
            center,
            zoom,
            event.currentTarget.getBoundingClientRect(),
            STAGE_WIDTH,
            STAGE_HEIGHT,
          ),
        );
      }
      event.preventDefault();
      return;
    }
    if (knob.move(event, panViewportRef.current ?? viewport)) return;
    const world = toWorld(event);
    const wireStartPress = wireStartPressRef.current;
    if (wireStartPress?.pointerId === event.pointerId) {
      if (
        Math.hypot(
          event.clientX - wireStartPress.startClient.x,
          event.clientY - wireStartPress.startClient.y,
        ) >= WIRE_DRAG_THRESHOLD_PX
      ) {
        wireStartPress.dragging = true;
      }
      const start = wireTerminalPoint(wireStartPress.source);
      const target = terminalTargetAt(event.clientX, event.clientY);
      setReconnectHover(target);
      if (start) {
        updateWireDraftPreview(
          start,
          world,
          client,
          orthogonalWireMode || event.shiftKey,
          event.altKey,
          target,
        );
      }
      return;
    }
    const endpointDrag = endpointDragRef.current;
    if (endpointDrag?.pointerId === event.pointerId) {
      setWirePreviewEnd(world);
      setReconnectHover(terminalTargetAt(event.clientX, event.clientY));
      return;
    }
    if (catalogPlacement?.mode === 'keyboard') {
      catalogPlacementRef.current = {
        ...catalogPlacement,
        clientPoint: { x: event.clientX, y: event.clientY },
      };
      visualFrameRef.current?.schedule(syncCatalogPreview);
      return;
    }
    const vertexDrag = vertexDragRef.current;
    if (vertexDrag?.pointerId === event.pointerId && document) {
      previewWire(
        vertexDrag.startedDocument,
        moveWireVertex(
          vertexDrag.startedDocument,
          vertexDrag.wireId,
          vertexDrag.vertexIndex,
          wireVertexDragPoint(
            vertexDrag.wireId,
            vertexDrag.vertexIndex,
            world,
            client,
            event.shiftKey,
            event.altKey,
          ),
        ),
        vertexDrag.wireId,
      );
      return;
    }
    const segmentDrag = segmentDragRef.current;
    if (segmentDrag?.pointerId === event.pointerId) {
      const pointerDelta = {
        x: world.x - segmentDrag.startPointer.x,
        y: world.y - segmentDrag.startPointer.y,
      };
      previewWire(
        segmentDrag.startedDocument,
        moveWireSegment(
          segmentDrag.startedDocument,
          segmentDrag.wireId,
          segmentDrag.segmentIndex,
          pointerDelta,
        ),
        segmentDrag.wireId,
      );
      return;
    }
    if (marquee?.pointerId === event.pointerId) {
      setMarquee({ ...marquee, current: world });
      return;
    }
    if (pendingTerminal && pendingStart) {
      const target = terminalTargetAt(event.clientX, event.clientY);
      setReconnectHover(target);
      updateWireDraftPreview(
        pendingStart,
        world,
        client,
        orthogonalWireMode || event.shiftKey,
        event.altKey,
        target,
      );
    } else if (reconnectEndpoint) {
      setWirePreviewEnd(world);
    }
    const drag = componentDragRef.current;
    if (drag && drag.pointerId === event.pointerId && document) {
      const delta = componentDragDelta(drag, client);
      if (!delta.x && !delta.y && !dragPreviewRef.current) {
        visualFrameRef.current?.cancel();
        return;
      }
      visualFrameRef.current?.schedule(() => {
        const stage = stageRef.current;
        if (!stage || componentDragRef.current !== drag) return;
        dragPreviewRef.current ??= createComponentDragPreview(
          stage,
          drag.startedDocument,
          drag.componentIds,
        );
        dragPreviewRef.current.draw(delta);
      });
      return;
    }
    const pan = panDragRef.current;
    if (pan && pan.pointerId === event.pointerId) {
      const rect = event.currentTarget.getBoundingClientRect();
      moveViewport(
        gestureViewport(
          pan.startViewport,
          pan.startClient,
          client,
          pan.startViewport.zoom,
          rect,
          STAGE_WIDTH,
          STAGE_HEIGHT,
        ),
      );
    }
  }

  function finishPointer(event: PointerEvent<SVGSVGElement>): void {
    // A held button may be released during another pair's zoom gesture.
    if (finishButtonPointer(event)) return;
    touchPointsRef.current.delete(event.pointerId);
    if (pinchRef.current && !pinchRef.current.ids.includes(event.pointerId)) return;
    if (pinchRef.current) {
      pinchRef.current = null;
      const settled = panViewportRef.current ?? viewport;
      const remaining = [...touchPointsRef.current.entries()][0];
      panDragRef.current = remaining
        ? { pointerId: remaining[0], startClient: remaining[1], startViewport: settled }
        : null;
      if (!remaining) {
        setPanning(false);
        applyViewport(settled);
      }
      if (event.currentTarget.hasPointerCapture(event.pointerId))
        event.currentTarget.releasePointerCapture(event.pointerId);
      event.preventDefault();
      return;
    }
    const wireStartPress = wireStartPressRef.current;
    if (wireStartPress?.pointerId === event.pointerId) {
      wireStartPressRef.current = null;
      const dragged =
        wireStartPress.dragging ||
        Math.hypot(
          event.clientX - wireStartPress.startClient.x,
          event.clientY - wireStartPress.startClient.y,
        ) >= WIRE_DRAG_THRESHOLD_PX;
      setReconnectHover(null);
      if (dragged) {
        const target = terminalTargetAt(event.clientX, event.clientY);
        if (
          target &&
          (target.componentId !== wireStartPress.source.componentId ||
            target.terminal !== wireStartPress.source.terminal)
        ) {
          commitPendingWireTo(target, event.shiftKey, wireStartPress.source);
        } else {
          clearPendingWire();
          setNotice('Провод не создан: отпустите его на контакте.');
        }
      }
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      return;
    }
    const endpointDrag = endpointDragRef.current;
    if (endpointDrag?.pointerId === event.pointerId) {
      endpointDragRef.current = null;
      setReconnectHover(null);
      const target = terminalTargetAt(event.clientX, event.clientY);
      const componentId = target?.componentId;
      const terminal = target?.terminal;
      if (document && componentId && terminal) {
        const next = reconnectWireEndpoint(document, endpointDrag.wireId, endpointDrag.endpoint, {
          componentId,
          terminal,
        });
        if (next) {
          commitDocument(next, 'Конец провода переподключён.');
          setReconnectEndpoint(null);
          setWirePreviewEnd(null);
        } else {
          setReconnectEndpoint(null);
          setWirePreviewEnd(null);
          setNotice('Этот контакт уже занят выбранным концом провода.');
        }
      } else {
        setReconnectEndpoint(null);
        setWirePreviewEnd(null);
        setNotice('Наведите конец провода на подсвеченный контакт и отпустите.');
      }
    }
    knob.finish(event, panViewportRef.current ?? viewport);
    const vertexDrag = vertexDragRef.current;
    if (vertexDrag?.pointerId === event.pointerId) {
      vertexDragRef.current = null;
      const moved =
        Math.hypot(
          event.clientX - vertexDrag.startClient.x,
          event.clientY - vertexDrag.startClient.y,
        ) > 0.5;
      if (moved) {
        const point = wireVertexDragPoint(
          vertexDrag.wireId,
          vertexDrag.vertexIndex,
          toWorld(event),
          { x: event.clientX, y: event.clientY },
          event.shiftKey,
          event.altKey,
        );
        const source = vertexDrag.startedDocument;
        const old = source.connections.find((wire) => wire.id === vertexDrag.wireId)?.vertices?.[
          vertexDrag.vertexIndex
        ];
        if (getCurrentDocument() === source && old && (point.x !== old.x || point.y !== old.y)) {
          commitDocument(
            moveWireVertex(source, vertexDrag.wireId, vertexDrag.vertexIndex, point),
            'Изгиб провода перемещён.',
          );
        }
      }
      vertexAssistTargetRef.current = null;
      setWireGuide(null);
      clearDragPreview();
    }
    const segmentDrag = segmentDragRef.current;
    if (segmentDrag?.pointerId === event.pointerId) {
      segmentDragRef.current = null;
      const point = toWorld(event);
      const delta = {
        x: point.x - segmentDrag.startPointer.x,
        y: point.y - segmentDrag.startPointer.y,
      };
      clearDragPreview();
      if (
        getCurrentDocument() === segmentDrag.startedDocument &&
        Math.hypot(delta.x, delta.y) >= 0.5
      ) {
        commitDocument(
          moveWireSegment(
            segmentDrag.startedDocument,
            segmentDrag.wireId,
            segmentDrag.segmentIndex,
            delta,
          ),
          'Отрезок провода перемещён параллельно.',
        );
      }
    }
    if (marquee?.pointerId === event.pointerId && document) {
      const left = Math.min(marquee.start.x, marquee.current.x);
      const right = Math.max(marquee.start.x, marquee.current.x);
      const top = Math.min(marquee.start.y, marquee.current.y);
      const bottom = Math.max(marquee.start.y, marquee.current.y);
      const ids = document.components
        .filter((component) => {
          const entry = catalogEntry(component);
          if (!entry) return false;
          const size = renderedSize(entry, component.rotation ?? 0);
          return (
            component.position.x <= right &&
            component.position.x + size.width >= left &&
            component.position.y <= bottom &&
            component.position.y + size.height >= top
          );
        })
        .map((component) => component.id);
      const existing = marquee.additive && selection?.kind === 'component' ? selection.ids : [];
      const combined = [...new Set([...existing, ...ids])];
      setSelection(
        combined.length > 0
          ? { kind: 'component', id: combined[0] as string, ids: combined }
          : null,
      );
      setMarquee(null);
    }
    const drag = componentDragRef.current;
    if (drag?.pointerId === event.pointerId) {
      const rawDelta = componentDragDelta(drag, { x: event.clientX, y: event.clientY });
      const delta = {
        x: Math.round(rawDelta.x * 1000) / 1000,
        y: Math.round(rawDelta.y * 1000) / 1000,
      };
      clearDragPreview();
      componentDragRef.current = null;
      setDraggingComponents(false);
      if (getCurrentDocument() === drag.startedDocument && (delta.x !== 0 || delta.y !== 0)) {
        let next = translatedDragDocument(drag.startedDocument, drag.componentIds, delta);
        for (const id of drag.componentIds) {
          const part = next.components.find((item) => item.id === id);
          const carried = Object.values(part?.holeBindings ?? {}).some((binding) =>
            drag.componentIds.includes(binding.breadboardComponentId),
          );
          if (part && part.kind !== 'breadboard' && !carried)
            next = snapComponentToBreadboard(next, id);
        }
        commitDocument(next, 'Положение сохранится автоматически.');
      } else if (drag.componentIds.length > 1) {
        // Pointer capture can suppress the later React click. A zero-distance
        // press on one member of a selected group is still an ordinary click:
        // collapse to that component. Any actual movement keeps the group drag.
        setSelection({ kind: 'component', id: drag.componentId, ids: [drag.componentId] });
      }
    }
    if (panDragRef.current?.pointerId === event.pointerId) {
      panDragRef.current = null;
      setPanning(false);
      const settled = panViewportRef.current;
      panViewportRef.current = null;
      if (settled) {
        // React and the document both learn the resting place, once.
        setViewport(settled);
        commitViewport(settled);
      }
    }
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* capture may already be released */
    }
  }

  function cancelPointer(event: PointerEvent<SVGSVGElement>): void {
    if (finishButtonPointer(event)) return;
    cancelInteraction(true);
    setPendingTerminal(null);
    setWireDraftVertices([]);
    setWirePreviewVertices([]);
    setWirePreviewEnd(null);
    clearWireAssist();
    setReconnectEndpoint(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  }

  function startVertexDrag(
    event: PointerEvent<SVGCircleElement>,
    wireId: string,
    vertexIndex: number,
  ): void {
    if (!structuralEditAllowed()) return;
    if (!document) return;
    vertexAssistTargetRef.current = null;
    setWireGuide(null);
    vertexDragRef.current = {
      pointerId: event.pointerId,
      wireId,
      vertexIndex,
      startedDocument: document,
      startClient: { x: event.clientX, y: event.clientY },
    };
    setSelection({ kind: 'wire', id: wireId, vertexIndex });
    stageRef.current?.setPointerCapture(event.pointerId);
    event.stopPropagation();
  }

  function startSegmentDrag(
    event: PointerEvent<SVGPathElement>,
    wireId: string,
    segmentIndex: number,
  ): void {
    if (pendingTerminal || !document) return;
    if (!structuralEditAllowed()) return;
    // WorkbenchStage is the single arbiter of wire click sequences. Starting
    // a segment drag must never reinterpret a rejected pair as a double-click.
    segmentDragRef.current = {
      pointerId: event.pointerId,
      wireId,
      segmentIndex,
      startPointer: toWorld(event),
      startedDocument: document,
    };
    setSelection({ kind: 'wire', id: wireId, segmentIndex });
    stageRef.current?.setPointerCapture(event.pointerId);
    event.stopPropagation();
  }

  function removeWireVertexAt(wireId: string, vertexIndex: number): void {
    if (!document) return;
    if (!structuralEditAllowed()) return;
    const next = removeWireVertex(document, wireId, vertexIndex);
    commitDocument(next, 'Точка изгиба удалена.');
    setSelection({ kind: 'wire', id: wireId });
  }

  function startEndpointDrag(
    event: PointerEvent<SVGCircleElement>,
    wireId: string,
    endpoint: 'from' | 'to',
  ): void {
    if (!structuralEditAllowed()) return;
    endpointDragRef.current = { pointerId: event.pointerId, wireId, endpoint };
    setSelection({ kind: 'wire', id: wireId });
    setReconnectEndpoint(endpoint);
    setReconnectHover(null);
    setWirePreviewEnd(toWorld(event));
    stageRef.current?.setPointerCapture(event.pointerId);
    event.stopPropagation();
    event.preventDefault();
  }

  function addWireVertexAt(
    event: MouseEvent<SVGPathElement> | PointerEvent<SVGPathElement>,
    wireId: string,
  ): void {
    if (!document) return;
    if (!structuralEditAllowed()) return;
    const next = insertWireVertex(document, wireId, toWorld(event));
    if (next === document) return;
    commitDocument(next, 'Точка управления проводом добавлена.');
    setSelection({ kind: 'wire', id: wireId });
    event.stopPropagation();
    event.preventDefault();
  }

  function handleWheel(event: globalThis.WheelEvent): void {
    event.preventDefault();
    if (
      componentDragRef.current ||
      vertexDragRef.current ||
      segmentDragRef.current ||
      pinchRef.current
    )
      return;
    const rect = (event.currentTarget as SVGSVGElement).getBoundingClientRect();
    const current = panViewportRef.current ?? viewport;
    const zoom = clamp(current.zoom * (event.deltaY > 0 ? 0.88 : 1.14), MIN_ZOOM, MAX_ZOOM);
    const anchor = { x: event.clientX, y: event.clientY };
    applyViewport(gestureViewport(current, anchor, anchor, zoom, rect, STAGE_WIDTH, STAGE_HEIGHT));
  }

  function zoomBy(factor: number): void {
    const center = visibleCenter();
    const zoom = clamp(viewport.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    applyViewport({
      x: center.x - STAGE_WIDTH / zoom / 2,
      y: center.y - STAGE_HEIGHT / zoom / 2,
      zoom,
    });
  }

  function fitSceneScaled(scale: number) {
    applyViewport(sceneViewport(document, stageRef.current, scale));
  }
  function fitScene(): void {
    fitSceneScaled(1);
  }

  const pendingAssembly = useRef<SchematicDocument | null>(null);
  useLayoutEffect(() => {
    const next = pendingAssembly.current;
    if (!next || libraryOpen) return;
    pendingAssembly.current = null;
    // Wait for the shelf to collapse before fitting the new document.
    if (document === next) fitScene();
  });

  function installAssembly(
    build: (base: SchematicDocument) => SchematicDocument,
    title: string,
  ): void {
    const current = getCurrentDocument();
    if (!options.allowAssemblies || !current || busy || !structuralEditAllowed()) return;
    const occupied =
      current.components.length || current.connections.length || current.annotations?.length;
    const next = build(current);
    cancelInteraction();
    setSelection(null);
    setCatalogPlacementState(null);
    setPendingTerminal(null);
    setWirePreviewEnd(null);
    // Fit a blank project once. An insertion beside existing work keeps the user's camera.
    pendingAssembly.current = occupied ? null : next;
    commitDocument(
      next,
      occupied
        ? 'Сборка добавлена рядом. Чтобы увидеть всё, нажмите «Подогнать проект».'
        : 'Сборка «' + title + '» добавлена.',
    );
    setLibraryOpen(false);
    setLibraryQuery('');
    setCategory('all');
  }

  function nudgeSelection(dx: number, dy: number): void {
    if (annotations.nudge(dx, dy)) return;
    const current = getCurrentDocument();
    if (!current || selection?.kind !== 'component') return;
    const selectedIds = selection.ids;
    const componentIds = [
      ...new Set([
        ...selectedIds,
        ...selectedIds.flatMap((id) => {
          const selected = current.components.find((item) => item.id === id);
          return selected?.kind === 'breadboard' ? componentsBoundToBreadboard(current, id) : [];
        }),
      ]),
    ];
    const bounds = sceneBounds({
      ...current,
      components: current.components.filter((part) => componentIds.includes(part.id)),
    });
    if (!bounds) return;
    const delta = {
      x: clamp(dx, -980 - bounds.minX, 4980 - bounds.maxX),
      y: clamp(dy, -980 - bounds.minY, 3980 - bounds.maxY),
    };
    if (delta.x === 0 && delta.y === 0) return;
    if (!structuralEditAllowed()) return;
    let next = translatedDragDocument(current, componentIds, delta);
    // A multi-selection is one rigid body for keyboard nudges. Snapping every
    // member independently can pull one part onto a nearby breadboard hole and
    // deform the group. Keep single-part placement help, but preserve relative
    // geometry whenever the user explicitly selected more than one component.
    if (selectedIds.length === 1 && componentIds.length === 1) {
      const id = componentIds[0]!;
      const part = next.components.find((item) => item.id === id);
      if (part && part.kind !== 'breadboard') next = snapComponentToBreadboard(next, id);
    }
    commitDocument(next, 'Положение изменено с клавиатуры.');
  }

  const shortcutActionsRef = useRef<WorkbenchShortcutActions | null>(null);
  shortcutActionsRef.current = {
    undo,
    redo,
    copy: copySelected,
    paste: pasteCopied,
    duplicate: duplicateSelected,
    delete: removeSelection,
    rotate: rotateSelected,
    mirror: () => mirrorSelected('horizontal'),
    simulate: () => {
      if (!busy) void toggleSimulationWithAudio();
    },
    'select-all': () => {
      const current = getCurrentDocument();
      const ids = current?.components.map((component) => component.id) ?? [];
      setSelection(ids.length > 0 ? { kind: 'component', id: ids[0]!, ids } : null);
    },
    nudge: nudgeSelection,
    escape: () => {
      cancelInteraction();
      setCatalogPlacementState(null);
      setPendingTerminal(null);
      setWireDraftVertices([]);
      setWirePreviewEnd(null);
      setSelection(null);
      setReconnectEndpoint(null);
      setNotice(null);
    },
  };

  useEffect(() => {
    spacePressedRef.current = false;
    if (!keyboardShortcutsEnabled) return;
    const unbind = bindWorkbenchShortcuts(shortcutActionsRef, spacePressedRef);
    return () => {
      unbind();
      spacePressedRef.current = false;
    };
  }, [keyboardShortcutsEnabled]);

  const filteredCatalog = useMemo(
    () => catalogCards(workbenchCatalog(), category, libraryQuery),
    [category, libraryQuery],
  );

  const selectedComponent =
    selection?.kind === 'component' && selection.ids.length === 1
      ? (runtimeDocument?.components.find((item) => item.id === selection.id) ?? null)
      : null;
  const selectedWire =
    selection?.kind === 'wire'
      ? (document?.connections.find((item) => item.id === selection.id) ?? null)
      : null;
  const selectedEntry = selectedComponent ? catalogEntry(selectedComponent) : null;
  const selectedFamily = selectedComponent
    ? familyForVariant(selectedComponent.variantId ?? selectedComponent.componentTypeId)
    : null;
  const resultByComponent = useMemo(() => {
    const map = new Map<string, ComponentResult>();
    for (const item of result?.components ?? []) map.set(item.componentId, item);
    return map;
  }, [result]);
  const diagnosticResult = simulationRunning ? result : stoppedPreflight.result;
  const runtimePresentationResultByComponent = useMemo(
    () => (simulationRunning ? resultByComponent : new Map<string, ComponentResult>()),
    [resultByComponent, simulationRunning],
  );

  const terminalConnections = useMemo(() => {
    const connections = new Map<string, TerminalRef[]>();
    if (!document) return connections;

    const add = (endpoint: TerminalRef, peer: TerminalRef): void => {
      const key = terminalRefKey(endpoint.componentId, endpoint.terminal);
      connections.set(key, [...(connections.get(key) ?? []), peer]);
    };

    for (const wire of document.connections) {
      add(wire.from, wire.to);
      add(wire.to, wire.from);
    }
    for (const component of document.components) {
      for (const [terminal, binding] of Object.entries(component.holeBindings ?? {})) {
        const componentTerminal = { componentId: component.id, terminal };
        const breadboardTerminal = {
          componentId: binding.breadboardComponentId,
          terminal: binding.holeId,
        };
        add(componentTerminal, breadboardTerminal);
        add(breadboardTerminal, componentTerminal);
      }
    }
    return connections;
  }, [document]);

  const terminalConnectionCount = useCallback(
    (componentId: string, terminal: Terminal): number =>
      terminalConnections.get(terminalRefKey(componentId, terminal))?.length ?? 0,
    [terminalConnections],
  );

  function terminalConnectionLabel(componentId: string, terminal: Terminal): string {
    if (!document) return 'Свободен';
    const peers = terminalConnections.get(terminalRefKey(componentId, terminal)) ?? [];
    if (peers.length === 0) return 'Свободен';
    return peers
      .map((peer) => {
        const component = document.components.find((item) => item.id === peer.componentId);
        if (!component) return peer.terminal;
        const entry = catalogEntry(component);
        const componentLabel = component.name ?? entry?.label ?? component.id;
        const terminalLabel = entry?.terminals[peer.terminal]?.label ?? peer.terminal;
        return `${componentLabel}: ${terminalLabel}`;
      })
      .join(', ');
  }

  function preparedComponentLedAsset(
    component: SchematicComponent,
  ): LedAssetPreparation | undefined {
    if (!simulationRunning || component.kind !== 'led') return undefined;
    const ledAssetPreparation = nativeOpticalPresentation.getSnapshot().preparation;
    const asset = ledAssetPreparation?.assets.get(component.id);
    return asset && ledAssetPreparation ? { token: ledAssetPreparation.token, asset } : undefined;
  }

  function committedComponentLedAsset(
    component: SchematicComponent,
  ): LedAssetReadiness | undefined {
    return simulationRunning
      ? nativeOpticalPresentation.getSnapshot().committed?.ledAssets.get(component.id)
      : undefined;
  }

  function rollbackComponentLedAsset(component: SchematicComponent): LedAssetReadiness | undefined {
    const publication = opticalPublicationRef.current;
    const { observation: liveObservation, rollback: rollbackLedAssets } =
      nativeOpticalPresentation.getSnapshot();
    if (
      !simulationRunning ||
      !publication ||
      liveObservation !== publication.next ||
      rollbackLedAssets !== publication.previous?.ledAssets
    )
      return undefined;
    return rollbackLedAssets?.get(component.id);
  }

  function onLedAssetReadiness(event: LedAssetReadiness): void {
    ledAssetReadinessRef.current?.(event);
  }

  function componentArduinoLActive(component: SchematicComponent): boolean | undefined {
    if (!simulationRunning || !isArduinoUno(component)) return undefined;
    return nativeOpticalPresentation
      .getSnapshot()
      .committed?.frame.arduinoLStates.get(component.id);
  }

  function componentLedBrightness(component: SchematicComponent): number {
    if (component.kind !== 'led' || !simulationRunning) return 0;
    const electrical = nativeOpticalPresentation.resultMap().get(component.id);
    const liveObservation = nativeOpticalPresentation.getSnapshot().committed;
    if (!electrical) return 0;
    return Math.round(
      clamp(
        liveObservation?.frame.brightness.get(component.id) ?? electrical.brightness ?? 0,
        0,
        100,
      ),
    );
  }

  const diagnosticsByComponent = useMemo(() => {
    return diagnosticsGroupedByComponent(diagnosticResult?.diagnostics ?? []);
  }, [diagnosticResult]);
  const errorDiagnosticComponentIds = useMemo(() => {
    const ids = new Set<string>();
    for (const [componentId, diagnostics] of diagnosticsByComponent) {
      if (diagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
        ids.add(componentId);
      }
    }
    return ids;
  }, [diagnosticsByComponent]);

  function componentVisualState(component: SchematicComponent): ComponentVisualState {
    const runtimePresentationResultByComponent = nativeOpticalPresentation.resultMap();
    const liveObservation = nativeOpticalPresentation.getSnapshot().committed;
    if (component.kind === 'switch') return component.state ? 'on' : 'default';
    if (component.kind === 'button') return component.state ? 'pressed' : 'default';
    if (component.kind === 'lamp' && simulationRunning) {
      return runtimePresentationResultByComponent.get(component.id)?.lit ? 'lit' : 'off';
    }
    if ((component.kind !== 'led' && component.kind !== 'rgb-led') || !simulationRunning)
      return 'default';
    const componentResult = runtimePresentationResultByComponent.get(component.id);
    const calculatedState = componentResult?.presentationState;
    if (component.kind === 'rgb-led') {
      if (calculatedState === 'failed') return 'burned';
      if (calculatedState === 'destructive') {
        return runtimePresentationResultByComponent.get(component.id)?.stressState === 'burned'
          ? 'burned'
          : 'overcurrent';
      }
      return runtimePresentationResultByComponent.get(component.id)?.lit ? 'lit' : 'off';
    }
    const state = ordinaryLedVisualState(componentResult);
    const optical = liveObservation?.frame.brightness.get(component.id);
    return optical !== undefined && (state === 'off' || state === 'lit')
      ? optical > 0
        ? 'lit'
        : 'off'
      : state;
  }

  // While a pan is in flight the element carries a viewBox React did not write.
  // If anything else re-renders mid-drag, render the position the canvas is
  // actually at, or React would put it back where the drag started.
  const viewBox = viewportViewBox(panViewportRef.current ?? viewport, STAGE_WIDTH, STAGE_HEIGHT);
  const pendingStart =
    pendingTerminal && document
      ? (() => {
          const component = document.components.find(
            (item) => item.id === pendingTerminal.componentId,
          );
          return component
            ? terminalPositionInDocument(document, component, pendingTerminal.terminal)
            : null;
        })()
      : null;

  return {
    project,
    document: runtimeDocument,
    serverRevision,
    get result() {
      return simulationRunning
        ? (nativeOpticalPresentation.getSnapshot().committed?.result ?? null)
        : result;
    },
    nativeOpticalPresentation,
    simulationPacing,
    setSimulationRate,
    versions,
    status,
    saveStatus,
    saveError,
    saveIssue,
    localCopySaved,
    exportEmergencyCopy,
    saveBeforeLeave,
    notice,
    setNotice,
    selection,
    setSelection,
    pendingTerminal,
    wireDraftVertices,
    wirePreviewVertices,
    wirePreviewEnd,
    wireGuide,
    activeWireColor,
    orthogonalWireMode,
    simulationRunning,
    runtimeInputBudget,
    setRuntimeSensorDistance,
    setRuntimeHcSr04EnvironmentSample,
    get arduinoSerialByBoard() {
      return serialStore.read();
    },
    serialStore,
    sendArduinoSerialRx,
    get simulationTimeMs() {
      return (nativeOpticalPresentation.getSnapshot().committed?.frame.atMicroseconds ?? 0) / 1000;
    },
    get committedSimulationTimeMs() {
      return nativeOpticalPresentation.readClock() / 1000;
    },
    simulationReadiness,
    get simulationStatus() {
      return (
        simulationReadiness?.read() ??
        (simulationRunning && generationPending ? 'starting' : simulationStatus)
      );
    },
    simulationMessage:
      !simulationRunning && stoppedPreflight.error
        ? simulationFailureMessage(stoppedPreflight.error)
        : simulationMessage,
    libraryOpen,
    setLibraryOpen,
    libraryQuery,
    setLibraryQuery,
    category,
    setCategory,
    libraryView,
    setLibraryView,
    viewport,
    projectTitle,
    setProjectTitle,
    stageRef,
    canUndo,
    canRedo,
    undo,
    redo,
    documentMutationEpoch,
    duplicateSelected,
    copySelected,
    pasteCopied,
    hasClipboard:
      clipboardSelection?.kind === 'component' || clipboardSelection?.kind === 'annotation',
    annotations,
    annotationWorldPoint: toWorld,
    addCanvasText: () => {
      cancelInteraction();
      setPendingTerminal(null);
      annotations.add();
    },
    removeSelection,
    removeWireVertexAt,
    rotateSelected,
    mirrorSelected,
    updateSelectedValue,
    updateSelectedResistanceValue,
    updateSelectedName,
    setSelectedState,
    toggleComponentState,
    setSelectedWiper,
    setSelectedMotorShaftLocked,
    setSelectedProperties,
    setSelectedL298nJumper,
    setMultimeterMeasurementMode,
    setRegulatedPowerSupplyControls,
    setSignalGeneratorControls,
    updateArduinoProgram,
    resetArduinoRuntime,
    setSelectedVariant,
    setWireColor,
    toggleWireRoute,
    removeWireBends,
    beginReconnect,
    reconnectEndpoint,
    reconnectHover,
    clickTerminal,
    consumeTerminalClick,
    startWireTerminalPointer,
    startComponentDrag,
    startPotentiometerControl,
    selectComponent,
    startVertexDrag,
    startSegmentDrag,
    startEndpointDrag,
    addWireVertexAt,
    startPan,
    beginStagePointer,
    handlePointerMove,
    finishPointer,
    cancelPointer,
    handleWheel,
    zoomBy,
    fitScene,
    fitSceneScaled,
    placeCatalogComponent,
    saveNow,
    toggleSimulation: toggleSimulationWithAudio,
    resetSimulation,
    checkpoint,
    renameProject,
    filteredCatalog,
    selectedComponent,
    selectedWire,
    selectedEntry,
    selectedFamily,
    resultByComponent,
    get runtimePresentationResultByComponent() {
      return simulationRunning
        ? nativeOpticalPresentation.resultMap()
        : runtimePresentationResultByComponent;
    },
    terminalConnectionCount,
    terminalConnectionLabel,
    diagnosticsByComponent,
    errorDiagnosticComponentIds,
    componentVisualState,
    componentLedBrightness,
    componentArduinoLActive,
    preparedComponentLedAsset,
    committedComponentLedAsset,
    rollbackComponentLedAsset,
    onLedAssetReadiness,
    viewBox,
    pendingStart,
    busy,
    panning,
    draggingComponents,
    marquee,
    catalogPlacement,
    catalogPreviewRef,
    syncCatalogPreview,
    selectFamilyByTouch,
    installAssembly: options.allowAssemblies ? installAssembly : undefined,
    addComponent,
    addFamily,
    beginFamilyPlacement,
    moveFamilyPlacement,
    finishFamilyPlacement,
    cancelFamilyPlacement,
  };
}

export type ElectronicsWorkbenchController = ReturnType<typeof useElectronicsWorkbenchHost>;
