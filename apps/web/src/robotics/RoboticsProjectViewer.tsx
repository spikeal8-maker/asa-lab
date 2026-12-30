import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { projectDrive } from './studio-dynamics';
import { SavedRobotScene } from './SavedRobotScene';
import { isMechanical, mechanicalError, useMechanicalPlayback } from './use-mechanical-playback';
import { SimulationPacing } from '../electronics/simulation-pacing';
import { prepareStudioDriveProject } from '@asa-lab/robotics/document';
import {
  classroomArduinoPrograms,
  useArduinoProgramPreview,
} from '../components/ClassroomExactArduinoSource';
import {
  productionLibraryReady,
  loadProductionLibrary,
} from '../electronics/production-manifest-adapter';
import { RoboticsFieldViewer } from '../projects-public/PublicRoboticsViewer';
import {
  parseRoboticsProject,
  toRoboticsWebProject,
  validateRoboticsBindings,
  type RoboticsProject,
} from './robotics-project';
import { startRoboticsPreview } from './robotics-preview-playback';
import { measureRoboticsDistance, type RoboticsWorldState } from './world';

export default function RoboticsProjectViewer({
  document,
  sessionId,
  fallback,
  onReady,
  onUnavailable,
}: {
  readonly document: unknown;
  readonly sessionId: string;
  readonly fallback: ReactNode;
  readonly onReady?: () => void;
  readonly onUnavailable?: () => void;
}) {
  const parsed = useMemo(() => {
    const source = parseRoboticsProject(document);
    if (!source.ok || !source.project.studioDrive?.active || isMechanical(source.project))
      return source;
    const result = prepareStudioDriveProject(
      source.project,
      projectDrive(source.project)?.rangeHeight,
    );
    return result.ok
      ? { ok: true as const, project: toRoboticsWebProject(result.project) }
      : result;
  }, [document]);
  const events = useRef({ onReady, onUnavailable });
  events.current = { onReady, onUnavailable };
  useEffect(() => {
    if (!parsed.ok) events.current.onUnavailable?.();
  }, [parsed]);
  if (!parsed.ok)
    return (
      <>
        <p role="status">{parsed.message}</p>
        {fallback}
      </>
    );
  if (isMechanical(parsed.project))
    return <MechanicalViewer key={sessionId} project={parsed.project} events={events} />;
  return (
    <SavedRobot key={sessionId} project={parsed.project} sessionId={sessionId} events={events} />
  );
}

// The viewer cannot mutate the source. It needs no editor lock.
const readOnly = () => {};
function MechanicalViewer({
  project,
  events,
}: {
  project: RoboticsProject;
  events: {
    current: { onReady: (() => void) | undefined; onUnavailable: (() => void) | undefined };
  };
}) {
  const [pacing] = useState(() => new SimulationPacing());
  const [frame, setFrame] = useState<RoboticsWorldState | null>(null);
  const [notice, setNotice] = useState('');
  const error = useMemo(() => mechanicalError(project), [project]);
  const { active, start, stop, reset, pose } = useMechanicalPlayback(
    pacing,
    readOnly,
    setFrame,
    setNotice,
    project,
  );
  useEffect(() => {
    if (error) events.current.onUnavailable?.();
    else events.current.onReady?.();
  }, [events, error, project]);
  useEffect(() => {
    if (!active) return;
    function blur() {
      stop();
      setNotice('Просмотр остановлен при потере фокуса.');
    }
    function hide() {
      if (document.hidden) blur();
    }
    window.addEventListener('blur', blur);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [active, stop]);
  function toggle() {
    if (active) {
      stop();
      return;
    }
    setNotice('');
    try {
      start(project, 1);
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : 'Не удалось запустить программу.');
    }
  }
  return (
    <>
      <SavedRobotScene
        project={project}
        pose={pose}
        state={frame}
        controls={
          <>
            <button
              type="button"
              data-testid="classroom-robotics-start"
              disabled={!!error}
              onClick={toggle}
            >
              {active ? 'Остановить' : 'Запустить'}
            </button>
            <button
              type="button"
              data-testid="classroom-robotics-reset"
              onClick={() => {
                reset();
                setFrame(null);
                setNotice('');
              }}
            >
              Сбросить
            </button>
            <span>Кинематика</span>
            {frame && (
              <output aria-label="Время моделирования" data-microseconds={frame.atMicroseconds}>
                {(frame.atMicroseconds / 1_000_000).toLocaleString('ru-RU', {
                  maximumFractionDigits: 1,
                })}{' '}
                с
              </output>
            )}
          </>
        }
      />
      {(notice || error) && <p role="status">{error ?? notice}</p>}
    </>
  );
}

function SavedRobot({
  project,
  sessionId,
  events,
}: {
  project: RoboticsProject;
  sessionId: string;
  events: {
    current: { onReady: (() => void) | undefined; onUnavailable: (() => void) | undefined };
  };
}) {
  const [catalog, setCatalog] = useState<'ready' | 'loading' | 'error'>(() =>
    productionLibraryReady() ? 'ready' : 'loading',
  );
  const [active, setActive] = useState<RoboticsProject | null>(null);
  const running = active === project;
  const [frame, setFrame] = useState<RoboticsWorldState | null>(null);
  const [message, setMessage] = useState('');
  const playback = useRef<ReturnType<typeof startRoboticsPreview> | null>(null);
  const experiment = useRef<ReturnType<typeof startRoboticsPreview>['physics']>();
  function reset() {
    playback.current?.dispose();
    playback.current = null;
    experiment.current = undefined;
    setActive(null);
    setFrame(null);
    setMessage('');
  }
  useEffect(reset, [project]);
  function stop(reason: string) {
    playback.current?.stop();
    setActive(null);
    setMessage(reason);
  }
  const boards = useMemo(() => classroomArduinoPrograms(project.circuit), [project.circuit]);
  const program = useArduinoProgramPreview(boards);
  useEffect(() => {
    if (productionLibraryReady()) {
      setCatalog('ready');
      return;
    }
    let mounted = true;
    void loadProductionLibrary().then(
      () => {
        if (mounted) setCatalog(productionLibraryReady() ? 'ready' : 'error');
      },
      () => {
        if (mounted) setCatalog('error');
      },
    );
    return () => {
      mounted = false;
    };
  }, []);
  const bindingError = catalog === 'ready' ? validateRoboticsBindings(project) : null;
  useEffect(() => {
    if (catalog === 'error' || bindingError) events.current.onUnavailable?.();
    else if (catalog === 'ready') events.current.onReady?.();
  }, [bindingError, catalog, events, project]);
  useEffect(() => {
    if (!running) return;
    try {
      playback.current = startRoboticsPreview(
        project,
        sessionId,
        setFrame,
        stop,
        undefined,
        experiment.current,
      );
      experiment.current = playback.current.physics;
    } catch (reason) {
      stop(reason instanceof Error ? reason.message : 'Не удалось запустить моделирование робота.');
      return;
    }
    const blur = () => stop('Просмотр остановлен при потере фокуса.');
    const hide = () => {
      if (document.hidden) stop('Просмотр остановлен в фоновой вкладке.');
    };
    window.addEventListener('blur', blur);
    document.addEventListener('visibilitychange', hide);
    return () => {
      playback.current?.dispose();
      playback.current = null;
      window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [project, running, sessionId]);
  const feedback =
    bindingError ?? (catalog === 'error' ? 'Не удалось загрузить компоненты робота.' : message);
  const controls = (
    <>
      <button
        type="button"
        data-testid="classroom-robotics-start"
        disabled={catalog !== 'ready' || Boolean(bindingError)}
        onClick={() => {
          if (running) stop('');
          else {
            setMessage('');
            setActive(project);
          }
        }}
      >
        {running ? 'Остановить' : 'Запустить'}
      </button>
      <button type="button" data-testid="classroom-robotics-reset" onClick={reset}>
        Сбросить
      </button>
      {!project.studioAssembly || !project.studioDrive?.active ? program.button : null}
      {frame && (
        <output aria-label="Время моделирования" data-microseconds={frame.atMicroseconds}>
          {(frame.atMicroseconds / 1_000_000).toLocaleString('ru-RU', {
            maximumFractionDigits: 1,
          })}{' '}
          с
        </output>
      )}
    </>
  );
  return (
    <>
      {project.studioAssembly ? (
        <SavedRobotScene
          project={project}
          state={frame}
          controls={controls}
          program={program.panel}
          onKeyDown={program.onKeyDown}
        />
      ) : (
        <RoboticsFieldViewer
          world={project.world}
          label="Просмотр сохранённого робота"
          testIdPrefix="classroom-robotics"
          {...(frame
            ? {
                state: frame,
                distance: measureRoboticsDistance(
                  project.world,
                  frame.pose,
                  frame.balls,
                  frame.bodies,
                ),
              }
            : {})}
          onKeyDown={program.onKeyDown}
          controls={controls}
          program={program.panel}
        />
      )}
      {running && frame && !project.studioDrive?.active && (
        <div
          className="robotics-preview-commands"
          role="group"
          aria-label="Команды роботу через Serial"
        >
          {(
            [
              ['F', 'Вперёд'],
              ['L', 'Влево'],
              ['R', 'Вправо'],
              ['S', 'Стоп'],
            ] as const
          ).map(([command, label]) => (
            <button
              type="button"
              key={command}
              className="btn-secondary"
              onClick={() => playback.current?.sendSerial(command)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {feedback && (
        <p className="robotics-preview-message" role="status">
          {feedback}
        </p>
      )}
    </>
  );
}
