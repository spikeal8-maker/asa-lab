import { AiBilling } from './AiBilling';
import { UsagePeriod, lastDays } from './AiUsageAnalytics';
import { CrmInfo } from './CrmIcons';
import { useEffect, useRef, useState } from 'react';
import { CrmRequests } from './CrmRequests';
import { crmApi, type CrmSubject, type CrmDashboard } from './crm-user-api';
import './crm-user-dashboard.css';

const stamp = (value: string | null) =>
  value
    ? new Date(value).toLocaleString('ru-RU', {
        timeZone: 'Europe/Moscow',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        ...(new Date(value).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
      })
    : 'Не зафиксировано';
const modules: Record<string, string> = {
  electronics: 'Электроника',
  blocks: 'Scratch',
  robotics: 'Робототехника',
  'three-d': '3D',
  cad: 'ASA-CAD',
  chess: 'Шахматы',
  checkers: 'Шашки',
  portal: 'Личный кабинет',
  ai: 'ИИ',
};
const actions: Record<string, string> = {
  'auth.login': 'Вход',
  'auth.register': 'Регистрация',
  'project.open': 'Открытие проекта',
  'project.created': 'Создание проекта',
  'project.saved': 'Сохранение проекта',
  'project.updated': 'Изменение проекта',
  'project.published': 'Публикация проекта',
  'module.open': 'Открытие редактора',
  'ai.request': 'Запрос к ИИ',
  'module.opened': 'Открытие редактора',
  'project.opened': 'Открытие проекта',
  'editor.opened': 'Открытие редактора',
  'session.started': 'Начало работы',
  'session.heartbeat': 'Работа в системе',
  'project.save': 'Сохранение проекта',
  'editor.save.succeeded': 'Сохранение проекта',
  'editor.save.failed': 'Ошибка сохранения',
};
function MiniChart({
  data,
  field,
  title,
}: {
  data: CrmDashboard['activity'];
  field: 'events' | 'aiRequests';
  title: string;
}) {
  const maximumValue = Math.max(0, ...data.map((d) => d[field]));
  const peak = Math.max(1, maximumValue);
  const [selected, setSelected] = useState(Math.max(0, data.length - 1));
  const activePoint = Math.min(selected, Math.max(0, data.length - 1));
  const width = 380,
    left = 28,
    right = 12,
    height = 116,
    bottom = 24;
  const x = (index: number) =>
    left + (index / Math.max(1, data.length - 1)) * (width - left - right);
  const y = (value: number) => height - bottom - (value / peak) * (height - bottom - 10);
  const indexes = [
    ...new Set(data.length ? [0, Math.floor((data.length - 1) / 2), data.length - 1] : []),
  ].filter((i) => i >= 0);
  return (
    <section className="crm-person-chart" aria-label={title}>
      <header>
        <h4>{title}</h4>
        <strong>{data.reduce((sum, day) => sum + day[field], 0).toLocaleString('ru-RU')}</strong>
      </header>
      {data[activePoint] && (
        <div className="crm-person-scale" aria-live="polite">
          {data[activePoint]!.date.slice(5).split('-').reverse().join('.')} ·{' '}
          {data[activePoint]![field]}
        </div>
      )}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`${title} по дням, МСК · ${data.length} дн.`}
      >
        <line
          x1={left}
          x2={width - right}
          y1={height - bottom}
          y2={height - bottom}
          className="crm-person-grid"
        />
        <text className="crm-person-axis" x={left - 6} y={14} textAnchor="end">
          {peak.toLocaleString('ru-RU', { notation: 'compact' })}
        </text>
        <text className="crm-person-axis" x={left - 6} y={height - bottom + 3} textAnchor="end">
          0
        </text>
        <line
          x1={left}
          x2={width - right}
          y1={10}
          y2={10}
          className="crm-person-grid"
          strokeDasharray="3 4"
        />
        <polygon
          fill="var(--plot)"
          opacity="0.07"
          points={`${left},${y(0)} ${data.map((day, i) => `${x(i)},${y(day[field])}`).join(' ')} ${width - right},${y(0)}`}
        />
        <polyline
          points={data.map((day, i) => `${x(i)},${y(day[field])}`).join(' ')}
          className={`crm-person-line crm-person-line-${field}`}
        />
        {data.map((day, i) => (
          <circle
            key={day.date}
            cx={x(i)}
            cy={y(day[field])}
            r={i === activePoint ? 4 : 2.5}
            data-selected={i === activePoint}
            tabIndex={i === activePoint ? 0 : -1}
            onPointerEnter={() => setSelected(i)}
            onClick={() => setSelected(i)}
            onFocus={() => setSelected(i)}
            onKeyDown={(event) => {
              const next =
                event.key === 'ArrowRight'
                  ? Math.min(i + 1, data.length - 1)
                  : event.key === 'ArrowLeft'
                    ? Math.max(0, i - 1)
                    : event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? data.length - 1
                        : null;
              if (next === null) return;
              event.preventDefault();
              setSelected(next);
              const points =
                event.currentTarget.ownerSVGElement?.querySelectorAll<SVGCircleElement>('circle');
              points?.[next]?.focus?.();
            }}
            aria-label={`${day.date} МСК · ${day[field]}`}
          >
            <title>
              {day.date} МСК · {day[field]}
            </title>
          </circle>
        ))}
      </svg>
      <div className="crm-person-dates" aria-label="Даты МСК">
        {indexes.map((i) => (
          <span key={i}>{data[i]!.date.slice(5).split('-').reverse().join('.')}</span>
        ))}
      </div>
      {!data.some((day) => day[field] > 0) ? (
        <small>За период событий не зафиксировано</small>
      ) : null}
    </section>
  );
}
export function CrmUserDashboard({
  subject,
  onAccessDenied,
}: {
  subject: CrmSubject;
  onAccessDenied: () => void;
}) {
  const denied = useRef(onAccessDenied);
  denied.current = onAccessDenied;
  const [period, changePeriod] = useState(() => lastDays(30));
  const [editing, edit] = useState(false);
  const key = `${period.from}:${period.to}:${subject.kind}:${subject.targetId}:${subject.classroomId ?? ''}`;
  const [state, setState] = useState<{ key: string; value?: CrmDashboard; error?: string }>({
    key,
  });
  const [reload, refresh] = useState(0);
  useEffect(() => {
    let alive = true;
    setState({ key });
    void crmApi
      .dashboard(subject, period)
      .then((result) => {
        if (!alive) return;
        if (!result.ok) {
          setState({ key, error: 'Не удалось загрузить сводку пользователя.' });
          if (result.status === 401 || result.status === 403) denied.current();
        } else setState({ key, value: result.data });
      })
      .catch(() => {
        if (alive) setState({ key, error: 'Не удалось загрузить сводку пользователя.' });
      });
    return () => {
      alive = false;
    };
  }, [key, reload]);
  const value = state.key === key ? state.value : undefined;
  if (state.key === key && state.error)
    return (
      <div className="crm-person-state" role="alert">
        {state.error}{' '}
        <button type="button" onClick={() => refresh((n) => n + 1)}>
          Повторить
        </button>
      </div>
    );
  if (!value) return <p role="status">Загружаем сводку пользователя…</p>;
  return (
    <section className="crm-person-dashboard" aria-label="Обзор пользователя">
      <header className="cp-dash-top">
        <h3>Активность</h3>
        <button
          type="button"
          className="cp-period-button"
          aria-label="Изменить период активности"
          aria-expanded={editing}
          onClick={() => edit(!editing)}
        >
          {period.from.split('-').reverse().join('.')} – {period.to.split('-').reverse().join('.')}
        </button>
        <CrmInfo title="О данных сводки">
          <p>
            События, действия и запросы за выбранный период показаны по Москве. Проекты и публикации
            учитываются за всё время.
          </p>
          <p>Последняя связь · {stamp(value.lastSeenAt)}</p>
          <p>Последнее действие · {stamp(value.lastActionAt)}</p>
          <p>
            Токены ИИ · вход {value.totals.inputTokens ?? '—'}, выход{' '}
            {value.totals.outputTokens ?? '—'}. Измерено запросов · {value.coverage.tokenRequests}.
          </p>
          {value.rating.value === null && <p>{value.rating.label}</p>}
        </CrmInfo>
      </header>
      {editing && (
        <UsagePeriod
          period={period}
          change={(next) => {
            changePeriod(next);
            edit(false);
          }}
        />
      )}
      <dl className="crm-person-kpis">
        {(
          [
            ['Проекты', value.totals.projects],
            ['Публикации', value.totals.publications],
            ['Запросы ИИ', value.totals.aiRequests],
            ['Ошибки ИИ', value.totals.aiErrors],
          ] as const
        ).map(([label, n]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{n ?? '—'}</dd>
          </div>
        ))}
      </dl>
      <AiBilling items={value.billing} />
      <div className="crm-person-charts">
        <MiniChart data={value.activity} field="events" title="Действия" />
        <MiniChart data={value.activity} field="aiRequests" title="Запросы ИИ" />
      </div>
      <div className="crm-person-bottom">
        <section className="crm-person-actions">
          <h4>Последние действия</h4>
          {value.latestActions.length ? (
            <ol>
              {value.latestActions.map((item, i) => (
                <li key={`${item.occurredAt}:${i}`}>
                  <span>
                    {actions[item.eventType] ?? 'Действие в системе'}
                    {item.module ? ` · ${modules[item.module] ?? item.module}` : ''}
                    <small>{stamp(item.occurredAt)}</small>
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p>Действия пока не зафиксированы.</p>
          )}
        </section>
        {value.rating.value !== null && (
          <section className="crm-person-rating">
            <h4>Рейтинг</h4>
            <strong>
              {value.rating.value === null
                ? value.rating.kind === 'classroom'
                  ? 'Нет данных'
                  : 'Не настроен'
                : value.rating.value.toLocaleString('ru-RU')}
            </strong>
            <p>{value.rating.label}</p>
            {value.rating.rank !== null ? (
              <p>
                Место в классе: {value.rating.rank}
                {value.rating.periodDays !== null ? ` · ${value.rating.periodDays} дней` : ''}
              </p>
            ) : null}
          </section>
        )}
        <CrmRequests subject={subject} from={period.from} to={period.to} compact />
      </div>
    </section>
  );
}
