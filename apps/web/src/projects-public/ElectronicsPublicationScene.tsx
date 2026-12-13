import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type {
  ClassroomElectronicsSimulation,
  ClassroomFreeElectronicsSimulation,
  ElectronicsDisplayArtifact,
  ElectronicsSimulationArtifact,
  PublicDisplayComponent,
} from '@asa-lab/contracts';
import type { SchematicComponent } from '../api';
import { catalogEntry, renderedSize, terminalPosition } from '../electronics/component-catalog';
import {
  NativeOpticalProvider,
  ProductionComponentVisual,
} from '../electronics/NativeOpticalComponentVisual';
import { NativeOpticalPresentation } from '../electronics/native-optical-presentation';
import { ordinaryLedVisualState } from '../electronics/component-result-presentation';
import { PublicElectronicsRuntime, publicSimulationDocument } from './electronics-public-runtime';
import { componentTransform } from '../electronics/workbench-model';
import { roundedWirePath, wirePoints } from '../electronics/workbench-geometry';
import {
  fitPublicView,
  panZoomPublicView,
  wheelZoomFactor,
  zoomedWidth,
} from './public-view-gesture';
import { ProjectPlaybackTools } from '../modules/ProjectPlaybackStage';
import {
  FitIcon,
  MoreIcon,
  PlayIcon,
  RotateIcon,
  StopIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from '../electronics/workbench-icons';

import {
  publishedArduinoPrograms,
  useArduinoProgramPreview,
  type PreviewBoard,
} from './ArduinoProgramPreview';
import './public-electronics.css';

/** Reconstruct only validated display fields; never accept an editor property bag. */
export function publicDisplayComponentModel(source: PublicDisplayComponent): SchematicComponent {
  const visual = source.visualProperties;
  const properties = Object.freeze({
    ...(visual?.mirrorX !== undefined ? { mirrorX: visual.mirrorX } : {}),
    ...(visual?.mirrorY !== undefined ? { mirrorY: visual.mirrorY } : {}),
    ...(visual?.pinLayout !== undefined ? { pinLayout: visual.pinLayout } : {}),
  });
  const component: SchematicComponent = {
    id: source.id,
    kind: source.kind,
    value: source.value,
    position: Object.freeze({ ...source.position }),
    ...(source.componentTypeId !== undefined ? { componentTypeId: source.componentTypeId } : {}),
    ...(source.variantId !== undefined ? { variantId: source.variantId } : {}),
    ...(source.rotation !== undefined ? { rotation: source.rotation } : {}),
    ...(source.name !== undefined ? { name: source.name } : {}),
    ...(source.state !== undefined ? { state: source.state } : {}),
    ...(source.pinIds ? { pinIds: [...source.pinIds] } : {}),
    stateProperties: properties,
  };
  if (component.pinIds) Object.freeze(component.pinIds);
  return Object.freeze(component);
}

function connectionPoints(
  wire: ElectronicsDisplayArtifact['connections'][number],
  from: SchematicComponent,
  to: SchematicComponent,
) {
  const a = terminalPosition(from, from.position, wire.from.terminal, from.rotation);
  const b = terminalPosition(to, to.position, wire.to.terminal, to.rotation);
  if (!a || !b) throw new Error('Unsupported public terminal');
  return wirePoints(a, b, wire.vertices);
}

/** An immutable display or simulation payload. The editor is never mounted. */
export function ElectronicsPublicationScene({
  artifact,
  onReady,
  onUnavailable,
}: {
  readonly artifact: ElectronicsDisplayArtifact | ElectronicsSimulationArtifact;
  readonly onReady?: () => void;
  readonly onUnavailable?: (message?: string) => void;
}): JSX.Element {
  const programs = useMemo(
    () => (artifact.schemaVersion === 3 ? publishedArduinoPrograms(artifact.components) : []),
    [artifact],
  );
  return (
    <ElectronicsPlaybackScene
      key={`${artifact.provenance.publicationId}:${artifact.provenance.revisionNumber}`}
      source={artifact}
      programs={programs}
      {...(onReady ? { onReady } : {})}
      {...(onUnavailable ? { onUnavailable } : {})}
    />
  );
}

export function ClassroomElectronicsSimulationScene({
  source,
  programs,
}: {
  readonly source: ClassroomElectronicsSimulation | ClassroomFreeElectronicsSimulation;
  readonly programs: readonly PreviewBoard[];
}): JSX.Element {
  return (
    <ElectronicsPlaybackScene
      key={
        'submissionId' in source
          ? `${source.submissionId}:${source.projectVersionId}`
          : `${source.projectId}:${source.revision}`
      }
      source={source}
      programs={programs}
    />
  );
}

function ElectronicsPlaybackScene({
  source,
  programs,
  onReady,
  onUnavailable,
}: {
  readonly source:
    | ElectronicsDisplayArtifact
    | ElectronicsSimulationArtifact
    | ClassroomElectronicsSimulation
    | ClassroomFreeElectronicsSimulation;
  readonly programs: readonly PreviewBoard[];
  readonly onReady?: () => void;
  readonly onUnavailable?: (message?: string) => void;
}): JSX.Element {
  const classroom = 'simulation' in source;
  const artifact = classroom ? source.simulation : source;
  const [runtime, setRuntime] = useState<PublicElectronicsRuntime | null>(null);
  const [ready, setReady] = useState(false);
  const [message, setMessage] = useState('');
  const program = useArduinoProgramPreview(programs);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [inputs, setInputs] = useState<ReadonlyMap<string, SchematicComponent>>(new Map());
  const idlePort = useMemo(() => new NativeOpticalPresentation(), []);
  const section = useRef<HTMLElement>(null);
  const activeRuntime = useRef<PublicElectronicsRuntime | null>(null);
  useEffect(() => {
    if (section.current) onReady?.();
  }, [onReady, source]);
  const unavailable = useRef(onUnavailable);
  useEffect(() => {
    unavailable.current = onUnavailable;
  }, [onUnavailable]);
  const stop = () => activeRuntime.current?.dispose();
  const start = useCallback(() => {
    if (
      activeRuntime.current ||
      document.hidden ||
      (!('simulation' in source) && source.schemaVersion !== 3)
    )
      return;
    setMessage('');
    try {
      const next = new PublicElectronicsRuntime(source, (reason, failed) => {
        if (activeRuntime.current !== next) return;
        activeRuntime.current = null;
        setRuntime(null);
        setInputs(new Map());
        setMessage(reason ?? '');
        if (failed) unavailable.current?.(reason);
      });
      activeRuntime.current = next;
      setRuntime(next);
      setReady(false);
      next.start(() => {
        if (activeRuntime.current === next) setReady(true);
      });
    } catch {
      const failed = activeRuntime.current;
      activeRuntime.current = null;
      failed?.dispose();
      setRuntime(null);
      setMessage('Не удалось запустить симуляцию. Схему можно рассмотреть и запустить снова.');
    }
  }, [source]);
  useEffect(() => {
    setRuntime(null);
    setInputs(new Map());
    setMessage('');
    let pending = true;
    const visibility = () => {
      if (document.hidden) {
        activeRuntime.current?.stop('Просмотр приостановлен в фоновой вкладке.');
      } else if (pending) {
        pending = false;
        start();
      }
    };
    // Defer until mount is confirmed. Do not start a second worker after
    // StrictMode cleanup, or resume a stopped session on tab changes.
    queueMicrotask(visibility);
    const blur = () => activeRuntime.current?.stop('Просмотр остановлен при потере фокуса.');
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('blur', blur);
    return () => {
      pending = false;
      const previous = activeRuntime.current;
      activeRuntime.current = null;
      previous?.dispose();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('blur', blur);
    };
  }, [start]);
  const input = (id: string, patch: Pick<SchematicComponent, 'state' | 'wiperPosition'>) => {
    const updated = activeRuntime.current?.input(id, patch);
    if (updated) setInputs((current) => new Map(current).set(id, updated));
  };
  const scene = useMemo(() => {
    const simulation = artifact.schemaVersion === 3 ? publicSimulationDocument(artifact) : null;
    const components = artifact.components.map((source, index) => {
      const component = simulation?.components[index] ?? publicDisplayComponentModel(source);
      const entry = catalogEntry(component);
      if (!entry) throw new Error('Unsupported public component');
      return Object.freeze({
        component,
        entry,
        size: renderedSize(entry),
        bounds: renderedSize(entry, component.rotation),
      });
    });
    const indexed = new Map(components.map((item) => [item.component.id, item]));
    const wires = artifact.connections.map((wire) => {
      const from = indexed.get(wire.from.componentId)?.component;
      const to = indexed.get(wire.to.componentId)?.component;
      if (!from || !to) throw new Error('Unsupported public terminal');
      return { wire, from, to, points: connectionPoints(wire, from, to) };
    });
    function* points() {
      for (const { component, bounds } of components) {
        const { x, y } = component.position;
        yield component.position;
        yield { x: x + bounds.width, y: y + bounds.height };
      }
      for (const wire of wires) yield* wire.points;
    }
    return {
      components,
      wires: wires.map(({ wire, from, to, points }) => ({
        wire,
        from,
        to,
        path: roundedWirePath(points),
      })),
      fit: fitPublicView(points()),
    };
  }, [artifact]);
  const parts = useMemo(
    () =>
      scene.components.map((part) => {
        const changed = inputs.get(part.component.id);
        return changed ? { ...part, component: changed } : part;
      }),
    [scene, inputs],
  );
  // An input can move a terminal alias. Resolve it with the editor's geometry
  // while keeping the fitted viewport independent of transient inputs.
  const wires = useMemo(
    () =>
      scene.wires.map((initial) => {
        const { wire, from, to } = initial;
        const currentFrom = inputs.get(from.id) ?? from;
        const currentTo = inputs.get(to.id) ?? to;
        if (currentFrom === from && currentTo === to) return initial;
        return {
          ...initial,
          path: roundedWirePath(connectionPoints(wire, currentFrom, currentTo)),
        };
      }),
    [scene, inputs],
  );
  const [view, setView] = useState(scene.fit);
  const pointers = useRef(
    new Map<number, { x: number; y: number; originX: number; originY: number; input: boolean }>(),
  );
  const multi = useRef(false);
  const suppressInput = useRef(false);
  useEffect(() => {
    const clear = () => {
      pointers.current.clear();
      multi.current = false;
      suppressInput.current = true;
    };
    window.addEventListener('blur', clear);
    return () => window.removeEventListener('blur', clear);
  }, []);
  const svg = useRef<SVGSVGElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const changed = () => setFullscreen(document.fullscreenElement === section.current);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);
  const fullscreenLabel = fullscreen ? 'Выйти из полного экрана' : 'На весь экран';
  useEffect(() => {
    const node = svg.current;
    if (!node) return;
    const wheel = (event: WheelEvent) => {
      if (event.defaultPrevented || !event.deltaY || !event.cancelable) return;
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      event.preventDefault();
      const cursor = { x: event.clientX, y: event.clientY };
      const factor = wheelZoomFactor(event.deltaY, event.deltaMode, rect.height);
      setView((current) =>
        panZoomPublicView(current, rect, cursor, cursor, factor, scene.fit.width),
      );
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [scene.fit.width]);
  const zoom = (factor: number) =>
    setView((current) => {
      const width = zoomedWidth(current, scene.fit.width, factor);
      const height = (width * current.height) / current.width;
      return {
        x: current.x + (current.width - width) / 2,
        y: current.y + (current.height - height) / 2,
        width,
        height,
      };
    });
  return (
    <section
      ref={section}
      onKeyDown={program.onKeyDown}
      className="public-electronics-viewer"
      data-wide={scene.fit.width > scene.fit.height * 1.65}
      aria-busy={Boolean(runtime) && !ready}
      data-testid={classroom ? 'classroom-electronics-viewer' : 'public-electronics-viewer'}
      aria-label={
        !classroom
          ? 'Опубликованная электрическая схема'
          : 'submissionId' in source
            ? 'Сданная электрическая схема'
            : 'Сохранённая электрическая схема'
      }
    >
      <ProjectPlaybackTools fullscreen={fullscreen}>
        <div className="public-electronics-tools" role="toolbar" aria-label="Просмотр схемы">
          {artifact.schemaVersion === 3 && (
            <>
              {runtime && (
                <button
                  type="button"
                  data-testid="public-electronics-reset"
                  aria-label="Перезапустить схему"
                  title="Перезапустить схему"
                  onClick={() => {
                    stop();
                    start();
                  }}
                >
                  <RotateIcon width={20} height={20} />
                </button>
              )}
              <button
                type="button"
                data-testid={classroom ? 'classroom-electronics-start' : 'public-electronics-start'}
                aria-label={runtime ? 'Остановить' : 'Запустить'}
                className={runtime ? 'circuit-stop' : 'circuit-start'}
                title={runtime ? 'Остановить' : 'Запустить'}
                onClick={runtime ? stop : start}
              >
                {runtime ? (
                  <StopIcon width={19} height={19} />
                ) : (
                  <PlayIcon width={20} height={20} />
                )}
              </button>
            </>
          )}
          {program.button}
          <button
            type="button"
            className="public-electronics-more"
            aria-label="Инструменты просмотра"
            title="Инструменты просмотра"
            aria-expanded={toolsOpen}
            onClick={() => setToolsOpen((v) => !v)}
          >
            <MoreIcon width={20} height={20} />
          </button>
          <div className={`public-electronics-secondary-tools${toolsOpen ? ' is-open' : ''}`}>
            <button
              type="button"
              data-testid="public-electronics-zoom-out"
              aria-label="Уменьшить схему"
              title="Уменьшить схему"
              onClick={() => zoom(1.25)}
            >
              <ZoomOutIcon width={20} height={20} />
            </button>
            <output aria-label="Масштаб">
              {Math.round((scene.fit.width / view.width) * 100)}%
            </output>
            <button
              type="button"
              data-testid="public-electronics-zoom-in"
              aria-label="Увеличить схему"
              title="Увеличить схему"
              onClick={() => zoom(0.8)}
            >
              <ZoomInIcon width={20} height={20} />
            </button>
            <button
              type="button"
              data-testid="public-electronics-fit"
              aria-label="Вписать схему"
              title="Вписать схему"
              onClick={() => setView(scene.fit)}
            >
              <FitIcon width={19} height={19} />
            </button>
            <button
              type="button"
              aria-label={fullscreenLabel}
              title={fullscreenLabel}
              onClick={() => {
                const request = fullscreen
                  ? document.exitFullscreen?.()
                  : section.current?.requestFullscreen?.();
                const failed = () => setMessage('Полноэкранный режим недоступен.');
                if (request) void request.catch(failed);
                else failed();
              }}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path
                  d={
                    fullscreen
                      ? 'M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5'
                      : 'M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5'
                  }
                />
              </svg>
            </button>
          </div>
        </div>
      </ProjectPlaybackTools>
      {message ? (
        <p role="status" className="public-electronics-hint">
          {message}
        </p>
      ) : null}
      <NativeOpticalProvider port={runtime?.port ?? idlePort}>
        <svg
          ref={svg}
          data-testid="public-electronics-scene"
          className="public-electronics-scene"
          viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
          tabIndex={0}
          role={artifact.schemaVersion === 3 ? 'group' : 'img'}
          aria-label="Схема. Перетаскивайте мышью или пальцем. Меняйте масштаб колёсиком или двумя пальцами. Стрелки перемещают, плюс и минус меняют масштаб, Home вписывает схему."
          onKeyDown={(event) => {
            const direction = {
              ArrowLeft: [-1, 0],
              ArrowRight: [1, 0],
              ArrowUp: [0, -1],
              ArrowDown: [0, 1],
            }[event.key];
            if (direction) {
              event.preventDefault();
              setView((current) => ({
                ...current,
                x: current.x + (direction[0]! * current.width) / 10,
                y: current.y + (direction[1]! * current.height) / 10,
              }));
            } else if (['+', '=', '-', 'Home'].includes(event.key)) {
              event.preventDefault();
              if (event.key === 'Home') setView(scene.fit);
              else zoom(event.key === '-' ? 1.25 : 0.8);
            }
          }}
          onPointerDownCapture={(event) => {
            if (event.button !== 0) return;
            if (pointers.current.size === 0) {
              multi.current = false;
              suppressInput.current = false;
            }
            const interactive =
              event.target instanceof Element &&
              Boolean(event.target.closest('[data-public-input]'));
            pointers.current.set(event.pointerId, {
              x: event.clientX,
              y: event.clientY,
              originX: event.clientX,
              originY: event.clientY,
              input: interactive,
            });
            if (pointers.current.size > 1) {
              multi.current = true;
              suppressInput.current = true;
              for (const c of scene.components)
                if (c.component.kind === 'button') input(c.component.id, { state: false });
              for (const id of pointers.current.keys()) event.currentTarget.setPointerCapture(id);
            } else if (interactive) return;
            else event.currentTarget.setPointerCapture(event.pointerId);
            event.preventDefault();
            event.stopPropagation();
          }}
          onPointerMoveCapture={(event) => {
            const previous = pointers.current.get(event.pointerId);
            if (!previous) return;
            const before = [...pointers.current.values()];
            const next = { ...previous, x: event.clientX, y: event.clientY };
            pointers.current.set(event.pointerId, next);
            if (Math.hypot(next.x - next.originX, next.y - next.originY) > 6)
              suppressInput.current = true;
            if (!multi.current && previous.input) return;
            event.preventDefault();
            event.stopPropagation();
            const after = [...pointers.current.values()];
            if (multi.current && after.length < 2) return;
            const a = before[0]!,
              b = before[1],
              c = after[0]!,
              d = after[1];
            const from = b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : a;
            const to = d ? { x: (c.x + d.x) / 2, y: (c.y + d.y) / 2 } : c;
            const distance = b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
            const nextDistance = d ? Math.hypot(c.x - d.x, c.y - d.y) : 0;
            const factor = distance > 4 && nextDistance > 4 ? distance / nextDistance : 1;
            const rect = event.currentTarget.getBoundingClientRect();
            setView((current) =>
              panZoomPublicView(current, rect, from, to, factor, scene.fit.width),
            );
          }}
          onPointerUpCapture={(event) => {
            pointers.current.delete(event.pointerId);
            if (multi.current) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
          onPointerCancelCapture={(event) => {
            pointers.current.delete(event.pointerId);
            suppressInput.current = true;
            for (const c of scene.components)
              if (c.component.kind === 'button') input(c.component.id, { state: false });
          }}
          onLostPointerCapture={(event) => {
            if (event.target === event.currentTarget) pointers.current.delete(event.pointerId);
          }}
        >
          <g data-testid="public-electronics-viewport">
            {wires.map(({ wire, path }) => (
              <path
                key={wire.id}
                data-testid="public-electronics-wire"
                data-wire-id={wire.id}
                d={path}
                fill="none"
                stroke={wire.color ?? '#287b63'}
                strokeWidth={4}
                strokeLinecap="round"
                strokeLinejoin="round"
                pointerEvents="none"
              />
            ))}
            {parts.map(({ component, entry, size }) => (
              <g
                key={component.id}
                data-testid="public-electronics-component"
                data-component-id={component.id}
                transform={componentTransform(component)}
              >
                <PublicComponentVisual
                  component={component}
                  entry={entry}
                  width={size.width}
                  height={size.height}
                  runtime={runtime}
                />
                {runtime &&
                ready &&
                ['button', 'switch', 'potentiometer'].includes(component.kind) ? (
                  <rect
                    data-public-input=""
                    data-testid={`public-input-${component.id}`}
                    width={size.width}
                    height={size.height}
                    fill="transparent"
                    role={component.kind === 'potentiometer' ? 'slider' : 'button'}
                    tabIndex={0}
                    aria-label={component.name ?? component.kind}
                    aria-pressed={
                      component.kind === 'button' || component.kind === 'switch'
                        ? component.state === true
                        : undefined
                    }
                    aria-valuemin={component.kind === 'potentiometer' ? 0 : undefined}
                    aria-valuemax={component.kind === 'potentiometer' ? 100 : undefined}
                    aria-valuenow={
                      component.kind === 'potentiometer'
                        ? Math.round((component.wiperPosition ?? 0.5) * 100)
                        : undefined
                    }
                    style={{ cursor: 'pointer', touchAction: 'none' }}
                    onPointerDown={(event) => {
                      event.stopPropagation();
                      event.preventDefault();
                      if (event.button !== 0) return;
                      event.currentTarget.setPointerCapture(event.pointerId);
                      if (component.kind === 'button') input(component.id, { state: true });
                      else if (event.pointerType === 'touch') return;
                      else if (component.kind === 'switch')
                        input(component.id, { state: !component.state });
                      else
                        input(component.id, {
                          wiperPosition:
                            (component.wiperPosition ?? 0.5) + 0.1 > 1
                              ? 0
                              : (component.wiperPosition ?? 0.5) + 0.1,
                        });
                    }}
                    onPointerUp={(event) => {
                      event.stopPropagation();
                      if (component.kind === 'button') input(component.id, { state: false });
                      else if (event.pointerType === 'touch' && !suppressInput.current) {
                        if (component.kind === 'switch')
                          input(component.id, { state: !component.state });
                        else
                          input(component.id, {
                            wiperPosition:
                              (component.wiperPosition ?? 0.5) + 0.1 > 1
                                ? 0
                                : (component.wiperPosition ?? 0.5) + 0.1,
                          });
                      }
                    }}
                    onPointerCancel={() => {
                      if (component.kind === 'button') input(component.id, { state: false });
                    }}
                    onLostPointerCapture={() => {
                      if (component.kind === 'button') input(component.id, { state: false });
                    }}
                    onBlur={() => {
                      if (component.kind === 'button') input(component.id, { state: false });
                    }}
                    onKeyDown={(event) => {
                      event.stopPropagation();
                      if (
                        component.kind === 'potentiometer' &&
                        ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)
                      ) {
                        event.preventDefault();
                        input(component.id, {
                          wiperPosition: Math.max(
                            0,
                            Math.min(
                              1,
                              (component.wiperPosition ?? 0.5) +
                                (['ArrowRight', 'ArrowUp'].includes(event.key) ? 0.05 : -0.05),
                            ),
                          ),
                        });
                      } else if ([' ', 'Enter'].includes(event.key)) {
                        event.preventDefault();
                        if (!event.repeat && component.kind !== 'potentiometer')
                          input(component.id, {
                            state: component.kind === 'button' ? true : !component.state,
                          });
                      }
                    }}
                    onKeyUp={(event) => {
                      event.stopPropagation();
                      if (
                        [' ', 'Enter'].includes(event.key) &&
                        component.kind === 'button' &&
                        component.state
                      ) {
                        event.preventDefault();
                        input(component.id, { state: false });
                      }
                    }}
                  />
                ) : null}
              </g>
            ))}
          </g>
        </svg>
      </NativeOpticalProvider>
      {program.panel}
    </section>
  );
}

export function PublicComponentVisual({
  runtime,
  ...props
}: Omit<Parameters<typeof ProductionComponentVisual>[0], 'visualState' | 'simulationRunning'> & {
  runtime: PublicElectronicsRuntime | null;
}) {
  const idle = useMemo(() => new NativeOpticalPresentation(), []);
  const port = runtime?.port ?? idle;
  const snapshot = useSyncExternalStore(port.subscribe, port.getSnapshot, port.getSnapshot);
  const result = port.resultMap(snapshot.committed).get(props.component.id);
  const state =
    props.component.kind === 'led' && runtime
      ? ordinaryLedVisualState(result)
      : props.component.kind === 'button'
        ? props.component.state
          ? 'pressed'
          : 'default'
        : props.component.kind === 'switch'
          ? props.component.state
            ? 'on'
            : 'off'
          : 'default';
  return (
    <ProductionComponentVisual
      {...props}
      visualState={state}
      result={result}
      simulationRunning={Boolean(runtime)}
      simulationTimeMs={(snapshot.committed?.frame.atMicroseconds ?? 0) / 1000}
      {...(runtime ? { onLedAssetReadiness: runtime.assetReadiness } : {})}
    />
  );
}
