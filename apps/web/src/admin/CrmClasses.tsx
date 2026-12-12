import { CrmIcon } from './CrmIcons';
import { useState, useRef, useEffect, type ReactNode } from 'react';
import { crmApi, type CrmSubject, type CrmClass } from './crm-user-api';
import { publicModuleName } from '../projects-public/presentation';
import './crm-activity.css';
const roles: Record<string, string> = {
  student: 'Ученик',
  owner: 'Владелец класса',
  co_teacher: 'Преподаватель',
};
const states: Record<string, string> = {
  active: 'Активен',
  archived: 'В архиве',
  deleted: 'Удалён',
  suspended: 'Доступ приостановлен',
  issued: 'Место выдано',
  removed: 'Место удалено',
};
const actions: Record<string, string> = {
  'project.created': 'Создан проект',
  'project.saved': 'Сохранён проект',
  'project.opened': 'Открыт проект',
  'project.updated': 'Обновлён проект',
  'assignment.submitted': 'Сдана работа',
  'student.login': 'Вход в класс',
  'seat.signed_in': 'Вход в класс',
  'seat.signed_out': 'Выход из класса',
  'project.renamed': 'Проект переименован',
  'project.checkpoint': 'Сохранена версия проекта',
  'project.trashed': 'Проект перемещён в корзину',
  'project.active': 'Проект возвращён из архива',
  'student.signed_in': 'Вход в класс',
  'project.archived': 'Проект перенесён в архив',
  'project.restored': 'Проект восстановлен',
  'assignment.started': 'Начата работа',
  'attempt.in_progress': 'Задание выполняется',
  'attempt.submitted': 'Работа сдана',
  'attempt.evaluating': 'Работа на проверке',
  'attempt.accepted': 'Работа принята',
  'attempt.changes_requested': 'Нужны исправления',
  'attempt.incomplete': 'Задание не завершено',
  'attempt.excused': 'Освобождение от задания',
  'attempt.invalidated': 'Попытка аннулирована',
  'student.joined': 'Вступление в класс',
  'assignment.created': 'Выдано задание',
};
function when(at: string) {
  return new Date(at).toLocaleString('ru-RU', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    ...(new Date(at).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
  });
}
export function CrmClasses({
  subject,
  denied,
  seat,
  project,
}: {
  subject: CrmSubject;
  denied: () => void;
  seat: (value: CrmSubject) => ReactNode;
  project: (value: CrmSubject, id: string) => ReactNode;
}) {
  const [rows, setRows] = useState<CrmClass[] | null>(null),
    [error, setError] = useState(''),
    [revision, refresh] = useState(0);
  const [open, select] = useState(''),
    [child, choose] = useState('');
  const { kind, targetId } = subject;
  const revoke = useRef(denied);
  revoke.current = denied;
  useEffect(() => {
    let active = true;
    setRows(null);
    setError('');
    select('');
    choose('');
    void crmApi.classes({ kind, targetId }).then((r) => {
      if (!active) return;
      if (!r.ok) {
        if ([401, 403].includes(r.status)) return revoke.current();
        setError(r.error.message);
        return;
      }
      setRows(r.data.items);
    });
    return () => {
      active = false;
    };
  }, [kind, targetId, revision]);
  return (
    <section className="crm-classes" aria-label="Классы и учебная работа">
      <header>
        <h3>Классы {rows ? ' · ' + rows.length : ''}</h3>
        <button type="button" onClick={() => refresh((v) => v + 1)}>
          <CrmIcon name="refresh" size={16} />
          <span className="sr-only">Обновить классы</span>
        </button>
      </header>
      {error ? (
        <p role="alert">{error}</p>
      ) : !rows ? (
        <p role="status">Загружаем классы…</p>
      ) : !rows.length ? (
        <p>Нет связанных классов.</p>
      ) : null}
      {rows?.map((row) => {
        const key = row.id + row.role + row.seatId,
          student: CrmSubject | undefined = row.seatId
            ? // The exact seat identifies the class. A project owned by that seat
              // can be personal and have no project-level classroom identifier.
              { kind: 'student', targetId: row.seatId }
            : undefined;
        return (
          <article key={key} data-open={open === key}>
            <button
              className="crm-class-title"
              type="button"
              aria-expanded={key === open}
              onClick={() => {
                choose('');
                select(open === key ? '' : key);
              }}
            >
              <span className="cp-class-symbol">
                <CrmIcon name="classes" size={21} />
              </span>
              <span>
                <strong>{row.title}</strong>
                <small>
                  {roles[row.role] ?? row.role}
                  {row.name ? ' · ' + row.name : ''}
                </small>
              </span>
              <span className="cp-state" data-state={row.status}>
                {states[row.status] ?? row.status}
              </span>
              <span className="cp-link">{key === open ? 'Скрыть' : 'Открыть'}</span>
            </button>
            {key === open && (
              <div className="crm-class-body">
                {row.access && row.access !== 'active' && <p>{states[row.access] ?? row.access}</p>}
                <dl className="cp-class-stats">
                  <div>
                    <dt>Заданий</dt>
                    <dd>{row.assignments}</dd>
                  </div>
                  {row.seatId && (
                    <div>
                      <dt>Сдано работ</dt>
                      <dd>{row.work.filter((w) => w.submitted).length}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Проектов</dt>
                    <dd>{row.projects}</dd>
                  </div>
                  {row.requests !== null && (
                    <div>
                      <dt>Запросов ИИ</dt>
                      <dd>{row.requests}</dd>
                    </div>
                  )}
                </dl>
                {row.seatId && <h4>Работы</h4>}
                {row.seatId && !row.work.length && <p>Пока нет начатых работ</p>}
                {row.work.map((w) => (
                  <div className="crm-class-work" key={w.projectId}>
                    <div>
                      <strong>{w.title}</strong>
                      <small>
                        {publicModuleName(w.module)} · {when(w.at)}
                        {w.personal ? ' · Личный проект' : ''}
                      </small>
                    </div>
                    <span className="cp-state" data-state={w.submitted ? 'active' : 'started'}>
                      {w.submitted ? 'Сдано' : 'Начато'}
                    </span>
                    {w.personal
                      ? project(subject, w.projectId)
                      : student
                        ? project(student, w.projectId)
                        : null}
                  </div>
                ))}
                <h4>Последние действия</h4>
                {row.actions.length ? (
                  <ol>
                    {row.actions.map((a, i) => (
                      <li key={i}>
                        <time dateTime={a.at}>{when(a.at)}</time>
                        <span>
                          {actions[a.action] ?? 'Действие в классе'}
                          {a.title ? ' · ' + a.title : ''}
                          {a.count > 1 ? ' × ' + a.count : ''}
                        </span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p>В журнале класса пока нет действий.</p>
                )}
                {student && subject.kind === 'account' ? (
                  <>
                    <button
                      type="button"
                      className="cp-class-link"
                      aria-expanded={child === key}
                      onClick={() => choose(child === key ? '' : key)}
                    >
                      {child === key
                        ? 'Свернуть учебный профиль'
                        : 'Открыть учебный профиль и работы'}
                    </button>
                    {child === key ? seat(student) : null}
                  </>
                ) : null}
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}
