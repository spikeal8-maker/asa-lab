import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
import './studio-assembly.css';
import { StudioEv3Preview } from './StudioEv3Preview';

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
    void viewer.display(id, arm).catch(() => {
      if (current) setStatus('model');
    });
    return () => {
      current = false;
    };
  }, [id, arm, active, loadAttempt]);

  useEffect(() => {
    const viewer = viewport.current;
    if (!active || !dock || libraryView !== 'catalog' || !viewer) return;
    const visible = visiblePreviews.current;
    const resize = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const card = entry.target as HTMLCanvasElement;
        if (!visible.has(card)) continue;
        const preset = card.dataset.preset as StudioAssemblyId;
        void viewer.thumbnail(preset, card).catch(() => {});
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
  }, [dock, active, choices, libraryView]);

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
        void viewer.thumbnail(focusCard, element, angle).catch(() => {});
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
  }, [focusCard, dock, active, libraryView]);

  function choose(next: StudioAssemblyId) {
    if (next !== id) {
      // Keep an imported legacy profile in the library after browsing another model.
      const arms =
        id === 'arm-articulated-long' && !savedPose && persisted
          ? { ...value.arms, [id]: armSettings(persisted) }
          : value.arms;
      onCommit({ ...value, selected: next, arms });
    }
    selectView('perspective');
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
          />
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
          <span className="studio-assembly-field-model">На поле · Авторская TT</span>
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
                    <strong>{preset.label}</strong>
                    <small>{preset.description}</small>
                  </button>
                ))}
              </div>
            </section>
          ) : (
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
