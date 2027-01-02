/* @vitest-environment jsdom */
import {
  act,
  createElement,
  startTransition,
  StrictMode,
  Suspense,
  useLayoutEffect,
  useSyncExternalStore,
} from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resetElectronicsTimedState,
  type ElectronicsHcSr04EnvironmentSample,
  type ElectronicsLedTemporalObservation,
} from '@asa-lab/electronics/engine';
import { api, type Project, type SchematicDocument, type SolveResult } from '../../api';
import { reportClientDiagnostic } from '../../client-diagnostics';
import type { LiveSimulationWorkerCallbacks } from '../live-simulation-worker-controller';
import { ElectronicsLiveSimulationWorkerController } from '../live-simulation-worker-controller';
import { loadSimulationWorkerController } from '../load-simulation-worker-controller';
import { SimulationFailure } from '../simulation-failure';
import * as liveSimulation from '../live-simulation';
import * as productionAssets from '../production-asset-contracts';
import { catalogEntry } from '../component-catalog';
import { configureProductionLibrary } from '../production-manifest-adapter';
import { ProductionComponentVisual, NativeOpticalProvider } from '../NativeOpticalComponentVisual';
import {
  useElectronicsWorkbench,
  useElectronicsWorkbenchHost,
  type ElectronicsWorkbenchProjectHost,
} from '../use-electronics-workbench';
import { addComponentToDocument } from '../workbench-document';
import { SchematicView, BomView } from '../AlternateWorkbenchViews';
import { WorkbenchHeader } from '../WorkbenchHeader';
import {
  evaluateSimulationWorkerRequest,
  evaluateSimulationWorkerRequestBatched,
} from '../simulation-worker-evaluator';
import { calculateSimulationPreflight } from '../live-simulation';
import { simulationInputDigest } from '@asa-lab/electronics/simulation';
import { normalizeLoadedDocument } from '../use-workbench-project-state';
import { AUTOSAVE_INTERVAL_MS } from '../workbench-autosave';
import type { ElectronicsSimulationWorkerLike } from '../simulation-worker-client';
import {
  ELECTRONICS_SIMULATION_ENGINE_REVISION,
  ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
  type ElectronicsSimulationWorkerRequest,
  type ElectronicsSimulationWorkerResponse,
  type SimulationPreflightRequest,
} from '../simulation-worker-protocol';

const transport = vi.hoisted(() => ({
  autoReady: true,
  instances: [] as Array<{
    callbacks?: LiveSimulationWorkerCallbacks;
    start: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    restart: ReturnType<typeof vi.fn>;
    sendSerialRx: ReturnType<typeof vi.fn>;
    setPaused: ReturnType<typeof vi.fn>;
    committedHorizonMicroseconds: number;
    hasPendingAdvance: boolean;
  }>,
}));
// The stopped controller and real Worker client run unchanged. This transport
// controls delivery only; every physical result uses the production evaluator.
const stoppedTransport = {
  autoReply: true,
  unavailable: false,
  workers: [] as StoppedWorkerTransport[],
};
class StoppedWorkerTransport implements ElectronicsSimulationWorkerLike {
  onmessage: ((event: MessageEvent<ElectronicsSimulationWorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  readonly requests: SimulationPreflightRequest[] = [];
  readonly receivers: NonNullable<ElectronicsSimulationWorkerLike['onmessage']>[] = [];
  terminated = false;
  constructor() {
    if (stoppedTransport.unavailable) throw new Error('Worker unavailable');
    stoppedTransport.workers.push(this);
  }
  postMessage(message: ElectronicsSimulationWorkerRequest): void {
    if (message.kind !== 'preflight') return;
    this.requests.push(message);
    this.receivers.push(this.onmessage!);
    if (stoppedTransport.autoReply) {
      queueMicrotask(() => {
        if (!this.terminated) this.reply(message);
      });
    }
  }
  reply(request = this.requests.at(-1)!): void {
    const response = evaluateSimulationWorkerRequest(request);
    this.onmessage?.({ data: response } as MessageEvent<ElectronicsSimulationWorkerResponse>);
  }
  lateReply(index = this.requests.length - 1): void {
    const response = evaluateSimulationWorkerRequest(this.requests[index]!);
    this.receivers[index]!({ data: response } as MessageEvent<ElectronicsSimulationWorkerResponse>);
  }
  terminate(): void {
    this.terminated = true;
  }
}
const stoppedWorker = () => stoppedTransport.workers.at(-1)!;
vi.mock('../live-simulation-worker-controller', () => ({
  ElectronicsLiveSimulationWorkerController: class {
    callbacks?: LiveSimulationWorkerCallbacks;
    start = vi.fn((_id, _document, callbacks: LiveSimulationWorkerCallbacks) => {
      this.callbacks = callbacks;
      callbacks.onGenerationPending?.();
      if (transport.autoReady) {
        callbacks.onInitialReady?.(0);
        callbacks.onCommittedHorizon?.(0);
        callbacks.onResult(ready, undefined, 'dc-inputs-v1');
      }
    });
    update = vi.fn();
    stop = vi.fn();
    restart = vi.fn(() => {
      this.callbacks?.onGenerationPending?.();
      if (transport.autoReady) {
        this.callbacks?.onInitialReady?.(0);
        this.callbacks?.onCommittedHorizon?.(0);
        this.callbacks?.onResult(ready, undefined, 'dc-inputs-v1');
      }
    });
    sendSerialRx = vi.fn();
    committedHorizonMicroseconds = 0;
    hasPendingAdvance = false;
    setPaused = vi.fn((paused: boolean, reanchor?: (committed: number) => void) => {
      if (!paused) reanchor?.(this.committedHorizonMicroseconds);
    });
    constructor() {
      transport.instances.push(this);
    }
  },
}));
vi.mock('../use-piezo-audio', () => ({
  unlockPiezoAudio: async () => {},
  usePiezoAudio: () => {},
}));
vi.mock('../load-simulation-worker-controller', () => ({
  loadSimulationWorkerController: vi.fn(),
}));
vi.mock('../../client-diagnostics', () => ({ reportClientDiagnostic: vi.fn() }));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// The real workbench and project-state hooks run here. Only transport/audio is
// replaced. Uno + switch uses a generic canonical DC endpoint, not event history.
// Quality and clock-profile metadata model the accepted transport contract. Fake
// wall time/manual RAF test scheduling and DOM commits, never physical throughput
// or a browser paint. The LED cases explicitly induce analytic event observations.
const initial: SchematicDocument = {
  schemaVersion: 4,
  components: [
    {
      id: 'uno',
      kind: 'visual',
      componentTypeId: 'arduino-uno',
      value: 5,
      position: { x: 0, y: 0 },
      stateProperties: { arduinoSource: 'void setup(){}void loop(){delay(100);}' },
    },
    { id: 'switch', kind: 'switch', value: 0, state: false, position: { x: 100, y: 0 } },
  ],
  connections: [],
  viewport: { x: 0, y: 0, zoom: 1 },
  simulation: { running: false, maxIterations: 24 },
};
const ready: SolveResult = {
  solved: true,
  status: 'solved',
  current: 1,
  components: [],
  nodes: [],
  diagnostics: [],
  iterations: 1,
  numericalResidual: 0,
  numericalTolerance: 1e-9,
  quality: {
    passed: true,
    finite: true,
    maxKclResidualAmp: 0,
    maxSourceVoltageResidualVolt: 0,
    powerBalanceResidualWatt: 0,
    powerBalanceToleranceWatt: 1e-9,
    kclToleranceAmp: 1e-9,
    sourceVoltageToleranceVolt: 1e-9,
  },
};
let openedDocument = initial;
let host: HTMLDivElement;
let root: Root;
let workbench: ReturnType<typeof useElectronicsWorkbenchHost>;
let renders: number;
let headerMounted = false;
let suspendRender: Promise<void> | null;
let onLayoutCommit: (() => void) | null;
let frameSequence = 0;
const frameCallbacks = new Map<number, FrameRequestCallback>();
function NativeProjectionOutput() {
  const snapshot = useSyncExternalStore(
    workbench.nativeOpticalPresentation.subscribe,
    workbench.nativeOpticalPresentation.getSnapshot,
    workbench.nativeOpticalPresentation.getSnapshot,
  );
  useLayoutEffect(() => onLayoutCommit?.(), [snapshot]);
  if (suspendRender) throw suspendRender;
  return createElement(
    'output',
    {
      'data-source': workbench.document?.components.find((c) => c.id === 'uno')?.stateProperties
        ?.arduinoSource,
    },
    `${workbench.simulationTimeMs}:${workbench.result?.current}`,
  );
}
function Probe({
  id = 'clock-project',
  view = 'breadboard',
}: {
  id?: string;
  view?: 'breadboard' | 'schematic' | 'bom';
}) {
  workbench = useElectronicsWorkbench(id, 'clock-pupil');
  renders += 1;
  if (suspendRender) throw suspendRender;
  return createElement(
    NativeOpticalProvider,
    { port: workbench.nativeOpticalPresentation },
    createElement(
      'div',
      null,
      createElement(NativeProjectionOutput),
      headerMounted
        ? createElement(WorkbenchHeader, {
            controller: workbench,
            user: { id: 'clock-pupil', email: '', displayName: 'Pupil' },
            view: 'breadboard',
            notesOpen: false,
            codeOpen: false,
            onBack: () => {},
            onViewChange: () => {},
            onToggleNotes: () => {},
            onToggleCode: () => {},
            onToggleLibrary: () => {},
            onOpenShare: () => {},
            onExportView: () => {},
          })
        : null,
      view !== 'breadboard' && workbench.document
        ? view === 'schematic'
          ? createElement(SchematicView, { document: workbench.document, controller: workbench })
          : createElement(BomView, { document: workbench.document })
        : createElement(
            'svg',
            null,
            ...(workbench.document?.components ?? [])
              .filter(
                (component) =>
                  component.kind === 'led' || component.componentTypeId === 'arduino-uno',
              )
              .map((component) => {
                const entry = catalogEntry(component);
                if (!entry) {
                  if (component.kind === 'led')
                    throw new Error('Mounted LED fixture requires its real catalogue entry');
                  return null;
                }
                return createElement(
                  'g',
                  { key: component.id, 'data-testid': `clock-led-${component.id}` },
                  createElement(ProductionComponentVisual, {
                    entry,
                    component,
                    width: 40,
                    height: 60,
                    visualState: workbench.componentVisualState(component),
                    effectiveBrightness: workbench.componentLedBrightness(component),
                    effectiveArduinoLActive: workbench.componentArduinoLActive(component),
                    simulationRunning: workbench.simulationRunning,
                    simulationTimeMs: workbench.simulationTimeMs,
                    preparedLedAsset: workbench.preparedComponentLedAsset(component),
                    committedLedAsset: workbench.committedComponentLedAsset(component),
                    rollbackLedAsset: workbench.rollbackComponentLedAsset(component),
                    onLedAssetReadiness: workbench.onLedAssetReadiness,
                    result: workbench.runtimePresentationResultByComponent.get(component.id),
                  }),
                );
              }),
          ),
    ),
  );
}
const worker = () => transport.instances.at(-1)!;

function localProjectHost(): ElectronicsWorkbenchProjectHost {
  configureProductionLibrary(
    JSON.parse(
      readFileSync(
        resolve('apps/web/public/assets/electronics/component-database/catalog.json'),
        'utf8',
      ),
    ),
  );
  const added = addComponentToDocument(initial, 'ultrasonic-hc-sr04', { x: 300, y: 300 }, 'sonar');
  const document: SchematicDocument = {
    ...added.document,
    components: added.document.components.map((component) =>
      component.id === 'sonar'
        ? { ...component, stateProperties: { ...component.stateProperties, distanceMeters: 0.5 } }
        : component,
    ),
  };
  return {
    project: null,
    document,
    serverRevision: 0,
    getCurrentDocument: () => document,
    result: null,
    versions: [],
    status: 'ready',
    saveStatus: 'saved',
    saveError: null,
    saveIssue: null,
    localCopySaved: true,
    exportEmergencyCopy: vi.fn(),
    saveBeforeLeave: vi.fn(async () => {}),
    notice: null,
    setNotice: vi.fn(),
    simulationRunning: true,
    simulationStatus: 'running',
    confirmSimulationStarted: vi.fn(),
    busy: false,
    projectTitle: 'Local robotics',
    setProjectTitle: vi.fn(),
    canUndo: false,
    canRedo: false,
    undo: vi.fn(() => false),
    redo: vi.fn(() => false),
    commitDocument: vi.fn(),
    saveNow: vi.fn(async () => {}),
    toggleSimulation: vi.fn(async () => {}),
    resetSimulation: vi.fn(),
    checkpoint: vi.fn(async () => {}),
    renameProject: vi.fn(async () => {}),
  };
}

function LocalHostProbe({
  projectState,
  keyboardShortcutsEnabled,
}: {
  projectState: ElectronicsWorkbenchProjectHost;
  keyboardShortcutsEnabled?: boolean;
}) {
  workbench = useElectronicsWorkbenchHost('local-robotics', projectState, {
    runtimeInputEventLimit: 1000,
    reportSimulationDiagnostics: false,
    ...(keyboardShortcutsEnabled === undefined ? {} : { keyboardShortcutsEnabled }),
  });
  if (suspendRender) throw suspendRender;
  return null;
}
function deferredController() {
  let resolve!: (controller: typeof ElectronicsLiveSimulationWorkerController) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<typeof ElectronicsLiveSimulationWorkerController>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  vi.mocked(loadSimulationWorkerController).mockReturnValueOnce(promise);
  return { resolve: () => resolve(ElectronicsLiveSimulationWorkerController), reject };
}
async function mount(id = 'clock-project') {
  await act(async () =>
    root.render(createElement(Suspense, { fallback: 'pending' }, createElement(Probe, { id }))),
  );
  expect(workbench.status).toBe('ready');
}
async function tick(milliseconds: number) {
  await act(async () => vi.advanceTimersByTime(milliseconds));
}
// One explicit animation frame per act allows the actual hook/renderer layout
// effects to commit before the next frame. Wall-only ticks intentionally leave
// RAF queued, so pending producer demand cannot masquerade as presented time.
async function frame(milliseconds = 0) {
  if (milliseconds > 0) await tick(milliseconds);
  const callbacks = [...frameCallbacks.values()];
  frameCallbacks.clear();
  await act(async () => {
    for (const callback of callbacks) callback(window.performance.now());
  });
}
async function frames(count: number, milliseconds = 16) {
  for (let index = 0; index < count; index++) await frame(milliseconds);
}
function intervalCallback(): () => void {
  const call = vi.mocked(window.setInterval).mock.calls.find((entry) => entry[1] === 10);
  expect(call).toBeDefined();
  return call![0] as () => void;
}
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
  });
  vi.setSystemTime(0);
  vi.spyOn(window.performance, 'now').mockImplementation(() => Date.now());
  vi.spyOn(window, 'setInterval');
  frameSequence = 0;
  frameCallbacks.clear();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = ++frameSequence;
    frameCallbacks.set(id, callback);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frameCallbacks.delete(id));
  localStorage.clear();
  stoppedTransport.autoReply = true;
  stoppedTransport.unavailable = false;
  stoppedTransport.workers.length = 0;
  vi.stubGlobal('Worker', StoppedWorkerTransport);
  transport.instances.length = 0;
  transport.autoReady = true;
  vi.mocked(reportClientDiagnostic).mockClear();
  vi.mocked(loadSimulationWorkerController)
    .mockReset()
    .mockResolvedValue(ElectronicsLiveSimulationWorkerController);
  renders = 0;
  headerMounted = false;
  suspendRender = null;
  onLayoutCommit = null;
  openedDocument = initial;
  vi.spyOn(api, 'me').mockResolvedValue({
    ok: true,
    status: 200,
    data: { authenticated: true, user: { id: 'clock-pupil' } },
  } as Awaited<ReturnType<typeof api.me>>);
  vi.spyOn(api, 'openProject').mockImplementation(
    async (id) =>
      ({
        ok: true,
        status: 200,
        data: {
          project: {
            id,
            moduleKey: 'electronics',
            title: id,
            scope: 'personal',
            classroomId: null,
            status: 'active',
          } as Project,
          draft: { projectId: id, document: openedDocument, revision: 1, updatedAt: '' },
          versions: [],
          result: null,
        },
      }) as Awaited<ReturnType<typeof api.openProject>>,
  );
  vi.spyOn(api, 'saveDraft');
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('stopped preflight in the actual React workbench lifecycle', () => {
  const invalidSource = 'void setup() { pinMode(13, OUTPUT);';
  const validSource = 'void setup(){}void loop(){delay(77);}';
  const sourceDocument = (source: string) =>
    normalizeLoadedDocument({
      ...initial,
      components: initial.components.map((component) =>
        component.id === 'uno'
          ? {
              ...component,
              pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1'],
              stateProperties: { arduinoSource: source, arduinoWorkspace: '' },
            }
          : { ...component, pinIds: ['throw-left', 'common', 'throw-right'] },
      ),
    });
  const opened = (id: string, document: SchematicDocument, result: SolveResult | null = null) =>
    ({
      ok: true,
      status: 200,
      data: {
        project: {
          id,
          moduleKey: 'electronics',
          title: id,
          scope: 'personal',
          classroomId: null,
          status: 'active',
        } as Project,
        draft: { projectId: id, document, revision: 1, updatedAt: '' },
        versions: [],
        result,
      },
    }) as Awaited<ReturnType<typeof api.openProject>>;

  beforeEach(() => {
    openedDocument = sourceDocument(invalidSource);
    vi.mocked(api.saveDraft).mockImplementation(async (id, document, revision) => ({
      ok: true,
      status: 200,
      data: {
        draft: { projectId: id, document, revision: revision + 1, updatedAt: '' },
        result: calculateSimulationPreflight(document as SchematicDocument, 0),
      },
    }));
  });

  it('masks persisted diagnostics while an Arduino-only edit awaits its current result', async () => {
    stoppedTransport.autoReply = false;
    const persisted = calculateSimulationPreflight(openedDocument, 0);
    expect(persisted.status).toBe('invalid');
    expect(persisted.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'arduino_program_compile_error', componentIds: ['uno'] }),
    );
    vi.mocked(api.openProject).mockResolvedValueOnce(
      opened('clock-project', openedDocument, persisted),
    );
    await mount();
    expect(workbench.errorDiagnosticComponentIds.size).toBe(0);
    await act(async () => stoppedWorker().reply());
    expect(workbench.errorDiagnosticComponentIds.has('uno')).toBe(true);
    const beforeDigest = simulationInputDigest(workbench.document!);
    const active = stoppedWorker();
    const session = active.requests[0]!.projectSessionId;

    await act(async () => workbench.updateArduinoProgram('uno', { arduinoSource: validSource }));
    expect(simulationInputDigest(workbench.document!)).toBe(beforeDigest);
    expect(workbench.result?.status).toBe('invalid');
    expect(workbench.errorDiagnosticComponentIds.size).toBe(0);
    expect(workbench.diagnosticsByComponent.size).toBe(0);
    expect(active.requests).toHaveLength(2);
    expect(active.requests[1]!.projectSessionId).toBe(session);
    await act(async () => active.reply());
    expect(
      workbench.errorDiagnosticComponentIds.has('uno'),
      JSON.stringify([...workbench.diagnosticsByComponent]),
    ).toBe(false);
    expect(workbench.simulationMessage).toBeNull();
  });

  it('hides the previous document while the next project is loading and rejects its late response', async () => {
    stoppedTransport.autoReply = false;
    await mount('project-a');
    const previous = stoppedWorker();
    let finish!: (response: Awaited<ReturnType<typeof api.openProject>>) => void;
    vi.mocked(api.openProject).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await act(async () =>
      root.render(
        createElement(Suspense, { fallback: 'pending' }, createElement(Probe, { id: 'project-b' })),
      ),
    );
    expect(workbench.status).toBe('loading');
    expect(workbench.document).toBeNull();
    expect(previous.terminated).toBe(true);
    expect(workbench.diagnosticsByComponent.size).toBe(0);
    await act(async () => previous.lateReply());
    expect(workbench.status).toBe('loading');
    expect(workbench.document).toBeNull();
    expect(workbench.errorDiagnosticComponentIds.size).toBe(0);

    await act(async () => finish(opened('project-b', sourceDocument(validSource))));
    expect(workbench.status).toBe('ready');
    const current = stoppedWorker();
    expect(current).not.toBe(previous);
    expect(current.requests).toHaveLength(1);
    await act(async () => current.reply());
    expect(
      workbench.errorDiagnosticComponentIds.has('uno'),
      JSON.stringify([...workbench.diagnosticsByComponent]),
    ).toBe(false);
    expect(workbench.simulationMessage).toBeNull();
  });

  it('uses a new session after project A to B to A even for the same input', async () => {
    stoppedTransport.autoReply = false;
    await mount('project-a');
    const oldA = stoppedWorker();
    await mount('project-b');
    const oldB = stoppedWorker();
    await mount('project-a');
    const currentA = stoppedWorker();
    expect(currentA.requests[0]!.projectSessionId).not.toBe(oldA.requests[0]!.projectSessionId);
    expect(currentA.requests[0]!.document).toEqual(oldA.requests[0]!.document);
    expect(oldA.terminated).toBe(true);
    expect(oldB.terminated).toBe(true);
    await act(async () => {
      oldA.lateReply();
      oldB.lateReply();
    });
    expect(workbench.errorDiagnosticComponentIds.size).toBe(0);
    expect(workbench.simulationMessage).toBeNull();
    await act(async () => currentA.reply());
    expect(workbench.errorDiagnosticComponentIds.has('uno')).toBe(true);
  });

  it('recreates a stopped session after StrictMode cleanup and rejects the first setup callback', async () => {
    stoppedTransport.autoReply = false;
    const document = sourceDocument(invalidSource);
    const projectState: ElectronicsWorkbenchProjectHost = {
      ...localProjectHost(),
      document,
      getCurrentDocument: () => document,
      simulationRunning: false,
      simulationStatus: 'stopped',
    };
    await act(async () =>
      root.render(createElement(StrictMode, null, createElement(LocalHostProbe, { projectState }))),
    );
    expect(stoppedTransport.workers).toHaveLength(2);
    const [old, current] = stoppedTransport.workers;
    expect(old!.terminated).toBe(true);
    expect(current!.requests[0]!.projectSessionId).not.toBe(old!.requests[0]!.projectSessionId);
    await act(async () => old!.lateReply());
    expect(workbench.errorDiagnosticComponentIds.size).toBe(0);
    await act(async () => current!.reply());
    expect(workbench.errorDiagnosticComponentIds.has('uno')).toBe(true);
  });

  for (const outcome of ['commit', 'abort'] as const) {
    it(`sends a suspended source edit only if it commits (${outcome})`, async () => {
      await mount();
      const active = stoppedWorker();
      const oldSource = host.querySelector('output')!.getAttribute('data-source');
      const pendingSource = 'void setup(){}void loop(){delay(999);}';
      let resume!: () => void;
      await act(async () =>
        startTransition(() => {
          suspendRender = new Promise<void>((resolve) => {
            resume = resolve;
          });
          workbench.updateArduinoProgram('uno', { arduinoSource: pendingSource });
        }),
      );
      expect(host.querySelector('output')!.getAttribute('data-source')).toBe(oldSource);
      expect(active.requests).toHaveLength(1);
      await act(async () => {
        suspendRender = null;
        if (outcome === 'abort')
          workbench.updateArduinoProgram('uno', { arduinoSource: validSource });
        resume();
      });
      expect(stoppedWorker()).toBe(active);
      expect(active.requests).toHaveLength(2);
      const sentSource = active.requests[1]!.document.components.find(
        (component) => component.id === 'uno',
      )!.stateProperties!.arduinoSource;
      expect(sentSource).toBe(outcome === 'commit' ? pendingSource : validSource);
      expect(host.querySelector('output')!.getAttribute('data-source')).toBe(sentSource);
      if (outcome === 'abort')
        expect(
          active.requests.some(
            (request) =>
              request.document.components[0]!.stateProperties!.arduinoSource === pendingSource,
          ),
        ).toBe(false);
    });
  }

  it('rejects stopped callbacks across rapid Start/Stop cycles and after unmount', async () => {
    stoppedTransport.autoReply = false;
    await mount();
    const stale: StoppedWorkerTransport[] = [];
    for (let cycle = 0; cycle < 2; cycle += 1) {
      stale.push(stoppedWorker());
      await act(async () => workbench.toggleSimulation());
      expect(workbench.simulationRunning).toBe(true);
      expect(stale.at(-1)!.terminated).toBe(true);
      await act(async () => workbench.toggleSimulation());
      expect(workbench.simulationRunning).toBe(false);
    }
    const current = stoppedWorker();
    await act(async () => stale.forEach((previous) => previous.lateReply()));
    expect(workbench.errorDiagnosticComponentIds.size).toBe(0);
    expect(workbench.simulationMessage).toBeNull();
    await act(async () => current.reply());
    expect(workbench.errorDiagnosticComponentIds.has('uno')).toBe(true);
    await act(async () => root.render(null));
    expect(current.terminated).toBe(true);
    const before = renders;
    await act(async () => current.lateReply());
    expect(renders).toBe(before);
  });

  it('reports an unavailable stopped Worker as a technical error without physical diagnostics', async () => {
    stoppedTransport.unavailable = true;
    headerMounted = true;
    await mount();
    expect(workbench.simulationMessage).toMatchObject({
      category: 'technical',
      code: 'worker-start',
    });
    expect(workbench.simulationRunning).toBe(false);
    expect(workbench.errorDiagnosticComponentIds.size).toBe(0);
    expect(stoppedTransport.workers).toHaveLength(0);
    expect(api.saveDraft).not.toHaveBeenCalled();
    const message = host.querySelector('[role="status"][data-simulation-code="worker-start"]');
    expect(message?.getAttribute('data-simulation-category')).toBe('technical');
    expect(message?.textContent).toContain('Не удалось запустить вычислительный модуль.');
    expect(
      host.querySelector('[data-simulation-status]')?.getAttribute('data-simulation-status'),
    ).toBe('stopped');
  });

  it('keeps ready state, session and accepted cache through ordinary autosave status changes', async () => {
    await mount();
    expect(workbench.saveStatus).toBe('saved');
    await act(async () => workbench.updateArduinoProgram('uno', { arduinoSource: validSource }));
    const active = stoppedWorker();
    expect(active.requests).toHaveLength(2);
    const session = active.requests[1]!.projectSessionId;
    let finish!: () => void;
    vi.mocked(api.saveDraft).mockImplementationOnce(
      (id, document, revision) =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              ok: true,
              status: 200,
              data: {
                draft: { projectId: id, document, revision: revision + 1, updatedAt: '' },
                result: calculateSimulationPreflight(document as SchematicDocument, 0),
              },
            });
        }),
    );
    await tick(AUTOSAVE_INTERVAL_MS);
    expect(api.saveDraft).toHaveBeenCalledOnce();
    expect(workbench.saveStatus).toBe('saving');
    expect(workbench.status).toBe('ready');
    expect(stoppedWorker()).toBe(active);
    expect(active.requests).toHaveLength(2);
    await act(async () => finish());
    expect(workbench.saveStatus).toBe('saved');
    expect(workbench.status).toBe('ready');
    expect(active.requests[1]!.projectSessionId).toBe(session);
    expect(active.requests).toHaveLength(2);
    await act(async () => workbench.undo());
    expect(workbench.errorDiagnosticComponentIds.has('uno')).toBe(true);
    await act(async () => workbench.redo());
    expect(workbench.errorDiagnosticComponentIds.has('uno')).toBe(false);
    expect(stoppedWorker()).toBe(active);
    expect(active.requests).toHaveLength(2);
  });
});

describe('shared workbench with a local project host', () => {
  it('shares the stopped calculation and only warms the latest ready document', async () => {
    const project = localProjectHost();
    const makeDocument = (ledColour: 'red' | 'green'): SchematicDocument => ({
      ...initial,
      components: [
        ...initial.components,
        {
          id: 'led',
          kind: 'led',
          componentTypeId: 'led-5mm',
          value: 2,
          position: { x: 200, y: 0 },
          pinIds: ['anode', 'cathode'],
          stateProperties: { ledColour },
        },
      ],
    });
    const diagnostic = {
      code: 'component_overload',
      severity: 'warning' as const,
      message: 'Проверьте нагрузку светодиода',
      componentIds: ['led'],
    };
    // Preserve the actual digest, topology and model identity required by the Worker.
    const realPreflight = liveSimulation.calculateSimulationPreflight;
    const calculate = vi
      .spyOn(liveSimulation, 'calculateSimulationPreflight')
      .mockImplementation((document, time) => ({
        ...realPreflight(document, time),
        diagnostics: [diagnostic],
        components: [
          {
            componentId: 'led',
            brightness: 42,
            lit: true,
            current: 0.01,
            voltageDrop: 2,
            terminalVoltages: { anode: 2, cathode: 0 },
          },
        ],
      }));
    const warm = vi.spyOn(productionAssets, 'warmProductionAsset').mockImplementation(() => {});
    const render = async (document: SchematicDocument, running = false) =>
      act(async () =>
        root.render(
          createElement(LocalHostProbe, {
            projectState: {
              ...project,
              document,
              getCurrentDocument: () => document,
              simulationRunning: running,
              simulationStatus: running ? 'running' : 'stopped',
            },
          }),
        ),
      );

    await render(makeDocument('red'));
    expect(calculate).toHaveBeenCalledTimes(1);
    expect(workbench.diagnosticsByComponent.get('led')).toEqual([diagnostic]);
    await tick(119);

    const latest = makeDocument('green');
    await render(latest);
    await tick(119);
    expect(calculate).toHaveBeenCalledTimes(2);
    expect(warm).not.toHaveBeenCalled();
    await tick(1);
    expect(calculate).toHaveBeenCalledTimes(2);
    expect(warm).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/led_green_i042\.svg$/));

    await render(makeDocument('red'));
    expect(workbench.diagnosticsByComponent.get('led')).toEqual([diagnostic]);
    expect(calculate).toHaveBeenCalledTimes(2);
    expect(stoppedWorker().requests).toHaveLength(2);
    await render(latest, true);
    await tick(120);
    expect(calculate).toHaveBeenCalledTimes(2);
    expect(warm).toHaveBeenCalledTimes(1);

    // Stopping starts a new session. The old cache must not supply its result.
    await render(latest);
    expect(calculate).toHaveBeenCalledTimes(3);
    expect(stoppedWorker().requests).toHaveLength(1);
    await tick(120);
    expect(warm).toHaveBeenCalledTimes(2);
    expect(warm).toHaveBeenLastCalledWith(expect.stringMatching(/led_green_i042\.svg$/));
  });

  it('scopes shortcuts to the embedded editing page and restores the legacy default exactly once', async () => {
    const projectState = {
      ...localProjectHost(),
      simulationRunning: false,
      simulationStatus: 'stopped' as const,
    };
    const key = (code: string, ctrlKey = false) =>
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code,
          key: code === 'Delete' ? 'Delete' : code,
          ctrlKey,
          bubbles: true,
          cancelable: true,
        }),
      );
    await act(async () =>
      root.render(createElement(LocalHostProbe, { projectState, keyboardShortcutsEnabled: false })),
    );
    act(() => workbench.selectComponent('uno', false));
    act(() => {
      key('ArrowRight');
      key('Delete');
      key('KeyV', true);
      key('KeyZ', true);
      key('Enter', true);
    });
    expect(projectState.commitDocument).not.toHaveBeenCalled();
    expect(projectState.undo).not.toHaveBeenCalled();
    expect(projectState.toggleSimulation).not.toHaveBeenCalled();
    for (let cycle = 0; cycle < 2; cycle += 1) {
      await act(async () => root.render(createElement(LocalHostProbe, { projectState })));
      act(() => key('ArrowRight'));
      expect(projectState.commitDocument).toHaveBeenCalledTimes(cycle + 1);
      await act(async () =>
        root.render(
          createElement(LocalHostProbe, { projectState, keyboardShortcutsEnabled: false }),
        ),
      );
      act(() => key('ArrowRight'));
      expect(projectState.commitDocument).toHaveBeenCalledTimes(cycle + 1);
    }
  });

  it('never restarts the Worker generation when only keyboard scope changes', async () => {
    const projectState = localProjectHost();
    await act(async () =>
      root.render(createElement(LocalHostProbe, { projectState, keyboardShortcutsEnabled: true })),
    );
    const active = worker();
    expect(active.start).toHaveBeenCalledOnce();
    const stopped = active.stop.mock.calls.length;
    for (const enabled of [false, true, false, true])
      await act(async () =>
        root.render(
          createElement(LocalHostProbe, { projectState, keyboardShortcutsEnabled: enabled }),
        ),
      );
    expect(worker()).toBe(active);
    expect(active.start).toHaveBeenCalledOnce();
    expect(active.stop).toHaveBeenCalledTimes(stopped);
    expect(active.restart).not.toHaveBeenCalled();
  });

  it('updates embedded Serial subscribers before a frame and skips identical TX', async () => {
    const projectState = localProjectHost();
    await act(async () => root.render(createElement(LocalHostProbe, { projectState })));
    const before = workbench;
    const active = worker();
    const publish = () =>
      act(async () =>
        active.callbacks!.onSerialProjection!([
          {
            componentId: 'uno',
            begun: true,
            baudRate: 9600,
            rxPendingBytes: 0,
            tx: [{ sequence: 0, atMicroseconds: 1, text: 'ready' }],
          },
        ]),
      );
    await publish();
    expect(workbench).not.toBe(before);
    expect(workbench.arduinoSerialByBoard.uno?.tx[0]?.text).toBe('ready');
    const printed = workbench;
    await publish();
    expect(workbench).toBe(printed);
    await act(async () => active.callbacks!.onSerialProjection!([]));
    expect(workbench).not.toBe(printed);
    expect(workbench.arduinoSerialByBoard).toEqual({});
    expect(active.restart).not.toHaveBeenCalled();
  });

  it('keeps a local failure visible and resets the host without scheduling backend diagnostics', async () => {
    const projectState = localProjectHost();
    await act(async () => root.render(createElement(LocalHostProbe, { projectState })));
    await act(async () =>
      worker().callbacks!.onFailure(
        new SimulationFailure('runtime', 'arduino_execution_failed', 'Недопустимая команда'),
      ),
    );
    expect(projectState.resetSimulation).toHaveBeenCalledOnce();
    expect(workbench.simulationMessage).toMatchObject({
      code: 'arduino_execution_failed',
      text: 'Исполнение программы остановлено: Недопустимая команда',
    });
    expect(reportClientDiagnostic).not.toHaveBeenCalled();
    expect(api.saveDraft).not.toHaveBeenCalled();
  });

  it('sends only a runtime sensor override without document, history or server persistence edits', async () => {
    const projectState = localProjectHost();
    const original = JSON.stringify(projectState.document);
    await act(async () => root.render(createElement(LocalHostProbe, { projectState })));
    expect(api.me).not.toHaveBeenCalled();
    expect(api.openProject).not.toHaveBeenCalled();
    expect(worker().callbacks?.inputEventLimit).toBe(1000);
    worker().update.mockClear();
    const distanceSetter = workbench.setRuntimeSensorDistance;
    await act(async () => {
      expect(workbench.setRuntimeSensorDistance('sonar', 0.25)).toBe(true);
    });
    expect(worker().update).toHaveBeenCalledOnce();
    expect(
      worker().update.mock.calls[0]![0].components.find(
        (component: { id: string }) => component.id === 'sonar',
      ).stateProperties.distanceMeters,
    ).toBe(0.25);
    expect(JSON.stringify(projectState.document)).toBe(original);
    expect(projectState.getCurrentDocument()).toBe(projectState.document);
    expect(projectState.commitDocument).not.toHaveBeenCalled();
    expect(workbench.documentMutationEpoch()).toBe(0);
    expect(api.saveDraft).not.toHaveBeenCalled();
    expect(workbench.setRuntimeSensorDistance).toBe(distanceSetter);
    worker().update.mockClear();
    await act(async () => {
      expect(workbench.setRuntimeSensorDistance('sonar', 0.25)).toBe(true);
    });
    expect(worker().update).not.toHaveBeenCalled();
    const starts = worker().start.mock.calls.length;
    await act(async () =>
      root.render(
        createElement(LocalHostProbe, {
          projectState: { ...projectState, notice: 'Локальный проект' },
        }),
      ),
    );
    expect(worker().start).toHaveBeenCalledTimes(starts);
    await act(async () =>
      root.render(
        createElement(LocalHostProbe, {
          projectState: { ...projectState, simulationRunning: false, simulationStatus: 'stopped' },
        }),
      ),
    );
    await act(async () => {
      expect(distanceSetter('sonar', 0.1)).toBe(false);
    });
    expect(projectState.commitDocument).not.toHaveBeenCalled();
  });

  it('rejects invalid sensors, range and exhausted budget, and ignores stale callbacks after Stop', async () => {
    const projectState = localProjectHost();
    await act(async () => root.render(createElement(LocalHostProbe, { projectState })));
    worker().update.mockClear();
    await act(async () => {
      for (const value of [-1, 0, 0.019, 4.001, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(workbench.setRuntimeSensorDistance('sonar', value)).toBe(false);
        expect(
          workbench.setRuntimeHcSr04EnvironmentSample('sonar', {
            kind: 'echo',
            distanceMeters: value,
          }),
        ).toBe(false);
      }
      for (const sample of [null, { kind: 'unknown' }, { kind: 'echo', distanceMeters: '1' }])
        expect(
          workbench.setRuntimeHcSr04EnvironmentSample(
            'sonar',
            sample as unknown as ElectronicsHcSr04EnvironmentSample,
          ),
        ).toBe(false);
      expect(workbench.setRuntimeSensorDistance('missing', 0.5)).toBe(false);
      expect(workbench.setRuntimeSensorDistance('uno', 0.5)).toBe(false);
      expect(workbench.setRuntimeHcSr04EnvironmentSample('missing', { kind: 'no-echo' })).toBe(
        false,
      );
      expect(workbench.setRuntimeHcSr04EnvironmentSample('uno', { kind: 'no-echo' })).toBe(false);
    });
    expect(worker().update).not.toHaveBeenCalled();
    const callbacks = worker().callbacks!;
    const exhausted = {
      limit: 1000,
      admitted: 1000,
      accepted: 998,
      pending: 1,
      inFlight: 1,
      exhausted: true,
    };
    await act(async () => callbacks.onInputBudget?.(exhausted));
    expect(workbench.runtimeInputBudget).toEqual(exhausted);
    expect(workbench.setRuntimeSensorDistance('sonar', 0.25)).toBe(false);
    expect(workbench.setRuntimeHcSr04EnvironmentSample('sonar', { kind: 'no-echo' })).toBe(false);
    await act(async () =>
      root.render(
        createElement(LocalHostProbe, {
          projectState: { ...projectState, simulationRunning: false, simulationStatus: 'stopped' },
        }),
      ),
    );
    expect(workbench.setRuntimeSensorDistance('sonar', 0.25)).toBe(false);
    expect(workbench.setRuntimeHcSr04EnvironmentSample('sonar', { kind: 'no-echo' })).toBe(false);
    await act(async () =>
      callbacks.onInputBudget?.({
        ...exhausted,
        admitted: 1,
        accepted: 1,
        pending: 0,
        inFlight: 0,
        exhausted: false,
      }),
    );
    expect(workbench.runtimeInputBudget).toEqual(exhausted);
    await act(async () => root.render(createElement(LocalHostProbe, { projectState })));
    expect(workbench.runtimeInputBudget).toBeNull();
    expect(projectState.commitDocument).not.toHaveBeenCalled();
    expect(api.saveDraft).not.toHaveBeenCalled();
  });

  it('applies HC environment samples atomically only to runtime and lets the numeric setter restore reflection', async () => {
    const projectState = localProjectHost();
    const original = JSON.stringify(projectState.document);
    await act(async () => root.render(createElement(LocalHostProbe, { projectState })));
    const setter = workbench.setRuntimeHcSr04EnvironmentSample;
    worker().update.mockClear();
    await act(async () => {
      expect(setter('sonar', { kind: 'echo', distanceMeters: 0.5 })).toBe(true);
    });
    expect(worker().update).not.toHaveBeenCalled();
    await act(async () => {
      expect(setter('sonar', { kind: 'no-echo' })).toBe(true);
    });
    expect(worker().update).toHaveBeenCalledOnce();
    const sonarProperties = () =>
      worker()
        .update.mock.calls.at(-1)![0]
        .components.find((component: { id: string }) => component.id === 'sonar').stateProperties;
    expect(sonarProperties()).toMatchObject({ distanceMeters: 0.5, echoAvailable: false });
    worker().update.mockClear();
    await act(async () => {
      expect(setter('sonar', { kind: 'no-echo' })).toBe(true);
    });
    expect(worker().update).not.toHaveBeenCalled();
    await act(async () => {
      expect(setter('sonar', { kind: 'echo', distanceMeters: 0.75 })).toBe(true);
    });
    expect(worker().update).toHaveBeenCalledOnce();
    expect(sonarProperties()).toMatchObject({ distanceMeters: 0.75, echoAvailable: true });
    await act(async () => {
      expect(setter('sonar', { kind: 'no-echo' })).toBe(true);
    });
    worker().update.mockClear();
    await act(async () => {
      expect(workbench.setRuntimeSensorDistance('sonar', 0.75)).toBe(true);
    });
    expect(worker().update).toHaveBeenCalledOnce();
    expect(sonarProperties()).toMatchObject({ distanceMeters: 0.75, echoAvailable: true });
    expect(workbench.setRuntimeHcSr04EnvironmentSample).toBe(setter);
    worker().update.mockClear();
    await act(async () => {
      expect(setter('sonar', { kind: 'no-echo' })).toBe(true);
      expect(setter('sonar', { kind: 'echo', distanceMeters: 0.75 })).toBe(true);
    });
    expect(worker().update).toHaveBeenCalledOnce();
    expect(sonarProperties()).toMatchObject({ distanceMeters: 0.75, echoAvailable: true });
    expect(JSON.stringify(projectState.document)).toBe(original);
    expect(projectState.getCurrentDocument()).toBe(projectState.document);
    expect(projectState.commitDocument).not.toHaveBeenCalled();
    expect(workbench.documentMutationEpoch()).toBe(0);
    expect(api.saveDraft).not.toHaveBeenCalled();
    await act(async () =>
      root.render(
        createElement(LocalHostProbe, {
          projectState: { ...projectState, simulationRunning: false, simulationStatus: 'stopped' },
        }),
      ),
    );
    expect(setter('sonar', { kind: 'no-echo' })).toBe(false);
  });
});

describe('mounted workbench host demand clock', () => {
  it('does not backdate a paced event-history demand when accepted input work is ahead of display', async () => {
    transport.autoReady = false;
    await mount();
    await act(async () => {
      await workbench.toggleSimulation();
    });
    const worker = transport.instances[0]!;
    await act(async () => {
      worker.callbacks!.onInitialReady?.(0);
      worker.callbacks!.onCommittedHorizon?.(0);
      worker.callbacks!.onResult(
        ready,
        { profile: 'ordinary-led-held-v1', fromMicroseconds: 0, toMicroseconds: 0, components: [] },
        'electrothermal-events-v2',
      );
    });
    await frame(0);
    worker.committedHorizonMicroseconds = 100000;
    await act(async () => {
      worker.callbacks!.onCommittedHorizon?.(100000);
      worker.callbacks!.onResult(
        { ...ready },
        {
          profile: 'ordinary-led-held-v1',
          fromMicroseconds: 0,
          toMicroseconds: 100000,
          components: [],
        },
        'electrothermal-events-v2',
      );
      workbench.setSimulationRate(0.1);
    });
    await tick(10);
    expect(worker.update.mock.calls.at(-1)?.[1]).toBe(100000);
  });
  it.each(['dc-inputs-v1', 'rc-inputs-v2', 'electrothermal-v1'] as const)(
    'paces and pauses actual generic %s host demand without inventing observations',
    async (profile) => {
      transport.autoReady = false;
      await mount();
      await act(async () => {
        await workbench.toggleSimulation();
      });
      const worker = transport.instances[0]!;
      await act(async () => {
        worker.callbacks!.onInitialReady?.(0);
        worker.callbacks!.onCommittedHorizon?.(0);
        worker.callbacks!.onResult(ready, undefined, profile);
      });
      await frame(0);
      await act(async () => workbench.setSimulationRate(0.1));
      await tick(100);
      expect(worker.update.mock.calls.at(-1)?.[1]).toBe(10000);
      expect(workbench.simulationTimeMs).toBe(0);
      worker.committedHorizonMicroseconds = 10000;
      await act(async () => {
        worker.callbacks!.onCommittedHorizon?.(10000);
        worker.callbacks!.onResult({ ...ready }, undefined, profile);
      });
      await frame(0);
      expect(workbench.simulationTimeMs).toBe(10);
      await act(async () => workbench.setSimulationRate(0));
      expect(worker.setPaused).toHaveBeenLastCalledWith(true);
      const calls = worker.update.mock.calls.length;
      await tick(5000);
      expect(worker.update).toHaveBeenCalledTimes(calls);
      expect(workbench.simulationTimeMs).toBe(10);
      await act(async () => workbench.setSimulationRate(0.1));
      await tick(100);
      expect(worker.update.mock.calls.at(-1)?.[1]).toBe(20000);
      expect(worker.start).toHaveBeenCalledTimes(1);
      expect(workbench.simulationTimeMs).toBe(10);
    },
  );

  it('restores normal demand from a real motor clock profile while publishing only actual ready frames', async () => {
    transport.autoReady = false;
    const motor: SchematicDocument = {
      ...initial,
      components: [
        { id: 'source', kind: 'source', value: 23, position: { x: 0, y: 0 } },
        {
          id: 'motor',
          kind: 'visual',
          componentTypeId: 'dc-motor',
          value: 6,
          position: { x: 100, y: 0 },
          pinIds: ['positive', 'negative'],
        },
      ],
      connections: [
        {
          id: 'positive',
          from: { componentId: 'source', terminal: 'a' },
          to: { componentId: 'motor', terminal: 'positive' },
        },
        {
          id: 'negative',
          from: { componentId: 'motor', terminal: 'negative' },
          to: { componentId: 'source', terminal: 'b' },
        },
      ],
    };
    openedDocument = motor;
    await mount();
    await act(async () => workbench.toggleSimulation());
    await tick(100);
    // Canonical document normalization may queue an input-intent update at H0.
    // No positive model-time demand is allowed before the actual initial frame.
    expect(worker().update.mock.calls.every((call) => call[1] === 0)).toBe(true);
    expect(workbench.simulationTimeMs).toBe(0);
    const actualAdvance = async (horizon: number, state = resetElectronicsTimedState()) => {
      const response = await evaluateSimulationWorkerRequestBatched(
        {
          kind: 'advance',
          protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
          engineRevision: ELECTRONICS_SIMULATION_ENGINE_REVISION,
          requestId: `normal-motor-${horizon}`,
          generationId: 1,
          projectSessionId: 'clock-project',
          document: motor,
          requestedHorizonMicroseconds: horizon,
          state,
        },
        () => true,
        // Only the cooperative yield is deterministic; the real engine computes
        // both endpoints. This test does not measure physical throughput or paint.
        () => Promise.resolve(),
      );
      if (!response || !response.ok || response.kind !== 'advance')
        throw new Error(`Expected real motor response: ${JSON.stringify(response)}`);
      expect(response.advance.executionStatus, JSON.stringify(response.advance.diagnostics)).toBe(
        'ready',
      );
      expect(response.advance.result?.solved).toBe(true);
      expect(response.advance.result?.quality?.passed).toBe(true);
      expect(response.advance.ledTemporal).toBeUndefined();
      expect(response.advance.state.continuation?.clockProfileId).toBe('electrothermal-v1');
      return response.advance;
    };
    const initialFrame = await actualAdvance(0);
    await act(async () => {
      worker().callbacks!.onInitialReady!(0);
      worker().callbacks!.onCommittedHorizon!(0);
      worker().callbacks!.onResult(
        initialFrame.result!,
        undefined,
        initialFrame.state.continuation!.clockProfileId,
      );
    });
    await frame();
    const before = renders;
    worker().update.mockClear();
    await tick(100);
    expect(worker().update.mock.calls.map((call) => call[1])).toEqual([
      10_000, 20_000, 30_000, 40_000, 50_000, 60_000, 70_000, 80_000, 90_000, 100_000,
    ]);
    expect(renders).toBe(before);
    expect(workbench.simulationTimeMs).toBe(0);
    expect(workbench.result).toBe(initialFrame.result);
    const next = await actualAdvance(100_000, initialFrame.state);
    expect(next.committedHorizonMicroseconds).toBe(100_000);
    const canonical = JSON.parse(next.state.continuation!.serializedState);
    expect(canonical.physicalState.motors[0].simulationTimeSeconds).toBeGreaterThan(0);
    expect(canonical.physicalState.motors[0].motorAngularVelocityRadPerSecond).toBeGreaterThan(0);
    await act(async () => {
      worker().callbacks!.onCommittedHorizon!(next.committedHorizonMicroseconds);
      worker().callbacks!.onResult(
        next.result!,
        undefined,
        next.state.continuation!.clockProfileId,
      );
    });
    expect(workbench.result).toBe(initialFrame.result);
    expect(workbench.simulationTimeMs).toBe(0);
    await frame();
    expect(workbench.result).toBe(next.result);
    expect(workbench.simulationTimeMs).toBe(100);
    expect(api.saveDraft).not.toHaveBeenCalled();
  });

  it.each([
    ['standard', undefined, 5_000],
    ['school', 'school', 10_000],
  ] as const)(
    'enforces the %s cold-start budget before the first accepted Worker result',
    async (_label, profile, budgetMs) => {
      vi.stubEnv('VITE_ASA_ELECTRONICS_STARTUP_PROFILE', profile);
      const loading = deferredController();
      await mount();
      await act(async () => workbench.toggleSimulation());
      await frame();
      expect(workbench.simulationStatus).toBe('starting');
      expect(workbench.simulationTimeMs).toBe(0);
      await tick(budgetMs - 1);
      expect(workbench.simulationRunning).toBe(true);
      expect(workbench.simulationStatus).toBe('starting');
      await tick(1);
      expect(workbench.simulationRunning).toBe(false);
      expect(workbench.simulationMessage?.code).toBe('startup-timeout');
      expect(workbench.simulationMessage?.text).toContain(`${budgetMs / 1000} секунд`);
      expect(workbench.simulationTimeMs).toBe(0);
      // A late dynamic import cannot resurrect the timed-out generation.
      await act(async () => loading.resolve());
      expect(transport.instances).toHaveLength(0);
    },
  );

  it('cancels the cold-start deadline on first accepted H0 and never charges it to model time', async () => {
    transport.autoReady = false;
    const loading = deferredController();
    await mount();
    await act(async () => workbench.toggleSimulation());
    await frame();
    await tick(4_999);
    await act(async () => loading.resolve());
    const instance = worker();
    await act(async () => {
      instance.callbacks!.onInitialReady?.(0);
      instance.callbacks!.onCommittedHorizon?.(0);
      instance.callbacks!.onResult(ready, undefined, 'dc-inputs-v1');
    });
    expect(workbench.simulationRunning).toBe(true);
    expect(workbench.simulationStatus).not.toBe('starting');
    expect(workbench.simulationTimeMs).toBe(0);
    await tick(200);
    expect(workbench.simulationMessage?.code).not.toBe('startup-timeout');
    expect(workbench.simulationRunning).toBe(true);
  });

  it('cancels the cold-start deadline on Stop before a lazy Worker import resolves', async () => {
    const loading = deferredController();
    await mount();
    await act(async () => workbench.toggleSimulation());
    await frame();
    await act(async () => workbench.toggleSimulation());
    await tick(6_000);
    expect(workbench.simulationRunning).toBe(false);
    expect(workbench.simulationMessage?.code).not.toBe('startup-timeout');
    await act(async () => loading.resolve());
    expect(transport.instances).toHaveLength(0);
  });

  it('gives a restarted Arduino generation a fresh preparation budget', async () => {
    transport.autoReady = false;
    await mount();
    await act(async () => workbench.toggleSimulation());
    const instance = worker();
    await act(async () => {
      instance.callbacks!.onInitialReady?.(0);
      instance.callbacks!.onCommittedHorizon?.(0);
      instance.callbacks!.onResult(ready, undefined, 'dc-inputs-v1');
    });
    await tick(3_000);
    await act(async () => workbench.resetArduinoRuntime('uno'));
    expect(instance.restart).toHaveBeenCalledTimes(1);
    expect(workbench.simulationStatus).toBe('starting');
    await tick(4_999);
    expect(workbench.simulationRunning).toBe(true);
    await tick(1);
    expect(workbench.simulationRunning).toBe(false);
    expect(workbench.simulationMessage?.code).toBe('startup-timeout');
  });

  it('loads only after Start and preserves every pending committed input in order before H0', async () => {
    const loading = deferredController();
    transport.autoReady = false;
    await mount();
    await tick(50);
    expect(loadSimulationWorkerController).not.toHaveBeenCalled();
    expect(transport.instances).toHaveLength(0);
    await act(async () => workbench.toggleSimulation());
    await frame();
    expect(loadSimulationWorkerController).toHaveBeenCalledTimes(1);
    await tick(2000);
    expect(workbench.simulationStatus).toBe('starting');
    expect(workbench.simulationTimeMs).toBe(0);
    expect(transport.instances).toHaveLength(0);
    await act(async () => workbench.toggleComponentState('switch'));
    workbench.sendArduinoSerialRx('uno', 'first');
    const source = 'void setup(){}void loop(){delay(77);}';
    await act(async () => workbench.updateArduinoProgram('uno', { arduinoSource: source }));
    await act(async () => workbench.resetArduinoRuntime('uno'));
    workbench.sendArduinoSerialRx('uno', 'after reset');
    await act(async () => workbench.toggleComponentState('switch'));
    await act(async () => loading.resolve());
    const instance = worker();
    expect(instance.start).toHaveBeenCalledTimes(1);
    expect(instance.start.mock.calls[0]![1].components[1].state).toBe(false);
    const calls = [
      ...instance.update.mock.calls.map((args, i) => ({
        order: instance.update.mock.invocationCallOrder[i]!,
        value: [
          'update',
          args[0].components[1].state,
          args[0].components[0].stateProperties.arduinoSource,
          args[1],
        ],
      })),
      ...instance.sendSerialRx.mock.calls.map((args, i) => ({
        order: instance.sendSerialRx.mock.invocationCallOrder[i]!,
        value: ['serial', ...args],
      })),
      ...instance.restart.mock.calls.map((args, i) => ({
        order: instance.restart.mock.invocationCallOrder[i]!,
        value: [
          'restart',
          args[0].components[1].state,
          args[0].components[0].stateProperties.arduinoSource,
        ],
      })),
    ]
      .sort((a, b) => a.order - b.order)
      .map((call) => call.value);
    expect(calls).toEqual([
      ['update', false, initial.components[0]!.stateProperties!.arduinoSource, 0],
      ['update', true, initial.components[0]!.stateProperties!.arduinoSource, 0],
      ['serial', 'uno', 'first', 0],
      ['update', true, source, 0],
      ['restart', true, source],
      ['serial', 'uno', 'after reset', 0],
      ['update', false, source, 0],
    ]);
    await tick(500);
    expect(workbench.simulationTimeMs).toBe(0);
    await act(async () => {
      instance.callbacks!.onInitialReady!(0);
      instance.callbacks!.onCommittedHorizon!(0);
      instance.callbacks!.onResult(ready, undefined, 'dc-inputs-v1');
    });
    await tick(10);
    expect(instance.update.mock.calls.at(-1)![1]).toBe(10_000);
    expect(api.saveDraft).not.toHaveBeenCalled();
  });

  it('reports a failed capability load and retries on the next Start', async () => {
    const loading = deferredController();
    await mount();
    await act(async () => workbench.toggleSimulation());
    await frame();
    workbench.sendArduinoSerialRx('uno', 'discard failed run');
    await act(async () => loading.reject(new Error('chunk unavailable')));
    expect(workbench.simulationRunning).toBe(false);
    expect(workbench.simulationMessage?.code).toBe('worker-start');
    expect(workbench.result).toBeNull();
    expect(transport.instances).toHaveLength(0);
    await act(async () => workbench.toggleSimulation());
    await frame();
    expect(loadSimulationWorkerController).toHaveBeenCalledTimes(2);
    expect(worker().sendSerialRx).not.toHaveBeenCalled();
    expect(workbench.result).toBe(ready);
    await tick(10);
    expect(worker().update.mock.calls.at(-1)![1]).toBe(10_000);
  });

  for (const outcome of ['resolve', 'reject'] as const) {
    it(`ignores stale load ${outcome} after Stop and a newer Start`, async () => {
      const loading = deferredController();
      await mount();
      await act(async () => workbench.toggleSimulation());
      await frame();
      workbench.sendArduinoSerialRx('uno', 'old run');
      await act(async () => workbench.toggleSimulation());
      await frame();
      expect(workbench.simulationRunning).toBe(false);
      await act(async () => workbench.toggleSimulation());
      await frame();
      const current = worker();
      await act(async () =>
        outcome === 'resolve' ? loading.resolve() : loading.reject(new Error('old failure')),
      );
      expect(transport.instances).toHaveLength(1);
      expect(worker()).toBe(current);
      expect(current.start).toHaveBeenCalledTimes(1);
      expect(current.sendSerialRx).not.toHaveBeenCalled();
      expect(workbench.simulationMessage).toBeNull();
      expect(workbench.result).toBe(ready);
    });
  }

  for (const destination of ['replacement', 'unmount'] as const) {
    it(`discards a pending capability after ${destination}`, async () => {
      const loading = deferredController();
      await mount();
      await act(async () => workbench.toggleSimulation());
      await frame();
      workbench.sendArduinoSerialRx('uno', 'old project');
      if (destination === 'replacement') await mount('replacement');
      else await act(async () => root.render(null));
      await act(async () => loading.resolve());
      expect(transport.instances).toHaveLength(0);
      if (destination === 'replacement') {
        await act(async () => workbench.toggleSimulation());
        await frame();
        expect(worker().start.mock.calls[0]![0]).toBe('replacement');
        expect(worker().sendSerialRx).not.toHaveBeenCalled();
      }
    });
  }

  for (const strict of [false, true]) {
    it(`keeps a pending load across Suspense hide/reveal${strict ? ' with StrictMode' : ''}`, async () => {
      const loading = deferredController();
      transport.autoReady = false;
      const scene = () => {
        const child = createElement(Suspense, { fallback: 'pending' }, createElement(Probe));
        return strict ? createElement(StrictMode, null, child) : child;
      };
      await act(async () => root.render(scene()));
      await act(async () => workbench.toggleSimulation());
      await frame();
      await act(async () => workbench.toggleComponentState('switch'));
      let resume!: () => void;
      await act(async () => {
        suspendRender = new Promise<void>((resolve) => {
          resume = resolve;
        });
        root.render(scene());
      });
      expect(host.textContent).toContain('pending');
      await act(async () => loading.resolve());
      expect(worker().start).toHaveBeenCalledTimes(1);
      expect(worker().update.mock.calls.at(-1)![0].components[1].state).toBe(true);
      await tick(500);
      expect(workbench.simulationTimeMs).toBe(0);
      await act(async () => {
        suspendRender = null;
        resume();
      });
      expect(host.textContent).not.toContain('pending');
      expect(loadSimulationWorkerController).toHaveBeenCalledTimes(1);
      await act(async () => {
        worker().callbacks!.onInitialReady!(0);
        worker().callbacks!.onCommittedHorizon!(0);
        worker().callbacks!.onResult(ready, undefined, 'dc-inputs-v1');
      });
      await tick(10);
      expect(worker().update.mock.calls.at(-1)![1]).toBe(10_000);
    });
  }

  it.each(['schematic', 'bom'] as const)(
    'commits assetless Uno endpoints in actual %s view',
    async (view) => {
      await act(async () => root.render(createElement(Probe, { view })));
      await act(async () => workbench.toggleSimulation());
      await frame();
      await tick(20);
      await act(async () => {
        worker().callbacks!.onCommittedHorizon!(10_000);
        worker().callbacks!.onResult({ ...ready, current: 2 }, undefined, 'dc-inputs-v1');
      });
      await frame();
      expect(workbench.simulationTimeMs).toBe(10);
      expect(workbench.result?.current).toBe(2);
      expect(
        host.querySelector(
          view === 'schematic' ? '.workbench-schematic-view' : '.workbench-bom-view',
        ),
      ).not.toBeNull();
    },
  );

  it.each(['schematic', 'bom'] as const)(
    'retains an in-flight assetless endpoint when switching to %s',
    async (view) => {
      await mount();
      await act(async () => workbench.toggleSimulation());
      await frame();
      await tick(20);
      await act(async () => {
        worker().callbacks!.onCommittedHorizon!(10_000);
        worker().callbacks!.onResult({ ...ready, current: 3 }, undefined, 'dc-inputs-v1');
        root.render(
          createElement(Suspense, { fallback: 'pending' }, createElement(Probe, { view })),
        );
      });
      await frame();
      expect(workbench.simulationTimeMs).toBe(10);
      expect(workbench.result?.current).toBe(3);
      const stale = worker();
      await act(async () => workbench.toggleSimulation());
      await act(async () =>
        stale.callbacks!.onResult({ ...ready, current: 99 }, undefined, 'dc-inputs-v1'),
      );
      await frame();
      expect(workbench.simulationTimeMs).toBe(0);
      expect(workbench.simulationRunning).toBe(false);
      expect(workbench.nativeOpticalPresentation.getSnapshot().committed).toBeNull();
    },
  );

  it('updates the actual Header clock through four complete receipts and RAFs without whole Workbench renders', async () => {
    headerMounted = true;
    await mount();
    await act(async () => workbench.toggleSimulation());
    await frame();
    const before = renders;
    for (let second = 1; second <= 4; second++) {
      await tick(1000);
      await act(async () => {
        worker().callbacks!.onSerialProjection!([]);
        worker().callbacks!.onCommittedHorizon!(second * 1_000_000);
        worker().callbacks!.onResult({ ...ready, current: second }, undefined, 'dc-inputs-v1');
      });
      await frame();
      expect(host.querySelector('.workbench-simulation-time')?.textContent).toContain(
        `00:00:0${second}`,
      );
      expect(workbench.committedSimulationTimeMs).toBe(second * 1000);
    }
    expect(renders - before).toBe(0);
  });

  it.each(['Stop', 'Reset', 'source', 'unmount'] as const)(
    'keeps the actual Header clock safe from queued publication after %s',
    async (change) => {
      headerMounted = true;
      await mount();
      await act(async () => workbench.toggleSimulation());
      await frame();
      await tick(1000);
      await act(async () => {
        worker().callbacks!.onCommittedHorizon!(1_000_000);
        worker().callbacks!.onResult(ready, undefined, 'dc-inputs-v1');
      });
      await frame();
      expect(host.querySelector('.workbench-simulation-time')?.textContent).toContain('00:00:01');
      await tick(1000);
      await act(async () => {
        worker().callbacks!.onCommittedHorizon!(2_000_000);
        worker().callbacks!.onResult(ready, undefined, 'dc-inputs-v1');
      });
      const staleFrames = [...frameCallbacks.values()];
      await act(async () => {
        if (change === 'Stop') workbench.toggleSimulation();
        if (change === 'Reset') workbench.resetArduinoRuntime('uno');
        if (change === 'source')
          workbench.updateArduinoProgram('uno', {
            arduinoSource: 'void setup(){}void loop(){delay(77);}',
          });
        if (change === 'unmount') root.unmount();
      });
      await act(async () => {
        for (const callback of staleFrames) callback(window.performance.now());
      });
      const clock = host.querySelector('.workbench-simulation-time');
      if (change === 'Stop' || change === 'unmount') expect(clock).toBeNull();
      else expect(clock?.textContent).toContain(change === 'source' ? '00:00:01' : '00:00:00');
      expect(workbench.committedSimulationTimeMs).toBe(
        change === 'source' || change === 'unmount' ? 1000 : 0,
      );
    },
  );

  it('dispatches an overdue Arduino wake in the refresh before a busy timer queue', async () => {
    transport.autoReady = false;
    await mount();
    await act(async () => workbench.toggleSimulation());
    const callbacks = worker().callbacks!;
    await act(async () => callbacks.onInitialReady!(0));
    const first = vi.fn();
    const cancel = callbacks.scheduleArduinoWake!(20_001, first);
    expect(cancel).toBeTypeOf('function');
    // Move the host clock without executing the queued timers.
    vi.setSystemTime(20);
    await frame();
    expect(first).not.toHaveBeenCalled();
    vi.setSystemTime(21);
    await frame();
    expect(first).toHaveBeenCalledOnce();
    const second = vi.fn();
    const cancelSecond = callbacks.scheduleArduinoWake!(40_000, second);
    cancel?.();
    vi.setSystemTime(40);
    await frame();
    expect(second).toHaveBeenCalledOnce();
    cancelSecond?.();
    await tick(50);
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
  });

  it('preserves a deadline crossed while arming and cancels a stale wake', async () => {
    transport.autoReady = false;
    await mount();
    await act(async () => workbench.toggleSimulation());
    const callbacks = worker().callbacks!;
    await act(async () => callbacks.onInitialReady!(0));
    const missed = vi.fn();
    vi.setSystemTime(21);
    const cancel = callbacks.scheduleArduinoWake!(20_001, missed);
    expect(cancel).toBeTypeOf('function');
    expect(missed).not.toHaveBeenCalled();
    await tick(1);
    expect(missed).toHaveBeenCalledOnce();
    const stale = vi.fn();
    const cancelStale = callbacks.scheduleArduinoWake!(40_000, stale);
    cancelStale?.();
    vi.setSystemTime(41);
    await frame();
    await tick(30);
    expect(stale).not.toHaveBeenCalled();
    expect(callbacks.scheduleArduinoWake!(50_001, stale)).toBeNull();
  });

  it('uses the zero receipt for the first demand and drops it on Reset', async () => {
    transport.autoReady = false;
    await mount();
    await act(async () => workbench.toggleSimulation());
    await tick(700);
    const callbacks = worker().callbacks!;
    callbacks.onInitialReceipt?.();
    await tick(2);
    expect(callbacks.readHostHorizonMicroseconds!()).toBeNull();
    await act(async () => callbacks.onInitialReady!(0));
    expect(callbacks.readHostHorizonMicroseconds!()).toBe(2000);
    await act(async () => callbacks.onGenerationPending!());
    await tick(500);
    await act(async () => callbacks.onInitialReady!(40_000));
    expect(callbacks.readHostHorizonMicroseconds!()).toBe(40_000);
  });

  it('waits through preflight and H0, then retains elapsed demand across later ready frames', async () => {
    transport.autoReady = false;
    await mount();
    await act(async () => workbench.toggleSimulation());
    await frame();
    worker().update.mockClear();
    await tick(750);
    expect(worker().update).not.toHaveBeenCalled();
    expect(workbench.result).toBeNull();
    // A preflight result or an incomplete/yielded checkpoint cannot start time.
    await act(async () => worker().callbacks!.onSerialProjection!([]));
    await tick(250);
    expect(worker().update).not.toHaveBeenCalled();
    await act(async () => {
      worker().callbacks!.onInitialReady!(0);
      worker().callbacks!.onCommittedHorizon!(0);
      worker().callbacks!.onResult(ready, undefined, 'dc-inputs-v1');
    });
    expect(workbench.result).toBeNull();
    await frame();
    await tick(30);
    expect(worker().update.mock.calls.map((call) => call[1])).toEqual([10_000, 20_000, 30_000]);
    await act(async () => {
      worker().callbacks!.onCommittedHorizon!(10_000);
      worker().callbacks!.onResult({ ...ready, current: 2 }, undefined, 'dc-inputs-v1');
    });
    expect(workbench.result).toBe(ready);
    await frame();
    await tick(20);
    expect(worker().update.mock.calls.at(-1)![1]).toBe(50_000);
    expect(workbench.committedSimulationTimeMs).toBe(10);
    expect(workbench.result?.current).toBe(2);
  });

  it('retains pending controls and Serial, and anchors genuine resets without offset debt', async () => {
    await mount();
    await act(async () => workbench.toggleSimulation());
    await frame();
    await tick(80);
    await act(async () => worker().callbacks!.onGenerationPending!());
    worker().update.mockClear();
    await tick(500);
    expect(worker().update).not.toHaveBeenCalled();
    await act(async () => workbench.toggleComponentState('switch'));
    expect(worker().update.mock.calls.at(-1)![1]).toBe(80_000);
    expect((worker().update.mock.calls.at(-1)![0] as SchematicDocument).components[1]!.state).toBe(
      true,
    );
    workbench.sendArduinoSerialRx('uno', 'queued');
    expect(worker().sendSerialRx).toHaveBeenLastCalledWith('uno', 'queued', 80_000);
    await act(async () => {
      worker().callbacks!.onInitialReady!(80_000);
      worker().callbacks!.onCommittedHorizon!(0);
      worker().callbacks!.onResult(ready, undefined, 'dc-inputs-v1');
    });
    await frame();
    await tick(10);
    expect(worker().update.mock.calls.at(-1)![1]).toBe(90_000);
    transport.autoReady = false;
    await act(async () => workbench.resetArduinoRuntime('uno'));
    worker().update.mockClear();
    await tick(500);
    expect(worker().update).not.toHaveBeenCalled();
    workbench.sendArduinoSerialRx('uno', 'reset queue');
    expect(worker().sendSerialRx).toHaveBeenLastCalledWith('uno', 'reset queue', 0);
    await act(async () => {
      worker().callbacks!.onInitialReady!(0);
      worker().callbacks!.onCommittedHorizon!(0);
      worker().callbacks!.onResult(ready, undefined, 'dc-inputs-v1');
    });
    await frame();
    await tick(10);
    expect(worker().update.mock.calls.at(-1)![1]).toBe(10_000);
  });

  it('rejects old initial-ready callbacks after Stop, project replacement and unmount', async () => {
    transport.autoReady = false;
    await mount();
    await act(async () => workbench.toggleSimulation());
    await frame();
    const stopped = worker().callbacks!;
    await act(async () => workbench.toggleSimulation());
    await frame();
    await act(async () => workbench.toggleSimulation());
    await frame();
    await act(async () => stopped.onInitialReady!(999_000));
    worker().update.mockClear();
    await tick(50);
    expect(worker().update).not.toHaveBeenCalled();
    const replaced = worker().callbacks!;
    await mount('new-project');
    await act(async () => workbench.toggleSimulation());
    await frame();
    await act(async () => replaced.onInitialReady!(999_000));
    worker().update.mockClear();
    await tick(50);
    expect(worker().update).not.toHaveBeenCalled();
    const unmounted = worker().callbacks!;
    await act(async () => root.render(null));
    await act(async () => unmounted.onInitialReady!(999_000));
    await tick(50);
    expect(worker().update).not.toHaveBeenCalled();
  });
  for (const strict of [false, true]) {
    it(`resumes the same clock after Suspense hide/reveal${strict ? ' with StrictMode replay' : ''}`, async () => {
      const scene = () => {
        const child = createElement(Suspense, { fallback: 'pending' }, createElement(Probe));
        return strict ? createElement(StrictMode, null, child) : child;
      };
      await act(async () => root.render(scene()));
      expect(workbench.status).toBe('ready');
      await act(async () => workbench.toggleSimulation());
      await frame();
      await tick(20);
      const starts = worker().start.mock.calls.length;
      const restarts = worker().restart.mock.calls.length;
      const intervals = vi
        .mocked(window.setInterval)
        .mock.calls.filter((entry) => entry[1] === 10).length;
      let resume!: () => void;
      await act(async () => {
        suspendRender = new Promise<void>((resolve) => {
          resume = resolve;
        });
        root.render(scene());
      });
      expect(host.textContent).toContain('pending');
      worker().update.mockClear();
      await tick(20);
      expect(worker().update).not.toHaveBeenCalled();
      await act(async () => {
        suspendRender = null;
        resume();
      });
      expect(host.textContent).not.toContain('pending');
      await act(async () => {
        worker().callbacks!.onCommittedHorizon!(10_000);
        worker().callbacks!.onResult({ ...ready, current: 2 }, undefined, 'dc-inputs-v1');
      });
      await frame();
      worker().update.mockClear();
      for (let turn = 0; turn < 5; turn += 1) await tick(10);
      expect(worker().update.mock.calls.map((call) => call[1])).toEqual([
        50_000, 60_000, 70_000, 80_000, 90_000,
      ]);
      expect(worker().start).toHaveBeenCalledTimes(starts);
      expect(worker().restart).toHaveBeenCalledTimes(restarts);
      expect(
        vi.mocked(window.setInterval).mock.calls.filter((entry) => entry[1] === 10),
      ).toHaveLength(intervals);
    });
  }

  it('does not publish an aborted pending edit after a newer source has committed', async () => {
    await mount();
    await act(async () => workbench.toggleSimulation());
    await frame();
    await tick(20);
    const losingSource = 'void setup(){}void loop(){delay(999);}';
    let resume!: () => void;
    await act(async () =>
      startTransition(() => {
        suspendRender = new Promise<void>((resolve) => {
          resume = resolve;
        });
        workbench.updateArduinoProgram('uno', {
          arduinoSource: losingSource,
        });
      }),
    );
    worker().update.mockClear();
    await tick(10);
    expect(
      (worker().update.mock.calls.at(-1)![0] as SchematicDocument).components[0]!.stateProperties!
        .arduinoSource,
    ).toBe(initial.components[0]!.stateProperties!.arduinoSource);
    const winningSource = 'void setup(){}void loop(){delay(77);}';
    await act(async () => {
      suspendRender = null;
      workbench.updateArduinoProgram('uno', { arduinoSource: winningSource });
    });
    await act(async () => resume());
    await tick(10);
    expect(
      (worker().update.mock.calls.at(-1)![0] as SchematicDocument).components[0]!.stateProperties!
        .arduinoSource,
    ).toBe(winningSource);
    expect(
      worker().update.mock.calls.some(
        (call) =>
          (call[0] as SchematicDocument).components[0]!.stateProperties!.arduinoSource ===
          losingSource,
      ),
    ).toBe(false);
  });

  it('withholds suspended source edits from the active Worker until the transition commits', async () => {
    await mount();
    await act(async () => workbench.toggleSimulation());
    await frame();
    const oldTick = intervalCallback();
    await tick(20);
    const oldSource = initial.components[0]!.stateProperties!.arduinoSource;
    const newSource = 'void setup(){}void loop(){delay(999);}';
    const oldDom = host.textContent;
    let resume!: () => void;
    await act(async () => {
      startTransition(() => {
        suspendRender = new Promise<void>((resolve) => {
          resume = resolve;
        });
        workbench.updateArduinoProgram('uno', { arduinoSource: newSource });
      });
    });
    expect(host.textContent).toBe(oldDom);
    expect(host.textContent).not.toBe('pending');
    worker().update.mockClear();
    await tick(10);
    expect(worker().update).toHaveBeenCalled();
    expect(
      (worker().update.mock.calls.at(-1)![0] as SchematicDocument).components[0]!.stateProperties!
        .arduinoSource,
    ).toBe(oldSource);
    await act(async () => {
      oldTick();
      suspendRender = null;
      resume();
    });
    expect(host.querySelector('output')?.getAttribute('data-source')).toBe(newSource);
    expect(
      (worker().update.mock.calls.at(-1)![0] as SchematicDocument).components[0]!.stateProperties!
        .arduinoSource,
    ).toBe(newSource);
    worker().update.mockClear();
    await tick(10);
    expect(
      (worker().update.mock.calls.at(-1)![0] as SchematicDocument).components[0]!.stateProperties!
        .arduinoSource,
    ).toBe(newSource);
  });

  it('invalidates old project and Stop ticks during layout commit before passive cleanup', async () => {
    await mount();
    await act(async () => workbench.toggleSimulation());
    await frame();
    const oldTick = intervalCallback();
    await tick(20);
    const sentAtLayout: number[] = [];
    onLayoutCommit = () => {
      const before = worker().update.mock.calls.length;
      oldTick();
      sentAtLayout.push(worker().update.mock.calls.length - before);
    };
    await act(async () => {
      startTransition(() =>
        root.render(
          createElement(
            Suspense,
            { fallback: 'pending' },
            createElement(Probe, { id: 'layout-project' }),
          ),
        ),
      );
    });
    expect(sentAtLayout.length).toBeGreaterThan(0);
    expect(sentAtLayout.every((count) => count === 0)).toBe(true);
    onLayoutCommit = null;
    expect(workbench.status).toBe('ready');
    await act(async () => workbench.toggleSimulation());
    await frame();
    const currentTick = vi
      .mocked(window.setInterval)
      .mock.calls.filter((entry) => entry[1] === 10)
      .at(-1)![0] as () => void;
    const stoppedAtLayout: number[] = [];
    onLayoutCommit = () => {
      const before = worker().update.mock.calls.length;
      currentTick();
      stoppedAtLayout.push(worker().update.mock.calls.length - before);
    };
    await act(async () => workbench.toggleSimulation());
    await frame();
    expect(stoppedAtLayout.length).toBeGreaterThan(0);
    expect(stoppedAtLayout.every((count) => count === 0)).toBe(true);
    onLayoutCommit = null;
  });

  it('retains pending normal-paced demand without rendering and publishes ready only on a shared frame', async () => {
    await mount();
    const prepare = vi.spyOn(workbench.nativeOpticalPresentation, 'setPreparation');
    await act(async () => workbench.toggleSimulation());
    await frame();
    const before = renders;
    worker().update.mockClear();
    // Generic host demand advances normally while RAF still owns result publication.
    for (let turn = 0; turn < 10; turn += 1) await tick(10);
    expect(renders).toBe(before);
    expect(loadSimulationWorkerController).toHaveBeenCalledTimes(1);
    expect(worker().update.mock.calls.map((call) => call[1])).toEqual([
      10_000, 20_000, 30_000, 40_000, 50_000, 60_000, 70_000, 80_000, 90_000, 100_000,
    ]);
    expect(workbench.result).toBe(ready);
    const next = { ...ready, current: 2 };
    await act(async () => {
      worker().callbacks!.onCommittedHorizon!(25_000);
      worker().callbacks!.onResult(next, undefined, 'dc-inputs-v1');
    });
    expect(renders).toBe(before);
    expect(workbench.result).toBe(ready);
    expect(workbench.simulationTimeMs).toBe(0);
    // The canonical receipt is retained immediately; its UI metric joins the real RAF.
    expect(workbench.committedSimulationTimeMs).toBe(0);
    expect(host.textContent).toBe('0:1');
    await frame();
    expect(workbench.result).toBe(next);
    expect(workbench.simulationTimeMs).toBe(25);
    expect(workbench.committedSimulationTimeMs).toBe(25);
    expect(host.textContent).toBe('25:2');
    expect(prepare.mock.calls.some(([request]) => request?.assets.size === 0)).toBe(false);
    await tick(10);
    expect(worker().update.mock.calls.at(-1)![1]).toBe(110_000);
    expect(api.saveDraft).not.toHaveBeenCalled();
  });

  it('holds separate motor buttons on touch without turning the second press into a pinch', async () => {
    const host = localProjectHost();
    const document: SchematicDocument = {
      ...initial,
      components: ['a', 'b'].map((id, i) => ({
        id,
        kind: 'button',
        state: false,
        value: 0,
        position: { x: 100, y: i * 100 },
      })),
    };
    const projectState = { ...host, document, getCurrentDocument: () => document };
    const scene = () =>
      createElement(
        Suspense,
        { fallback: 'pending' },
        createElement(LocalHostProbe, { projectState }),
      );
    await act(async () => root.render(scene()));
    const stage = {
      setPointerCapture: vi.fn(),
      hasPointerCapture: () => true,
      releasePointerCapture: vi.fn(),
    };
    const pointer = (pointerId: number) =>
      ({
        pointerId,
        pointerType: 'touch',
        button: 0,
        clientX: 100,
        clientY: pointerId * 100,
        currentTarget: stage,
        stopPropagation: vi.fn(),
        preventDefault: vi.fn(),
      }) as unknown as Parameters<typeof workbench.beginStagePointer>[0];
    const press = async (id: number, button?: number) => {
      const e = pointer(id);
      await act(async () => {
        workbench.beginStagePointer(e);
        if (button !== undefined && !vi.mocked(e.stopPropagation).mock.calls.length)
          workbench.startComponentDrag(e, document.components[button]!);
      });
    };
    const levels = () => workbench.document!.components.map((c) => c.state);
    await press(1, 0);
    await press(2, 1);
    expect(levels()).toEqual([true, true]);
    expect(workbench.panning).toBe(false);
    await press(8);
    await act(async () => workbench.cancelPointer(pointer(8)));
    expect(levels()).toEqual([true, true]);
    await act(async () => workbench.finishPointer(pointer(1)));
    expect(levels()).toEqual([false, true]);
    await press(3, 0);
    await act(async () => workbench.cancelPointer(pointer(2)));
    expect(levels()).toEqual([true, false]);
    await press(4, 0);
    await act(async () => workbench.finishPointer(pointer(3)));
    expect(levels()).toEqual([true, false]);
    await press(5, 1);
    await act(async () => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(levels()).toEqual([false, false]);
    await press(9, 0);
    await press(10, 1);
    expect(levels()).toEqual([true, true]);
    let resume!: () => void;
    await act(async () => {
      suspendRender = new Promise<void>((resolve) => {
        resume = resolve;
      });
      root.render(scene());
    });
    await act(async () => {
      suspendRender = null;
      resume();
    });
    expect(levels()).toEqual([false, false]);
    await press(11, 0);
    await press(6);
    await press(7);
    expect(levels()).toEqual([true, false]);
    await act(async () => workbench.finishPointer(pointer(11)));
    expect(levels()).toEqual([false, false]);
    expect(stage.releasePointerCapture).toHaveBeenCalledWith(11);
    expect(workbench.panning).toBe(true);
    expect(stage.setPointerCapture).toHaveBeenCalledWith(6);
    expect(stage.setPointerCapture).toHaveBeenCalledWith(7);
    expect(projectState.commitDocument).not.toHaveBeenCalled();
    expect(document.components.map((c) => c.state)).toEqual([false, false]);
  });

  it('delivers fresh source and live controls while pending, and timestamps Serial from current demand', async () => {
    await mount();
    await act(async () => workbench.toggleSimulation());
    await frame();
    await tick(40);
    const source = 'void setup(){pinMode(13,OUTPUT);}void loop(){digitalWrite(13,HIGH);}';
    await act(async () => workbench.updateArduinoProgram('uno', { arduinoSource: source }));
    const sourceDocument = worker().update.mock.calls.at(-1)![0] as SchematicDocument;
    expect(sourceDocument.components[0]!.stateProperties!.arduinoSource).toBe(source);
    expect(worker().update.mock.calls.at(-1)![1]).toBe(40_000);
    await act(async () => workbench.toggleComponentState('switch'));
    const runtimeDocument = worker().update.mock.calls.at(-1)![0] as SchematicDocument;
    expect(runtimeDocument.components[1]!.state).toBe(true);
    expect(runtimeDocument.components[0]!.stateProperties!.arduinoSource).toBe(source);
    const before = renders;
    await tick(30);
    expect(renders).toBe(before);
    expect(worker().update.mock.calls.at(-1)).toEqual([runtimeDocument, 70_000, 70_000]);
    workbench.sendArduinoSerialRx('uno', 'hello');
    expect(worker().sendSerialRx).toHaveBeenCalledWith('uno', 'hello', 70_000);
    await act(async () => workbench.resetArduinoRuntime('uno'));
    expect(worker().restart).toHaveBeenCalledWith(runtimeDocument);
    expect(workbench.simulationTimeMs).toBe(0);
    workbench.sendArduinoSerialRx('uno', 'after reset');
    expect(worker().sendSerialRx).toHaveBeenLastCalledWith('uno', 'after reset', 0);
    await frame();
    await tick(10);
    // The simulation restarts at zero. The input arrival clock remains monotonic.
    expect(worker().update.mock.calls.at(-1)).toEqual([runtimeDocument, 10_000, 80_000]);
  });

  it('cancels old tick callbacks on Stop, starts from zero and cleans up on unmount', async () => {
    await mount();
    await act(async () => workbench.toggleSimulation());
    await frame();
    const oldTick = intervalCallback();
    await tick(50);
    await act(async () => workbench.toggleSimulation());
    await frame();
    expect(workbench.simulationTimeMs).toBe(0);
    worker().update.mockClear();
    await tick(50);
    oldTick();
    expect(worker().update).not.toHaveBeenCalled();
    await act(async () => workbench.toggleSimulation());
    await frame();
    await tick(10);
    expect(loadSimulationWorkerController).toHaveBeenCalledTimes(1);
    expect(worker().update.mock.calls.at(-1)![1]).toBe(10_000);
    worker().update.mockClear();
    oldTick();
    expect(worker().update).not.toHaveBeenCalled();
    const lastTick = vi
      .mocked(window.setInterval)
      .mock.calls.filter((entry) => entry[1] === 10)
      .at(-1)![0] as () => void;
    await act(async () => root.render(null));
    lastTick();
    await tick(50);
    expect(worker().update).not.toHaveBeenCalled();
  });

  it('isolates a replacement project and a failed generation from previous tick callbacks', async () => {
    await mount();
    await act(async () => workbench.toggleSimulation());
    await frame();
    const oldTick = intervalCallback();
    await tick(30);
    await mount('replacement-project');
    await act(async () => workbench.toggleSimulation());
    await frame();
    expect(worker().start.mock.calls.at(-1)![0]).toBe('replacement-project');
    worker().update.mockClear();
    oldTick();
    expect(worker().update).not.toHaveBeenCalled();
    await tick(10);
    expect(worker().update.mock.calls.at(-1)![1]).toBe(10_000);
    const activeTick = vi
      .mocked(window.setInterval)
      .mock.calls.filter((entry) => entry[1] === 10)
      .at(-1)![0] as () => void;
    await act(async () =>
      worker().callbacks!.onFailure(
        new SimulationFailure('technical', 'worker-runtime', 'Worker failed'),
      ),
    );
    expect(reportClientDiagnostic).toHaveBeenCalledWith('simulation_failed', 'electronics', {
      phase: 'simulation',
      category: 'technical',
      failureCode: 'worker-runtime',
    });
    expect(workbench.simulationRunning).toBe(false);
    expect(workbench.simulationTimeMs).toBe(0);
    worker().update.mockClear();
    activeTick();
    await tick(50);
    expect(worker().update).not.toHaveBeenCalled();
  });
});

describe('mounted workbench LED temporal display', () => {
  const led: SchematicDocument['components'][number] = {
    id: 'led',
    kind: 'led',
    componentTypeId: 'led-5mm',
    value: 2,
    position: { x: 200, y: 0 },
    pinIds: ['anode', 'cathode'],
    stateProperties: { ledColour: 'red' },
  };
  beforeEach(() => {
    configureProductionLibrary(
      JSON.parse(
        readFileSync(
          resolve(
            process.cwd(),
            'apps/web/public/assets/electronics/component-database/catalog.json',
          ),
          'utf8',
        ),
      ),
    );
    transport.autoReady = false;
    // Deliberately analytic events-profile transport: no switch-containing
    // generic circuit is relabelled as event physics. No solver claim is made.
    openedDocument = { ...initial, components: [initial.components[0]!, led] };
  });

  function observed(
    samples: Array<{ atMicroseconds: number; brightness: number; current: number }>,
    component?: SolveResult['components'][number],
  ) {
    let brightnessIntegral = 0;
    let litDurationMicroseconds = 0;
    let transitionCount = 0;
    for (let index = 1; index < samples.length; index++) {
      const before = samples[index - 1]!;
      const elapsed = samples[index]!.atMicroseconds - before.atMicroseconds;
      brightnessIntegral += before.brightness * elapsed;
      if (before.brightness > 0) litDurationMicroseconds += elapsed;
      if (before.brightness !== samples[index]!.brightness) transitionCount++;
    }
    const final = samples.at(-1)!;
    const result: SolveResult = {
      ...ready,
      components: [
        component ?? {
          componentId: 'led',
          brightness: final.brightness,
          current: final.current,
          voltageDrop: 2,
          lit: final.brightness > 0,
          terminalVoltages: { anode: 2, cathode: 0 },
        },
        {
          componentId: 'uno',
          current: -final.current,
          voltageDrop: 5,
          terminalVoltages: { d13: final.brightness > 0 ? 5 : 0 },
        },
      ],
    };
    const observation: ElectronicsLedTemporalObservation = {
      profile: 'ordinary-led-held-v1',
      fromMicroseconds: samples[0]!.atMicroseconds,
      toMicroseconds: final.atMicroseconds,
      components: [
        {
          componentId: 'led',
          samples,
          brightnessIntegral,
          litDurationMicroseconds,
          transitionCount,
          truncated: false,
        },
      ],
      arduinoIndicators: [
        {
          componentId: 'uno',
          truncated: false,
          samples: samples.map((sample) => ({
            atMicroseconds: sample.atMicroseconds,
            voltage: sample.brightness > 0 ? 5 : 0,
          })),
        },
      ],
    };
    return { result, observation };
  }
  function opticalReady(toMicroseconds: number, fromMicroseconds = 0, half = 1000) {
    const point = (atMicroseconds: number) => ({
      atMicroseconds,
      brightness: Math.floor(atMicroseconds / half) % 2 === 0 ? 80 : 0,
      current: Math.floor(atMicroseconds / half) % 2 === 0 ? 0.01 : 0,
    });
    const samples = [point(fromMicroseconds)];
    for (let at = (Math.floor(fromMicroseconds / half) + 1) * half; at < toMicroseconds; at += half)
      samples.push(point(at));
    if (toMicroseconds > fromMicroseconds) samples.push(point(toMicroseconds));
    return observed(samples);
  }
  async function receive(next: ReturnType<typeof opticalReady>, initialReady = false) {
    const to = next.observation.toMicroseconds;
    if (to > 0) expect(worker().update.mock.calls.at(-1)![1]).toBeGreaterThanOrEqual(to);
    expect(to - next.observation.fromMicroseconds).toBeLessThanOrEqual(25_000);
    await act(async () => {
      worker().callbacks!.onSerialProjection!([]);
      if (initialReady) worker().callbacks!.onInitialReady!(0);
      worker().callbacks!.onCommittedHorizon!(to);
      worker().callbacks!.onResult(next.result, next.observation, 'electrothermal-events-v2');
    });
  }

  async function requestedHorizon(toMicroseconds: number) {
    for (
      let turn = 0;
      turn < 20 && Number(worker().update.mock.calls.at(-1)?.[1] ?? 0) < toMicroseconds;
      turn++
    )
      await tick(10);
    expect(worker().update.mock.calls.at(-1)![1]).toBeGreaterThanOrEqual(toMicroseconds);
  }

  // Keep original physical edges and deliver only requested complete prefixes.
  async function receiveHeldPrefix(from: number, to: number, half: number) {
    expect(to).toBeGreaterThan(from);
    let last: ReturnType<typeof opticalReady> | undefined;
    for (let cursor = from; cursor < to;) {
      const next = Math.min(to, cursor + 6_250);
      await requestedHorizon(next);
      last = opticalReady(next, cursor, half);
      const samples = last.observation.components[0]!.samples;
      expect(samples.every((sample) => sample.brightness === samples[0]!.brightness)).toBe(true);
      await receive(last);
      // A held vector can ACK later cursor positions without a React render.
      // Publish this new result at the full requested endpoint on its first RAF;
      // no intermediate same-result render is required by the production hook.
      await frame((next - cursor) / 1000);
      expect(workbench.simulationTimeMs).toBe(next / 1000);
      cursor = next;
    }
    return last!;
  }

  // JSDOM cannot load SVGs or deliver trusted browser events. As in the existing
  // native renderer tests, invoke the real React-installed callback with an
  // induced record. No event is dispatched or Event.isTrusted property changed.
  // Real element/binding/readiness and React layout ACK run; browser paint does not.
  async function loadMountedImages(beforePublication?: () => void) {
    const images = [...host.querySelectorAll<SVGImageElement>('image.workbench-led-asset')];
    expect(images.length).toBeGreaterThan(0);
    await act(async () => {
      for (const image of images) {
        const key = Object.getOwnPropertyNames(image).find((name) =>
          name.startsWith('__reactProps$'),
        );
        if (!key) throw new Error('React native image props are missing');
        const props = (image as unknown as Record<string, unknown>)[key] as Record<string, unknown>;
        const callback = props.onLoad;
        if (typeof callback !== 'function')
          throw new Error('Mounted image load callback is missing');
        callback({ nativeEvent: { target: image, isTrusted: true } });
      }
      // Binding notifications are already queued; their readiness callback
      // queues publication after this cancellation, never inside native load.
      if (beforePublication) queueMicrotask(() => flushSync(beforePublication));
    });
  }
  function assertCommitted(
    brightness: number,
    visualState: 'lit' | 'off' | 'overcurrent' | 'burned',
  ) {
    expect(workbench.componentLedBrightness(led)).toBe(brightness);
    expect(workbench.componentVisualState(led)).toBe(visualState);
    const lease = workbench.committedComponentLedAsset(led);
    expect(lease?.isCurrent()).toBe(true);
    expect(lease?.isActive()).toBe(true);
    expect(host.querySelector('[data-testid="clock-led-led"] image.workbench-led-asset')).toBe(
      lease?.element,
    );
    expect(lease?.element.style.opacity).toBe('1');
  }
  async function settleNativeFrame(preparationMilliseconds = 16) {
    // Two complete intervening RAFs precede a distinct optical frame.
    await frame();
    await frame(16);
    // The third RAF can prepare and mount the new immutable native request.
    await frame(preparationMilliseconds);
    await loadMountedImages();
    // A resource that needed loading publishes on a subsequent RAF/layout ACK.
    await frame(16);
  }
  it.each(['running', 'stop', 'restart'])(
    'keeps the first LED observation clear of the toolbar render (%s)',
    async (action) => {
      await mount();
      await act(async () => workbench.toggleSimulation());
      const lit = observed([{ atMicroseconds: 0, brightness: 80, current: 0.01 }]);
      const input = worker().start.mock.calls[0]![1] as SchematicDocument;
      await act(async () => worker().callbacks!.onPreflightAssets!(lit.result, input));
      const off = observed([{ atMicroseconds: 0, brightness: 0, current: 0 }]);
      await receive(off, true);
      await tick(10);
      // The clock is running even though the status UI has not rendered yet.
      expect(worker().update.mock.calls.at(-1)?.[1]).toBeGreaterThan(0);
      expect(workbench.simulationStatus).toBe('starting');
      if (action === 'stop') await act(async () => workbench.toggleSimulation());
      if (action === 'restart') await act(async () => worker().callbacks!.onGenerationPending!());
      await tick(16);
      expect(workbench.simulationStatus === 'running').toBe(action === 'running');
      if (action === 'restart') {
        await receive(off, true);
        await tick(26);
        expect(workbench.simulationStatus).toBe('running');
      }
    },
  );

  it.each(['paint', 'stop', 'stalled'])(
    'keeps the first positive LED refresh clear of the toolbar after a late Worker reply (%s)',
    async (mode) => {
      await mount();
      await act(async () => workbench.toggleSimulation());
      const dark = { atMicroseconds: 0, brightness: 0, current: 0 };
      const lit = { atMicroseconds: 2, brightness: 80, current: 0.01 };
      const input = worker().start.mock.calls[0]![1] as SchematicDocument;
      await act(async () => worker().callbacks!.onPreflightAssets!(observed([lit]).result, input));
      await receive(observed([dark]), true);
      await frame(9);
      await tick(2);
      await receive(observed([dark, lit, { ...lit, atMicroseconds: 1000 }]));
      await tick(15);
      expect(workbench.simulationStatus).toBe('starting');
      if (mode === 'stop') await act(async () => workbench.toggleSimulation());
      if (mode === 'paint') await frame(8);
      await tick(26);
      expect(workbench.simulationStatus === 'running').toBe(mode !== 'stop');
    },
  );

  it.each(['running', 'stop', 'restart'])(
    'keeps the first two LED refreshes clear of the toolbar after an early ACK (%s)',
    async (action) => {
      const idle = vi.fn<typeof requestIdleCallback>(() => 42);
      const cancel = vi.fn();
      vi.stubGlobal('requestIdleCallback', idle);
      vi.stubGlobal('cancelIdleCallback', cancel);
      await mount();
      await act(async () => workbench.toggleSimulation());
      const dark = { atMicroseconds: 0, brightness: 0, current: 0 };
      const lit = { atMicroseconds: 2, brightness: 80, current: 0.01 };
      const input = worker().start.mock.calls[0]![1] as SchematicDocument;
      await act(async () => worker().callbacks!.onPreflightAssets!(observed([lit]).result, input));
      await receive(observed([dark]), true);
      await loadMountedImages();
      await frame(9);
      await tick(2);
      await receive(observed([dark, lit, { ...lit, atMicroseconds: 1000 }]));
      await frame(5);
      await loadMountedImages();
      await frame(5);
      assertCommitted(80, 'lit');
      await tick(5);
      expect(workbench.simulationStatus).toBe('starting');
      expect(workbench.simulationRunning).toBe(true);
      expect(workbench.simulationTimeMs).toBe(1);
      expect(idle).not.toHaveBeenCalled();
      await frame(24);
      expect(idle).toHaveBeenCalledTimes(1);
      const [publish, options] = idle.mock.calls[0]!;
      expect(options?.timeout).toBe(50);
      if (action === 'stop') await act(async () => workbench.toggleSimulation());
      if (action === 'restart') await act(async () => worker().callbacks!.onGenerationPending!());
      if (action !== 'running') expect(cancel).toHaveBeenCalledWith(42);
      await act(async () => publish({ didTimeout: false, timeRemaining: () => 12 }));
      expect(workbench.simulationStatus === 'running').toBe(action === 'running');
    },
  );

  it('finishes the deferred startup status when Suspense temporarily hides the first LED frame', async () => {
    const scene = () => createElement(Suspense, { fallback: 'pending' }, createElement(Probe));
    await act(async () => root.render(scene()));
    await act(async () => workbench.toggleSimulation());
    const lit = observed([{ atMicroseconds: 0, brightness: 80, current: 0.01 }]);
    const input = worker().start.mock.calls[0]![1] as SchematicDocument;
    await act(async () => worker().callbacks!.onPreflightAssets!(lit.result, input));
    await receive(observed([{ atMicroseconds: 0, brightness: 0, current: 0 }]), true);
    expect(workbench.simulationStatus).toBe('starting');
    let resume!: () => void;
    await act(async () => {
      suspendRender = new Promise<void>((resolve) => {
        resume = resolve;
      });
      root.render(scene());
    });
    expect(host.textContent).toContain('pending');
    await tick(26);
    await act(async () => {
      suspendRender = null;
      resume();
    });
    expect(host.textContent).not.toContain('pending');
    expect(workbench.simulationStatus).toBe('running');
  });

  async function startOptical(half: number) {
    await mount();
    await act(async () => workbench.toggleSimulation());
    const first = opticalReady(0, 0, half);
    await receive(first, true);
    expect(workbench.result).toBeNull();
    await frame();
    await frame(16);
    expect(workbench.result).toBeNull();
    expect(workbench.componentLedBrightness(led)).toBe(0);
    await loadMountedImages();
    // A cold resource publishes through a queued flush/layout ACK without
    // requiring an additional RAF after its actual mounted readiness.
    expect(workbench.result).toBe(first.result);
    assertCommitted(80, 'lit');
    await frame(16);
    expect(workbench.result).toBe(first.result);
    assertCommitted(80, 'lit');
    return first;
  }

  it.each([0, 1, 2])(
    'mounts the first cold native resource for joint LED %i before its display RAF is eligible',
    async (activeIndex) => {
      const leds = [led, { ...led, id: 'led-d3' }, { ...led, id: 'led-d4' }];
      openedDocument = { ...initial, components: [initial.components[0]!, ...leds] };
      const joint = (times: number[], values: number[][]) => {
        const channels = leds.map((component, index) => {
          const single = observed(
            times.map((atMicroseconds, sample) => ({
              atMicroseconds,
              brightness: values[sample]![index]!,
              current: values[sample]![index]! > 0 ? 0.01 : 0,
            })),
          );
          return {
            electrical: { ...single.result.components[0]!, componentId: component.id },
            temporal: { ...single.observation.components[0]!, componentId: component.id },
          };
        });
        const observation: ElectronicsLedTemporalObservation = {
          profile: 'ordinary-led-held-v1',
          fromMicroseconds: times[0]!,
          toMicroseconds: times.at(-1)!,
          components: channels.map((channel) => channel.temporal),
          arduinoIndicators: [
            {
              componentId: 'uno',
              truncated: false,
              samples: times.map((atMicroseconds) => ({ atMicroseconds, voltage: 0 })),
            },
          ],
        };
        const result: SolveResult = {
          ...ready,
          components: [
            ...channels.map((channel) => channel.electrical),
            { componentId: 'uno', current: -0.01, voltageDrop: 5, terminalVoltages: { d13: 0 } },
          ],
        };
        return { result, observation };
      };
      await mount();
      await loadMountedImages();
      await act(async () => workbench.toggleSimulation());
      await receive(joint([0], [[0, 0, 0]]), true);
      await frame();
      expect(leds.map((component) => workbench.componentLedBrightness(component))).toEqual([
        0, 0, 0,
      ]);
      await tick(10);
      const high = [0, 0, 0];
      high[activeIndex] = 70;
      const receivedAt = window.performance.now();
      await receive(joint([0, 7, 1_000], [[0, 0, 0], high, high]));
      const component = leds[activeIndex]!;
      const preparation = workbench.preparedComponentLedAsset(component)!;
      expect(preparation.asset).toMatch(/_i070\.svg$/);
      const cold = [
        ...host.querySelectorAll<SVGImageElement>(
          `[data-testid="clock-led-${component.id}"] image.workbench-led-asset`,
        ),
      ].find((image) => image.getAttribute('href') === preparation.asset)!;
      expect(cold).toBeDefined();
      expect(cold.style.opacity).toBe('0');
      expect(workbench.simulationTimeMs).toBe(0);
      await frame(8);
      await frame(8);
      // Induced native load runs the binding and queued parent layout ACK.
      // No additional RAF is needed; this is not a browser paint measurement.
      await loadMountedImages();
      expect(leds.map((item) => workbench.componentLedBrightness(item))).toEqual(high);
      expect(workbench.simulationTimeMs).toBe(1);
      await frame(8);
      expect(window.performance.now() - receivedAt).toBe(24);
      expect(leds.map((item) => workbench.componentLedBrightness(item))).toEqual(high);
      expect(workbench.componentArduinoLActive(initial.components[0]!)).toBe(false);
      const committed = workbench.committedComponentLedAsset(component)!;
      expect(committed.token).not.toBe(preparation.token);
      expect(committed.element).toBe(cold);
      expect(committed.isCurrent()).toBe(true);
      expect(committed.isActive()).toBe(true);
      expect(cold.style.opacity).toBe('1');
      expect(workbench.simulationTimeMs).toBe(1);
      for (const item of leds)
        expect(
          host.querySelectorAll(`[data-testid="clock-led-${item.id}"] image.workbench-led-asset`)
            .length,
        ).toBeLessThanOrEqual(3);
    },
  );

  it.each([0, 0.1])(
    'honours normal speed selected while stopped after running at ×%s',
    async (rate) => {
      await startOptical(20_000);
      await act(async () => workbench.setSimulationRate(rate));
      await act(async () => workbench.toggleSimulation());
      expect(workbench.simulationRunning).toBe(false);
      await act(async () => workbench.setSimulationRate(1));
      await act(async () => workbench.toggleSimulation());
      await receive(opticalReady(0, 0, 20_000), true);
      await settleNativeFrame();
      expect(workbench.simulationPacing.explicit).toBe(false);
      assertCommitted(80, 'lit');
      await receiveHeldPrefix(0, 18_750, 20_000);
      await requestedHorizon(20_000);
      await receive(opticalReady(20_000, 18_750, 20_000));
      await settleNativeFrame();
      assertCommitted(0, 'off');
      expect(workbench.componentArduinoLActive(initial.components[0]!)).toBe(false);
      expect(workbench.simulationTimeMs).toBe(20);
    },
  );

  it('settles only the existing cold native proposal before declaring Paused', async () => {
    await mount();
    await loadMountedImages();
    await act(async () => workbench.toggleSimulation());
    await receive(opticalReady(0), true);
    await frame();
    const pending = workbench.preparedComponentLedAsset(led)!;
    expect(pending.asset).toMatch(/_i080\.svg$/);
    expect(workbench.result).toBeNull();
    await act(async () => workbench.setSimulationRate(0));
    expect(workbench.simulationPacing.read().phase).toBe('pausing');
    expect(workbench.preparedComponentLedAsset(led)?.token).toBe(pending.token);
    await loadMountedImages();
    await frame();
    assertCommitted(80, 'lit');
    expect(workbench.simulationPacing.read().phase).toBe('paused');
    const updates = worker().update.mock.calls.length;
    await tick(1000);
    await frames(3);
    await loadMountedImages();
    expect(worker().update).toHaveBeenCalledTimes(updates);
    expect(workbench.simulationTimeMs).toBe(0);
    assertCommitted(80, 'lit');
    expect(workbench.preparedComponentLedAsset(led)).toEqual(pending);
    await act(async () => workbench.setSimulationRate(0.1));
    await tick(10);
    await act(async () => intervalCallback()());
    expect(worker().update.mock.calls.at(-1)?.[1]).toBe(1000);
  });

  it('does not replace an unacknowledged native request with a later accepted asset', async () => {
    await mount();
    await loadMountedImages();
    await act(async () => workbench.toggleSimulation());
    await receive(opticalReady(0), true);
    await frame();
    const pending = workbench.preparedComponentLedAsset(led)!;
    expect(pending.asset).toMatch(/_i080\.svg$/);
    await tick(10);
    await receive(
      observed([
        { atMicroseconds: 0, brightness: 80, current: 0.01 },
        { atMicroseconds: 7, brightness: 30, current: 0.01 },
        { atMicroseconds: 1_000, brightness: 30, current: 0.01 },
      ]),
    );
    expect(workbench.preparedComponentLedAsset(led)?.token).toBe(pending.token);
    expect(host.querySelector('image[href$="_i030.svg"]')).toBeNull();
    expect(workbench.result).toBeNull();
    await loadMountedImages();
    await frame();
    assertCommitted(80, 'lit');
    expect(workbench.simulationTimeMs).toBe(0);
    // The later solved resource can mount only after the first complete vector ACK.
    expect(workbench.preparedComponentLedAsset(led)?.asset).toMatch(/_i030\.svg$/);
    expect(host.querySelector<SVGImageElement>('image[href$="_i030.svg"]')?.style.opacity).toBe(
      '0',
    );
  });

  it.each(['Reset', 'Stop', 'failure'] as const)(
    'cancels a cold native preparation on %s and ignores its late load',
    async (cancellation) => {
      await mount();
      await loadMountedImages();
      await act(async () => workbench.toggleSimulation());
      const off = observed([{ atMicroseconds: 0, brightness: 0, current: 0 }]);
      await receive(off, true);
      await frame();
      await tick(10);
      await receive(
        observed([
          { atMicroseconds: 0, brightness: 0, current: 0 },
          { atMicroseconds: 7, brightness: 80, current: 0.01 },
          { atMicroseconds: 1_000, brightness: 80, current: 0.01 },
        ]),
      );
      const warming = workbench.preparedComponentLedAsset(led)!;
      expect(warming.asset).toMatch(/_i080\.svg$/);
      await act(async () => {
        if (cancellation === 'Reset') workbench.resetArduinoRuntime('uno');
        else if (cancellation === 'Stop') await workbench.toggleSimulation();
        else
          worker().callbacks!.onFailure(
            new SimulationFailure('technical', 'worker-runtime', 'Worker failed'),
          );
      });
      expect(workbench.preparedComponentLedAsset(led)).toBeUndefined();
      await loadMountedImages();
      await frames(3);
      expect(workbench.componentLedBrightness(led)).toBe(0);
      expect(workbench.simulationTimeMs).toBe(0);
      expect(workbench.committedComponentLedAsset(led)).toBeUndefined();
      if (cancellation === 'Reset') {
        await receive(off, true);
        await frame();
        assertCommitted(0, 'off');
        expect(workbench.committedComponentLedAsset(led)?.token).not.toBe(warming.token);
      }
    },
  );

  it.each(['Stop', 'Reset', 'source', 'unmount'] as const)(
    'cancels readiness publication queued before %s without another RAF',
    async (cancellation) => {
      await mount();
      await loadMountedImages();
      await act(async () => workbench.toggleSimulation());
      await receive(opticalReady(0, 0, 100_000), true);
      await frame();
      await frame(16);
      const before = frameSequence;
      const pendingToken = workbench.preparedComponentLedAsset(led)!.token;
      await loadMountedImages(() => {
        if (cancellation === 'Stop') workbench.toggleSimulation();
        else if (cancellation === 'Reset') workbench.resetArduinoRuntime('uno');
        else if (cancellation === 'source')
          workbench.updateArduinoProgram('uno', {
            arduinoSource: 'void setup(){}void loop(){delay(777);}',
          });
        else root.render(null);
      });
      expect(frameSequence).toBe(before);
      expect(workbench.committedComponentLedAsset(led)?.token).not.toBe(pendingToken);
      if (cancellation === 'unmount') expect(host.querySelector('image')).toBeNull();
      else {
        expect(workbench.componentLedBrightness(led)).toBe(0);
        expect(workbench.committedComponentLedAsset(led)).toBeUndefined();
      }
    },
  );

  it('cancels queued native work before a new generation with the same asset', async () => {
    await mount();
    await loadMountedImages();
    await act(async () => workbench.toggleSimulation());
    const off = observed([{ atMicroseconds: 0, brightness: 0, current: 0 }]);
    await receive(off, true);
    await frame();
    await tick(10);
    const high = observed([
      { atMicroseconds: 0, brightness: 0, current: 0 },
      { atMicroseconds: 7, brightness: 80, current: 0.01 },
      { atMicroseconds: 1_000, brightness: 80, current: 0.01 },
    ]);
    await act(async () => {
      worker().callbacks!.onCommittedHorizon!(1_000);
      worker().callbacks!.onResult(high.result, high.observation, 'electrothermal-events-v2');
      workbench.resetArduinoRuntime('uno');
    });
    expect(workbench.preparedComponentLedAsset(led)).toBeUndefined();
    expect(host.querySelector('image[href$="_i080.svg"]')).toBeNull();
    await receive(off, true);
    await frame();
    await tick(10);
    await receive(high);
    expect(workbench.preparedComponentLedAsset(led)?.asset).toMatch(/_i080\.svg$/);
    expect(workbench.componentLedBrightness(led)).toBe(0);
    expect(workbench.simulationTimeMs).toBe(0);
  });

  it.each(['changed', 'changed back'] as const)(
    'withholds speculative native preparation after a %s source until a real Reset',
    async (edit) => {
      await mount();
      await loadMountedImages();
      await act(async () => workbench.toggleSimulation());
      const off = observed([{ atMicroseconds: 0, brightness: 0, current: 0 }]);
      await receive(off, true);
      await frame();
      await tick(10);
      const high = observed([
        { atMicroseconds: 0, brightness: 0, current: 0 },
        { atMicroseconds: 7, brightness: 80, current: 0.01 },
        { atMicroseconds: 1_000, brightness: 80, current: 0.01 },
      ]);
      const originalSource = initial.components[0]!.stateProperties!.arduinoSource;
      const editedSource = 'void setup(){}void loop(){delay(77);}';
      await act(async () => workbench.updateArduinoProgram('uno', { arduinoSource: editedSource }));
      if (edit === 'changed back')
        await act(async () =>
          workbench.updateArduinoProgram('uno', { arduinoSource: originalSource }),
        );
      expect(host.querySelector('output')?.getAttribute('data-source')).toBe(
        edit === 'changed back' ? originalSource : editedSource,
      );
      // Source-only edits do not start a controller generation. This old
      // in-flight response can therefore arrive after the new source layout;
      // its callback supplies no identity that could prove the new source.
      await receive(high);
      expect(Boolean(host.querySelector('image[href$="_i080.svg"]'))).toBe(false);
      expect(workbench.preparedComponentLedAsset(led)?.asset).toMatch(/_i000\.svg$/);
      expect(workbench.componentLedBrightness(led)).toBe(0);
      expect(workbench.simulationTimeMs).toBe(0);
      await act(async () => workbench.resetArduinoRuntime('uno'));
      await receive(off, true);
      await frame();
      await tick(10);
      // A genuine new generation re-enables the same first cold native state.
      await receive(high);
      expect(workbench.preparedComponentLedAsset(led)?.asset).toMatch(/_i080\.svg$/);
      expect(workbench.componentLedBrightness(led)).toBe(0);
      expect(workbench.simulationTimeMs).toBe(0);
    },
  );

  it('does not acknowledge an unseen LED/L vector during an alternate-view transition', async () => {
    await mount();
    await loadMountedImages();
    await act(async () => workbench.toggleSimulation());
    await receive(observed([{ atMicroseconds: 0, brightness: 0, current: 0 }]), true);
    await frame();
    await tick(10);
    await receive(
      observed([
        { atMicroseconds: 0, brightness: 0, current: 0 },
        { atMicroseconds: 2, brightness: 70, current: 0.01 },
        { atMicroseconds: 1000, brightness: 70, current: 0.01 },
      ]),
    );
    await act(async () =>
      root.render(
        createElement(
          Suspense,
          { fallback: 'pending' },
          createElement(Probe, { view: 'schematic' }),
        ),
      ),
    );
    await frame(8);
    expect(host.querySelector('image')).toBeNull();
    expect(workbench.componentLedBrightness(led)).toBe(0);
    expect(workbench.componentArduinoLActive(initial.components[0]!)).toBe(false);
    expect(workbench.simulationTimeMs).toBe(0);
    await act(async () => workbench.toggleSimulation());
    await act(async () =>
      root.render(createElement(Suspense, { fallback: 'pending' }, createElement(Probe))),
    );
    await loadMountedImages();
    await frame();
    expect(workbench.nativeOpticalPresentation.getSnapshot().committed).toBeNull();
    expect(workbench.componentLedBrightness(led)).toBe(0);
  });

  it('prepares a real native HIGH resource without rerendering the whole Workbench', async () => {
    await mount();
    await loadMountedImages();
    await act(async () => workbench.toggleSimulation());
    await receive(observed([{ atMicroseconds: 0, brightness: 0, current: 0 }]), true);
    await frame();
    await tick(10);
    const before = renders;
    await receive(
      observed([
        { atMicroseconds: 0, brightness: 0, current: 0 },
        { atMicroseconds: 2, brightness: 70, current: 0.01 },
        { atMicroseconds: 1000, brightness: 70, current: 0.01 },
      ]),
    );
    expect(renders - before).toBe(0);
    expect(host.querySelector('image[href$="_i070.svg"]')).not.toBeNull();
    expect(
      workbench.componentLedBrightness(openedDocument.components.find((c) => c.kind === 'led')!),
    ).toBe(0);
    await frame(8);
    const beforePublication = renders;
    await loadMountedImages();
    expect(renders - beforePublication).toBe(0);
    expect(workbench.componentLedBrightness(led)).toBe(70);
    expect(workbench.componentArduinoLActive(initial.components[0]!)).toBe(true);
    expect(workbench.simulationTimeMs).toBe(1);
    assertCommitted(70, 'lit');
  });

  it('coalesces four actual held receipts into one real RAF metric without four full Workbench renders', async () => {
    await mount();
    await loadMountedImages();
    await act(async () => workbench.toggleSimulation());
    await receive(observed([{ atMicroseconds: 0, brightness: 0, current: 0 }]), true);
    await frame();
    const before = renders;
    worker().update.mockClear();
    for (let index = 1; index <= 4; index++) {
      await tick(10);
      await receive(
        observed([
          { atMicroseconds: (index - 1) * 10_000, brightness: 0, current: 0 },
          { atMicroseconds: index * 10_000, brightness: 0, current: 0 },
        ]),
      );
    }
    expect(worker().update.mock.calls.map((call) => call[1])).toEqual([
      10_000, 20_000, 30_000, 40_000,
    ]);
    expect(renders - before).toBe(0);
    expect(workbench.committedSimulationTimeMs).toBe(0);
    expect(workbench.simulationTimeMs).toBe(0);
    workbench.sendArduinoSerialRx('uno', 'unthrottled');
    expect(worker().sendSerialRx).toHaveBeenLastCalledWith('uno', 'unthrottled', 40_000);
    await frame();
    expect(workbench.committedSimulationTimeMs).toBe(40);
    expect(workbench.simulationTimeMs).toBe(40);
    expect(renders - before).toBe(0);
    assertCommitted(0, 'off');
  });

  it('skips editor renders for identical idle single-board Serial receipts', async () => {
    await mount();
    await act(async () => workbench.toggleSimulation());
    const receive = worker().callbacks!.onSerialProjection!;
    const publish = (serial: Parameters<typeof receive>[0]) => act(async () => receive(serial));
    const expectPublished = async (serial: Parameters<typeof receive>[0]) => {
      const previous = workbench.arduinoSerialByBoard;
      await publish(serial);
      expect(workbench.arduinoSerialByBoard).not.toBe(previous);
      expect(Object.values(workbench.arduinoSerialByBoard)).toEqual(serial);
    };
    const idle = {
      componentId: 'uno',
      streamGeneration: 'project:1:1',
      begun: true,
      baudRate: 9600,
      tx: [],
      rxPendingBytes: 0,
    };

    await expectPublished([idle]);
    const before = renders;
    for (let receipt = 0; receipt < 4; receipt++) {
      await publish([{ ...idle, tx: [] }]);
    }
    expect(renders - before).toBe(0);

    let last = idle;
    for (const change of [
      { streamGeneration: 'project:1:2' },
      { begun: false },
      { baudRate: 115200 },
      { rxPendingBytes: 3 },
      { componentId: 'second' },
    ]) {
      last = { ...last, ...change };
      await expectPublished([last]);
    }

    const tx = { ...last, tx: [{ sequence: 0, atMicroseconds: 1000, text: 'ready' }] };
    const beforeTx = renders;
    await expectPublished([tx]);
    await expectPublished([{ ...tx, tx: [...tx.tx] }]);
    expect(renders).toBe(beforeTx);
    await expectPublished([last]);

    const twoBoards = [idle, last];
    await expectPublished(twoBoards);
    await expectPublished(twoBoards.map((board) => ({ ...board, tx: [] })));
    await expectPublished([idle]);
    await expectPublished([]);
    await expectPublished([idle]);
  });

  it('publishes changed Serial projections and clears them immediately without RAF', async () => {
    await mount();
    await act(async () => workbench.toggleSimulation());
    const projection = {
      componentId: 'uno',
      begun: true,
      baudRate: 9600,
      tx: [],
      rxPendingBytes: 0,
    };
    await act(async () => worker().callbacks!.onSerialProjection!([projection]));
    expect(workbench.arduinoSerialByBoard.uno).toBe(projection);
    const tx = { ...projection, tx: [{ sequence: 0, atMicroseconds: 1000, text: 'ready' }] };
    await act(async () => worker().callbacks!.onSerialProjection!([tx]));
    expect(workbench.arduinoSerialByBoard.uno).toBe(tx);
    const rx = { ...tx, rxPendingBytes: 3, baudRate: 115200, begun: false };
    await act(async () => worker().callbacks!.onSerialProjection!([rx]));
    expect(workbench.arduinoSerialByBoard.uno).toBe(rx);
    await act(async () => worker().callbacks!.onSerialProjection!([]));
    expect(workbench.arduinoSerialByBoard).toEqual({});
  });

  it.each(['Reset', 'source'] as const)(
    'preserves immediate empty Serial clearing after %s',
    async (change) => {
      await mount();
      await act(async () => workbench.toggleSimulation());
      await act(async () =>
        worker().callbacks!.onSerialProjection!([
          { componentId: 'uno', begun: true, baudRate: 9600, tx: [], rxPendingBytes: 2 },
        ]),
      );
      await act(async () => {
        if (change === 'Reset') workbench.resetArduinoRuntime('uno');
        else
          workbench.updateArduinoProgram('uno', {
            arduinoSource: 'void setup(){}void loop(){delay(77);}',
          });
        // Controller owns generation filtering and projects [] immediately at generation entry.
        worker().callbacks!.onSerialProjection!([]);
      });
      expect(workbench.arduinoSerialByBoard).toEqual({});
    },
  );

  it.each(['Stop', 'unmount'] as const)(
    'ignores stale Serial receipts after %s',
    async (change) => {
      await mount();
      await act(async () => workbench.toggleSimulation());
      const stale = worker().callbacks!;
      const projection = {
        componentId: 'uno',
        begun: true,
        baudRate: 9600,
        tx: [],
        rxPendingBytes: 1,
      };
      await act(async () => stale.onSerialProjection!([projection]));
      await act(async () => {
        if (change === 'Stop') workbench.toggleSimulation();
        if (change === 'unmount') root.unmount();
      });
      const after = workbench.arduinoSerialByBoard;
      const count = renders;
      await act(async () => {
        stale.onSerialProjection!([{ ...projection, rxPendingBytes: 99 }]);
        stale.onSerialProjection!([]);
      });
      expect(workbench.arduinoSerialByBoard).toBe(after);
      expect(renders).toBe(count);
    },
  );

  it.each(['Stop', 'Reset', 'source', 'unmount'] as const)(
    'cancels pending display-only committed time across %s without changing canonical inputs',
    async (change) => {
      await mount();
      await loadMountedImages();
      await act(async () => workbench.toggleSimulation());
      await receive(observed([{ atMicroseconds: 0, brightness: 0, current: 0 }]), true);
      await frame();
      await tick(10);
      await receive(
        observed([
          { atMicroseconds: 0, brightness: 0, current: 0 },
          { atMicroseconds: 10_000, brightness: 0, current: 0 },
        ]),
      );
      expect(workbench.committedSimulationTimeMs).toBe(0);
      await act(async () => {
        if (change === 'Stop') workbench.toggleSimulation();
        if (change === 'Reset') workbench.resetArduinoRuntime('uno');
        if (change === 'source')
          workbench.updateArduinoProgram('uno', {
            arduinoSource: 'void setup(){}void loop(){delay(77);}',
          });
        if (change === 'unmount') root.unmount();
      });
      const rendersAfterCancellation = renders;
      await frame();
      expect(workbench.committedSimulationTimeMs).toBe(0);
      if (change === 'unmount') expect(renders).toBe(rendersAfterCancellation);
      if (change === 'Reset') {
        workbench.sendArduinoSerialRx('uno', 'after-reset');
        expect(worker().sendSerialRx).toHaveBeenLastCalledWith('uno', 'after-reset', 0);
      }
    },
  );

  it('mounts a resident first edge after a dark H0 without waiting for a delayed RAF', async () => {
    await mount();
    await loadMountedImages();
    await act(async () => workbench.toggleSimulation());
    const port = workbench.nativeOpticalPresentation;
    const high = observed([
      { atMicroseconds: 0, brightness: 0, current: 0 },
      { atMicroseconds: 2, brightness: 80, current: 0.01 },
      { atMicroseconds: 1_000, brightness: 80, current: 0.01 },
    ]);
    await act(async () => port.preparePreflightAssets(high.result, openedDocument!, () => 1));
    await loadMountedImages();
    await receive(observed([{ atMicroseconds: 0, brightness: 0, current: 0 }]), true);
    assertCommitted(0, 'off');
    await requestedHorizon(1_000);
    expect(port.hasRenderWitness()).toBe(false);
    const before = frameSequence;
    const baseline = port.getSnapshot().committed!;
    const preparations: string[] = [];
    const unsubscribe = port.subscribe(() => {
      const { observation, preparation } = port.getSnapshot();
      if (preparation && observation === baseline && preparation.token !== baseline.frame.token)
        preparations.push(preparation.token);
    });
    await receive(high);
    unsubscribe();
    expect(preparations).toEqual([]);
    expect(frameSequence).toBe(before);
    assertCommitted(80, 'lit');
    const active = port.getSnapshot().committed!;
    expect(active.ledAssets.size).toBeGreaterThan(0);
    for (const [id, lease] of active.ledAssets) {
      expect(lease.token).toBe(active.frame.token);
      expect(lease.token).not.toBe(baseline.ledAssets.get(id)?.token);
      expect(baseline.ledAssets.get(id)?.isCurrent()).toBe(false);
      expect(lease.isActive()).toBe(true);
    }
    expect(workbench.componentArduinoLActive(initial.components[0]!)).toBe(true);
    expect(port.hasRenderWitness()).toBe(false);
    expect(workbench.simulationTimeMs).toBe(1);
    await frame(21);
    assertCommitted(80, 'lit');
    expect(workbench.result).toBe(high.result);
  });

  it('does not spend the first real 16ms RAF displaying an already resident OFF H0 and miss the first 20ms HIGH', async () => {
    await mount();
    await loadMountedImages();
    await act(async () => workbench.toggleSimulation());
    await receive(observed([{ atMicroseconds: 0, brightness: 0, current: 0 }]), true);
    await requestedHorizon(10_000);
    await receive(
      observed([
        { atMicroseconds: 0, brightness: 0, current: 0 },
        { atMicroseconds: 2, brightness: 80, current: 0.01 },
        { atMicroseconds: 10_000, brightness: 80, current: 0.01 },
      ]),
    );
    await loadMountedImages();
    // All resources are resident before the first actual RAF; no network/cold
    // loading or changed physical timing can explain a lost first short phase.
    await frame(6);
    assertCommitted(80, 'lit');
    expect(workbench.componentArduinoLActive(initial.components[0]!)).toBe(true);
    await requestedHorizon(20_004);
    await receive(
      observed([
        { atMicroseconds: 10_000, brightness: 80, current: 0.01 },
        { atMicroseconds: 20_004, brightness: 0, current: 0 },
      ]),
    );
    await frame(7);
    assertCommitted(0, 'off');
    expect(workbench.componentArduinoLActive(initial.components[0]!)).toBe(false);
  });

  it('presents the first short HIGH at RAF16 even when complete history already includes LOW20004 and end25000', async () => {
    await mount();
    await loadMountedImages();
    await act(async () => workbench.toggleSimulation());
    await receive(observed([{ atMicroseconds: 0, brightness: 0, current: 0 }]), true);
    // Deliberately deliver a complete bounded future history before RAF16;
    // do not let a latest-result LOW replace the earlier current HIGH.
    const future = observed([
      { atMicroseconds: 0, brightness: 0, current: 0 },
      { atMicroseconds: 2, brightness: 80, current: 0.01 },
      { atMicroseconds: 20_004, brightness: 0, current: 0 },
      { atMicroseconds: 25_000, brightness: 0, current: 0 },
    ]);
    // Adversarial transport fixture: the hook receives a complete future window.
    // This is not a claim that the current host naturally requests25ms at0ms.
    await act(async () => {
      worker().callbacks!.onCommittedHorizon!(25_000);
      worker().callbacks!.onResult(future.result, future.observation, 'electrothermal-events-v2');
    });
    await loadMountedImages();
    await frame(16);
    assertCommitted(80, 'lit');
    expect(workbench.componentArduinoLActive(initial.components[0]!)).toBe(true);
    await frame(17);
    assertCommitted(0, 'off');
    expect(workbench.componentArduinoLActive(initial.components[0]!)).toBe(false);
  });

  it('withholds the dark H0 bootstrap while its actual OFF native lease is unready', async () => {
    await mount();
    await act(async () => workbench.toggleSimulation());
    await receive(observed([{ atMicroseconds: 0, brightness: 0, current: 0 }]), true);
    expect(workbench.committedComponentLedAsset(led)).toBeUndefined();
    expect(workbench.result).toBeNull();
    await loadMountedImages();
    assertCommitted(0, 'off');
  });

  it.each(['Stop', 'Reset', 'source', 'unmount'] as const)(
    'rejects dark H0 readiness queued across %s',
    async (change) => {
      await mount();
      await act(async () => workbench.toggleSimulation());
      await receive(observed([{ atMicroseconds: 0, brightness: 0, current: 0 }]), true);
      expect(workbench.committedComponentLedAsset(led)).toBeUndefined();
      const before = workbench.preparedComponentLedAsset(led)?.token;
      await loadMountedImages(() => {
        if (change === 'Stop') workbench.toggleSimulation();
        if (change === 'Reset') workbench.resetArduinoRuntime('uno');
        if (change === 'source')
          workbench.updateArduinoProgram('uno', {
            arduinoSource: 'void setup(){}void loop(){delay(77);}',
          });
        if (change === 'unmount') root.unmount();
      });
      expect(workbench.committedComponentLedAsset(led)).toBeUndefined();
      if (change === 'Stop' || change === 'Reset')
        expect(workbench.preparedComponentLedAsset(led)?.token).not.toBe(before);
    },
  );

  it('prepares the actual current complete fast-cycle resource instead of its obsolete first HIGH without moving the display', async () => {
    await mount();
    await loadMountedImages();
    await act(async () => workbench.toggleSimulation());
    await receive(observed([{ atMicroseconds: 0, brightness: 0, current: 0 }]), true);
    await frame();
    const prior = workbench.committedComponentLedAsset(led)!;
    await requestedHorizon(24_000);
    const samples = [{ atMicroseconds: 0, brightness: 0, current: 0 }];
    for (let at = 1; at < 24_000; at += 1000) {
      const brightness = Math.floor((at - 1) / 1000) % 2 === 0 ? 80 : 0;
      samples.push({ atMicroseconds: at, brightness, current: brightness ? 0.01 : 0 });
    }
    samples.push({ ...samples.at(-1)!, atMicroseconds: 24_000 });
    await receive(observed(samples));
    expect(workbench.preparedComponentLedAsset(led)?.asset).toMatch(/_i040\.svg$/);
    expect(workbench.committedComponentLedAsset(led)).toBe(prior);
    expect(prior.isActive()).toBe(true);
    expect(workbench.componentLedBrightness(led)).toBe(0);
    expect(workbench.simulationTimeMs).toBe(0);
  });

  it('retires an existing speculative token on source layout without disturbing the displayed native lease', async () => {
    await mount();
    await loadMountedImages();
    await act(async () => workbench.toggleSimulation());
    const off = observed([{ atMicroseconds: 0, brightness: 0, current: 0 }]);
    await receive(off, true);
    await frame();
    const displayed = workbench.committedComponentLedAsset(led)!;
    await tick(10);
    await receive(
      observed([
        { atMicroseconds: 0, brightness: 0, current: 0 },
        { atMicroseconds: 7, brightness: 80, current: 0.01 },
        { atMicroseconds: 1_000, brightness: 80, current: 0.01 },
      ]),
    );
    expect(workbench.preparedComponentLedAsset(led)?.asset).toMatch(/_i080\.svg$/);
    await act(async () =>
      workbench.updateArduinoProgram('uno', {
        arduinoSource: 'void setup(){}void loop(){delay(77);}',
      }),
    );
    expect(workbench.preparedComponentLedAsset(led)).toBeUndefined();
    await loadMountedImages();
    expect(workbench.preparedComponentLedAsset(led)).toBeUndefined();
    expect(workbench.committedComponentLedAsset(led)).toBe(displayed);
    expect(displayed.isCurrent()).toBe(true);
    expect(displayed.isActive()).toBe(true);
    expect(workbench.componentLedBrightness(led)).toBe(0);
    expect(workbench.simulationTimeMs).toBe(0);
  });

  it('rejects queued native history after a source layout commits before Worker generation changes', async () => {
    await mount();
    await loadMountedImages();
    await act(async () => workbench.toggleSimulation());
    const off = observed([{ atMicroseconds: 0, brightness: 0, current: 0 }]);
    await receive(off, true);
    await frame();
    await tick(10);
    const high = observed([
      { atMicroseconds: 0, brightness: 0, current: 0 },
      { atMicroseconds: 7, brightness: 80, current: 0.01 },
      { atMicroseconds: 1_000, brightness: 80, current: 0.01 },
    ]);
    const source = 'void setup(){}void loop(){delay(77);}';
    await act(async () => {
      worker().callbacks!.onCommittedHorizon!(1_000);
      worker().callbacks!.onResult(high.result, high.observation, 'electrothermal-events-v2');
      flushSync(() => workbench.updateArduinoProgram('uno', { arduinoSource: source }));
    });
    // This transport deliberately withholds onGenerationPending. The real
    // source layout alone must reject the already queued old-document work.
    expect(host.querySelector('output')?.getAttribute('data-source')).toBe(source);
    expect(host.querySelector('image[href$="_i080.svg"]')).toBeNull();
    expect(workbench.preparedComponentLedAsset(led)?.asset).toMatch(/_i000\.svg$/);
    await act(async () => worker().callbacks!.onGenerationPending!());
    await receive(off, true);
    await frame();
    await tick(10);
    await receive(high);
    expect(workbench.preparedComponentLedAsset(led)?.asset).toMatch(/_i080\.svg$/);
    expect(workbench.componentLedBrightness(led)).toBe(0);
  });

  async function prepareResidentLowBoundary() {
    await startOptical(100_000);
    const high = workbench.committedComponentLedAsset(led);
    if (!high) throw new Error('The first HIGH must own a native lease');
    const off = [...host.querySelectorAll<SVGImageElement>('image.workbench-led-asset')].find(
      (image) => image !== high.element,
    );
    if (!off) throw new Error('The already-loaded resident OFF image is missing');
    await receiveHeldPrefix(0, 93_750, 100_000);
    const low = opticalReady(100_000, 93_750, 100_000);
    return { low, high, off };
  }

  async function residentLowBoundary() {
    const { low, high, off } = await prepareResidentLowBoundary();
    // The ordinary RAF path is mandatory when the prior mounted vector has
    // not been observed in a render-opportunity task.
    workbench.nativeOpticalPresentation.clearRenderWitness();
    await receive(low);
    assertCommitted(80, 'lit');
    expect(workbench.componentArduinoLActive(initial.components[0]!)).toBe(true);
    return { low, high, off };
  }

  it('presents one already elapsed resident phase and skips the reserved current-vector ACK', async () => {
    const { low, off } = await prepareResidentLowBoundary();
    await tick(10);
    expect(workbench.nativeOpticalPresentation.hasRenderWitness()).toBe(true);
    const queuedFrame = frameSequence;
    await receive(low);
    assertCommitted(0, 'off');
    expect(workbench.componentArduinoLActive(initial.components[0]!)).toBe(false);
    expect(workbench.committedComponentLedAsset(led)?.element).toBe(off);
    expect(frameSequence).toBe(queuedFrame);
    expect(workbench.result).toBe(low.result);
    expect(workbench.simulationTimeMs).toBe(100);

    await requestedHorizon(106_250);
    const same = opticalReady(106_250, 100_000, 100_000);
    await receive(same);
    await frame();
    expect(workbench.simulationTimeMs).toBe(100);
    expect(workbench.result).toBe(low.result);
    await frame();
    expect(workbench.result).toBe(same.result);
    expect(workbench.simulationTimeMs).toBe(106.25);
  });

  it.each(['before its RAF', 'after its first render task'] as const)(
    'retries ready data that arrived %s without overwriting the previous phase',
    async (readyTiming) => {
      const { low } = await prepareResidentLowBoundary();
      await tick(10);
      await receive(low);
      assertCommitted(0, 'off');
      const port = workbench.nativeOpticalPresentation;
      expect(port.hasRenderWitness()).toBe(false);
      await requestedHorizon(120_000);
      const high = observed([
        { atMicroseconds: 100_000, brightness: 0, current: 0 },
        { atMicroseconds: 120_000, brightness: 80, current: 0.01 },
      ]);
      const before = frameSequence;
      if (readyTiming === 'before its RAF') await receive(high);
      await frame();
      assertCommitted(0, 'off');
      expect(port.hasRenderWitness()).toBe(false);
      await tick(0);
      // The real frame's render task observed the original mounted phase.
      expect(port.hasRenderWitness()).toBe(true);
      assertCommitted(0, 'off');
      if (readyTiming === 'after its first render task') await receive(high);
      else await tick(2);
      assertCommitted(80, 'lit');
      expect(workbench.result).toBe(high.result);
      expect(frameSequence).toBe(before + 1);
    },
  );

  it.each([false, true])(
    'uses an SVG loaded before the next refresh without reviving a stopped run (stop=%s)',
    async (stop) => {
      await prepareResidentLowBoundary();
      await tick(10);
      const next = observed([
        { atMicroseconds: 93_750, brightness: 80, current: 0.01 },
        { atMicroseconds: 100_000, brightness: 60, current: 0.008 },
      ]);
      await receive(next);
      assertCommitted(80, 'lit');
      const before = frameSequence;
      const port = workbench.nativeOpticalPresentation;
      const waiting = port.getSnapshot().preparation?.token;
      await tick(2);
      await loadMountedImages(stop ? () => workbench.toggleSimulation() : undefined);
      expect(frameSequence).toBe(before);
      if (stop) {
        expect(workbench.simulationRunning).toBe(false);
        expect(port.getSnapshot().committed).toBeNull();
        return;
      }
      assertCommitted(60, 'lit');
      const live = workbench.committedComponentLedAsset(led);
      expect(waiting).toBeDefined();
      expect(live?.token).not.toBe(waiting);
      await frame(16);
      expect(workbench.committedComponentLedAsset(led)).toBe(live);
      expect(workbench.result).toBe(next.result);
    },
  );

  it('returns an early proposal with an unready asset to the ordinary RAF', async () => {
    const { high } = await prepareResidentLowBoundary();
    await tick(10);
    expect(workbench.nativeOpticalPresentation.hasRenderWitness()).toBe(true);
    const next = observed([
      { atMicroseconds: 93_750, brightness: 80, current: 0.01 },
      { atMicroseconds: 100_000, brightness: 60, current: 0.008 },
    ]);
    await receive(next);
    assertCommitted(80, 'lit');
    expect(workbench.committedComponentLedAsset(led)).toBe(high);
    expect(workbench.nativeOpticalPresentation.getSnapshot().rollback).toBeNull();

    await frame(16);
    await loadMountedImages();
    await frame();
    assertCommitted(60, 'lit');
    expect(workbench.result).toBe(next.result);
  });

  it('restores the exact mounted vector if an early proposal gets no joint layout ACK', async () => {
    const { low, high } = await prepareResidentLowBoundary();
    await tick(10);
    const port = workbench.nativeOpticalPresentation;
    expect(port.hasRenderWitness()).toBe(true);
    const layout = port.afterLayout.bind(port);
    const missed = vi.fn();
    const suspendedLayout = vi.spyOn(port, 'afterLayout').mockImplementation((snapshot) => {
      if (snapshot.observation && snapshot.observation !== snapshot.committed) missed();
      else layout(snapshot);
    });
    await receive(low);
    suspendedLayout.mockRestore();
    expect(missed).toHaveBeenCalled();
    assertCommitted(80, 'lit');
    expect(workbench.committedComponentLedAsset(led)).toBe(high);
    expect(port.getSnapshot().observation).toBe(port.getSnapshot().committed);
    expect(port.getSnapshot().rollback).toBeNull();

    await frame(16);
    assertCommitted(0, 'off');
    expect(workbench.result).toBe(low.result);
  });

  it.each(['native preparation', 'joint layout'] as const)(
    'settles Pause when %s discards an early publication',
    async (during) => {
      const { low, high } = await prepareResidentLowBoundary();
      await tick(10);
      const port = workbench.nativeOpticalPresentation;
      expect(port.hasRenderWitness()).toBe(true);
      const priorResult = workbench.result;
      const priorTime = workbench.simulationTimeMs;
      const priorPreparation = port.getSnapshot().preparation;
      const pausedInLayout = vi.fn();
      onLayoutCommit = () => {
        const snapshot = port.getSnapshot();
        if (
          during === 'native preparation' &&
          (!snapshot.preparation || snapshot.preparation === priorPreparation)
        )
          return;
        if (during === 'joint layout' && snapshot.observation === snapshot.committed) return;
        onLayoutCommit = null;
        workbench.setSimulationRate(0);
        expect(workbench.simulationPacing.read().phase).toBe('pausing');
        pausedInLayout();
      };

      await receive(low);
      expect(pausedInLayout).toHaveBeenCalledTimes(1);
      expect(workbench.simulationPacing.read().phase).toBe('paused');
      expect(workbench.result).toBe(priorResult);
      expect(workbench.simulationTimeMs).toBe(priorTime);
      expect(workbench.committedComponentLedAsset(led)).toBe(high);
      expect(port.getSnapshot().rollback).toBeNull();
      expect(port.getSnapshot().preparation).toBeNull();
      assertCommitted(80, 'lit');
      await frames(2);
      expect(workbench.simulationPacing.read().phase).toBe('paused');
      assertCommitted(80, 'lit');
    },
  );

  it('waits for an ordinary pending native frame before settling Pause with a prior visible vector', async () => {
    const { high } = await prepareResidentLowBoundary();
    await tick(10);
    workbench.nativeOpticalPresentation.clearRenderWitness();
    const next = observed([
      { atMicroseconds: 93_750, brightness: 80, current: 0.01 },
      { atMicroseconds: 100_000, brightness: 60, current: 0.008 },
    ]);
    await receive(next);
    await frame(16);
    const pending = workbench.preparedComponentLedAsset(led);
    expect(pending?.asset).toMatch(/_i060\.svg$/);
    assertCommitted(80, 'lit');

    await act(async () => workbench.setSimulationRate(0));
    expect(workbench.simulationPacing.read().phase).toBe('pausing');
    expect(workbench.preparedComponentLedAsset(led)).toEqual(pending);
    expect(workbench.committedComponentLedAsset(led)).toBe(high);

    await loadMountedImages();
    await frame();
    assertCommitted(60, 'lit');
    expect(workbench.simulationPacing.read().phase).toBe('paused');
  });

  it('rechecks visibility before acknowledging a mounted early proposal', async () => {
    const { low, high } = await prepareResidentLowBoundary();
    await tick(10);
    const port = workbench.nativeOpticalPresentation;
    const layout = port.afterLayout.bind(port);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const hiddenAfterProposal = vi.spyOn(port, 'afterLayout').mockImplementation((snapshot) => {
      if (snapshot.observation && snapshot.observation !== snapshot.committed)
        visibility.mockReturnValue('hidden');
      layout(snapshot);
    });
    await receive(low);
    expect(document.visibilityState).toBe('hidden');
    hiddenAfterProposal.mockRestore();
    visibility.mockRestore();
    assertCommitted(80, 'lit');
    expect(workbench.committedComponentLedAsset(led)).toBe(high);
    expect(port.getSnapshot().rollback).toBeNull();

    await frame(16);
    assertCommitted(0, 'off');
  });

  it.each(['Stop', 'Reset', 'source'] as const)(
    'rejects an already queued early publication across %s',
    async (change) => {
      const { low } = await prepareResidentLowBoundary();
      await tick(10);
      expect(workbench.nativeOpticalPresentation.hasRenderWitness()).toBe(true);
      const stale = worker().callbacks!;
      await act(async () => {
        stale.onCommittedHorizon!(low.observation.toMicroseconds);
        stale.onResult(low.result, low.observation, 'electrothermal-events-v2');
        flushSync(() => {
          if (change === 'Stop') workbench.toggleSimulation();
          if (change === 'Reset') workbench.resetArduinoRuntime('uno');
          if (change === 'source')
            workbench.updateArduinoProgram('uno', {
              arduinoSource: 'void setup(){}void loop(){delay(77);}',
            });
        });
      });
      expect(workbench.result).not.toBe(low.result);
      expect(workbench.nativeOpticalPresentation.getSnapshot().rollback).toBeNull();
      if (change !== 'source')
        expect(workbench.nativeOpticalPresentation.hasRenderWitness()).toBe(false);
      await tick(0);
      expect(workbench.result).not.toBe(low.result);
    },
  );
  it('publishes a loaded resident asset within its first eligible preparation RAF at the real phase deadline', async () => {
    const { off } = await residentLowBoundary();
    const before = frameSequence;
    await frame(16);
    expect(frameSequence).toBe(before + 1);
    expect(frameCallbacks.size).toBe(1);
    assertCommitted(0, 'off');
    expect(workbench.componentArduinoLActive(initial.components[0]!)).toBe(false);
    expect(workbench.committedComponentLedAsset(led)?.element).toBe(off);
    expect(workbench.simulationTimeMs).toBe(100);
  });

  for (const interruption of ['native invalidation', 'Stop', 'Suspense'] as const) {
    it(`rechecks the pending native frame after preparation flush encounters ${interruption}`, async () => {
      const { off } = await residentLowBoundary();
      const beforeModelTime = workbench.simulationTimeMs;
      const previousToken = workbench.preparedComponentLedAsset(led)?.token;
      let pendingToken: string | undefined;
      let interrupted = false;
      let resume: (() => void) | undefined;
      onLayoutCommit = () => {
        const prepared = workbench.preparedComponentLedAsset(led);
        if (!prepared || prepared.token === previousToken) return;
        onLayoutCommit = null;
        pendingToken = prepared.token;
        interrupted = true;
        if (interruption === 'native invalidation') {
          // An actual A -> B -> A href mutation invalidates the issued native
          // binding even though the final URL is unchanged. Only a fresh native
          // load can establish a new lease for this same frozen model frame.
          const href = off.getAttribute('href')!;
          off.setAttribute('href', `${href}?invalidated-native-binding`);
          off.setAttribute('href', href);
        } else if (interruption === 'Stop') {
          workbench.toggleSimulation();
        } else {
          suspendRender = new Promise<void>((resolve) => {
            resume = resolve;
          });
          root.render(createElement(Suspense, { fallback: 'pending' }, createElement(Probe)));
        }
      };
      await frame(16);
      expect(interrupted).toBe(true);
      if (interruption === 'Stop') {
        expect(workbench.simulationRunning).toBe(false);
        expect(workbench.simulationTimeMs).toBe(0);
        expect(workbench.componentLedBrightness(led)).toBe(0);
        expect(workbench.committedComponentLedAsset(led)).toBeUndefined();
        await frames(2);
        expect(workbench.componentLedBrightness(led)).toBe(0);
        return;
      }
      expect(workbench.componentLedBrightness(led)).toBe(80);
      expect(workbench.componentArduinoLActive(initial.components[0]!)).toBe(true);
      expect(workbench.simulationTimeMs).toBe(beforeModelTime);
      expect(workbench.preparedComponentLedAsset(led)?.token).toBe(pendingToken);
      if (interruption === 'Suspense') {
        expect(host.textContent).toContain('pending');
        await frame(16);
        expect(workbench.simulationTimeMs).toBe(beforeModelTime);
        await act(async () => {
          suspendRender = null;
          resume!();
        });
        expect(host.textContent).not.toContain('pending');
      }
      await loadMountedImages();
      // Fresh readiness queues publication; the real parent layout performs ACK.
      expect(workbench.simulationTimeMs).toBe(100);
      expect(workbench.componentLedBrightness(led)).toBe(0);
      expect(workbench.preparedComponentLedAsset(led)?.token).toBe(pendingToken);
      await frame();
      assertCommitted(0, 'off');
      expect(workbench.componentArduinoLActive(initial.components[0]!)).toBe(false);
      expect(workbench.simulationTimeMs).toBe(100);
    });
  }

  it('keeps temporal demand at 1 pace and within 50ms of the last actual native frame', async () => {
    const first = await startOptical(50_000);
    const before = renders;
    worker().update.mockClear();
    for (let turn = 0; turn < 10; turn++) await tick(10);
    // Arrival times must still advance while the visual horizon is held.
    const arrivals = worker().update.mock.calls.map((call) => call[2] as number);
    expect(arrivals.map((t) => t - arrivals[0]!)).toEqual([
      0, 10_000, 20_000, 30_000, 40_000, 50_000, 60_000, 70_000, 80_000, 90_000,
    ]);
    expect(worker().update.mock.calls.map((call) => call[1])).toEqual([
      40_000, 50_000, 50_000, 50_000, 50_000, 50_000, 50_000, 50_000, 50_000, 50_000,
    ]);
    expect(renders).toBe(before);
    expect(workbench.result).toBe(first.result);
    expect(workbench.simulationTimeMs).toBe(0);
    const next = opticalReady(6_250, 0, 50_000);
    await receive(next);
    expect(workbench.result).toBe(first.result);
    await frame();
    expect(workbench.result).toBe(next.result);
    expect(workbench.simulationTimeMs).toBe(6.25);
    assertCommitted(80, 'lit');
    await tick(10);
    expect(worker().update.mock.calls.at(-1)![1]).toBe(56_250);
  });

  it('publishes explicit HIGH and LOW through RAF and layout when a previous frame is unwitnessed', async () => {
    await startOptical(50_000);
    const first = await receiveHeldPrefix(0, 25_000, 50_000);
    expect(workbench.result).toBe(first.result);
    const beforeLow = await receiveHeldPrefix(25_000, 43_750, 50_000);
    await requestedHorizon(50_000);
    const low = opticalReady(50_000, 43_750, 50_000);
    workbench.nativeOpticalPresentation.clearRenderWitness();
    await receive(low);
    expect(low.result.components[0]!.brightness).toBe(0);
    expect(workbench.result).toBe(beforeLow.result);
    assertCommitted(80, 'lit');
    await frame();
    await frames(4);
    expect(workbench.result).toBe(low.result);
    assertCommitted(0, 'off');
    const middle = await receiveHeldPrefix(50_000, 75_000, 50_000);
    expect(workbench.result).toBe(middle.result);
    const beforeHigh = await receiveHeldPrefix(75_000, 93_750, 50_000);
    await requestedHorizon(100_000);
    const high = opticalReady(100_000, 93_750, 50_000);
    workbench.nativeOpticalPresentation.clearRenderWitness();
    await receive(high);
    expect(high.result.components[0]!.brightness).toBe(80);
    expect(workbench.result).toBe(beforeHigh.result);
    assertCommitted(0, 'off');
    await frame();
    await frames(4);
    expect(workbench.result).toBe(high.result);
    assertCommitted(80, 'lit');
  });

  it('samples an actual 30ms phase at current wall time after native startup', async () => {
    await startOptical(30_000);
    await receiveHeldPrefix(0, 25_000, 30_000);
    await requestedHorizon(50_000);
    const low = opticalReady(50_000, 25_000, 30_000);
    await receive(low);
    assertCommitted(0, 'off');
    expect(workbench.simulationTimeMs).toBe(50);
    await requestedHorizon(60_000);
    const high = opticalReady(60_000, 50_000, 30_000);
    await receive(high);
    assertCommitted(0, 'off');
    await frame();
    assertCommitted(0, 'off');
    await frame();
    assertCommitted(80, 'lit');
    expect(workbench.simulationTimeMs).toBe(60);
  });

  it('pairs the accepted mean with the actual result and clears it on Reset and Stop', async () => {
    await startOptical(1000);
    await tick(18);
    await receive(opticalReady(6_250));
    // Reach this mean's 6.25ms endpoint on its eligible preparation RAF.
    // Native loading still precedes the separate following RAF/layout ACK.
    await settleNativeFrame(50);
    await frames(3);
    expect(workbench.simulationTimeMs).toBe(6.25);
    await requestedHorizon(12_500);
    await receive(opticalReady(12_500, 6_250));
    await frame(50);
    expect(workbench.simulationTimeMs).toBe(12.5);
    await requestedHorizon(18_750);
    await receive(opticalReady(18_750, 12_500));
    await frame(50);
    expect(workbench.simulationTimeMs).toBe(18.75);
    await requestedHorizon(25_000);
    const fast = opticalReady(25_000, 18_750);
    const oldCallbacks = worker().callbacks!;
    await receive(fast);
    await settleNativeFrame();
    expect(workbench.result).toBe(fast.result);
    expect(workbench.result!.components[0]!.brightness).toBe(0);
    assertCommitted(40, 'lit');
    await act(async () => workbench.resetArduinoRuntime('uno'));
    expect(worker().restart).toHaveBeenCalledTimes(1);
    expect(workbench.simulationTimeMs).toBe(0);
    expect(workbench.componentLedBrightness(led)).toBe(0);
    expect(workbench.componentVisualState(led)).toBe('off');
    await receive(opticalReady(0), true);
    // The first host interval can be only 2ms after H0: 250us at eighth pace.
    // Let the following real interval request at least the same 500us prefix.
    await tick(20);
    const startup = opticalReady(500);
    await receive(startup);
    await settleNativeFrame();
    expect(workbench.result).toBe(startup.result);
    assertCommitted(80, 'lit');

    await act(async () => workbench.toggleSimulation());
    expect(workbench.componentLedBrightness(led)).toBe(0);
    await act(async () =>
      oldCallbacks.onResult(fast.result, fast.observation, 'electrothermal-events-v2'),
    );
    expect(workbench.componentLedBrightness(led)).toBe(0);
    await act(async () => workbench.toggleSimulation());
    const resetOff = observed([{ atMicroseconds: 0, brightness: 0, current: 0 }]);
    await receive(resetOff, true);
    await settleNativeFrame();
    await act(async () =>
      oldCallbacks.onResult(fast.result, fast.observation, 'electrothermal-events-v2'),
    );
    expect(workbench.result).toBe(resetOff.result);
    assertCommitted(0, 'off');
    expect(api.saveDraft).not.toHaveBeenCalled();
  });

  it('shows a conducting destructive preview as overcurrent and actual failure as burned', async () => {
    await mount();
    await act(async () => workbench.toggleSimulation());
    // These boundary states are independently obtained from the real engine in
    // led-temporal-presentation.spec; this induced transport tests mounted mapping.
    const before = {
      componentId: 'led',
      brightness: 100,
      current: 0.397126331189,
      lit: true,
      stressState: 'burned',
      deviceHealth: 'overheated',
      damageState: 'none',
      presentationState: 'destructive',
      voltageDrop: 2,
      terminalVoltages: {},
    } as SolveResult['components'][number];
    await receive(
      observed([{ atMicroseconds: 0, brightness: 100, current: before.current }], before),
      true,
    );
    await settleNativeFrame();
    assertCommitted(100, 'overcurrent');
    for (const failure of [
      { presentationState: 'failed' },
      { deviceHealth: 'failed_open' },
      { damageState: 'failed' },
    ] as const) {
      const failed = {
        ...before,
        ...failure,
        brightness: 0,
        current: 0,
        lit: false,
        junctionState: 'reverse_blocking' as const,
      };
      await receive(observed([{ atMicroseconds: 0, brightness: 0, current: 0 }], failed));
      await settleNativeFrame();
      assertCommitted(0, 'burned');
    }
  });
});
