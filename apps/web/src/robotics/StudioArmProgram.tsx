import { useState, type Ref } from 'react';
import { StudioExampleLibrary } from './StudioExampleLibrary';
import { armEditor } from './studio-program-dock';
import { StudioDriveBlocks, type StudioBlocksHandle } from './StudioDriveBlocks';
import type {
  StudioDriveProgram,
  StudioBlockWorkspace,
  StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import { studioArmConfig } from './studio-arm-config';
import { MANIPULATOR_LIMITS, manipulatorJointLabels } from './studio-arm-model.js';
import './studio-arm-program.css';

type Pose = NonNullable<NonNullable<StudioAssemblyDocument['armProgram']>['arm-parallel']>[number];
type Props = {
  editorRef?: Ref<StudioBlocksHandle>;
  onHistory?: (undo: boolean, redo: boolean) => void;
  paletteOpen: boolean;
  onPalette: (open: boolean) => void;
  error: string | null;
  program?: StudioDriveProgram | undefined;
  onProgram?: (drive: StudioDriveProgram) => boolean;
  assembly: StudioAssemblyDocument;
  running: boolean;
  elapsedSeconds?: number;
  onCommit: (value: StudioAssemblyDocument) => boolean;
};

const seconds = (ms: number) => String(ms / 1000).replace('.', ',');
export function StudioArmProgramPanel({
  assembly,
  program,
  onProgram,
  running,
  onCommit,
  elapsedSeconds,
  editorRef,
  onHistory,
  paletteOpen,
  onPalette,
  error,
}: Props) {
  const [selected, setSelected] = useState(0);
  const [notice, setNotice] = useState('');
  const id = assembly.selected;
  if (id !== 'arm-parallel' && id !== 'arm-articulated' && id !== 'arm-articulated-long')
    return null;
  const config = studioArmConfig(id, assembly.arms[id]);
  const labels = manipulatorJointLabels(config.kind);
  const fromRobot: Pose = {
    angles: config.angles,
    gripper: config.gripper,
    toolActive: config.toolActive,
    durationMs: 1000,
  };
  const poses = assembly.armProgram?.[id] ?? [];
  const total = poses.reduce((n, p) => n + p.durationMs, 0);
  const elapsed =
    running && elapsedSeconds !== undefined && Number.isFinite(elapsedSeconds)
      ? Math.min(total, Math.max(0, Math.round(elapsedSeconds * 1000)))
      : null;
  let index = Math.max(0, Math.min(selected, poses.length - 1));
  if (elapsed !== null && poses.length) {
    let end = 0;
    index = poses.length - 1;
    for (const [i, p] of poses.entries()) {
      end += p.durationMs;
      if (elapsed < end) {
        index = i;
        break;
      }
    }
  }
  const pose = poses[index];
  const canAdd = poses.length < 40 && total <= 39900;
  function save(list: readonly Pose[], current: number) {
    if (running) return;
    if (list.reduce((t, p) => t + p.durationMs, 0) > 40000) {
      setNotice('Сократите длительность шагов до 40 с в сумме.');
      return;
    }
    const ok = onCommit({ ...assembly, armProgram: { ...assembly.armProgram, [id]: list } });
    if (ok) setSelected(Math.max(0, current));
    setNotice(ok ? '' : 'Не удалось сохранить позу. Проверьте длительность и углы.');
  }
  function update(patch: Partial<Pose>) {
    save(
      poses.map((p, i) => (i === index ? { ...p, ...patch } : p)),
      index,
    );
  }
  function move(delta: number) {
    const to = index + delta;
    const next = [...poses];
    if (!pose || to < 0 || to >= next.length) return;
    next.splice(index, 1);
    next.splice(to, 0, pose);
    save(next, to);
  }
  function demo() {
    const turn = (yaw: number, gripper: number, active: boolean): Pose => ({
      ...fromRobot,
      angles: config.angles.map((a, i) => (i === 0 ? yaw : a)),
      gripper,
      toolActive: active,
    });
    save([turn(-35, 0.2, false), turn(35, 0.9, true), fromRobot], 0);
  }
  const graph = armEditor(assembly, program)?.graph;
  const apply = (value: StudioBlockWorkspace) => {
    if (!program || !onProgram || running) return false;
    return onProgram({
      ...program,
      armModes: { ...program.armModes, [id]: 'blocks' },
      armWorkspaces: { ...program.armWorkspaces, [id]: value },
    });
  };
  const examples = program && onProgram && (
    <StudioExampleLibrary
      model={id}
      mode="blocks"
      running={running}
      onApply={(ws) =>
        !!(
          !program.armWorkspaces?.[id] || window.confirm('Заменить текущие блоки манипулятора?')
        ) && apply(ws)
      }
    />
  );
  if (graph)
    return (
      <section className="studio-arm-program studio-arm-blocks" aria-label="Программа манипулятора">
        <header>
          <h2>Блоки манипулятора</h2>
          {examples}
        </header>
        <StudioDriveBlocks
          arm
          ref={editorRef}
          axes={labels.length}
          distanceSensor={config.sensors.distance}
          colorSensor={config.sensors.color}
          paletteOpen={paletteOpen}
          onPalette={onPalette}
          value={graph}
          readOnly={running}
          hasSerial={false}
          onChange={apply}
          onHistory={onHistory ?? (() => undefined)}
        />
        {error && (
          <p role="alert" className="robotics-studio-error">
            {error}
          </p>
        )}
      </section>
    );
  return (
    <section className="studio-arm-program" aria-label="Программа манипулятора">
      <header>
        <h2>Последовательность поз</h2>
        {examples}
        <span>
          {labels.length === 5 ? '5 осей' : '4 оси'} · {seconds(total)} / 40 с
        </span>
      </header>
      {elapsed !== null && total > 0 ? (
        <div className="arm-program-progress">
          <progress value={elapsed} max={total} aria-label="Ход программы" />
          <span>
            Шаг {index + 1} из {poses.length} · {seconds(Math.floor(elapsed / 100) * 100)} /{' '}
            {seconds(total)} с
          </span>
        </div>
      ) : (
        <p>
          Начальное положение задаётся на вкладке «Робот». Каждый шаг плавно перемещает суставы к
          выбранным углам.
        </p>
      )}
      <fieldset disabled={running}>
        <div className="arm-program-actions">
          <button
            type="button"
            className="arm-add"
            disabled={!canAdd}
            onClick={() =>
              save(
                [...poses, { ...fromRobot, durationMs: Math.min(1000, 40000 - total) }],
                poses.length,
              )
            }
          >
            + Добавить позу
          </button>
          {!pose && (
            <button type="button" onClick={demo}>
              Пример поворота
            </button>
          )}
          {pose && (
            <button
              type="button"
              disabled={!canAdd}
              onClick={() =>
                save(
                  [
                    ...poses.slice(0, index + 1),
                    { ...pose, durationMs: Math.min(pose.durationMs, 40000 - total) },
                    ...poses.slice(index + 1),
                  ],
                  index + 1,
                )
              }
            >
              Дублировать
            </button>
          )}
        </div>
        {pose ? (
          <>
            <div className="arm-program-steps" role="group" aria-label="Шаги программы">
              {poses.map((p, i) => (
                <button
                  type="button"
                  key={i}
                  aria-pressed={i === index}
                  aria-current={running && i === index ? 'step' : undefined}
                  onClick={() => {
                    setSelected(i);
                    setNotice('');
                  }}
                >
                  Шаг {i + 1} · {seconds(p.durationMs)} с
                </button>
              ))}
            </div>
            <div className="arm-program-actions">
              <strong>Шаг {index + 1}</strong>
              <button
                type="button"
                disabled={!index}
                aria-label="Переместить раньше"
                onClick={() => move(-1)}
              >
                ←
              </button>
              <button
                type="button"
                disabled={index === poses.length - 1}
                aria-label="Переместить позже"
                onClick={() => move(1)}
              >
                →
              </button>
              <button
                type="button"
                onClick={() =>
                  save(
                    poses.filter((_, i) => i !== index),
                    Math.min(index, poses.length - 2),
                  )
                }
              >
                Удалить шаг
              </button>
            </div>
            <label>
              <span>Время перехода</span>
              <input
                type="range"
                min={100}
                max={10000}
                step={100}
                aria-valuetext={seconds(pose.durationMs) + ' с'}
                value={pose.durationMs}
                onChange={(e) => update({ durationMs: e.target.valueAsNumber })}
              />
              <output>{seconds(pose.durationMs)} с</output>
            </label>
            {labels.map((label, i) => (
              <label key={label}>
                <span>
                  J{i + 1} · {label}
                </span>
                <input
                  type="range"
                  min={MANIPULATOR_LIMITS[i]![0]}
                  max={MANIPULATOR_LIMITS[i]![1]}
                  value={pose.angles[i]}
                  onChange={(e) =>
                    update({
                      angles: pose.angles.map((n, j) => (i === j ? e.target.valueAsNumber : n)),
                    })
                  }
                />
                <output>{Math.round(pose.angles[i]!)}°</output>
              </label>
            ))}
            {config.tool === 'gripper' ? (
              <label>
                <span>Раскрытие захвата</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(pose.gripper * 100)}
                  onChange={(e) => update({ gripper: e.target.valueAsNumber / 100 })}
                />
                <output>{Math.round(pose.gripper * 100)}%</output>
              </label>
            ) : (
              <label>
                <span>Включить {config.tool === 'suction' ? 'вакуум' : 'перо'} в конце шага</span>
                <input
                  type="checkbox"
                  checked={pose.toolActive}
                  onChange={(e) => update({ toolActive: e.target.checked })}
                />
              </label>
            )}
          </>
        ) : (
          <p>
            Запишите позу с вкладки «Робот» или начните с готового примера. Для просмотра движения
            нажмите «Запустить».
          </p>
        )}
      </fieldset>
      {notice && <p role="alert">{notice}</p>}
    </section>
  );
}
