import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FieldView, FieldViewportControls } from './RobotFieldSpatialView';
import type { SchematicDocument } from '../api';
import type { StudioAssemblyDocument } from '@asa-lab/robotics/document';
import { RobotField } from './RobotField';
import { RoboticsNumberField } from './RobotFieldEditor';
import studioCadCredits from './assets/studio-tt-attribution.txt?url';
import { validateRoboticsBindings, type RoboticsProject } from './robotics-project';
import {
  createRoboticsWorldState,
  measureRoboticsDistance,
  parseRoboticsWorldDocument,
  type RoboticsWorldDocument,
} from './world';

const RobotFieldSpatialView = lazy(() => import('./RobotFieldSpatialView'));
const StudioAssemblyInspector = lazy(() =>
  import('./StudioAssemblyInspector').then((module) => ({
    default: module.StudioAssemblyInspector,
  })),
);
const VIEWS = [
  { id: 'orbit', label: 'Перспектива' },
  { id: 'front', label: 'Спереди' },
  { id: 'top', label: 'Сверху' },
  { id: 'side', label: 'Сбоку' },
] as const;

const ROLES = [
  { key: 'boardId', type: 'arduino-uno', label: 'Arduino Uno' },
  { key: 'leftMotorId', type: 'gearmotor', label: 'Левый мотор' },
  { key: 'rightMotorId', type: 'gearmotor', label: 'Правый мотор' },
  { key: 'distanceSensorId', type: 'ultrasonic-hc-sr04', label: 'Датчик HC-SR04' },
] as const;
const DIMENSIONS = [
  { key: 'bodyLengthMeters', label: 'Длина корпуса', min: 0.05, max: 0.5 },
  { key: 'bodyWidthMeters', label: 'Ширина корпуса', min: 0.05, max: 0.5 },
  { key: 'wheelRadiusMeters', label: 'Радиус колеса', min: 0.01, max: 0.1 },
  { key: 'wheelWidthMeters', label: 'Ширина колеса', min: 0.005, max: 0.1 },
  { key: 'wheelTrackMeters', label: 'Колея', min: 0.05, max: 0.5 },
] as const;

interface RobotAssemblyPanelProps {
  project: RoboticsProject;
  studioAssembly?: StudioAssemblyDocument | undefined;
  active?: boolean;
  observation?: boolean;
  studioInspector?: boolean;
  toolbarHost?: HTMLElement | null;
  viewportRef?: (element: HTMLDivElement | null) => void;
  liveState?: ReturnType<typeof createRoboticsWorldState> | undefined;
  liveDistance?: ReturnType<typeof measureRoboticsDistance> | undefined;
  running: boolean;
  onCommit: (world: RoboticsWorldDocument) => boolean;
  onStudioAssemblyChange: (value: StudioAssemblyDocument) => boolean;
  onOpenElectronics: () => void;
}

export function RobotAssemblyPanel({
  studioInspector = false,
  toolbarHost = null,
  ...props
}: RobotAssemblyPanelProps) {
  const showInspector = studioInspector;
  const [visited, setVisited] = useState(showInspector);
  useEffect(() => {
    if (showInspector) setVisited(true);
  }, [showInspector]);
  return (
    <>
      {(showInspector || visited) && (
        <Suspense fallback={null}>
          <StudioAssemblyInspector
            active={Boolean(showInspector && props.active)}
            toolbarHost={toolbarHost}
            value={props.studioAssembly ?? props.project.studioAssembly}
            world={props.project.world}
            liveState={props.liveState}
            running={props.running}
            onCommit={props.onStudioAssemblyChange}
          />
        </Suspense>
      )}
      {!showInspector && <LabRobotAssemblyPanel {...props} />}
    </>
  );
}

function LabRobotAssemblyPanel({
  project,
  studioAssembly = project.studioAssembly,
  viewportRef,
  active = false,
  observation = false,
  liveState,
  liveDistance,
  running,
  onCommit,
  onOpenElectronics,
}: RobotAssemblyPanelProps) {
  const world = project.world;
  const [visited, setVisited] = useState(active);
  const [view, setView] = useState<FieldView>('orbit');
  const [ready, setReady] = useState(false);
  const [zoom, setZoom] = useState(1);
  const commands = useRef<FieldViewportControls | null>(null);
  const register = useCallback((value: FieldViewportControls | null) => {
    commands.current = value;
  }, []);
  useEffect(() => {
    if (active) setVisited(true);
  }, [active]);
  const [error, setError] = useState<string | null>(null);
  const bindingError = validateRoboticsBindings(project);
  function commit(next: RoboticsWorldDocument) {
    if (running || observation) return false;
    const parsed = parseRoboticsWorldDocument(next);
    if (!parsed.ok) {
      setError(parsed.message);
      return false;
    }
    if (!onCommit(parsed.world)) {
      setError(
        'Назначение не принято. Выберите HC-SR04 или PING))) и проверьте положение датчика.',
      );
      return false;
    }
    setError(null);
    return true;
  }
  const start = useMemo(() => createRoboticsWorldState(world), [world]);
  const sourceDistance = useMemo(
    () => measureRoboticsDistance(world, world.initialPose, start.balls),
    [world, start],
  );
  const state = liveState ?? start;
  const distance = liveDistance ?? sourceDistance;
  const labelOf = (component: SchematicDocument['components'][number]) =>
    component.name ? `${component.name} · ${component.id}` : component.id;
  return (
    <>
      <div className="robotics-panel-toolbar robotics-robot-toolbar" hidden={observation}>
        <div className="robotics-robot-toolbar-tools">
          <h2>Робот</h2>
          <button type="button" className="robotics-button" onClick={onOpenElectronics}>
            Добавить компонент
          </button>
        </div>
      </div>
      {running && !observation ? (
        <p className="robotics-edit-hint">
          Остановите моделирование, чтобы изменить конструкцию или назначение компонентов.
        </p>
      ) : null}
      <div className="robotics-assembly-editor" data-observation={observation}>
        <div className="robotics-assembly-view">
          <div
            className="robotics-assembly-camera"
            role="group"
            aria-label="Камера конструкции робота"
          >
            {observation ? (
              <div className="studio-robot-observation-bar">
                <select
                  aria-label="Ракурс модели робота"
                  value={view}
                  onChange={(event) => setView(event.target.value as FieldView)}
                >
                  {VIEWS.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.id === 'orbit' ? 'Модель' : item.label}
                    </option>
                  ))}
                </select>
                <output aria-label="Обороты левого колеса" title="Левое колесо, об/мин">
                  Л {Math.round(state.leftRpm)}
                </output>
                <output aria-label="Обороты правого колеса" title="Правое колесо, об/мин">
                  П {Math.round(state.rightRpm)}
                </output>
                <output aria-label="Дистанция по дальномеру" title="Расстояние до препятствия">
                  {distance.status === 'ok'
                    ? Math.round(distance.distanceMeters * 100) + ' см'
                    : '—'}
                </output>
                <button
                  type="button"
                  aria-label="Показать конструкцию целиком"
                  title="Показать конструкцию целиком"
                  disabled={!ready}
                  onClick={() => commands.current?.fit()}
                >
                  ⛶
                </button>
              </div>
            ) : (
              <>
                <div className="robotics-field-view-switch">
                  {VIEWS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={view === item.id}
                      onClick={() => setView(item.id)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <div className="robotics-assembly-zoom">
                  <button
                    type="button"
                    aria-label="Отдалить конструкцию"
                    disabled={!ready}
                    onClick={() => commands.current?.zoom(1 / 1.25)}
                  >
                    −
                  </button>
                  <output aria-label="Масштаб конструкции">{Math.round(zoom * 100)}%</output>
                  <button
                    type="button"
                    aria-label="Приблизить конструкцию"
                    disabled={!ready}
                    onClick={() => commands.current?.zoom(1.25)}
                  >
                    +
                  </button>
                  <button
                    type="button"
                    aria-label="Показать конструкцию целиком"
                    disabled={!ready}
                    onClick={() => commands.current?.fit()}
                  >
                    Всё
                  </button>
                </div>
              </>
            )}
          </div>
          <div
            className="robotics-assembly-viewport"
            ref={viewportRef}
            data-testid="robotics-assembly-viewport"
            data-active={active}
            data-renderer={ready ? 'webgl' : 'svg'}
            data-view={view}
          >
            {visited ? (
              <Suspense fallback={null}>
                <RobotFieldSpatialView
                  world={world}
                  studioAssembly={studioAssembly}
                  state={state}
                  distance={distance}
                  subject="robot"
                  view={view}
                  active={active}
                  showGrid={false}
                  onReady={setReady}
                  onControls={register}
                  onZoom={setZoom}
                />
              </Suspense>
            ) : null}
            <div className="robotics-assembly-fallback" hidden={ready}>
              <RobotField
                world={world}
                showRobotArtwork={!studioAssembly}
                state={state}
                distance={distance}
                showGrid={false}
                view="robot"
                testIdPrefix="robotics-assembly"
              />
              <span className="robotics-assembly-caption" role="status">
                Вид сверху · SVG
              </span>
            </div>
          </div>
        </div>
        <div className="robotics-assembly-settings" hidden={observation}>
          {error || bindingError ? (
            <p role="alert" className="robotics-field-error robotics-scene-error">
              {error ?? bindingError}
            </p>
          ) : null}
          <section className="robotics-settings-group">
            <h3>Компоненты робота</h3>
            <p className="robotics-help">
              Выберите конкретные детали схемы. Добавленная деталь назначается только здесь.
            </p>
            {ROLES.map((role) => {
              const candidates = project.circuit.components.filter(
                (component) =>
                  component.componentTypeId === role.type ||
                  (role.key === 'distanceSensorId' &&
                    component.componentTypeId === 'ultrasonic-sensor'),
              );
              const selected = candidates.find(
                (component) => component.id === world.bindings[role.key],
              );
              const label =
                role.key === 'distanceSensorId' &&
                candidates.some((c) => c.componentTypeId === 'ultrasonic-sensor')
                  ? 'Дальномер HC-SR04 или PING)))'
                  : role.label;
              return (
                <label className="robotics-select-field" key={role.key}>
                  {label}
                  <select
                    aria-label={label}
                    aria-invalid={!selected}
                    disabled={running}
                    value={world.bindings[role.key]}
                    onChange={(event) =>
                      commit({
                        ...world,
                        bindings: { ...world.bindings, [role.key]: event.target.value },
                      })
                    }
                  >
                    {!selected ? (
                      <option value={world.bindings[role.key]}>
                        Не найден: {world.bindings[role.key]}
                      </option>
                    ) : null}
                    {candidates.map((component) => (
                      <option key={component.id} value={component.id}>
                        {labelOf(component)}
                      </option>
                    ))}
                  </select>
                </label>
              );
            })}
            <button
              type="button"
              className="robotics-button"
              disabled={running}
              onClick={() =>
                commit({
                  ...world,
                  bindings: {
                    ...world.bindings,
                    leftMotorId: world.bindings.rightMotorId,
                    rightMotorId: world.bindings.leftMotorId,
                  },
                })
              }
            >
              Поменять моторы местами
            </button>
          </section>
          <section className="robotics-settings-group">
            <h3>Шасси и колёса</h3>
            <div className="robotics-form-grid">
              {DIMENSIONS.map((dimension) => (
                <RoboticsNumberField
                  key={dimension.key}
                  label={dimension.label}
                  value={world.robot[dimension.key] * 1000}
                  min={dimension.min * 1000}
                  max={dimension.max * 1000}
                  step={1}
                  unit="мм"
                  disabled={running}
                  onCommit={(value) =>
                    commit({ ...world, robot: { ...world.robot, [dimension.key]: value / 1000 } })
                  }
                />
              ))}
            </div>
          </section>
          <section className="robotics-settings-group">
            <h3>
              Крепление{' '}
              {project.circuit.components.some(
                (c) =>
                  c.id === world.bindings.distanceSensorId &&
                  c.componentTypeId === 'ultrasonic-sensor',
              )
                ? 'PING)))'
                : 'HC-SR04'}
            </h3>
            <div className="robotics-form-grid">
              <RoboticsNumberField
                label="Датчик: вперёд от центра"
                value={world.robot.sensorForwardMeters * 1000}
                min={-300}
                max={300}
                step={1}
                unit="мм"
                disabled={running}
                onCommit={(value) =>
                  commit({ ...world, robot: { ...world.robot, sensorForwardMeters: value / 1000 } })
                }
              />
              <RoboticsNumberField
                label="Датчик: влево от центра"
                value={world.robot.sensorLateralMeters * 1000}
                min={-300}
                max={300}
                step={1}
                unit="мм"
                disabled={running}
                onCommit={(value) =>
                  commit({ ...world, robot: { ...world.robot, sensorLateralMeters: value / 1000 } })
                }
              />
              <RoboticsNumberField
                label="Направление датчика"
                value={(world.robot.sensorHeadingRadians * 180) / Math.PI}
                min={-180}
                max={180}
                step={1}
                unit="°"
                disabled={running}
                onCommit={(value) =>
                  commit({
                    ...world,
                    robot: { ...world.robot, sensorHeadingRadians: (value * Math.PI) / 180 },
                  })
                }
              />
            </div>
          </section>
          <details className="robotics-settings-group">
            <summary>Схема и ограничения</summary>
            <p className="robotics-help">
              Учебные примеры рассчитаны на D5 — левый мотор, D6 — правый, D13 — Trig, D2 — Echo.
              Здесь назначаются детали, а соединения выводов изменяются в «Электронике». LOW
              отключает питание мотора и оставляет свободный выбег. Обратного хода и обратной
              нагрузки на мотор при контакте пока нет.
            </p>
          </details>
          <a href={studioCadCredits} target="_blank" rel="noreferrer">
            Источники 3D-модели TT
          </a>
          <details className="robotics-settings-group">
            <summary>Arduino · будущие модули</summary>
            <ul className="robotics-future-modules">
              {['Драйвер с реверсом', 'Датчик цвета', 'Датчик линии', 'Энкодер'].map((label) => (
                <li key={label}>
                  <span className="robotics-module-placeholder" aria-hidden="true" />
                  <span>
                    {label}
                    <small>Модель ещё не подключена</small>
                  </span>
                </li>
              ))}
            </ul>
          </details>
        </div>
      </div>
    </>
  );
}
