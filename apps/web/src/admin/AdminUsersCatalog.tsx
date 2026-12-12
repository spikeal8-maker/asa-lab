import { aiPeriodValid, aiModelValid, moscowDateKey } from '@asa-lab/contracts';
import './ai-analytics.css';
import { useState, useRef, useCallback, useEffect, type ReactNode, type FormEvent } from 'react';
import { CatalogScopeFilters } from './CatalogScopeFilters';
import { CatalogAnalytics } from './CatalogAnalytics';
import { OrganizationClassBindings } from './OrganizationClassBindings';
import './crm-directory.css';
import { adminScopeResponsibilityKey } from './admin-model';
import { AdminUserHistoryPanel } from './AdminUserHistory';
import { CrmResponsibilities } from './CrmResponsibilities';
import { CrmRequests } from './CrmRequests';
import { CrmUserCardLauncher } from './CrmUserCard';
import {
  adminApi,
  type AdminScope,
  type AdminCatalogInput,
  type AdminCatalogPage,
  type AdminCatalogUser,
  type CatalogFilters,
} from './admin-api';

function initialFilters(scope: AdminScope): CatalogFilters {
  if (
    scope.kind !== 'platform' ||
    scope.role !== 'platform_admin' ||
    typeof window === 'undefined' ||
    !window.location.hash.startsWith('#/admin/users?')
  )
    return {};
  const params = new URLSearchParams(window.location.hash.split('?')[1]);
  const aiFrom = params.get('aiFrom') ?? '',
    aiTo = params.get('aiTo') ?? '',
    aiModel = params.get('aiModel');
  if (
    !aiPeriodValid(aiFrom, aiTo) ||
    params.get('aiUse') !== 'yes' ||
    (aiModel !== null && !aiModelValid(aiModel))
  )
    return {};
  return { aiFrom, aiTo, aiUse: 'yes', ...(aiModel ? { aiModel } : {}) };
}
type State =
  | { kind: 'loading'; key: string }
  | { kind: 'error'; key: string; message: string }
  | { kind: 'ready'; key: string; page: AdminCatalogPage; more: boolean; moreError: string | null };
function date(value: string | null) {
  return value ? new Date(value).toLocaleString('ru-RU') : 'Не зафиксирована';
}
const statusLabel: Record<string, string> = {
  active: 'Активно',
  issued: 'Выдано',
  suspended: 'Приостановлено',
  removed: 'Удалено',
  closed: 'Закрыто',
  archived: 'В архиве',
  deleted: 'Удалено',
};
const deviceCategoryLabel: Record<string, string> = {
  desktop: 'Компьютер',
  mobile: 'Телефон',
  tablet: 'Планшет',
};
function deviceDescription(user: AdminCatalogUser) {
  const structured = [
    user.browser,
    user.operatingSystem,
    user.deviceCategory ? (deviceCategoryLabel[user.deviceCategory] ?? user.deviceCategory) : null,
  ].filter(Boolean);
  return structured.join(' · ') || user.lastDevice || 'Устройство не зафиксировано';
}
function AcquisitionObservation({ user }: { user: AdminCatalogUser }) {
  const observed = user.acquisitionLatest;
  return (
    <>
      {user.aiRequests != null && (
        <p className="aia-record">
          <strong>ИИ · {user.aiRequests} запр.</strong> · вход {user.aiInputTokens ?? '—'} · выход{' '}
          {user.aiOutputTokens ?? '—'}
          {user.aiLastAt ? ' · последнее обращение ' + date(user.aiLastAt) : ''}
        </p>
      )}
      <p className="crm-acquisition-observation">
        <strong>Метки браузера за 90 дней: </strong>
        {observed ? (
          <>
            source: {observed.source ?? 'неизвестно'} · medium: {observed.medium ?? 'неизвестно'} ·
            campaign: {observed.campaign ?? 'неизвестно'}
            <small>Последнее наблюдение: {date(observed.observedAt)}</small>
          </>
        ) : observed === null ? (
          'нет доступных наблюдений'
        ) : (
          'сведения недоступны'
        )}
      </p>
    </>
  );
}
export function UserUsage({ user }: { user: AdminCatalogUser }) {
  return (
    <span className="crm-row-usage">
      <strong>
        {user.aiRequests == null
          ? 'Нет данных ИИ'
          : user.aiRequests.toLocaleString('ru-RU') + ' запр. ИИ'}
      </strong>
      <small>{user.aiLastAt ? 'Последний · ' + date(user.aiLastAt) : 'За выбранный период'}</small>
      {user.aiInputTokens != null || user.aiOutputTokens != null ? (
        <small>
          Токены · {user.aiInputTokens ?? '—'} → {user.aiOutputTokens ?? '—'}
        </small>
      ) : null}
      {user.classIds?.length ? <small>Классов · {new Set(user.classIds).size}</small> : null}
    </span>
  );
}
function DirectoryTotals({ page }: { page: AdminCatalogPage }) {
  const a = page.analytics;
  if (!a) return null;
  const period = a.aiFrom && a.aiTo ? a.aiFrom + ' — ' + a.aiTo : 'за ' + a.periodDays + ' дн.';
  return (
    <section className="crm-directory-totals" tabIndex={0} aria-label="Сводка по найденным записям">
      {[
        ['Всего записей', page.matchedCount, 'по текущим фильтрам'],
        ['Аккаунты', a.accounts, 'личные профили'],
        ['Ученические места', a.students, 'включая связанные'],
        ['С активностью', a.activeObserved, 'за ' + a.periodDays + ' дн.'],
        [
          'Запросы ИИ',
          a.aiRequests,
          (a.aiCoverage === 'students_only_accounts_unavailable' ? 'ученики · ' : '') + period,
        ],
      ].map(([label, n, hint]) => (
        <div key={String(label)}>
          <span>{label}</span>
          <strong>{typeof n === 'number' ? n.toLocaleString('ru-RU') : '—'}</strong>
          <small>{hint}</small>
        </div>
      ))}
    </section>
  );
}
function UserSummary({ user }: { user: AdminCatalogUser }) {
  return (
    <>
      <span className="admin-user-identity">
        <strong>{user.displayName}</strong>
        <small>
          {user.kind === 'student' ? `Ученик · ${user.classTitle ?? 'Класс не указан'}` : 'Аккаунт'}
        </small>
      </span>
      <span>
        <strong>{user.lastIpAddress ?? 'IP не зафиксирован'}</strong>
        <small>{deviceDescription(user)}</small>
      </span>
      <span>
        <strong>{date(user.lastActivityAt)}</strong>
        <small>Событий за 30 дней: {user.recentActivityCount}</small>
      </span>
      <span>
        <strong>{statusLabel[user.status] ?? user.status}</strong>
        <small>
          {user.classStatus
            ? `Класс: ${statusLabel[user.classStatus] ?? user.classStatus}`
            : 'Только просмотр'}
        </small>
      </span>
      <UserUsage user={user} />
      <span className="admin-user-chevron" aria-hidden="true">
        ↗
      </span>
    </>
  );
}
export function AdminUsersCatalog({
  scope,
  actorId,
  version,
  onAccessDenied,
  renderAccount,
}: {
  scope: AdminScope;
  actorId?: string;
  version: number;
  onAccessDenied: () => void;
  renderAccount: (user: AdminCatalogUser, extra?: ReactNode) => ReactNode;
}): JSX.Element {
  const [filters, setFilters] = useState<CatalogFilters>(() => initialFilters(scope));
  const [draft, setDraft] = useState(() => ({
    from: filters.aiFrom ?? '',
    to: filters.aiTo ?? '',
    model: filters.aiModel ?? '',
  }));
  const validRange = (!draft.from && !draft.to) || aiPeriodValid(draft.from, draft.to);
  const validModel = !draft.model.trim() || aiModelValid(draft.model.trim());
  const aiScope = scope.kind === 'platform' && scope.role === 'platform_admin';
  const [batch, setBatch] = useState(20),
    [journal, toggleJournal] = useState(false);
  const [query, setQuery] = useState(''),
    [search, setSearch] = useState('');
  const [kind, setKind] = useState<AdminCatalogInput['kind']>('all'),
    [status, setStatus] = useState<AdminCatalogInput['status']>('all'),
    [sort, setSort] = useState<AdminCatalogInput['sort']>(
      filters.aiFrom ? 'ai_requests' : 'last_activity',
    ),
    [direction, setDirection] = useState<AdminCatalogInput['direction']>('desc');

  const [exporting, setExporting] = useState(false),
    [exportError, setExportError] = useState<string | null>(null);
  const exportLock = useRef(false);
  const exportSequence = useRef(0);
  const exportAbort = useRef<AbortController | null>(null);
  function cancelExport() {
    exportSequence.current++;
    exportAbort.current?.abort();
    exportAbort.current = null;
    exportLock.current = false;
    setExporting(false);
  }
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      exportSequence.current++;
      exportAbort.current?.abort();
    };
  }, []);
  const scopeKind = scope.kind,
    scopeId = scope.id;
  const responsibilityKey = adminScopeResponsibilityKey(scope);
  const key = JSON.stringify([
    actorId,
    scopeKind,
    scopeId,
    responsibilityKey,
    search,
    kind,
    status,
    sort,
    direction,
    batch,
    filters,
  ]);
  const [stored, setState] = useState<State>({ kind: 'loading', key });
  const state: State = stored.key === key ? stored : { kind: 'loading', key };
  const sequence = useRef(0),
    currentKey = useRef(key),
    denied = useRef(onAccessDenied);
  currentKey.current = key;
  useEffect(() => {
    cancelExport();
  }, [key]);
  denied.current = onAccessDenied;
  const load = useCallback(
    async (cursor: string | null, append = false) => {
      const request = ++sequence.current;
      setState((current) =>
        current.kind === 'ready' && current.key === key
          ? { ...current, more: true, moreError: null }
          : { kind: 'loading', key },
      );
      const criteria = {
        scope: { kind: scopeKind, id: scopeId },
        search,
        kind,
        status,
        sort,
        direction,
        limit: Math.min(batch, 100),
        cursor,
        filters,
      };
      let result = await adminApi.users(criteria);
      // The service accepts at most 100. A 150-row batch uses the same server cursor and cutoff.
      if (
        result.ok &&
        batch > 100 &&
        result.data.next &&
        request === sequence.current &&
        currentKey.current === key
      ) {
        const more = await adminApi.users({
          ...criteria,
          cursor: result.data.next,
          limit: batch - 100,
        });
        result = more.ok
          ? {
              ...more,
              data: {
                ...result.data,
                items: [...result.data.items, ...more.data.items],
                next: more.data.next,
              },
            }
          : more;
      }
      if (request !== sequence.current || currentKey.current !== key) return;
      if (!result.ok) {
        if (result.status === 401 || result.status === 403) {
          setState({ kind: 'loading', key });
          denied.current();
          return;
        }
        const message =
          result.status === 0
            ? 'Сервер недоступен. Повторите загрузку.'
            : result.status === 400
              ? 'Параметры страницы устарели или недопустимы. Обновите список.'
              : 'Не удалось загрузить каталог.';
        setState((current) =>
          append && current.kind === 'ready' && current.key === key
            ? { ...current, more: false, moreError: message }
            : { kind: 'error', key, message },
        );
        return;
      }
      setState((current) => ({
        kind: 'ready',
        key,
        page: {
          ...result.data,
          items:
            append && current.kind === 'ready' && current.key === key
              ? [...current.page.items, ...result.data.items]
              : result.data.items,
        },
        more: false,
        moreError: null,
      }));
    },
    [key, scopeKind, scopeId, search, kind, status, sort, direction, filters, batch],
  );
  useEffect(() => {
    void load(null);
    return () => {
      sequence.current++;
    };
  }, [load, version]);
  const setFilter = (name: keyof CatalogFilters, value: string) =>
    setFilters((current) =>
      name === 'age' && value === 'unknown'
        ? { ...current, age: value, ageMin: '', ageMax: '' }
        : { ...current, [name]: value },
    );
  const download = async () => {
    if (exportLock.current) return;
    exportLock.current = true;
    setExporting(true);
    setExportError(null);
    const startedKey = key;
    const exportRequest = ++exportSequence.current;
    const controller = new AbortController();
    exportAbort.current = controller;
    try {
      const result = await adminApi.exportUsers(
        {
          scope: { kind: scopeKind, id: scopeId },
          search,
          kind,
          status,
          sort,
          direction,
          limit: 50,
          cursor: null,
          filters,
        },
        controller.signal,
      );
      if (
        !alive.current ||
        currentKey.current !== startedKey ||
        exportRequest !== exportSequence.current
      )
        return;
      if (!result.ok) {
        if (result.status === 401 || result.status === 403) {
          setState({ kind: 'loading', key });
          denied.current();
          return;
        }
        setExportError(
          result.status === 413
            ? 'Слишком большая выгрузка. Уточните фильтры (до 10 000 записей и 16 МБ).'
            : result.status === 429
              ? 'Выгрузка уже выполняется. Повторите позже.'
              : 'Не удалось подготовить выгрузку. Повторите или уточните фильтры.',
        );
        return;
      }
      const url = URL.createObjectURL(
        new Blob([result.data.csv], { type: 'text/csv;charset=utf-8' }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = 'пользователи.csv';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } finally {
      if (exportRequest === exportSequence.current) {
        exportAbort.current = null;
        exportLock.current = false;
        setExporting(false);
      }
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (search === query.trim()) void load(null);
    else setSearch(query.trim());
  };
  return (
    <section className="admin-users-crm admin-users-catalog" aria-labelledby="admin-users-title">
      <h2 id="admin-users-title" className="sr-only">
        Пользователи
      </h2>
      {aiScope ? (
        <nav className="crm-directory-modes" aria-label="Представление пользователей">
          <button type="button" aria-pressed={!journal} onClick={() => toggleJournal(false)}>
            Все записи
          </button>
          <button type="button" aria-pressed={journal} onClick={() => toggleJournal(true)}>
            Последние запросы ИИ
          </button>
        </nav>
      ) : null}
      {journal && aiScope ? (
        <>
          <p className="admin-catalog-note">
            Запросы всей платформы. Нажмите имя, чтобы открыть карточку, или название диалога, чтобы
            прочитать конкретный запрос.
          </p>
          <CrmRequests />
        </>
      ) : null}
      <div className="crm-directory-view" hidden={journal && aiScope}>
        {state.kind === 'ready' ? <DirectoryTotals page={state.page} /> : null}
        <form className="admin-catalog-filters" onSubmit={submit}>
          <div className="crm-search-row">
            <label className="admin-catalog-search">
              <span>Поиск пользователей</span>
              <input
                type="search"
                maxLength={100}
                value={query}
                placeholder="Имя, почта, логин или класс"
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <button type="submit" className="btn-secondary">
              Найти
            </button>
          </div>
          <label>
            <span>Сортировка</span>
            <select value={sort} onChange={(event) => setSort(event.target.value as typeof sort)}>
              <option value="last_activity">Последняя активность</option>
              <option value="name">По имени</option>
              <option value="activity">События за 30 дней</option>
              <option value="created">Дата создания</option>
              {aiScope && (
                <>
                  <option value="ai_requests">Запросы ИИ</option>
                  <option value="ai_tokens">Известные токены ИИ</option>
                  <option value="ai_last">Последний запрос ИИ</option>
                </>
              )}
            </select>
          </label>
          <label>
            <span>Направление</span>
            <select
              value={direction}
              onChange={(event) => setDirection(event.target.value as typeof direction)}
            >
              <option value="desc">По убыванию</option>
              <option value="asc">По возрастанию</option>
            </select>
          </label>

          <label>
            <span>Ученики</span>
            <select
              value={filters.students ?? 'all'}
              onChange={(e) => setFilter('students', e.target.value)}
            >
              <option value="all">Все пользователи</option>
              <option value="only">Только ученики</option>
              <option value="exclude">Без учеников</option>
            </select>
          </label>
          {aiScope && (
            <>
              <label>
                <span>Использование ИИ</span>
                <select
                  value={filters.aiUse ?? 'all'}
                  onChange={(e) => setFilter('aiUse', e.target.value)}
                >
                  <option value="all">Все</option>
                  <option value="yes">Есть запросы</option>
                  <option value="no">Без запросов</option>
                </select>
              </label>
            </>
          )}
          <label>
            <span>Загружать по</span>
            <select value={batch} onChange={(event) => setBatch(Number(event.target.value))}>
              {[20, 50, 100, 150].map((n) => (
                <option key={n} value={n}>
                  {n} записей
                </option>
              ))}
            </select>
          </label>
          {aiScope && (
            <>
              <details className="aia-directory">
                <summary>
                  Период и модель ИИ ·{' '}
                  {filters.aiFrom
                    ? filters.aiFrom + ' — ' + filters.aiTo + ' МСК'
                    : 'последние ' + (filters.days ?? '30') + ' дн.'}{' '}
                  · {filters.aiModel || 'все модели'}
                </summary>
                <div className="aia-period">
                  <label>
                    Модель ИИ
                    <input
                      value={draft.model}
                      placeholder="Все модели"
                      maxLength={200}
                      onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                    />
                  </label>
                  <label>
                    С
                    <input
                      type="date"
                      value={draft.from}
                      max={moscowDateKey(Date.now())}
                      onChange={(e) => setDraft({ ...draft, from: e.target.value })}
                    />
                  </label>
                  <label>
                    По
                    <input
                      type="date"
                      value={draft.to}
                      max={moscowDateKey(Date.now())}
                      onChange={(e) => setDraft({ ...draft, to: e.target.value })}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={!validRange || !validModel}
                    onClick={() =>
                      setFilters({
                        ...filters,
                        aiFrom: draft.from,
                        aiTo: draft.to,
                        aiModel: draft.model.trim(),
                        aiUse:
                          filters.aiUse === 'no'
                            ? 'no'
                            : draft.model.trim() || draft.from
                              ? 'yes'
                              : (filters.aiUse ?? 'all'),
                      })
                    }
                  >
                    Применить к ИИ
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDraft({ from: '', to: '', model: '' });
                      setFilters({ ...filters, aiUse: 'all', aiFrom: '', aiTo: '', aiModel: '' });
                    }}
                  >
                    Сбросить ИИ
                  </button>
                </div>
                {!validRange && (
                  <p role="alert">Укажите обе даты за период до 365 дней включительно.</p>
                )}
                {!validModel && <p role="alert">Введите идентификатор модели из обзора ИИ.</p>}
                <small>
                  Даты относятся только к ИИ. События и регистрации используют общий период. Ученики
                  определяются по месту в классе или роли независимо от возраста.
                </small>
              </details>
            </>
          )}
          <details className="crm-directory-advanced">
            <summary>
              <span>Дополнительные фильтры</span>
              <span className="crm-filter-hint"> · сортировка, ученики, ИИ</span>
            </summary>
            <div className="crm-directory-fields">
              <label>
                <span>Тип записи</span>
                <select
                  value={kind}
                  onChange={(event) => setKind(event.target.value as typeof kind)}
                >
                  <option value="all">Все типы</option>
                  <option value="accounts">Аккаунты</option>
                  <option value="students">Ученические места</option>
                </select>
              </label>
              <label>
                <span>Состояние записи</span>
                <select
                  value={status}
                  onChange={(event) => setStatus(event.target.value as typeof status)}
                >
                  <option value="all">Все состояния</option>
                  <option value="active">Действующие записи</option>
                  <option value="inactive">Неактивные записи</option>
                </select>
              </label>
              <label>
                <span>Возможность или роль</span>
                <select
                  value={filters.role ?? 'all'}
                  onChange={(e) => setFilter('role', e.target.value)}
                >
                  {[
                    ['all', 'Все'],
                    ['learner', 'Ученическое место'],
                    ['creator', 'Автор'],
                    ['educator', 'Преподаватель'],
                    ['registered_student', 'Учащийся (аккаунт)'],
                    ['guardian', 'Представитель'],
                    ['platform_admin', 'Администратор платформы'],
                    ['owner', 'Владелец организации'],
                    ['school_admin', 'Администратор организации'],
                    ['member', 'Участник организации'],
                  ].map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Возраст</span>
                <select
                  value={filters.age ?? 'all'}
                  onChange={(e) => setFilter('age', e.target.value)}
                >
                  <option value="all">Любой / неизвестный</option>
                  <option value="known">Известен</option>
                  <option value="unknown">Неизвестен</option>
                </select>
              </label>
              <label>
                <span>Возраст от</span>
                <input
                  type="number"
                  min="0"
                  max="120"
                  disabled={filters.age === 'unknown'}
                  value={filters.ageMin ?? ''}
                  onChange={(e) => setFilter('ageMin', e.target.value)}
                />
              </label>
              <label>
                <span>Возраст до</span>
                <input
                  type="number"
                  min="0"
                  max="120"
                  disabled={filters.age === 'unknown'}
                  value={filters.ageMax ?? ''}
                  onChange={(e) => setFilter('ageMax', e.target.value)}
                />
              </label>
              <label>
                <span>Почта</span>
                <select
                  value={filters.email ?? 'all'}
                  onChange={(e) => setFilter('email', e.target.value)}
                >
                  {[
                    ['all', 'Любое состояние'],
                    ['present', 'Указана'],
                    ['absent', 'Не указана'],
                    ['verified', 'Подтверждена'],
                    ['unverified', 'Не подтверждена'],
                  ].map(([v, t]) => (
                    <option key={v} value={v}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Наблюдавшаяся активность</span>
                <select
                  value={filters.activity ?? 'all'}
                  onChange={(e) => setFilter('activity', e.target.value)}
                >
                  <option value="all">Любая</option>
                  <option value="observed">Есть наблюдения</option>
                  <option value="unknown">Не зафиксирована</option>
                </select>
              </label>
              <label>
                <span>Источник первого известного визита</span>
                <select
                  value={filters.source ?? 'all'}
                  onChange={(e) => setFilter('source', e.target.value)}
                >
                  <option value="all">Любой</option>
                  <option value="observed">Зафиксирован</option>
                  <option value="unknown">Неизвестен</option>
                </select>
              </label>
              <label>
                <span>Создано с</span>
                <input
                  type="date"
                  value={filters.registeredAfter ?? ''}
                  onChange={(e) => setFilter('registeredAfter', e.target.value)}
                />
              </label>
              <label>
                <span>Создано по</span>
                <input
                  type="date"
                  value={filters.registeredBefore ?? ''}
                  onChange={(e) => setFilter('registeredBefore', e.target.value)}
                />
              </label>
              <CatalogScopeFilters
                key={JSON.stringify([actorId, scopeKind, scopeId])}
                scope={scope}
                filters={filters}
                onChange={setFilter}
                onAccessDenied={onAccessDenied}
              />
              <label>
                <span>Период событий и ИИ</span>
                <select
                  value={filters.days ?? '30'}
                  onChange={(e) => setFilter('days', e.target.value)}
                >
                  <option value="7">7 дней</option>
                  <option value="30">30 дней</option>
                  <option value="90">90 дней</option>
                </select>
              </label>
            </div>
          </details>
          <div className="crm-directory-buttons">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setQuery('');
                setSearch('');
                setKind('all');
                setStatus('all');
                setSort('last_activity');
                setDirection('desc');
                setFilters({});
                setDraft({ from: '', to: '', model: '' });
                if (window.location.hash.startsWith('#/admin/users?aiFrom='))
                  window.history.replaceState(null, '', '#/admin/users');
                setExportError(null);
              }}
            >
              Сбросить фильтры
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={exporting || state.kind !== 'ready'}
              onClick={() => void download()}
            >
              {exporting ? 'Готовим таблицу…' : 'Скачать все результаты (CSV)'}
            </button>
          </div>
        </form>
        {exporting ? (
          <button type="button" onClick={cancelExport}>
            Отменить выгрузку
          </button>
        ) : null}
        {exportError ? (
          <p role="alert">
            {exportError}{' '}
            <button type="button" disabled={exporting} onClick={() => void download()}>
              Повторить выгрузку
            </button>
          </p>
        ) : null}
        {state.kind === 'loading' ? (
          <div className="admin-crm-loading" aria-busy="true">
            Загружаем пользователей…
          </div>
        ) : null}
        {state.kind === 'error' ? (
          <div className="admin-inline-error" role="alert">
            <p>{state.message}</p>
            <button type="button" className="btn-secondary" onClick={() => void load(null)}>
              Повторить
            </button>
          </div>
        ) : null}
        {state.kind === 'ready' ? (
          <>
            <p aria-live="polite">
              {filters.aiModel || filters.aiFrom ? (
                <strong className="crm-current-model">
                  {filters.aiModel || 'Все модели'} ·{' '}
                  {filters.aiFrom || 'последние ' + (filters.days ?? '30') + ' дн.'}
                  {filters.aiTo ? ' — ' + filters.aiTo : ''}
                </strong>
              ) : null}
              Найдено записей: {state.page.matchedCount ?? 'подсчёт недоступен'}. Загружено:{' '}
              {state.page.items.length}.
            </p>
            {state.page.studentCoverage.state === 'unavailable' ? (
              <p className="admin-catalog-note" role="status">
                Ученические места для этой области недоступны: связь классов с организацией не
                подтверждена. Здесь показаны только разрешённые аккаунты.
              </p>
            ) : null}
            {!state.page.items.length ? (
              <div className="admin-audit-state">
                <strong>
                  {kind === 'students' && state.page.studentCoverage.state === 'unavailable'
                    ? 'Каталог ученических мест в этой области недоступен'
                    : 'Пользователи не найдены'}
                </strong>
              </div>
            ) : null}
            {state.page.items.length ? (
              <div className="crm-directory-columns" aria-hidden="true">
                <span>Пользователь</span>
                <span>Устройство и IP</span>
                <span>Активность</span>
                <span>Доступ</span>
                <span>ИИ и классы</span>
              </div>
            ) : null}
            <div className="admin-user-list" role="list">
              {state.page.items.map((user) =>
                user.kind === 'account' && user.account ? (
                  <div key={user.actorKey} className="admin-catalog-account">
                    {renderAccount(
                      user,
                      <>
                        <AcquisitionObservation user={user} />
                        {scope.kind === 'organization' ? (
                          <CrmResponsibilities
                            key={responsibilityKey}
                            scopeKind="organization"
                            scopeId={scope.id}
                            targetId={user.id}
                            onDenied={onAccessDenied}
                          />
                        ) : null}
                      </>,
                    )}
                  </div>
                ) : (
                  <article
                    key={user.actorKey}
                    className="admin-user-item"
                    role="listitem"
                    data-actor-key={user.actorKey}
                  >
                    {scope.kind === 'platform' || user.classId ? (
                      <CrmUserCardLauncher
                        key={responsibilityKey}
                        title={user.displayName}
                        trigger={<UserSummary user={user} />}
                        history={
                          scope.kind === 'platform' ? (
                            <AdminUserHistoryPanel
                              kind={user.kind}
                              targetId={user.id}
                              scope={scope}
                              onAccessDenied={onAccessDenied}
                            />
                          ) : undefined
                        }
                        kind={user.kind}
                        targetId={user.id}
                        classroomId={
                          scope.kind === 'organization' ? (user.classId ?? undefined) : undefined
                        }
                        onAccessDenied={onAccessDenied}
                        onChanged={() => void load(null)}
                      >
                        <AcquisitionObservation user={user} />
                      </CrmUserCardLauncher>
                    ) : (
                      <div className="admin-user-row admin-user-row-readonly">
                        <UserSummary user={user} />
                      </div>
                    )}
                  </article>
                ),
              )}
            </div>
            <p className="admin-catalog-note">
              Показано записей: {state.page.items.length}. События за 30 дней до{' '}
              {date(state.page.asOf)}. Порядок активности основан на событиях и начале сессии;
              последняя связь показывается отдельно. Метки браузера не доказывают источник
              регистрации; наблюдения старше 90 дней недоступны.
            </p>
            {state.moreError ? (
              <p role="alert" className="admin-inline-error">
                {state.moreError}
              </p>
            ) : null}
            {state.page.next ? (
              <button
                type="button"
                className="btn-secondary"
                disabled={state.more}
                onClick={() => void load(state.page.next, true)}
              >
                {state.more ? 'Загружаем…' : 'Показать ещё'}
              </button>
            ) : null}
            {state.page.analytics ? (
              <details className="crm-directory-insights">
                <summary>Аналитика пользователей</summary>
                <CatalogAnalytics value={state.page.analytics} />
              </details>
            ) : null}
          </>
        ) : null}
        <details className="crm-directory-help">
          <summary>О данных и выгрузке</summary>
          <p className="admin-catalog-note">
            Аккаунты и ученические места учитываются отдельно. Состояние записи не означает, что
            пользователь сейчас онлайн.
          </p>
          <p className="admin-catalog-note">
            CSV: до 10 000 записей, 16 МиБ; запрос до 8 секунд. Отмена прекращает ожидание и
            скачивание файла.
          </p>
        </details>
        {scope.kind === 'platform' ? (
          <OrganizationClassBindings
            key={actorId ?? scopeKind}
            onAccessDenied={onAccessDenied}
            onChanged={() => void load(null)}
          />
        ) : null}
      </div>
    </section>
  );
}
