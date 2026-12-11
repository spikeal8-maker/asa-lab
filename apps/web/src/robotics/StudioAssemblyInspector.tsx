import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckIcon, InspectIcon, RotateIcon, SearchIcon } from '../electronics/workbench-icons';
import { AlignIcon, MoveIcon, RulerIcon, UngroupIcon } from '../three-d/three-d-icons';
import {
  STUDIO_ARM_SENSORS,
  STUDIO_ARM_TOOLS,
  STUDIO_ASSEMBLY_PARTS,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import type { RoboticsWorldDocument } from '@asa-lab/robotics/world-document';
import {
  MANIPULATOR_LIMITS,
  MANIPULATOR_PRESETS,
  createManipulatorConfig,
  getManipulatorPose,
  manipulatorJointLabels,
  type ArmConfig,
} from './studio-arm-model.js';
import {
  isArm,
  StudioAssemblyViewport,
  type StudioAssemblyId,
  type StudioAssemblyView,
} from './studio-assembly-model';
import creditsUrl from './assets/studio-assemblies-attribution.txt?url';
import ttCredits from './assets/studio-tt-attribution.txt?url';
import ev3Credits from './assets/studio-ev3-attribution.txt?url';
import fabricationCredits from './assets/studio-fabrication/attribution.txt?url';
import './studio-assembly.css';
import { StudioEv3Preview } from './StudioEv3Preview';
import { StudioRoverCatalog } from './StudioRoverCatalog';
import {
  roverInspector,
  type StudioRoverPlacement,
  type StudioRoverSettings,
} from './studio-rover';

const mobilePresets = [
  {
    id: 'user',
    label: 'Авторский',
    optionLabel: 'Авторская · TT',
    description: 'TT · колёса 65 мм',
  },
  {
    id: 'round',
    label: 'Компактный',
    optionLabel: 'Круглая · N20',
    description: 'N20 · колёса 42 мм',
  },
  {
    id: 'ev3',
    label: 'LEGO Education EV3',
    optionLabel: 'LEGO Education EV3',
    description: 'Учебная сборка',
  },
] as const;
const ready = [
  ...mobilePresets,
  ...MANIPULATOR_PRESETS.filter((item) => item.profile === 'standard'),
];
const all = [...mobilePresets, ...MANIPULATOR_PRESETS];
const empty: StudioAssemblyDocument = { version: 1, selected: 'user', arms: {} };
type Gesture = { base: StudioAssemblyDocument; pose?: ArmConfig };
type RoverPlacement = NonNullable<ReturnType<ReturnType<typeof roverInspector>['placement']>>;
type RoverDrag = {
  base: StudioAssemblyDocument;
  slot: string;
  pointerId: number;
  start: { x: number; y: number; z: number };
  placement: RoverPlacement;
  next?: StudioRoverPlacement;
};
function armSettings({ angles, gripper, tool, toolActive, sensors }: ArmConfig) {
  const installed = STUDIO_ARM_SENSORS.filter(({ id }) => sensors[id]);
  return {
    angles,
    gripper,
    tool,
    toolActive,
    ...(installed.length
      ? { sensors: Object.fromEntries(installed.map(({ id }) => [id, true])) }
      : {}),
  };
}
const roverModes = [
  ['select', 'Выбрать деталь', InspectIcon],
  ['move', 'Переместить деталь', MoveIcon],
  ['orbit', 'Вращать модель', RotateIcon],
  ['measure', 'Измерить расстояние', RulerIcon],
] as const;

const cameraModes = [
  ['perspective', '3D', 'Перспектива'],
  ['top', 'Сверху', 'Вид сверху'],
  ['front', 'Спереди', 'Вид спереди'],
] as const;

export function StudioAssemblyInspector({
  active,
  toolbarHost,
  value = empty,
  world,
  onCommit,
}: {
  active: boolean;
  toolbarHost?: HTMLElement | null;
  value: StudioAssemblyDocument | undefined;
  world?: RoboticsWorldDocument;
  onCommit: (value: StudioAssemblyDocument) => boolean;
}) {
  const id = value.selected;
  const rover = id === 'user' || id === 'round' ? id : null;
  const roverSettings = rover ? value.rovers?.[rover] : undefined;
  const roverDrag = useRef<RoverDrag | null>(null);
  const pointerStart = useRef<{ x: number; y: number } | null>(null);
  const [partCardHost, setPartCardHost] = useState<HTMLDivElement | null>(null);
  const [roverSlot, setRoverSlot] = useState<string | null>(null);
  const [centerMass, setCenterMass] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [roverMode, setRoverMode] = useState<(typeof roverModes)[number][0]>('select');
  const measurementStart = useRef<ReturnType<StudioAssemblyViewport['pickPoint']>>(null);
  const [measurement, setMeasurement] = useState<'start' | 'finish' | number>('start');
  const gesture = useRef<Gesture | null>(null);
  const [preview, setPreview] = useState<Gesture | null>(null);
  const [view, setView] = useState<StudioAssemblyView>('perspective');
  const requestedView = useRef(view);
  const [dock, setDock] = useState(true);
  const [libraryView, setLibraryView] = useState<'catalog' | 'assembly'>('catalog');
  const [status, setStatus] = useState<'webgl' | 'model' | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [focusCard, setFocusCard] = useState<StudioAssemblyId | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const previews = useRef(new Map<StudioAssemblyId, HTMLCanvasElement>());
  const visiblePreviews = useRef(new Set<HTMLCanvasElement>());
  const viewport = useRef<StudioAssemblyViewport | null>(null);
  const partThumbnail = useCallback((part: string, element: HTMLCanvasElement, yaw?: number) => {
    void viewport.current?.partThumbnail(part, element, yaw).catch(() => {});
  }, []);
  const rotateWheels = useCallback(
    (b: number, c: number) => viewport.current?.rotateEv3Wheels(b, c),
    [],
  );
  const selected = all.find((p) => p.id === id)!;
  const savedPose = isArm(id) ? value.arms[id] : undefined;
  const persisted = useMemo(() => {
    if (!isArm(id)) return undefined;
    const initial = createManipulatorConfig(id);
    return savedPose
      ? {
          ...initial,
          ...savedPose,
          targets: savedPose.angles,
          targetGripper: savedPose.gripper,
          sensors: { ...initial.sensors, ...savedPose.sensors },
        }
      : initial;
  }, [id, savedPose]);
  const arm = preview?.base === value && preview.pose ? preview.pose : persisted;
  const toolPosition = useMemo(
    () => (active && arm ? getManipulatorPose({ manipulator: arm }).tcp.toArray() : undefined),
    [active, arm],
  );
  const choices = id === 'arm-articulated-long' || value.arms['arm-articulated-long'] ? all : ready;
  useEffect(() => {
    gesture.current = null;
    setPreview(null);
  }, [value, active]);

  useEffect(() => {
    const drag = roverDrag.current;
    if (drag && (!active || drag.base !== value)) {
      roverDrag.current = null;
      viewport.current?.setRoverDragging(false);
    }
  }, [value, active]);

  useEffect(() => {
    const element = canvas.current;
    if (!active || !element) return;
    let viewer: StudioAssemblyViewport;
    try {
      viewer = new StudioAssemblyViewport(element);
      viewer.fit(requestedView.current);
      viewport.current = viewer;
      setStatus(null);
    } catch {
      setStatus('webgl');
      return;
    }
    return () => {
      viewport.current = null;
      viewer.dispose();
    };
  }, [active]);

  useEffect(() => {
    const viewer = viewport.current;
    if (!active || !viewer) return;
    let current = true;
    setStatus(null);
    void viewer.display(id, arm, roverSettings, roverSlot ?? undefined, centerMass).catch(() => {
      if (current) setStatus('model');
    });
    return () => {
      current = false;
    };
  }, [id, arm, active, loadAttempt, roverSettings, roverSlot, centerMass]);

  useEffect(() => {
    const viewer = viewport.current;
    if (!active || !dock || libraryView !== 'catalog' || !viewer) return;
    const visible = visiblePreviews.current;
    const resize = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const card = entry.target as HTMLCanvasElement;
        if (!visible.has(card)) continue;
        const preset = card.dataset.preset as StudioAssemblyId;
        void viewer.thumbnail(preset, card, 0, value.rovers).catch(() => {});
      }
    });
    // The viewport root also accounts for clipping by the scrollable library.
    const intersection =
      typeof IntersectionObserver === 'undefined'
        ? undefined
        : new IntersectionObserver((entries) => {
            for (const entry of entries) {
              const card = entry.target as HTMLCanvasElement;
              if (entry.isIntersecting) {
                visible.add(card);
                resize.observe(card);
              } else {
                visible.delete(card);
                resize.unobserve(card);
              }
            }
          });
    for (const card of previews.current.values()) {
      if (intersection) intersection.observe(card);
      else {
        visible.add(card);
        resize.observe(card);
      }
    }
    return () => {
      intersection?.disconnect();
      resize.disconnect();
      visible.clear();
    };
  }, [dock, active, choices, libraryView, value.rovers]);

  useEffect(() => {
    const viewer = viewport.current;
    const element = focusCard && previews.current.get(focusCard);
    if (!active || !dock || libraryView !== 'catalog' || !viewer || !element || !focusCard) return;
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    let angle = 0;
    let timer: number | undefined;
    const stop = () => {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
    };
    const start = () => {
      stop();
      if (document.hidden || media.matches) return;
      timer = window.setInterval(() => {
        if (!visiblePreviews.current.has(element)) return;
        const rect = element.getBoundingClientRect();
        if (!rect.width || rect.bottom < 0 || rect.top > innerHeight) return;
        angle += 0.09;
        void viewer.thumbnail(focusCard, element, angle, value.rovers).catch(() => {});
      }, 110);
    };
    start();
    document.addEventListener('visibilitychange', start);
    media.addEventListener('change', start);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', start);
      media.removeEventListener('change', start);
    };
  }, [focusCard, dock, active, libraryView, value.rovers]);

  function choose(next: StudioAssemblyId) {
    if (next !== id) {
      setRoverSlot(null);
      measurementStart.current = null;
      setMeasurement('start');
      // Keep an imported legacy profile in the library after browsing another model.
      const arms =
        id === 'arm-articulated-long' && !savedPose && persisted
          ? { ...value.arms, [id]: armSettings(persisted) }
          : value.arms;
      onCommit({ ...value, selected: next, arms });
    }
    selectView('perspective');
  }
  function chooseRover(next: 'user' | 'round', chassis: string) {
    const nextSettings = value.rovers?.[next];
    onCommit({
      ...value,
      selected: next,
      rovers: {
        ...value.rovers,
        [next]: { ...nextSettings, parts: { ...nextSettings?.parts, chassis } },
      },
    });
    setRoverSlot(null);
    selectView('perspective');
  }
  function saveRover(next: StudioRoverSettings) {
    if (rover) onCommit({ ...value, rovers: { ...value.rovers, [rover]: next } });
  }
  function saveArm(next: ArmConfig) {
    if (!isArm(id)) return;
    onCommit({ ...value, arms: { ...value.arms, [id]: armSettings(next) } });
  }
  function changeArm(patch: Partial<ArmConfig>) {
    if (!arm) return;
    const pose = { ...arm, ...patch };
    if (gesture.current?.base === value) {
      gesture.current = { base: value, pose };
      setPreview(gesture.current);
    } else saveArm(pose);
  }
  function finishGesture() {
    const pending = gesture.current;
    gesture.current = null;
    setPreview(null);
    if (pending?.base === value && pending.pose) saveArm(pending.pose);
  }
  const rangeGesture = {
    onPointerDown(event: React.PointerEvent<HTMLInputElement>) {
      gesture.current = { base: value };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
      if (
        [
          'ArrowLeft',
          'ArrowRight',
          'ArrowUp',
          'ArrowDown',
          'PageUp',
          'PageDown',
          'Home',
          'End',
        ].includes(event.key)
      )
        gesture.current ??= { base: value };
    },
    onKeyUp: finishGesture,
    onPointerUp: finishGesture,
    onBlur: finishGesture,
    onLostPointerCapture: finishGesture,
    onPointerCancel() {
      gesture.current = null;
      setPreview(null);
    },
  };
  function selectView(mode: StudioAssemblyView) {
    requestedView.current = mode;
    setView(mode);
    viewport.current?.fit(mode);
  }

  function showLibrary(next: typeof libraryView) {
    setFocusCard(null);
    setLibraryView(next);
  }

  function beginRoverDrag(event: React.PointerEvent<HTMLCanvasElement>) {
    const viewer = viewport.current;
    if (!viewer || !rover || roverMode !== 'move' || event.button !== 0 || !event.isPrimary) return;
    const slot = viewer.pickSlot(event.clientX, event.clientY);
    const placement = slot && roverInspector(rover, roverSettings).placement(slot);
    if (!slot || !placement) return;
    const { bounds } = placement;
    if (bounds.minX === bounds.maxX && bounds.minZ === bounds.maxZ) return;
    const start = viewer.pickPoint(event.clientX, event.clientY);
    if (!start) return;
    viewer.setRoverDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    roverDrag.current = { base: value, slot, pointerId: event.pointerId, start, placement };
    setRoverSlot(slot);
    setDock(true);
    showLibrary('assembly');
  }

  function moveRover(event: React.PointerEvent<HTMLCanvasElement>) {
    const viewer = viewport.current;
    const drag = roverDrag.current;
    if (!viewer || !drag || drag.pointerId !== event.pointerId) return;
    const point = viewer.roverDragPoint(event.clientX, event.clientY, drag.start.y);
    if (!point) return;
    const { selected, bounds } = drag.placement;
    const x = Math.max(bounds.minX, Math.min(bounds.maxX, selected.x + point.x - drag.start.x));
    const z = Math.max(bounds.minZ, Math.min(bounds.maxZ, selected.z + point.z - drag.start.z));
    drag.next = { ...selected, x, z };
    viewer.previewRoverDrag(drag.slot, x - selected.x, z - selected.z);
  }

  function finishRoverDrag(pointerId: number, commit: boolean) {
    const drag = roverDrag.current;
    if (!drag || drag.pointerId !== pointerId) return false;
    roverDrag.current = null;
    viewport.current?.setRoverDragging(false);
    const selected = drag.placement.selected;
    const next = drag.next;
    if (commit && next && drag.base === value && (next.x !== selected.x || next.z !== selected.z)) {
      saveRover({
        ...roverSettings,
        placements: { ...roverSettings?.placements, [drag.slot]: next },
      });
    }
    return true;
  }

  function pickRover(clientX: number, clientY: number) {
    if (roverMode === 'orbit') return;
    if (roverMode === 'measure') {
      const point = viewport.current?.pickPoint(clientX, clientY);
      if (!point) return;
      if (measurementStart.current) {
        setMeasurement(Math.round(point.distanceTo(measurementStart.current) * 1000));
        measurementStart.current = null;
      } else {
        measurementStart.current = point;
        setMeasurement('finish');
      }
      return;
    }
    const slot = viewport.current?.pickSlot(clientX, clientY);
    if (slot) {
      setRoverSlot(slot);
      setDock(true);
      showLibrary('assembly');
    }
  }

  const toolbar = (
    <div
      className="studio-assembly-tools"
      data-hosted={Boolean(toolbarHost)}
      role="group"
      aria-label="Просмотр конструкции"
    >
      <select
        aria-label="Модель робота"
        value={id}
        onChange={(event) => choose(event.target.value as StudioAssemblyId)}
      >
        {choices.map((preset) => (
          <option key={preset.id} value={preset.id}>
            {'optionLabel' in preset
              ? preset.optionLabel
              : 'Манипулятор · ' + preset.label.toLowerCase()}
          </option>
        ))}
      </select>
      {rover && (
        <div className="studio-rover-toolbar" role="group" aria-label="Инструменты сборки">
          {roverModes.map(([mode, label, Icon]) => (
            <button
              type="button"
              key={mode}
              aria-label={label}
              title={label}
              aria-pressed={roverMode === mode}
              onClick={() => {
                setRoverMode(mode);
                measurementStart.current = null;
                setMeasurement('start');
                if (mode === 'move') {
                  setDock(true);
                  showLibrary('assembly');
                }
              }}
            >
              <Icon width={16} height={16} />
            </button>
          ))}
          <button
            type="button"
            aria-label="Разнести сборку"
            title="Разнести сборку"
            aria-pressed={Boolean(roverSettings?.explode)}
            onClick={() => saveRover({ ...roverSettings, explode: roverSettings?.explode ? 0 : 1 })}
          >
            <UngroupIcon width={16} height={16} />
          </button>
          <button
            type="button"
            aria-label="Показать центр масс"
            title="Показать центр масс"
            aria-pressed={centerMass}
            onClick={() => setCenterMass((visible) => !visible)}
          >
            <AlignIcon width={16} height={16} />
          </button>
        </div>
      )}
      <div className="studio-assembly-views">
        {cameraModes.map(([mode, label, title]) => (
          <button
            key={mode}
            type="button"
            title={title}
            aria-label={title}
            aria-pressed={view === mode}
            onClick={() => selectView(mode)}
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          aria-label="Отдалить модель"
          title="Отдалить"
          onClick={() => viewport.current?.zoom(1 / 1.25)}
        >
          −
        </button>
        <button
          type="button"
          aria-label="Приблизить модель"
          title="Приблизить"
          onClick={() => viewport.current?.zoom(1.25)}
        >
          +
        </button>
        <button
          type="button"
          aria-label="Показать модель целиком"
          title="Показать сборку целиком"
          onClick={() => viewport.current?.fit(view)}
        >
          ⛶
        </button>
      </div>
    </div>
  );

  return (
    <section
      className="studio-assembly-inspector"
      aria-label="Готовые конструкции роботов"
      hidden={!active}
    >
      {!toolbarHost && toolbar}
      {active && toolbarHost && createPortal(toolbar, toolbarHost)}
      <div className="studio-assembly-content" data-dock={dock}>
        <div className="studio-assembly-stage">
          <canvas
            ref={canvas}
            aria-label={'Модель конструкции: ' + selected.label}
            data-tool-position={toolPosition?.map((coordinate) => coordinate.toFixed(6)).join(',')}
            onPointerDownCapture={beginRoverDrag}
            onPointerMove={moveRover}
            onPointerDown={(event) => {
              pointerStart.current = { x: event.clientX, y: event.clientY };
            }}
            onPointerCancel={(event) => {
              pointerStart.current = null;
              finishRoverDrag(event.pointerId, false);
            }}
            onLostPointerCapture={(event) => {
              finishRoverDrag(event.pointerId, false);
            }}

            onPointerUp={(event) => {
              const start = pointerStart.current;
              pointerStart.current = null;
              if (finishRoverDrag(event.pointerId, true)) return;
              if (
                !rover ||
                event.button !== 0 ||
                !start ||
                Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5
              )
                return;
              pickRover(event.clientX, event.clientY);
            }}
          />
          {rover && roverMode === 'measure' && (
            <output className="studio-rover-measurement" aria-live="polite">
              {measurement === 'start'
                ? 'Выберите первую точку'
                : measurement === 'finish'
                  ? 'Выберите вторую точку'
                  : `Расстояние: ${measurement} мм`}
            </output>
          )}
          <button
            className="studio-assembly-dock-toggle"
            type="button"
            aria-expanded={dock}
            aria-controls="studio-assembly-library"
            title={dock ? 'Скрыть боковую панель' : 'Показать боковую панель'}
            onClick={() => {
              setFocusCard(null);
              setDock((value) => !value);
            }}
          >
            Сборки
          </button>
          {status === 'webgl' && (
            <p role="status" className="studio-assembly-status">
              Для просмотра этой 3D-сборки требуется WebGL 2.
            </p>
          )}
          {status === 'model' && (
            <div className="studio-assembly-status">
              <p role="status">Не удалось загрузить модель сборки.</p>
              <button
                type="button"
                style={{ pointerEvents: 'auto' }}
                onClick={() => setLoadAttempt((attempt) => attempt + 1)}
              >
                Повторить загрузку
              </button>
            </div>
          )}
          {active && <div ref={setPartCardHost} className="studio-part-card-host" />}
          <span className="studio-assembly-field-model">
            На поле · {id === 'round' ? 'Компактный N20' : 'Авторская TT'}
          </span>
        </div>
        <aside
          id="studio-assembly-library"
          className="studio-assembly-library"
          aria-label="Каталог конструкций"
          hidden={!dock}
          tabIndex={0}
        >
          {active && id === 'ev3' && world && (
            <StudioEv3Preview
              key={`${world.initialPose.xMeters}/${world.initialPose.yMeters}/${world.initialPose.headingRadians}`}
              world={world}
              rotateWheels={rotateWheels}
            />
          )}
          <div className="studio-assembly-library-heading">
            <h2>Компоненты</h2>
            {rover && (
              <button
                type="button"
                aria-label="Найти деталь"
                title="Найти деталь"
                aria-pressed={showSearch}
                onClick={() => {
                  showLibrary('catalog');
                  setShowSearch((visible) => !visible);
                }}
              >
                <SearchIcon width={16} height={16} />
              </button>
            )}
          </div>
          {libraryView === 'catalog' ? (
            <section aria-label="Готовые роботы" hidden={!dock}>
              <div className="studio-assembly-cards">
                {choices.map((preset) => (
                  <button
                    type="button"
                    key={preset.id}
                    aria-label={'Рассмотреть: ' + preset.label}
                    aria-pressed={id === preset.id}
                    onClick={() => choose(preset.id)}
                    onPointerEnter={() => setFocusCard(preset.id)}
                    onPointerLeave={() => setFocusCard(null)}
                    onFocus={() => setFocusCard(preset.id)}
                    onBlur={() => setFocusCard(null)}
                  >
                    <canvas
                      aria-hidden="true"
                      data-preset={preset.id}
                      ref={(node) => {
                        if (node) previews.current.set(preset.id, node);
                        else previews.current.delete(preset.id);
                      }}
                    />
                    {id === preset.id && (
                      <CheckIcon
                        className="studio-assembly-current-preset"
                        width={16}
                        height={16}
                      />
                    )}
                    <strong>{preset.label}</strong>
                    <small>{preset.description}</small>
                  </button>
                ))}
              </div>
            </section>
          ) : null}
          <div className="studio-assembly-library-switch" role="group" aria-label="Компоненты">
            <button
              type="button"
              aria-pressed={libraryView === 'catalog'}
              onClick={() => showLibrary('catalog')}
            >
              Каталог
            </button>
            <button
              type="button"
              aria-pressed={libraryView === 'assembly'}
              onClick={() => showLibrary('assembly')}
            >
              Сборка
            </button>
          </div>
          {libraryView === 'assembly' && !rover && (
            <section className="studio-assembly-parts" aria-label="Состав сборки">
              <h3>{selected.label}</h3>
              <ul>
                {STUDIO_ASSEMBLY_PARTS[id].map((part) => (
                  <li key={part}>{part}</li>
                ))}
                {arm && (
                  <>
                    <li>{STUDIO_ARM_TOOLS.find(({ id }) => id === arm.tool)?.label}</li>
                    {STUDIO_ARM_SENSORS.filter(({ id }) => arm.sensors[id]).map(({ id, label }) => (
                      <li key={id}>{label}</li>
                    ))}
                  </>
                )}
              </ul>
            </section>
          )}
          {rover && (
            <StudioRoverCatalog
              key={rover + '/' + showSearch}
              model={rover}
              settings={roverSettings}
              view={libraryView}
              selectedSlot={roverSlot}
              partCardHost={partCardHost}
              onSelectSlot={setRoverSlot}
              onChange={saveRover}
              onChangeModel={chooseRover}
              centerMass={centerMass}
              onCenterMass={setCenterMass}
              thumbnail={partThumbnail}
              editingPlacement={roverMode === 'move'}
              showSearch={showSearch}
            />
          )}
          {arm && (
            <section className="studio-arm-controls" aria-label="Управление манипулятором">
              <h3>
                {selected.label}
                <small>{arm.angles.length} осей</small>
              </h3>
              <div className="studio-arm-tools" role="group" aria-label="Рабочий инструмент">
                {STUDIO_ARM_TOOLS.map((tool) => (
                  <button
                    key={tool.id}
                    type="button"
                    aria-pressed={arm.tool === tool.id}
                    onClick={() => changeArm({ tool: tool.id, toolActive: false })}
                  >
                    {tool.label}
                  </button>
                ))}
              </div>
              <fieldset className="studio-arm-sensors">
                <legend>Датчики на модели</legend>
                {STUDIO_ARM_SENSORS.map(({ id, label }) => (
                  <label key={id}>
                    <input
                      type="checkbox"
                      checked={arm.sensors[id]}
                      onChange={(event) =>
                        changeArm({ sensors: { ...arm.sensors, [id]: event.target.checked } })
                      }
                    />
                    {label}
                  </label>
                ))}
              </fieldset>
              {toolPosition && (
                <section className="studio-arm-coordinates" aria-label="Инструмент от основания">
                  <h4>
                    Инструмент от основания <small>мм</small>
                  </h4>
                  <dl>
                    {['X', 'Y', 'Z'].map((axis, index) => (
                      <div key={axis}>
                        <dt>{axis}</dt>
                        <dd>{Math.round(toolPosition[index]! * 1000)}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              )}
              {arm.tool === 'gripper' ? (
                <label className="studio-arm-angle">
                  <span>Раскрытие</span>
                  <output>{Math.round(arm.gripper * 100)}%</output>
                  <input
                    type="range"
                    aria-label="Раскрытие захвата"
                    {...rangeGesture}
                    min={0}
                    max={100}
                    value={Math.round(arm.gripper * 100)}
                    onChange={(e) => {
                      const n = Number(e.target.value) / 100;
                      changeArm({ gripper: n, targetGripper: n });
                    }}
                  />
                </label>
              ) : (
                <button
                  type="button"
                  aria-pressed={arm.toolActive}
                  onClick={() => changeArm({ toolActive: !arm.toolActive })}
                >
                  {arm.tool === 'suction' ? 'Вакуум' : 'Пишущий инструмент'}
                </button>
              )}
              {manipulatorJointLabels(arm.kind).map((name, index) => (
                <label key={name} className="studio-arm-angle">
                  <span>
                    J{index + 1} · {name}
                  </span>
                  <output>{arm.angles[index]}°</output>
                  <input
                    type="range"
                    aria-label={name}
                    {...rangeGesture}
                    min={MANIPULATOR_LIMITS[index]![0]}
                    max={MANIPULATOR_LIMITS[index]![1]}
                    value={arm.angles[index]}
                    onChange={(event) => {
                      const angles = arm.angles.map((n, i) =>
                        i === index ? Number(event.target.value) : n,
                      );
                      changeArm({ angles, targets: angles });
                    }}
                  />
                </label>
              ))}
              <button
                type="button"
                onClick={() => {
                  if (isArm(id)) {
                    const home = createManipulatorConfig(id);
                    changeArm({
                      angles: home.angles,
                      targets: home.targets,
                      gripper: home.gripper,
                      targetGripper: home.targetGripper,
                      toolActive: false,
                    });
                  }
                }}
              >
                Начальное положение
              </button>
            </section>
          )}
          <details className="studio-assembly-credit">
            <summary>Источники моделей</summary>
            <a href={creditsUrl} target="_blank" rel="noreferrer">
              Сборки и манипуляторы
            </a>
            <a href={fabricationCredits} target="_blank" rel="noreferrer">
              Файлы деталей и лицензии
            </a>
            <a href={ttCredits} target="_blank" rel="noreferrer">
              Комплектующие TT
            </a>
            <a href={ev3Credits} target="_blank" rel="noreferrer">
              Сборка EV3
            </a>
          </details>
        </aside>
      </div>
    </section>
  );
}
