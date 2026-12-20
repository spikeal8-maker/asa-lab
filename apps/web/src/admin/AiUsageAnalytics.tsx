import { AiBilling, knownCost, rubles, operationNames } from './AiBilling';
import { CrmInfo } from './CrmIcons';
import { useState } from 'react';
import { aiModelValid, aiPeriodValid, moscowDateKey, type AiAnalytics } from '@asa-lab/contracts';
import { CrmRequests } from './CrmRequests';
import { adminHref } from './admin-navigation';
import { formatUsageTokens as fmt } from './ai-usage-overview-model';
import './ai-analytics.css';

type Period = { from: string; to: string };
export function lastDays(n: number): Period {
  const now = Date.now();
  return { from: moscowDateKey(now - (n - 1) * 86400000), to: moscowDateKey(now) };
}
export function UsagePeriod({ period, change }: { period: Period; change: (p: Period) => void }) {
  const [draft, setDraft] = useState(period);
  const valid = aiPeriodValid(draft.from, draft.to);
  return (
    <form
      className="aia-period"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) change(draft);
      }}
    >
      <div className="aia-ranges">
        {[1, 7, 30, 90].map((days) => {
          const p = lastDays(days);
          return (
            <button
              key={days}
              type="button"
              aria-pressed={p.from === period.from && p.to === period.to}
              onClick={() => {
                setDraft(p);
                change(p);
              }}
            >
              {days === 1 ? 'Сегодня' : days + ' дней'}
            </button>
          );
        })}
      </div>
      {(['from', 'to'] as const).map((key) => (
        <label key={key}>
          {key === 'from' ? 'С' : 'По'}
          <input
            type="date"
            required
            min="2000-01-01"
            max={lastDays(1).to}
            value={draft[key]}
            onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
          />
        </label>
      ))}
      <button type="submit" disabled={!valid}>
        Применить
      </button>
      <small>
        {valid ? 'Включительно, МСК' : 'Выберите от 1 до 365 дней до сегодняшнего дня включительно'}
      </small>
    </form>
  );
}
const time = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
const colors = ['#287ee8', '#0a9c77', '#d87625', '#9755de', '#dc4777', '#569297'];
const color = (i: number) => colors[i] ?? 'hsl(' + ((i * 137.508) % 360) + ' 62% 43%)';
const number = (n: string | number | null) => (n === null ? '—' : fmt(String(n)));
const compact = new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumFractionDigits: 1 });
type Line = { total: string | number | null; label: string; values: (string | number | null)[] };
function Chart({
  title,
  data,
  lines,
  money = false,
}: {
  title: string;
  data: AiAnalytics;
  lines: Line[];
  money?: boolean;
}) {
  const display = money ? rubles : number;
  const hourly = data.from === data.to;
  const [index, select] = useState(() =>
    Math.max(
      0,
      data.series.reduce((i, p, j) => (p.requests > 0 ? j : i), 0),
    ),
  );
  const [hidden, hide] = useState<number[]>([]);
  const label = (i: number) => {
    const s = data.series[i]!.at;
    return hourly ? s.slice(11) : s.slice(8, 10) + '.' + s.slice(5, 7);
  };
  const x = (i: number) => (i * 540) / (data.series.length - 1);
  const visible = lines.map((l, i) => ({ ...l, i })).filter((l) => !hidden.includes(l.i));
  const max = visible.reduce(
    (peak, l) => l.values.reduce<number>((n, v) => Math.max(n, Number(v)), peak),
    1,
  );
  const y = (n: string | number) => 144 - (134 * Number(n)) / max;
  return (
    <section className="aia-panel aia-chart" aria-label={title}>
      <header>
        <h3>{title}</h3>

        <div className="aia-legend">
          {lines.map((l, i) => (
            <button
              type="button"
              key={i}
              aria-pressed={!hidden.includes(i)}
              onClick={() =>
                hide(
                  hidden.includes(i)
                    ? hidden.filter((x) => x !== i)
                    : visible.length > 1
                      ? [...hidden, i]
                      : hidden,
                )
              }
            >
              <span style={{ backgroundColor: color(i) }} />
              {l.label} <b>{display(l.values[index] ?? null)}</b>
            </button>
          ))}
        </div>
        <span>{label(index)}</span>
      </header>
      <div className="aia-summary">
        {lines.map((l, i) => (
          <span key={i}>
            {l.label} за период <b>{display(l.total)}</b>
          </span>
        ))}
      </div>
      <div
        className="aia-plot"
        role="slider"
        aria-label={'Дата · ' + title}
        aria-valuenow={index}
        aria-valuemin={0}
        aria-valuemax={data.series.length - 1}
        aria-valuetext={[
          label(index),
          ...visible.map((l) => l.label + ' ' + display(l.values[index] ?? null)),
        ].join(', ')}
        tabIndex={0}
        onKeyDown={(e) => {
          const next = (
            {
              ArrowLeft: index - 1,
              ArrowRight: index + 1,
              Home: 0,
              End: data.series.length - 1,
            } as Record<string, number>
          )[e.key];
          if (next !== undefined) {
            e.preventDefault();
            select(Math.max(0, Math.min(data.series.length - 1, next)));
          }
        }}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          if (r.width)
            select(
              Math.round(
                Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (data.series.length - 1),
              ),
            );
        }}
        onPointerDown={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          if (r.width)
            select(
              Math.round(
                Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (data.series.length - 1),
              ),
            );
        }}
      >
        <small>{compact.format(max)}</small>
        <small>0</small>
        <svg viewBox="0 0 540 150" preserveAspectRatio="none" aria-hidden="true">
          {[10, 43.5, 77, 110.5, 144].map((v) => (
            <line key={v} x1={0} x2={540} y1={v} y2={v} stroke="var(--border)" />
          ))}
          <line
            x1={x(index)}
            x2={x(index)}
            y1="0"
            y2="145"
            stroke="currentColor"
            opacity=".5"
            strokeDasharray="4 3"
          />
          {visible.map(({ values, i }) => (
            <g key={i} stroke={color(i)} fill={color(i)}>
              <path
                fill="none"
                strokeWidth="2.3"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
                d={values
                  .map((n, j) =>
                    n === null ? '' : (values[j - 1] == null ? 'M' : 'L') + x(j) + ' ' + y(n),
                  )
                  .join(' ')}
              />
              {values.map((n, j) =>
                n !== null &&
                (j === index ||
                  values.length <= 14 ||
                  (values[j - 1] == null && values[j + 1] == null)) ? (
                  <line
                    key={j}
                    x1={x(j)}
                    y1={y(n)}
                    x2={x(j)}
                    y2={y(n)}
                    strokeWidth={j === index ? 8 : 5}
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                ) : null,
              )}
            </g>
          ))}
        </svg>
        <div>
          {[0, Math.floor(data.series.length / 2), data.series.length - 1].map((i) => (
            <span key={i}>{label(i)}</span>
          ))}
        </div>
      </div>
    </section>
  );
}
const status: Record<string, string> = {
  succeeded: 'Успешно',
  failed: 'Ошибка',
  stopped: 'Остановлен',
  cancelled: 'Отменён',
  running: 'В работе',
  admitted: 'Принят',
};
const operation: Record<string, string> = {
  chat: 'Чат',
  regeneration: 'Повтор',
  image: 'Изображение',
};
function users(p: Period, model?: string) {
  const params = new URLSearchParams({ aiFrom: p.from, aiTo: p.to, aiUse: 'yes' });
  if (model) params.set('aiModel', model);
  return adminHref('accounts') + '?' + params;
}
function duration(n: number | null) {
  return n === null ? '—' : (n / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' с';
}
export function AiUsageAnalytics({ data: d }: { data: AiAnalytics }) {
  const [selected, setSelected] = useState(() => d.models.map((x) => x.name));
  const now = new Date(Date.parse(d.generatedAt) + 10800000)
    .toISOString()
    .slice(0, 16)
    .replace('T', ' ');
  const plots = selected
    .map((name) => d.models.find((m) => m.name === name)!)
    .map((m) => ({
      total: m.requests,
      label: m.name ?? 'Без модели',
      values: d.series.map((p) => (p.at > now ? null : (m.points[p.at] ?? 0))),
    }));
  const line = (label: string, key: 'requests' | 'failed' | 'people' | 'input' | 'output') => ({
    label,
    total: d[key],
    values: d.series.map((p) => (p.at > now ? null : (p[key] ?? (p.requests ? null : 0)))),
  });
  const tokens = (value: string | null, unknown: number) =>
    !d.requests ? '0' : value === null ? 'Неизвестно' : number(value) + (unknown ? '*' : '');
  return (
    <div className="aia-body">
      <div className="aia-kpis">
        <div data-testid="ai-usage-requests">
          Запросы{' '}
          <CrmInfo title="Данные за период">
            <p>Время указано по Москве. Легенда показывает значения выбранной точки.</p>{' '}
            {d.unknownInput + d.unknownOutput > 0 && (
              <p>* Расход известен не полностью. Пропуски на графике означают отсутствие данных.</p>
            )}
            {(!d.journalFrom || moscowDateKey(Date.parse(d.journalFrom)) > d.from) && (
              <p>
                {d.journalFrom
                  ? 'Первая запись журнала за ' +
                    moscowDateKey(Date.parse(d.journalFrom)) +
                    '. За более ранние даты данных нет.'
                  : 'Журнал ещё пуст.'}
              </p>
            )}
          </CrmInfo>
          <b className="asa-ai-usage-value">{number(d.requests)}</b>
          <small>
            Успешно {number(d.completed)} · в работе {number(d.pending)}
          </small>
        </div>
        <div>
          Пользователи<b>{number(d.people)}</b>
          <a href={users(d)}>Открыть список →</a>
        </div>
        <div data-testid="ai-usage-input">
          Входные токены<b className="asa-ai-usage-value">{tokens(d.input, d.unknownInput)}</b>
          <small>Без данных {number(d.unknownInput)}</small>
        </div>
        <div data-testid="ai-usage-output">
          Выходные токены<b className="asa-ai-usage-value">{tokens(d.output, d.unknownOutput)}</b>
          <small>Без данных {number(d.unknownOutput)}</small>
        </div>
        <div>
          Ошибки<b>{number(d.failed)}</b>
          <small>Среднее время {duration(d.durationMs)}</small>
        </div>
      </div>
      <AiBilling items={d.billing} />
      {!d.requests ? (
        <p role="status">Данных за период нет</p>
      ) : (
        <>
          <div className="aia-charts">
            <Chart
              title="Активность"
              data={d}
              lines={[
                line('Запросы', 'requests'),
                line('Пользователи', 'people'),
                line('Ошибки', 'failed'),
              ]}
            />
            <Chart
              title="Токены"
              data={d}
              lines={[line('Входные', 'input'), line('Выходные', 'output')]}
            />
          </div>
          {knownCost(d.billing) !== null && (
            <Chart
              title="Расходы по времени"
              money
              data={d}
              lines={[
                {
                  label: 'Расходы',
                  total: knownCost(d.billing),
                  values: d.series.map((p) =>
                    p.at > now ? null : (p.costRub ?? (p.requests ? null : 0)),
                  ),
                },
              ]}
            />
          )}
          {plots.length > 0 && (
            <Chart
              key={JSON.stringify(selected)}
              title="Запросы по моделям"
              data={d}
              lines={plots}
            />
          )}
          <CrmRequests
            from={d.from}
            to={d.to}
            fallback={
              <section className="aia-panel">
                <header>
                  <h3>Последние запросы</h3>
                  <small>МСК · до 15 записей</small>
                </header>
                <div className="aia-scroll" tabIndex={0}>
                  <table>
                    <thead>
                      <tr>
                        {['Время', 'Тип', 'Модель', 'Статус', 'Вход', 'Выход', 'Время ответа'].map(
                          (h) => (
                            <th key={h}>{h}</th>
                          ),
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {d.recent.map((r, i) => (
                        <tr key={i}>
                          <td>
                            <time dateTime={r.at}>{time.format(new Date(r.at))}</time>
                          </td>
                          <td>
                            {operation[r.operation ?? ''] ??
                              operationNames[r.operation ?? ''] ??
                              '—'}
                          </td>
                          <td>
                            {r.model ?? '—'}
                            {r.actual && r.model !== r.actual && <small>Ответила {r.actual}</small>}
                            <small>{r.provider}</small>
                          </td>
                          <td data-state={r.status}>
                            {status[r.status]}
                            <small>{r.error}</small>
                          </td>
                          <td>{number(r.input)}</td>
                          <td>{number(r.output)}</td>
                          <td>{duration(r.durationMs)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            }
          />
          <section className="aia-panel">
            <header>
              <h3>Модели · {number(d.modelCount)}</h3>
              <small>{d.billing?.some((b) => b.unpriced) ? '* Сумма неполная' : ''}</small>
            </header>
            <div className="aia-scroll" tabIndex={0}>
              <table>
                <thead>
                  <tr>
                    {[
                      'На графике',
                      'Запросы',
                      'Пользователи',
                      'Вход',
                      'Выход',
                      'Ошибки',
                      'Расходы',
                    ].map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {d.models.map((m) => (
                    <tr key={m.name ?? ''}>
                      <td>
                        <label>
                          <input
                            type="checkbox"
                            checked={selected.includes(m.name)}
                            disabled={selected.includes(m.name) ? selected.length === 1 : false}
                            onChange={() =>
                              setSelected(
                                selected.includes(m.name)
                                  ? selected.filter((v) => v !== m.name)
                                  : [...selected, m.name],
                              )
                            }
                          />
                          {m.name ?? 'Без модели'}
                        </label>
                      </td>
                      <td>{number(m.requests)}</td>
                      <td>
                        {aiModelValid(m.name) ? (
                          <a href={users(d, m.name)} aria-label={'Пользователи модели ' + m.name}>
                            {number(m.people)} →
                          </a>
                        ) : (
                          number(m.people)
                        )}
                      </td>
                      <td>{number(m.input)}</td>
                      <td>{number(m.output)}</td>
                      <td>{number(m.failed)}</td>
                      <td>
                        {rubles(m.costRub)}
                        {m.unpriced && m.costRub != null ? '*' : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {d.switches > 0 && (
              <details>
                <summary>Смены модели в чате · {number(d.switches)}</summary>
                {d.transitions.map((r, i) => (
                  <p key={i}>
                    {r.from} → {r.to} · <b>{number(r.count)}</b>
                  </p>
                ))}
              </details>
            )}
          </section>
        </>
      )}
      <section className="aia-panel">
        <h3>Инструменты за период</h3>
        <div className="aia-tools">
          {Object.entries({
            'Веб-поиск': d.search.web,
            'Поиск картинок': d.search.images,
            Погода: d.search.weather,
            Файлы: d.files.created,
            'Правки файлов': d.files.edits,
          }).map(([k, v]) => (
            <span key={k}>
              {k} <b>{number(v)}</b>
            </span>
          ))}
        </div>
      </section>
      <details className="aia-panel">
        <summary>Как считаем</summary>
        <p>
          Один принятый запрос учитывается один раз, включая повторы генерации, ошибки и остановки.
          Аккаунт и связанные с ним ученические места считаем одним пользователем. Места без связи
          считаем отдельно. В каталоге доступны отдельные карточки с собственной историей.
        </p>
        <p>
          Для сравнения берём запрошенную модель. Смена — два соседних текстовых запроса с разными
          моделями в одном чате за период. Показаны 10 самых частых переходов. Среднее время
          считается по известным длительностям. Прочерк означает отсутствие данных.
        </p>
        <p>
          Поиск учитывает зарегистрированные обращения, файлы и правки — сохранившиеся версии.
          Нажмите на легенду для скрытия линии, выберите точку мышью, касанием или клавишами со
          стрелками. Сегодняшний день ещё идёт.
        </p>
        <div className="aia-scroll" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th>Дата, МСК</th>
                <th>Запросы</th>
                <th>Пользователи</th>
                <th>Ошибки</th>
                <th>Вход</th>
                <th>Выход</th>
              </tr>
            </thead>
            <tbody>
              {d.series.map((p) => (
                <tr key={p.at}>
                  <td>{p.at}</td>
                  <td>{p.at > now ? '—' : number(p.requests)}</td>
                  <td>{p.at > now ? '—' : number(p.people)}</td>
                  <td>{p.at > now ? '—' : number(p.failed)}</td>
                  <td>{number(p.input)}</td>
                  <td>{number(p.output)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
