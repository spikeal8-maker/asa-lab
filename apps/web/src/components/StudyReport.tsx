import { useEffect, useState } from 'react';
import { call } from '../api-call';
import type { ClassroomCourseRun } from '../api';
import { useSchoolTime } from './school-time';
import { CourseStudyOverview } from './CourseStudyOverview';
import './study-report.css';

interface StudentStudy {
  lessonId: string;
  seatId: string;
  label: string;
  firstOpened: string | null;
  lastSeen: string | null;
  activeSeconds: number;
  completedAt: string | null;
  help: {
    status: 'requested' | 'resolved';
    revision: number;
    requestedAt: string;
    canResolve: boolean;
  } | null;
  practices: Array<{
    id: string;
    title: string;
    status:
      | 'not_started'
      | 'in_progress'
      | 'submitted'
      | 'changes_requested'
      | 'accepted'
      | 'excused'
      | 'not_assigned'
      | 'unknown';
  }>;
  videos: Array<{
    provider: string;
    durationSeconds: number;
    watchedSeconds: number;
    blockId: string;
  }>;
}
export function StudyReport({
  classroomId,
  run,
}: {
  readonly classroomId: string;
  readonly run: ClassroomCourseRun;
}) {
  const { dateTime: stamp } = useSchoolTime();
  const lessons = run.sections.flatMap((section) => section.lessons);
  const [lesson, setLesson] = useState(lessons[0]?.id ?? '');
  const [rows, setRows] = useState<StudentStudy[] | null>(null);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [resolving, setResolving] = useState(false);
  const [resolveStatus, setResolveStatus] = useState('');
  async function resolve(row: StudentStudy) {
    if (resolving || !row.help?.canResolve || row.help.status !== 'requested') return;
    setResolving(true);
    setResolveStatus('');
    const result = await call(
      '/api/classrooms/' +
        encodeURIComponent(classroomId) +
        '/course-runs/' +
        encodeURIComponent(run.id) +
        '/lessons/' +
        encodeURIComponent(row.lessonId) +
        '/help/' +
        encodeURIComponent(row.seatId),
      { method: 'PUT', body: JSON.stringify({ revision: row.help.revision }) },
    );
    setResolving(false);
    setResolveStatus(
      result.ok
        ? 'Вопрос разобран.'
        : result.status === 409
          ? 'Запрос уже изменился. Проверьте новый статус.'
          : 'Не удалось подтвердить разбор вопроса. Обновите отчёт.',
    );
    if (result.ok || result.status === 409) setRevision((v) => v + 1);
  }
  const [filter, setFilter] = useState('all');
  useEffect(() => {
    const abort = new AbortController();
    void call<{ items: StudentStudy[] }>(
      '/api/classrooms/' +
        encodeURIComponent(classroomId) +
        '/course-runs/' +
        encodeURIComponent(run.id) +
        '/study',
      { signal: abort.signal },
    ).then((result) => {
      if (abort.signal.aborted) return;
      if (result.ok) {
        setRows(result.data.items);
        setError('');
      } else {
        setRows(null);
        setError('Не удалось обновить отчёт.');
      }
    });
    return () => abort.abort();
  }, [classroomId, run.id, revision]);
  const selected = rows?.filter((item) => item.lessonId === lesson) ?? [];
  const opened = selected.filter((row) => row.firstOpened).length;
  const completed = selected.filter((row) => row.completedAt).length;
  const helpCount = selected.filter((row) => row.help?.status === 'requested').length;
  const filtered = selected.filter(
    (row) =>
      filter === 'all' ||
      (filter === 'help'
        ? row.help?.status === 'requested'
        : filter === 'unopened'
          ? !row.firstOpened && !row.completedAt
          : !row.completedAt),
  );
  const material = lessons.find((item) => item.id === lesson)?.kind === 'material';
  if (!lessons.length) return null;
  return (
    <section className="study-report" aria-label="Просмотры уроков">
      <header>
        <h3>Работа с уроком</h3>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => setRevision((rev) => rev + 1)}
        >
          Обновить отчёт
        </button>
      </header>
      <label>
        Урок
        <select
          value={lesson}
          onChange={(event) => {
            setLesson(event.target.value);
            setFilter('all');
          }}
        >
          {lessons.map((item, index) => (
            <option key={item.id} value={item.id}>
              {index + 1}. {item.title}
              {rows?.some((r) => r.lessonId === item.id && r.help?.status === 'requested')
                ? ' · Нужна помощь'
                : ''}
            </option>
          ))}
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
      {rows ? (
        <>
          <CourseStudyOverview
            run={run}
            rows={rows}
            onSelectLesson={(id) => {
              setLesson(id);
              setFilter('all');
            }}
          />
          <div className="study-totals">
            <span>
              Открыли{' '}
              <strong>
                {opened} из {selected.length}
              </strong>
              <progress value={opened} max={selected.length || 1} aria-label="Открыли урок" />
            </span>
            {material && (
              <span>
                Отметили прочтение{' '}
                <strong>
                  {completed} из {selected.length}
                </strong>
                <progress
                  value={completed}
                  max={selected.length || 1}
                  aria-label="Отметили прочтение"
                />
              </span>
            )}
          </div>
          <details>
            <summary>
              Посмотреть по ученикам{helpCount > 0 ? ' · Нужна помощь: ' + helpCount : ''}
            </summary>
            <label>
              Показывать
              <select value={filter} onChange={(event) => setFilter(event.target.value)}>
                <option value="all">Всех</option>
                <option value="help">Нужна помощь ({helpCount})</option>
                <option value="unopened">Без открытия и отметки</option>
                {material && <option value="pending">Без отметки о чтении</option>}
              </select>
            </label>
            <p>
              Время учитывается в активной вкладке с паузой после 90 секунд бездействия. Просмотр
              видео учитывается по уникальным отрезкам. Отсутствие данных плеера не влияет на
              оценку.
            </p>
            {resolveStatus && <p role="status">{resolveStatus}</p>}
            {filtered.length ? (
              <ul>
                {filtered.map((row) => (
                  <li key={row.seatId}>
                    <span>
                      <strong>{row.label}</strong>
                      {row.help?.status === 'requested' && (
                        <>
                          <strong className="study-help-requested">
                            Нужна помощь · {stamp(row.help.requestedAt)}
                          </strong>
                          {row.help.canResolve && (
                            <button
                              type="button"
                              className="btn-secondary"
                              disabled={resolving}
                              onClick={() => void resolve(row)}
                            >
                              Отметить как разобранное
                            </button>
                          )}
                        </>
                      )}
                      {row.help?.status === 'resolved' && <small>Вопрос разобран</small>}
                      <small>
                        {row.firstOpened
                          ? 'Открыл ' + stamp(row.firstOpened)
                          : 'Нет данных об открытии'}
                      </small>
                    </span>
                    <span>
                      {row.firstOpened
                        ? Math.floor(row.activeSeconds / 60) +
                          ' мин ' +
                          (row.activeSeconds % 60) +
                          ' с'
                        : '—'}
                      <small>
                        {row.lastSeen
                          ? 'Последняя активность ' + stamp(row.lastSeen)
                          : 'Активное время'}
                      </small>
                    </span>
                    <span>
                      {material
                        ? row.completedAt
                          ? 'Прочтение отмечено'
                          : 'Нет отметки о чтении'
                        : 'Практика'}
                      {row.videos.map((video, i) => (
                        <small key={video.blockId}>
                          По данным плеера · видео {i + 1} ·{' '}
                          {video.provider === 'local' ? 'MP4' : video.provider.toUpperCase()} ·{' '}
                          {Math.floor((video.watchedSeconds / video.durationSeconds) * 100)}% (
                          {video.watchedSeconds} из {video.durationSeconds} с)
                        </small>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p>Нет подходящих участников.</p>
            )}
          </details>
        </>
      ) : (
        !error && <p role="status">Получаем данные урока…</p>
      )}
    </section>
  );
}
