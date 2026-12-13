import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEventHandler,
  type ReactNode,
} from 'react';
import type { PublicRoboticsArtifact, PublicRoboticsArtifactV6 } from '@asa-lab/contracts';
import { RobotField, type RoboticsFieldGeometry } from '../robotics/RobotField';
import type { RoboticsWorldState, RoboticsDistanceMeasurement } from '../robotics/world';
import { ProjectPlaybackTools } from '../modules/ProjectPlaybackStage';
import { ZoomInIcon, ZoomOutIcon } from '../electronics/workbench-icons';
import './public-robotics.css';

const ZOOM_LEVELS = [1, 1.25, 1.5, 2, 3] as const;
const PLAYBACK_ZOOM_LEVELS = [...ZOOM_LEVELS, 5, 8];

export function PublicRoboticsViewer({
  artifact,
}: {
  readonly artifact: PublicRoboticsArtifact | PublicRoboticsArtifactV6;
}): JSX.Element {
  return (
    <RoboticsFieldViewer
      key={artifact.provenance.publicationId + ':' + artifact.provenance.revisionNumber}
      world={artifact.world}
      label="Просмотр опубликованного робота"
      testIdPrefix="public-robotics"
      revisionNumber={artifact.provenance.revisionNumber}
    />
  );
}

export function RoboticsFieldViewer({
  world,
  label,
  testIdPrefix,
  revisionNumber,
  controls,
  program,
  onKeyDown,
  state,
  distance,
}: {
  readonly world: RoboticsFieldGeometry;
  readonly label: string;
  readonly testIdPrefix: string;
  readonly revisionNumber?: number;
  readonly controls?: ReactNode;
  readonly program?: ReactNode;
  readonly onKeyDown?: KeyboardEventHandler<HTMLElement>;
  readonly state?: RoboticsWorldState;
  readonly distance?: RoboticsDistanceMeasurement;
}): JSX.Element {
  const [view, setView] = useState<'field' | 'robot'>('field');
  const interactive = Boolean(controls);
  const levels = interactive ? PLAYBACK_ZOOM_LEVELS : ZOOM_LEVELS;
  const desiredZoom =
    Math.min(world.field.widthMeters, world.field.heightMeters) /
    (5 * Math.max(world.robot.bodyLengthMeters, world.robot.bodyWidthMeters));
  const nearest = levels.findIndex((level) => level >= desiredZoom);
  const robotZoom = nearest < 0 ? levels.length - 1 : nearest;
  const [zoomIndex, setZoomIndex] = useState(interactive ? robotZoom : 0);
  const [focusRequest, setFocusRequest] = useState(0);
  const [showGrid, setShowGrid] = useState(true);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const optionsId = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const zoom = levels[zoomIndex]!;
  // Store the position in field coordinates before changing the scroll area.
  // Manual navigation must not be overridden by the initial robot centering.
  const manual = useRef(false);
  const anchor = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef(0);
  useLayoutEffect(() => {
    const stage = viewport.current;
    if (!stage) return;
    const point = anchor.current;
    if (point) {
      stage.scrollLeft = point.x * zoom - point.left;
      stage.scrollTop = point.y * zoom - point.top;
      anchor.current = null;
    }
    const wheel = (event: WheelEvent) => {
      if (!event.cancelable || event.defaultPrevented || !event.deltaY) return;
      event.preventDefault();
      const next = Math.max(0, Math.min(levels.length - 1, zoomIndex - Math.sign(event.deltaY)));
      if (next === zoomIndex) return;
      manual.current = true;
      const rect = stage.getBoundingClientRect();
      const left = event.clientX - rect.left - stage.clientLeft;
      const top = event.clientY - rect.top - stage.clientTop;
      anchor.current = {
        left,
        top,
        x: (stage.scrollLeft + left) / zoom,
        y: (stage.scrollTop + top) / zoom,
      };
      setZoomIndex(next);
    };
    stage.addEventListener('wheel', wheel, { passive: false });
    return () => stage.removeEventListener('wheel', wheel);
  }, [levels, zoom, zoomIndex]);
  useLayoutEffect(() => {
    const stage = viewport.current;
    if (!stage || !interactive || view !== 'field' || zoom <= 1) return;
    function centerRobot() {
      if (!stage || manual.current) return;
      const robot = stage.querySelector<SVGGElement>('g[data-object-kind="robot"]');
      const matrix = robot?.getScreenCTM();
      if (!matrix) return;
      const rect = stage.getBoundingClientRect();
      stage.scrollLeft += matrix.e - rect.left - stage.clientLeft - stage.clientWidth / 2;
      stage.scrollTop += matrix.f - rect.top - stage.clientTop - stage.clientHeight / 2;
    }
    centerRobot();
    const observer = new ResizeObserver(centerRobot);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [interactive, view, zoom, focusRequest]);
  function focusRobot(): void {
    manual.current = false;
    anchor.current = null;
    setZoomIndex(robotZoom);
    setFocusRequest((request) => request + 1);
  }
  function fit(): void {
    manual.current = false;
    anchor.current = null;
    setZoomIndex(0);
    if (viewport.current) {
      viewport.current.scrollLeft = 0;
      viewport.current.scrollTop = 0;
    }
  }
  function changeView(next: 'field' | 'robot'): void {
    setView(next);
    if (interactive && next === 'field') focusRobot();
    else fit();
  }
  return (
    <section
      className="public-robotics-viewer"
      aria-label={label}
      data-testid={testIdPrefix + '-viewer'}
      data-revision-number={revisionNumber}
      onKeyDown={onKeyDown}
    >
      <ProjectPlaybackTools fullscreen={false}>
        <div className="public-robotics-tools" role="toolbar" aria-label="Просмотр робота">
          {controls}
          {controls && (
            <button
              type="button"
              aria-expanded={optionsOpen}
              aria-controls={optionsId}
              onClick={() => setOptionsOpen(!optionsOpen)}
            >
              Вид
            </button>
          )}
          <div
            className="public-robotics-options"
            id={optionsId}
            hidden={Boolean(controls) && !optionsOpen}
          >
            <div role="group" aria-label="Вид робота">
              <button
                type="button"
                aria-pressed={view === 'field'}
                onClick={() => changeView('field')}
              >
                Поле
              </button>
              <button
                type="button"
                aria-pressed={view === 'robot'}
                onClick={() => changeView('robot')}
              >
                Конструкция
              </button>
            </div>
            <div role="group" aria-label="Масштаб просмотра">
              <button
                type="button"
                aria-label="Отдалить поле"
                disabled={zoomIndex === 0}
                onClick={() => setZoomIndex((index) => Math.max(0, index - 1))}
              >
                <ZoomOutIcon width={20} height={20} />
              </button>
              <output aria-label="Текущий масштаб">{Math.round(zoom * 100)}%</output>
              <button
                type="button"
                aria-label="Приблизить поле"
                disabled={zoomIndex === levels.length - 1}
                onClick={() => setZoomIndex((index) => Math.min(levels.length - 1, index + 1))}
              >
                <ZoomInIcon width={20} height={20} />
              </button>
              {interactive && view === 'field' && (
                <button type="button" onClick={focusRobot}>
                  К роботу
                </button>
              )}
              <button type="button" onClick={fit}>
                Показать целиком
              </button>
            </div>
            <label>
              <input
                type="checkbox"
                checked={showGrid}
                disabled={view === 'robot'}
                onChange={(event) => setShowGrid(event.target.checked)}
              />
              Сетка
            </label>
          </div>
        </div>
      </ProjectPlaybackTools>
      <div
        ref={viewport}
        className="public-robotics-stage"
        data-testid={testIdPrefix + '-stage'}
        role="region"
        aria-label="Поле робота. Перетаскивайте мышью или пальцем. Масштаб меняется колёсиком, кнопками или двумя пальцами."
        onPointerDown={(event) => {
          if (event.button !== 0 || pointers.current.size >= 2) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
          const [a, b] = [...pointers.current.values()];
          if (a && b) pinch.current = Math.hypot(a.x - b.x, a.y - b.y);
        }}
        onLostPointerCapture={(event) => {
          pointers.current.delete(event.pointerId);
        }}
        onPointerCancel={(event) => {
          pointers.current.delete(event.pointerId);
        }}
        onPointerUp={(event) => {
          pointers.current.delete(event.pointerId);
        }}
        onPointerMove={(event) => {
          const previous = pointers.current.get(event.pointerId);
          if (!previous) return;
          const stage = event.currentTarget;
          const x = event.clientX,
            y = event.clientY;
          pointers.current.set(event.pointerId, { x, y });
          manual.current = true;
          const [a, b] = [...pointers.current.values()];
          const divisor = b ? 2 : 1;
          stage.scrollLeft += (previous.x - x) / divisor;
          stage.scrollTop += (previous.y - y) / divisor;
          if (!a || !b) return;
          const distance = Math.hypot(a.x - b.x, a.y - b.y);
          if (distance < 4 || pinch.current < 4) {
            pinch.current = distance;
            return;
          }
          const ratio = distance / pinch.current;
          if (ratio > 0.82 && ratio < 1.22) return;
          const next = Math.max(0, Math.min(levels.length - 1, zoomIndex + Math.sign(ratio - 1)));
          pinch.current = distance;
          if (next === zoomIndex) return;
          const rect = stage.getBoundingClientRect();
          const left = (a.x + b.x) / 2 - rect.left - stage.clientLeft;
          const top = (a.y + b.y) / 2 - rect.top - stage.clientTop;
          anchor.current = {
            left,
            top,
            x: (stage.scrollLeft + left) / zoom,
            y: (stage.scrollTop + top) / zoom,
          };
          setZoomIndex(next);
        }}
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === 'Home') {
            event.preventDefault();
            fit();
          } else if (['+', '=', '-'].includes(event.key)) {
            event.preventDefault();
            setZoomIndex((index) =>
              Math.max(0, Math.min(levels.length - 1, index + (event.key === '-' ? -1 : 1))),
            );
          }
        }}
      >
        <div
          className="public-robotics-scene"
          style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%` }}
        >
          <RobotField
            world={world}
            {...(state ? { state } : {})}
            {...(distance ? { distance } : {})}
            showGrid={showGrid}
            view={view}
            testIdPrefix={testIdPrefix}
          />
        </div>
      </div>
      {program}
    </section>
  );
}
