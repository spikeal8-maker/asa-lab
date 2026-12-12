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
  return new Date(at).toLocaleString('ru-RU');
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
        <h3>Классы и учебная работа {rows ? ' · ' + rows.length : ''}</h3>
        <button type="button" onClick={() => refresh((v) => v + 1)}>
          Обновить классы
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
          <article key={key}>
            <button
              className="crm-class-title"
              type="button"
              aria-expanded={key === open}
              onClick={() => {
                choose('');
                select(open === key ? '' : key);
              }}
            >
              <span>
                <strong>{row.title}</strong>
                <small>
                  {roles[row.role] ?? row.role} · {states[row.status] ?? row.status}
                  {row.name ? ' · ' + row.name : ''}
                </small>
              </span>
              <span>
                Заданий в классе · {row.assignments}
                <small>
                  Проектов · {row.projects}
                  {row.requests === null ? '' : ' · Запросов ИИ · ' + row.requests}
                </small>
              </span>
              <span aria-hidden="true">{open === key ? '−' : '+'}</span>
            </button>
            {open === key ? (
              <div className="crm-class-body">
                {row.access ? <p>Ученическое место · {states[row.access] ?? row.access}</p> : null}
                {row.seatId ? (
                  <h4>
                    Начатые работы · {row.work.length} · сдано{' '}
                    {row.work.filter((w) => w.submitted).length}
                  </h4>
                ) : null}
                {row.work.map((w) => (
                  <div className="crm-class-work" key={w.projectId}>
                    <strong>{w.title}</strong>
                    <small>
                      {publicModuleName(w.module)} · {w.submitted ? 'Сдано' : 'Начато'} {when(w.at)}{' '}
                      · {w.personal ? 'Личный проект' : 'Проект класса'}
                    </small>
                    {w.personal
                      ? project(subject, w.projectId)
                      : student
                        ? project(student, w.projectId)
                        : null}
                  </div>
                ))}
                <h4>Последние действия в классе</h4>
                {row.actions.length ? (
                  <ol>
                    {row.actions.map((a, i) => (
                      <li key={i}>
                        <time dateTime={a.at}>{when(a.at)}</time> · {actions[a.action] ?? a.action}
                        {a.title ? ' · ' + a.title : ''}
                        {a.count > 1 ? ' × ' + a.count : ''}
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
            ) : null}
          </article>
        );
      })}
    </section>
  );
}
