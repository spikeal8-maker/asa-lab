import { lazy, Suspense, useMemo, useRef, useState, type ReactNode } from 'react';
import { generateStudioBlockPython } from '@asa-lab/robotics/document';
import { armEditor } from './studio-program-dock';
import { armSequenceSummary } from './StudioHardwarePanel';
import type { RoboticsProject } from './robotics-project';
import type { RoboticsWorldState } from './world';
import type { FieldViewportControls } from './RobotFieldSpatialView';
import { SavedRobotPlan, assemblyTitle } from './SavedRobotPlan';
import './saved-robot-scene.css';

const Spatial = lazy(() =>
  import('./RobotFieldSpatialView').catch(() => ({
    default: () => <p role="status">Не удалось загрузить 3D. Выберите «План».</p>,
  })),
);

function programSource(project: RoboticsProject) {
  const assembly = project.studioAssembly;
  const program = project.studioDrive;
  if (!assembly || !program?.active) return null;
  if (assembly.selected.startsWith('arm-')) {
    const graph = armEditor(assembly, program)?.graph;
    if (!graph) return armSequenceSummary(assembly);
    try {
      return generateStudioBlockPython(graph);
    } catch {
      return 'Проверьте соединения блоков манипулятора.';
    }
  }
  if (program.mode === 'cpp') return program.cppSource;
  if (program.mode === 'blocks' && program.workspace) {
    try {
      return generateStudioBlockPython(program.workspace);
    } catch {
      return 'Невозможно получить программу из незаполненных блоков.';
    }
  }
  return program.source;
}

export function SavedRobotScene({
  project,
  state,
  controls,
  onKeyDown,
  program,
  pose,
}: {
  project: RoboticsProject;
  pose?: RoboticsProject['studioAssembly'];
  state: RoboticsWorldState | null;
  controls: ReactNode;
  onKeyDown?: React.KeyboardEventHandler<HTMLElement>;
  program?: ReactNode;
}) {
  const [view, setView] = useState<'field' | 'robot' | 'plan'>('field');
  const [grid, setGrid] = useState(true);
  const camera = useRef<FieldViewportControls | null>(null);
  const assembly = pose ?? project.studioAssembly!;
  const source = useMemo(() => programSource(project), [project]);
  return (
    <section
      className="public-robotics-viewer saved-robot-viewer"
      aria-label="Просмотр сохранённого робота"
      data-testid="classroom-robotics-viewer"
      onKeyDown={onKeyDown}
    >
      <div className="public-robotics-tools">
        <strong>{assemblyTitle(assembly)}</strong>
        {controls}
        <div role="group" aria-label="Вид робота">
          {(
            [
              ['field', 'Поле'],
              ['robot', 'Конструкция'],
              ['plan', 'План'],
            ] as const
          ).map(([id, label]) => (
            <button type="button" key={id} aria-pressed={view === id} onClick={() => setView(id)}>
              {label}
            </button>
          ))}
        </div>
        {view !== 'plan' && (
          <div role="group" aria-label="Камера">
            <button type="button" aria-label="Отдалить" onClick={() => camera.current?.zoom(0.8)}>
              −
            </button>
            <button
              type="button"
              aria-label="Приблизить"
              onClick={() => camera.current?.zoom(1.25)}
            >
              +
            </button>
            {view === 'field' && (
              <button type="button" onClick={() => camera.current?.focus('robot')}>
                К роботу
              </button>
            )}
            <button type="button" onClick={() => camera.current?.fit()}>
              Показать целиком
            </button>
          </div>
        )}
        {view !== 'robot' && (
          <label>
            <input type="checkbox" checked={grid} onChange={() => setGrid(!grid)} />
            Сетка
          </label>
        )}
      </div>
      <div className="public-robotics-stage" data-testid="classroom-robotics-stage">
        {view === 'plan' ? (
          <SavedRobotPlan
            project={project}
            state={state ?? undefined}
            prefix="classroom-robotics"
            grid={grid}
          />
        ) : (
          <Suspense fallback={<p role="status">Открываем модель…</p>}>
            <Spatial
              key={view}
              world={project.world}
              subject={view}
              view="orbit"
              state={state ?? undefined}
              studioAssembly={assembly}
              showGrid={grid}
              onControls={(next) => {
                camera.current = next;
              }}
            />
          </Suspense>
        )}
      </div>
      {project.studioDrive?.active ? (
        <details className="saved-robot-source">
          <summary>Программа робота</summary>
          <pre>{source}</pre>
        </details>
      ) : (
        program
      )}
    </section>
  );
}
