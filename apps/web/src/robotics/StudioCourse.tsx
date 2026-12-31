import { studioAxis } from './studio-field-frame';
import { useState, useRef, useEffect } from 'react';
import type {
  RoboticsCourseMark,
  RoboticsCourseZone,
  RoboticsWorldDocument,
} from '@asa-lab/robotics/world-document';
import type { RoboticsWorldState } from './world';
import { nextCheckpointSequence } from '@asa-lab/robotics/world-authoring';
import { RoboticsNumberField } from './RoboticsNumberField';
import { StudioIcon } from './StudioIcon';
import { FieldPanelIcon } from './FieldPanelIcon';
import { FieldRotationDialog, revealFieldHelp } from './StudioPanels';

export function CourseSummary({
  state,
  world,
  running,
  compact = false,
}: {
  state: RoboticsWorldState;
  world: RoboticsWorldDocument;
  running: boolean;
  compact?: boolean;
}) {
  const course = state.course;
  const elapsed =
    course?.startedAt != null
      ? (course.finishedAt ?? state.atMicroseconds) - course.startedAt
      : state.atMicroseconds;
  const time =
    (Math.max(0, elapsed) / 1e6).toFixed(course?.finishedAt != null ? 2 : 1).replace('.', ',') +
    ' с';
  const status = running ? 'Идёт' : state.atMicroseconds ? 'Стоп' : 'Готово';
  if (!course)
    return compact ? (
      <span className="studio-course-summary">
        <span>
          {world.field.obstacles.length +
            world.field.balls.length +
            (world.field.bodies?.length ?? 0)}{' '}
          предм.
        </span>
        <span>{status}</span>
        <span>{time}</span>
      </span>
    ) : null;
  const message =
    course.finishedAt !== null
      ? 'Финиш'
      : course.rejected === 'direction'
        ? 'Неверный курс'
        : course.rejected === 'order'
          ? 'Не по порядку'
          : course.startedAt === null
            ? 'На старт'
            : course.rejected === 'early'
              ? 'Рано на финиш'
              : course.next && world.field.checkpointOrder !== false
                ? 'Далее ' + course.next
                : status;
  const title =
    'Контрольные зоны · ' +
    course.passed.length +
    ' из ' +
    course.total +
    ' · ' +
    message +
    ' · ' +
    time;
  return (
    <output
      title={title}
      aria-label={title}
      data-finished={course.finishedAt !== null}
      data-warning={!!course.rejected}
      className={'studio-course-summary' + (compact ? '' : ' studio-course-result')}
    >
      <span>
        <StudioIcon name="flag" width={14} height={14} />
        {course.passed.length}/{course.total}
      </span>
      <b>{message}</b>
      <span>{time}</span>
    </output>
  );
}

export const zoneColors = { start: '#299b79', checkpoint: '#6b8deb', finish: '#ce635f' };

export function ZoneCard({
  onPlace,
  onDraft,
  mark,
  world,
  commit,
  close,
  copy,
  paste,
  duplicate,
  remove,
}: {
  onPlace?: () => void;
  onDraft?: (value: RoboticsCourseMark) => boolean;
  mark: RoboticsCourseMark;
  world: RoboticsWorldDocument;
  commit?: (next: RoboticsWorldDocument) => boolean;
  close: () => void;
  copy?: () => void;
  paste?: (() => void) | undefined;
  duplicate?: () => void;
  remove?: () => void;
}) {
  const [more, setMore] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [precise, setPrecise] = useState(false);
  const { zone: z } = mark;
  function change(update: Partial<RoboticsCourseZone>, geometry: Partial<RoboticsCourseMark> = {}) {
    const next = { ...mark, ...geometry, zone: { ...(geometry.zone ?? z), ...update } };
    if (onDraft) return onDraft(next);
    return commit
      ? commit({
          ...world,
          field: {
            ...world.field,
            floorMarks: world.field.floorMarks.map((m) => (m.id === mark.id ? next : m)),
          },
        })
      : false;
  }
  const x = mark.xMeters + mark.widthMeters / 2,
    y = mark.yMeters + mark.heightMeters / 2;
  const checkpoint = z.role === 'checkpoint';
  const nextNumber = checkpoint ? z.sequence : nextCheckpointSequence(world);
  const angle = z.headingRadians ?? 0;
  const turn = (degrees: number) => {
    if (mark.editLocked || checkpoint) return false;
    const radians = angle + (degrees * Math.PI) / 180;
    return change({ headingRadians: Math.atan2(Math.sin(radians), Math.cos(radians)) });
  };
  return (
    <aside
      className="studio-object-card studio-course-card"
      aria-label="Параметры зоны"
      data-expanded={expanded}
      data-stamp-draft={!!onPlace}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.stopPropagation();
          close();
        }
      }}
    >
      <header>
        <strong>
          {checkpoint ? 'Чекпоинт ' + z.sequence : z.role === 'start' ? 'Старт' : 'Финиш'}
        </strong>
        <button
          type="button"
          aria-label="Защитить положение зоны"
          aria-pressed={!!mark.editLocked}
          onClick={() => change({}, { editLocked: !mark.editLocked })}
        >
          <StudioIcon name={mark.editLocked ? 'lock' : 'unlock'} />
        </button>
        <button
          type="button"
          aria-label={expanded ? 'Уменьшить карточку' : 'Увеличить карточку'}
          onClick={() => setExpanded(!expanded)}
        >
          <StudioIcon name="expand" />
        </button>
        <button
          type="button"
          title="Правила прохождения"
          aria-label="Правила прохождения"
          aria-expanded={more}
          onClick={() => setMore(!more)}
        >
          <StudioIcon name="info" />
        </button>
        <button type="button" aria-label="Закрыть карточку зоны" onClick={close}>
          ×
        </button>
      </header>
      <div className="studio-card-scroll">
        {more && (
          <section
            ref={revealFieldHelp}
            className="studio-card-help"
            aria-label="Правила прохождения"
          >
            <h3>Как пройти зону</h3>
            <p>
              Въезд засчитывается по центру шасси. Курс 0° направлен вправо, 90° — вверх. Финиш
              фиксирует время после всех зон. Если финиша нет, время фиксирует последний чекпоинт.
            </p>
            <p>
              Включите «Направление», чтобы задать курс въезда и допустимое отклонение. Отметьте
              «Для датчиков», чтобы датчик линии видел цвет зоны.
            </p>
            <p>
              Замок защищает положение, размер и назначение зоны от изменения, а саму зону от
              удаления.
            </p>
          </section>
        )}
        <div className="studio-zone-grid">
          <label>
            Зона
            <select
              aria-label="Назначение зоны"
              disabled={mark.editLocked}
              value={z.role}
              onChange={(e) => {
                const role = e.target.value as RoboticsCourseZone['role'];
                if (role === 'checkpoint' && nextNumber === undefined) return;
                change(
                  {
                    role,
                    ink: role !== 'checkpoint',
                    ...(role === 'checkpoint' && nextNumber !== undefined
                      ? { headingRadians: 0, sequence: nextNumber }
                      : {}),
                  },
                  {
                    label: role === 'start' ? 'Старт' : role === 'finish' ? 'Финиш' : 'Чекпоинт',
                    color: zoneColors[role],
                  },
                );
              }}
            >
              <option value="start">Старт</option>
              <option value="checkpoint" disabled={nextNumber === undefined}>
                {nextNumber === undefined ? 'Чекпоинт (номер 99 уже занят)' : 'Чекпоинт'}
              </option>
              <option value="finish">Финиш</option>
            </select>
          </label>
          <label>
            Цвет
            <input
              type="color"
              aria-label="Цвет зоны"
              value={mark.color}
              onChange={(e) => change({}, { color: e.target.value })}
            />
          </label>
          <RoboticsNumberField
            label={checkpoint ? 'Диаметр, см' : 'Сторона, см'}
            disabled={mark.editLocked === true}
            value={mark.widthMeters * 100}
            min={5}
            max={Math.min(world.field.widthMeters, world.field.heightMeters) * 100}
            step={1}
            onCommit={(n) =>
              change(
                {},
                {
                  widthMeters: n / 100,
                  heightMeters: n / 100,
                  xMeters: x - n / 200,
                  yMeters: y - n / 200,
                },
              )
            }
          />
          {checkpoint ? (
            <RoboticsNumberField
              label="Порядок"
              value={z.sequence}
              integer
              min={1}
              max={99}
              step={1}
              onCommit={(sequence) => change({ sequence })}
            />
          ) : (
            <div className="studio-zone-turns">
              <button
                type="button"
                disabled={mark.editLocked}
                aria-label="Повернуть зону на 90°"
                title="Повернуть зону на 90°"
                onClick={() => turn(90)}
              >
                <StudioIcon name="rotate" />
              </button>
              <button
                type="button"
                disabled={mark.editLocked}
                aria-label="Точный поворот"
                title="Точный поворот"
                onClick={() => setPrecise(true)}
              >
                <StudioIcon name="tune" />
              </button>
            </div>
          )}
        </div>
        <div className="studio-zone-row">
          <label>
            <input
              type="checkbox"
              checked={z.ink}
              onChange={(e) => change({ ink: e.target.checked })}
            />
            Для датчиков
          </label>
          <label>
            <input
              type="checkbox"
              checked={z.direction !== undefined}
              onChange={(e) => {
                const next = { ...z };
                if (e.target.checked) next.direction = 90;
                else delete next.direction;
                change({}, { zone: next });
              }}
            />
            Направление
          </label>
        </div>
        {z.direction !== undefined && (
          <div className="studio-zone-row">
            <RoboticsNumberField
              label="Курс, °"
              value={z.direction}
              step={1}
              min={-360}
              max={360}
              onCommit={(direction) => change({ direction })}
            />
            <RoboticsNumberField
              label="Допуск, °"
              value={z.tolerance}
              step={5}
              min={5}
              max={180}
              onCommit={(tolerance) => change({ tolerance })}
            />
          </div>
        )}
        {expanded && (
          <>
            <div className="studio-zone-row">
              <RoboticsNumberField
                disabled={mark.editLocked === true}
                label="X, см"
                value={studioAxis(world.field, 'xMeters').read(x)}
                min={studioAxis(world.field, 'xMeters').min}
                max={studioAxis(world.field, 'xMeters').max}
                step={1}
                onCommit={(v) =>
                  change(
                    {},
                    { xMeters: studioAxis(world.field, 'xMeters').write(v) - mark.widthMeters / 2 },
                  )
                }
              />
              <RoboticsNumberField
                disabled={mark.editLocked === true}
                label="Y, см"
                value={studioAxis(world.field, 'yMeters').read(y)}
                min={studioAxis(world.field, 'yMeters').min}
                max={studioAxis(world.field, 'yMeters').max}
                step={1}
                onCommit={(v) =>
                  change(
                    {},
                    {
                      yMeters: studioAxis(world.field, 'yMeters').write(v) - mark.heightMeters / 2,
                    },
                  )
                }
              />
              <RoboticsNumberField
                disabled={mark.editLocked === true}
                label="Высота, см"
                value={z.level * 100}
                min={0}
                max={300}
                step={1}
                onCommit={(v) => change({ level: v / 100 })}
              />
            </div>
            {checkpoint ? (
              <p className="studio-checkpoint-hint">
                У круглой зоны нет угла поворота. Для въезда с определённой стороны включите
                «Направление».
              </p>
            ) : (
              <div className="studio-zone-row studio-zone-angle">
                <RoboticsNumberField
                  label="Угол, °"
                  disabled={!!mark.editLocked}
                  value={(angle * 180) / Math.PI}
                  min={-360}
                  max={360}
                  step={1}
                  onCommit={(value) => turn(value - (angle * 180) / Math.PI)}
                />
                <small>Поворот зоны сохраняет курс въезда.</small>
              </div>
            )}
          </>
        )}
        {precise && !checkpoint && !mark.editLocked && (
          <FieldRotationDialog
            onClose={() => setPrecise(false)}
            onApply={turn}
            onTilt={undefined}
          />
        )}
      </div>
      <footer>
        {onPlace ? (
          <button type="button" className="studio-place-object" onClick={onPlace}>
            ＋ Поставить на поле
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={copy}
              aria-label="Копировать зону"
              title="Копировать (Ctrl+C)"
            >
              <StudioIcon name="copy" />
            </button>
            <button
              type="button"
              onClick={paste}
              disabled={!paste}
              aria-label="Вставить из буфера"
              title="Вставить (Ctrl+V)"
            >
              <StudioIcon name="paste" />
            </button>
            <button
              type="button"
              onClick={duplicate}
              aria-label="Дублировать зону"
              title="Дублировать (Ctrl+D)"
            >
              <FieldPanelIcon name="duplicate" />
            </button>
            <button type="button" onClick={remove} disabled={mark.editLocked}>
              Удалить
            </button>
          </>
        )}
      </footer>
    </aside>
  );
}

export function TurnRobot({
  rotate,
  disabled,
}: {
  rotate: (delta: number) => void;
  disabled?: boolean;
}) {
  const drag = useRef<{ x: number; id: number } | null>(null);
  const [angle, setAngle] = useState(90);
  return (
    <button
      type="button"
      disabled={disabled}
      className="studio-turn-robot"
      title="Нажмите для поворота на 90°. Потяните по горизонтали для точного угла"
      aria-label="Повернуть робота на 90°"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, x: e.clientX };
      }}
      onPointerMove={(e) => {
        if (drag.current?.id === e.pointerId)
          setAngle(
            Math.abs(e.clientX - drag.current.x) < 3 ? 90 : Math.round(e.clientX - drag.current.x),
          );
      }}
      onPointerUp={(e) => {
        if (drag.current?.id === e.pointerId) {
          const delta = e.clientX - drag.current.x;
          drag.current = null;
          rotate(((Math.abs(delta) < 3 ? 90 : Math.round(delta)) * Math.PI) / 180);
          setAngle(90);
        }
      }}
      onClick={(e) => {
        if (!e.detail) rotate(Math.PI / 2);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
        setAngle(90);
      }}
    >
      <StudioIcon name="rotate" />
      {angle}°
    </button>
  );
}

export function LegacyCourse({
  world,
  running,
  apply,
}: {
  world: RoboticsWorldDocument;
  running: boolean;
  apply: (world: RoboticsWorldDocument) => void;
}) {
  const field = world.field;
  const [proposal, setProposal] = useState<{
    source: typeof field;
    field: typeof field;
    count: number;
  } | null>(null);
  useEffect(() => {
    if (!field.floorMarks.some((m) => m.kind === 'line' && m.widthMeters === 0.008 && m.groupId))
      return;
    let alive = true;
    void import('./studio-field-library')
      .then(({ legacyStudioCourse }) => {
        if (!alive) return;
        const change = legacyStudioCourse(field);
        if (change) setProposal({ source: field, ...change });
      })
      .catch(() => {
        if (alive) setProposal(null);
      });
    return () => {
      alive = false;
    };
  }, [field]);
  if (!proposal || proposal.source !== field) return null;
  return (
    <button
      className="studio-legacy-course"
      type="button"
      disabled={running}
      title="Заменить старые рамки старта, чекпоинтов и финиша на зоны с зачётом. Изменение можно отменить."
      onClick={() => apply({ ...world, field: proposal.field })}
    >
      <StudioIcon name="flag" width={16} height={16} /> Включить зачёт старых зон ({proposal.count})
    </button>
  );
}
