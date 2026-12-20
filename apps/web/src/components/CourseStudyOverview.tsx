import { useMemo, useRef, useState } from 'react';
import type { ClassroomCourseRun, ClassroomCourseRunLesson } from '../api';
import { useSchoolTime } from './school-time';
import './course-study-overview.css';

const descriptions = {
  not_started: 'Не начато',
  in_progress: 'В работе',
  submitted: 'Ждёт проверки',
  changes_requested: 'Нужна доработка',
  accepted: 'Принято',
  excused: 'Освобождение',
  not_assigned: 'Не назначено',
  unknown: 'Статус неизвестен',
};

type Practice = { id: string; title: string; status: keyof typeof descriptions };
type Row = {
  lessonId: string;
  seatId: string;
  label: string;
  firstOpened: string | null;
  completedAt: string | null;
  practices?: readonly Practice[] | null;
  help?: { status: 'requested' | 'resolved' } | null;
};
type Lesson = Pick<ClassroomCourseRunLesson, 'id' | 'title' | 'kind' | 'practices' | 'blocks'>;
type Person = { id: string; label: string; lessons: Map<string, ReturnType<typeof lessonState>> };

function lessonState(lesson: Lesson, row: Row) {
  const material = lesson.kind === 'material';
  const read = material && row.completedAt !== null && Number.isFinite(Date.parse(row.completedAt));
  const opened = row.firstOpened !== null && Number.isFinite(Date.parse(row.firstOpened));
  const needsHelp = row.help?.status === 'requested';
  const practices = new Map((row.practices ?? []).map((work) => [work.id, work]));
  const assignments = [...practices.values()];
  const excused = assignments.some((work) => work.status === 'excused');
  const pending = assignments.some((work) =>
    ['not_started', 'in_progress', 'changes_requested'].includes(work.status),
  );
  const review = assignments.some((work) => work.status === 'submitted');
  const required = assignments.filter(
    (work) => !['excused', 'not_assigned', 'unknown'].includes(work.status),
  );
  const accepted = required.filter((work) => work.status === 'accepted').length;
  const expected = Math.max(
    lesson.kind === 'assignment' ? 1 : 0,
    lesson.practices?.length ?? 0,
    (lesson.blocks ?? []).filter((block) => block.type === 'activity' && !block.hidden).length,
  );
  const unknown =
    assignments.length < expected || assignments.some((work) => work.status === 'unknown');
  const readLabel = read
    ? 'Чтение отмечено'
    : opened
      ? 'Открыт без отметки'
      : 'Нет отметки и открытия';
  const reasons = assignments.map(
    (work) => work.title + ' · ' + (descriptions[work.status] ?? descriptions.unknown),
  );
  if (unknown && assignments.length < expected)
    reasons.push('Статус практики недоступен. Проверьте журнал.');
  const title = needsHelp
    ? 'Просит помощи'
    : assignments.some((work) => work.status === 'changes_requested')
      ? 'На доработке'
      : pending
        ? 'Нужно выполнить'
        : review
          ? 'На проверке'
          : unknown
            ? 'Проверьте журнал'
            : material && !read
              ? readLabel
              : required.length
                ? 'Принято'
                : excused
                  ? 'Освобождение'
                  : material
                    ? readLabel
                    : 'Не назначено';
  const tone =
    needsHelp || pending
      ? 'attention'
      : review
        ? 'review'
        : unknown || (material && !read)
          ? 'neutral'
          : required.length || read
            ? 'done'
            : 'neutral';
  return {
    title,
    tone,
    reasons,
    read,
    opened,
    excused,
    pending,
    review,
    needsHelp,
    readAt: read ? row.completedAt : null,
    reading: material ? readLabel : opened ? 'Урок открывали' : 'Нет данных об открытии',
    result: required.length ? 'Принято ' + accepted + ' из ' + required.length : null,
  };
}

/** The report is keyed by seat and lesson. A material mark is local to this
 * pair. It says nothing about a practice in the same lesson or course completion. */
export function courseStudyOverview(
  lessons: readonly Lesson[],
  rows: readonly Row[],
  timeZone: string,
) {
  const index = new Map(lessons.map((lesson) => [lesson.id, lesson]));
  const students = new Map<string, Person>();
  const formatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  for (const row of rows) {
    const lesson = index.get(row.lessonId);
    if (!lesson) continue;
    let person = students.get(row.seatId);
    if (!person) {
      person = { id: row.seatId, label: row.label, lessons: new Map() };
      students.set(row.seatId, person);
    }
    person.lessons.set(row.lessonId, lessonState(lesson, row));
  }
  const groups = {
    all: new Set<string>(),
    opened: new Set<string>(),
    readers: new Set<string>(),
    pending: new Set<string>(),
    review: new Set<string>(),
    excused: new Set<string>(),
    needsHelp: new Set<string>(),
  };
  const days = new Map<
    string,
    { key: string; sample: string; marks: number; people: Set<string> }
  >();
  for (const person of students.values()) {
    groups.all.add(person.id);
    for (const cell of person.lessons.values()) {
      for (const key of ['opened', 'pending', 'review', 'excused', 'needsHelp'] as const) {
        if (cell[key]) groups[key].add(person.id);
      }
      if (cell.readAt) {
        groups.readers.add(person.id);
        const key = formatter.format(new Date(cell.readAt));
        const entry = days.get(key) ?? {
          key,
          sample: cell.readAt,
          marks: 0,
          people: new Set<string>(),
        };
        entry.marks++;
        entry.people.add(person.id);
        days.set(key, entry);
      }
    }
  }
  return {
    students: [...students.values()],
    groups,
    days: [...days.values()].sort((a, b) => a.key.localeCompare(b.key)),
  };
}

const groupNames = {
  all: 'Все участники',
  opened: 'Открывали уроки',
  readers: 'Отметили чтение',
  needsHelp: 'Просят помощи',
  pending: 'Нужно выполнить',
  review: 'Ждут проверки',
  excused: 'Есть освобождение',
};
type Group = keyof typeof groupNames;

export function CourseStudyOverview({
  run,
  rows,
  onSelectLesson,
}: {
  readonly run: ClassroomCourseRun;
  readonly rows: readonly Row[];
  readonly onSelectLesson: (lessonId: string) => void;
}) {
  const time = useSchoolTime();
  const lessons = useMemo(() => run.sections.flatMap((section) => section.lessons), [run.sections]);
  const data = useMemo(
    () => courseStudyOverview(lessons, rows, time.timeZone),
    [lessons, rows, time.timeZone],
  );
  const [group, setGroup] = useState<Group>('all');
  const [date, setDate] = useState('');
  const [expanded, setExpanded] = useState(false);
  const panel = useRef<HTMLDetailsElement>(null);
  function showReport(lessonId: string) {
    onSelectLesson(lessonId);
    if (panel.current) {
      panel.current.open = false;
      panel.current.querySelector('summary')?.focus();
    }
  }
  const [selected, setSelected] = useState<{ seat: string; lesson: string } | null>(null);
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState('');
  if (!lessons.length || !data.students.length) return null;
  const day = data.days.find((entry) => entry.key === date);
  const members = day?.people ?? data.groups[group];
  const normalized = query.trim().toLocaleLowerCase('ru-RU');
  const people = data.students.filter(
    (student) =>
      members.has(student.id) && student.label.toLocaleLowerCase('ru-RU').includes(normalized),
  );
  const pageSize = 25;
  const currentPage = Math.min(page, Math.max(0, Math.ceil(people.length / pageSize) - 1));
  const visible = people.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const person = visible.find((student) => student.id === selected?.seat);
  const activeLesson = lessons.find((lesson) => lesson.id === selected?.lesson);
  const activeCell = activeLesson && person?.lessons.get(activeLesson.id);
  const max = data.days.reduce((value, item) => Math.max(value, item.marks), 1);
  const hasPracticeData = rows.some((row) => !!row.practices?.length);
  function filter(key: Group, dayKey = '') {
    setGroup(key);
    setDate(dayKey);
    setPage(0);
    setSelected(null);
  }
  return (
    <details
      ref={panel}
      className="course-study-overview"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>
        Весь курс · участников {data.students.length} · уроков {lessons.length}
      </summary>
      {expanded && (
        <div className="study-overview-body">
          <div className="study-overview-groups" role="group" aria-label="Показать учеников">
            {(Object.keys(groupNames) as Group[]).map((key) => {
              const count = data.groups[key].size;
              if (!hasPracticeData && ['pending', 'review', 'excused'].includes(key)) return null;
              if ((key === 'needsHelp' || key === 'excused') && !count) return null;
              if (key === 'readers' && !lessons.some((lesson) => lesson.kind === 'material'))
                return null;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={!day && key === group}
                  onClick={() => filter(key)}
                >
                  <span>{groupNames[key]}</span>
                  <strong>{count}</strong>
                  <progress aria-hidden="true" value={count} max={data.students.length} />
                </button>
              );
            })}
          </div>
          <small>
            В каждой группе участник учитывается один раз. По разным урокам он может попасть в
            несколько групп.
          </small>
          {data.days.length > 0 && (
            <figure className="study-overview-days">
              <figcaption>Отметки о чтении по дням</figcaption>
              <div>
                {data.days.map((item) => (
                  <button
                    type="button"
                    key={item.key}
                    aria-pressed={item.key === day?.key}
                    title={
                      time.date(item.sample) +
                      ' · отметок ' +
                      item.marks +
                      ' · учеников ' +
                      item.people.size
                    }
                    aria-label={
                      time.date(item.sample) +
                      ' · отметок ' +
                      item.marks +
                      ' · учеников ' +
                      item.people.size
                    }
                    onClick={() => filter('all', item.key === day?.key ? '' : item.key)}
                  >
                    <strong>{item.marks}</strong>
                    <span
                      aria-hidden="true"
                      style={{ height: Math.max(3, Math.round((68 * item.marks) / max)) }}
                    />
                    <time dateTime={item.key}>{time.shortDate(item.sample)}</time>
                  </button>
                ))}
              </div>
              <small>
                Показаны дни с действующими отметками по материалам. Чтение и сдача практики
                учитываются отдельно. Часовой пояс {time.timeZone}.
              </small>
            </figure>
          )}
          <div className="study-overview-controls">
            <strong aria-live="polite">
              {day ? time.date(day.sample) : groupNames[group]} · {people.length}
            </strong>
            <input
              type="search"
              aria-label="Найти участника курса"
              placeholder="Найти участника"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(0);
                setSelected(null);
              }}
            />
          </div>
          {activeCell && person && activeLesson && (
            <aside aria-live="polite">
              <strong>
                {person.label} · {activeLesson.title}
              </strong>
              <span>{activeCell.reading}</span>
              {activeCell.needsHelp && <span>Нужна помощь преподавателя.</span>}
              {activeCell.reasons.map((reason, i) => (
                <span key={i}>{reason}</span>
              ))}
              <button
                type="button"
                className="btn-secondary"
                onClick={() => showReport(activeLesson.id)}
              >
                Показать отчёт по уроку
              </button>
            </aside>
          )}
          {visible.length ? (
            <div
              className="study-overview-grid"
              tabIndex={0}
              role="region"
              aria-label="Ученики и уроки"
            >
              <table>
                <thead>
                  <tr>
                    <th scope="col">Участник</th>
                    {lessons.map((lesson, index) => (
                      <th key={lesson.id} scope="col">
                        <button type="button" onClick={() => showReport(lesson.id)}>
                          {index + 1}. {lesson.title}
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visible.map((student) => (
                    <tr key={student.id}>
                      <th scope="row">{student.label}</th>
                      {lessons.map((lesson) => {
                        const cell = student.lessons.get(lesson.id);
                        return (
                          <td key={lesson.id}>
                            {cell ? (
                              <button
                                type="button"
                                data-tone={cell.tone}
                                aria-label={[
                                  student.label,
                                  lesson.title,
                                  cell.title,
                                  cell.reading,
                                  ...cell.reasons,
                                ].join(' · ')}
                                aria-pressed={
                                  selected?.seat === student.id && selected.lesson === lesson.id
                                }
                                onClick={() => setSelected({ seat: student.id, lesson: lesson.id })}
                              >
                                {cell.title}
                                {cell.result && <small>{cell.result}</small>}
                                {cell.excused && cell.title !== 'Освобождение' && (
                                  <small>Есть освобождение</small>
                                )}
                                {cell.read && cell.title !== 'Чтение отмечено' && (
                                  <small>Чтение отмечено</small>
                                )}
                              </button>
                            ) : (
                              <small>Нет данных</small>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>В этой группе нет подходящих участников.</p>
          )}
          {people.length > pageSize && (
            <div className="study-overview-controls">
              <button
                type="button"
                className="btn-secondary"
                disabled={!currentPage}
                onClick={() => setPage(currentPage - 1)}
              >
                Назад
              </button>
              <span>
                {currentPage + 1} из {Math.ceil(people.length / pageSize)}
              </span>
              <button
                type="button"
                className="btn-secondary"
                disabled={(currentPage + 1) * pageSize >= people.length}
                onClick={() => setPage(currentPage + 1)}
              >
                Дальше
              </button>
            </div>
          )}
        </div>
      )}
    </details>
  );
}
