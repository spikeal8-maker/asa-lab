import { rubles } from './AiBilling';
import { aiPeriodValid, aiModelValid, moscowDateKey } from '@asa-lab/contracts';
import './ai-analytics.css';
import { useState, useRef, useCallback, useEffect, type ReactNode, type FormEvent } from 'react';
import { CatalogScopeFilters } from './CatalogScopeFilters';
import { CatalogAnalytics } from './CatalogAnalytics';
import { CrmIcon, CrmInfo, CrmAvatar } from './CrmIcons';
import './crm-directory.css';
import { adminScopeResponsibilityKey } from './admin-model';
import { AdminUserHistoryPanel } from './AdminUserHistory';
import { CrmResponsibilities } from './CrmResponsibilities';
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
  issued: 'Доступ выдан',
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
  const seen = user.acquisitionLatest;
  if (!seen && !user.lastDevice && !user.lastIpAddress && !user.browser) return null;
  return (
    <div className="cp-meta">
      <CrmInfo title="Устройство и источник визита">
        <p>{deviceDescription(user)}</p>
        {user.lastIpAddress && <p>IP {user.lastIpAddress}</p>}
        {seen && (
          <p>
            {[seen.source, seen.medium, seen.campaign].filter(Boolean).join(' · ') || 'Нет меток'}{' '}
            <time>{date(seen.observedAt)}</time>
          </p>
        )}
      </CrmInfo>
    </div>
  );
}
const roleNames: Record<string, string> = {
  platform_admin: 'Администратор',
  educator: 'Преподаватель',
  registered_student: 'Ученик',
  guardian: 'Представитель',
  creator: 'Автор',
  owner: 'Владелец',
  school_admin: 'Администратор',
  member: 'Участник',
  learner: 'Ученик',
};
export function UserSummary({ user, self = false }: { user: AdminCatalogUser; self?: boolean }) {
  const account = user.account;
  const role =
    user.kind === 'student'
      ? 'Ученик'
      : account?.isPlatformAdmin
        ? 'Администратор'
        : (roleNames[account?.organizationRole ?? ''] ??
            Object.keys(roleNames)
              .filter((r) => user.roles?.includes(r))
              .map((r) => roleNames[r])
              .slice(0, 2)
              .join(', ')) ||
          'Пользователь';
  const contact =
    user.kind === 'student'
      ? user.classTitle || 'Ученик'
      : account?.email || user.email || (account?.username ? '@' + account.username : '');
  const t = user.lastActivityAt ? new Date(user.lastActivityAt) : null;
  const day = t?.toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'short',
    ...(t.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
  });
  const hour = t?.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const state =
    user.status === 'active'
      ? 'Активен'
      : user.status === 'suspended'
        ? 'Заблокирован'
        : user.status === 'closed'
          ? 'Закрыт'
          : (statusLabel[user.status] ?? user.status);
  return (
    <>
      <span className="cp-who">
        <CrmAvatar id={user.id} kind={user.kind} />
        <span>
          <strong title={user.displayName}>
            {user.displayName}
            {self ? ' (вы)' : ''}
          </strong>
          <small title={contact}>{contact}</small>
          {user.aiCharge && (
            <small className="crm-ai-cost" title="Запросы · вход → выход в токенах · расходы">
              ИИ · {user.aiRequests ?? '—'} · {user.aiInputTokens ?? '—'} →{' '}
              {user.aiOutputTokens ?? '—'} · {rubles(user.aiCharge.costRub)}
              {user.aiCharge.unpriced > 0 && user.aiCharge.costRub !== null ? '*' : ''}
            </small>
          )}
        </span>
      </span>
      <span className="cp-role">{role}</span>
      <span className="cp-at" title={t?.toLocaleString('ru-RU')}>
        {t ? (
          <>
            <time dateTime={user.lastActivityAt!}>{day}</time>
            <small>{hour}</small>
          </>
        ) : (
          '—'
        )}
      </span>
      <span className="cp-state" data-state={user.status}>
        {user.status === 'issued' ? (
          <>
            <span className="cp-issued-desktop">{state}</span>
            <span className="cp-issued-mobile">Ученик</span>
          </>
        ) : (
          state
        )}
      </span>
    </>
  );
}
export function AdminUsersCatalog({
  scope,
  actorId,
  scopeControl,
  version,
  onAccessDenied,
  renderAccount,
}: {
  scope: AdminScope;
  actorId?: string;
  scopeControl?: ReactNode;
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
    [expanded, expand] = useState(false),
    [group, choose] = useState('main'),
    [analytics, inspect] = useState(false);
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
  useEffect(() => {
    if (query.trim() === search) return;
    const pending = setTimeout(() => setSearch(query.trim()), 330);
    return () => clearTimeout(pending);
  }, [query, search]);
  const page = state.kind === 'ready' ? state.page : null;
  const count =
    Object.entries(filters).filter(
      ([k, v]) => v && v !== 'all' && !(k === 'days' && v === '30') && k !== 'students',
    ).length +
    Number(kind !== 'all') +
    Number(status !== 'all');
  function reset() {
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

    choose('main');
    inspect(false);
  }
  function toggleSort(next: AdminCatalogInput['sort']) {
    setSort(next);
    setDirection(
      sort === next ? (direction === 'asc' ? 'desc' : 'asc') : next === 'name' ? 'asc' : 'desc',
    );
  }
  function column(field: AdminCatalogInput['sort'], name: string) {
    return (
      <button
        type="button"
        className="cp-column"
        data-selected={sort === field}
        onClick={() => toggleSort(field)}
        aria-label={
          name +
          (sort === field
            ? direction === 'asc'
              ? ', по возрастанию'
              : ', по убыванию'
            : ', сортировать')
        }
      >
        {name}
        <CrmIcon name={sort === field ? (direction === 'asc' ? 'up' : 'down') : 'sort'} size={14} />
      </button>
    );
  }
  return (
    <section
      className="admin-users-crm admin-users-catalog cp-directory"
      aria-labelledby="admin-users-title"
    >
      <header className="cp-head">
        <h1 id="admin-users-title">
          Пользователи{' '}
          <span aria-live="polite">
            {(page?.analytics?.people ?? page?.matchedCount)?.toLocaleString('ru-RU') ?? '…'}
          </span>
        </h1>
        {page?.analytics?.activeInPeriod != null && (
          <button
            type="button"
            className="cp-summary"
            aria-pressed={filters.activity === 'recent'}
            onClick={() => setFilter('activity', filters.activity === 'recent' ? 'all' : 'recent')}
          >
            Активны за {filters.days ?? '30'} дн.{' '}
            <b>
              {(page.analytics.activePeople ?? page.analytics.activeInPeriod).toLocaleString(
                'ru-RU',
              )}
            </b>
          </button>
        )}
        {scope.kind === 'organization' && (
          <button
            className="cp-scope"
            type="button"
            onClick={() => {
              choose('main');
              expand(true);
            }}
          >
            {scope.title}
          </button>
        )}
        <div className="cp-tools">
          <button
            type="button"
            className="cp-icon-button"
            disabled={exporting || !page || search !== query.trim()}
            onClick={() => void download()}
            aria-label="Скачать все результаты (CSV)"
            title="Скачать все результаты (CSV)"
          >
            <CrmIcon name="download" />
          </button>
          <CrmInfo title="О пользователях" wide={analytics}>
            <p>
              {page?.analytics?.people != null ? (
                <>
                  Найдено карточек · {page.matchedCount}. Аккаунт и связанные с ним ученические
                  места учитываются как один человек. У каждой карточки своя история.{' '}
                </>
              ) : (
                'Аккаунты и ученические места считаются отдельно. '
              )}
              Взрослые учащиеся тоже входят в группу «Ученики».
            </p>
            <p>
              Нажмите на число активных, чтобы оставить в списке только тех, кто вошёл или совершил
              действие за выбранный период. Срок можно изменить в основных фильтрах. Фоновые
              обновления сеанса не учитываются.
            </p>
            <p>В CSV попадают все найденные записи. Максимум 10 000 строк и 16 МиБ.</p>
            {page?.analytics && (
              <>
                <button type="button" className="cp-btn" onClick={() => inspect(!analytics)}>
                  {analytics ? 'Скрыть статистику' : 'Статистика каталога'}
                </button>
                {analytics && <CatalogAnalytics value={page.analytics} />}
              </>
            )}
          </CrmInfo>
        </div>
      </header>
      <div className="cp-table">
        <div className="cp-controls">
          <form role="search" className="cp-search" onSubmit={submit}>
            <CrmIcon name="search" />
            <input
              type="search"
              aria-label="Поиск пользователей"
              maxLength={100}
              value={query}
              placeholder="Имя, почта, логин или класс"
              onChange={(event) => setQuery(event.target.value)}
            />
          </form>
          <div className="cp-segments" role="group" aria-label="Ученики">
            {(
              [
                ['all', 'Все'],
                ['only', 'Ученики'],
                ['exclude', 'Без учеников'],
              ] as const
            ).map(([v, t]) => (
              <button
                type="button"
                key={v}
                aria-pressed={(filters.students || 'all') === v}
                onClick={() => setFilter('students', v)}
              >
                {t}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="cp-btn cp-filter"
            aria-controls="cp-filters"
            aria-expanded={expanded}
            onClick={() => expand(!expanded)}
            aria-label="Фильтры"
          >
            <CrmIcon name="filter" />
            <span>Фильтры</span>
            {count > 0 && <b>{count}</b>}
          </button>
        </div>
        <div className="cp-filters" id="cp-filters" hidden={!expanded}>
          <div className="cp-filter-tabs">
            {[
              ['main', 'Основные'],
              ['school', 'Классы'],
              ['personal', 'Профиль'],
              ['sort', 'Сортировка'],
              ...(aiScope ? [['ai', 'ИИ']] : []),
            ].map(([key, title]) => (
              <button
                key={key}
                type="button"
                aria-pressed={group === key}
                onClick={() => choose(key!)}
              >
                {title}
              </button>
            ))}
          </div>
          <div className="cp-fields" hidden={group !== 'main'}>
            {scopeControl}
            <label>
              <span>Тип записи</span>
              <select value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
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
              <span>Активность</span>
              <select
                value={filters.activity ?? 'all'}
                onChange={(e) => setFilter('activity', e.target.value)}
              >
                <option value="all">Любая</option>
                <option value="recent">Есть за период</option>
                <option value="quiet">Нет за период</option>
                <option value="observed">Есть за всё время</option>
                <option value="unknown">Не зафиксирована</option>
              </select>
            </label>
            <label>
              <span>Период</span>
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
          <div className="cp-fields" hidden={group !== 'personal'}>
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
          </div>
          <div className="cp-fields" hidden={group !== 'sort'}>
            <label>
              <span>Сортировка</span>
              <select value={sort} onChange={(event) => setSort(event.target.value as typeof sort)}>
                <option value="last_activity">Последняя активность</option>
                <option value="name">По имени</option>
                <option value="activity">События за {filters.days ?? '30'} дн.</option>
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
              <span>Загружать по</span>
              <select value={batch} onChange={(event) => setBatch(Number(event.target.value))}>
                {[20, 50, 100, 150].map((n) => (
                  <option key={n} value={n}>
                    {n} записей
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="cp-fields" hidden={group !== 'school'}>
            <CatalogScopeFilters
              key={JSON.stringify([actorId, scopeKind, scopeId])}
              scope={scope}
              filters={filters}
              onChange={setFilter}
              onAccessDenied={onAccessDenied}
            />
          </div>
          {aiScope && (
            <div className="cp-fields" hidden={group !== 'ai'}>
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
            </div>
          )}
          <div className="cp-done">
            <button type="button" className="cp-link" onClick={reset}>
              Сбросить фильтры
            </button>
            <button type="button" className="cp-btn" onClick={() => expand(false)}>
              Готово
            </button>
          </div>
        </div>
        {!expanded && (count > 0 || sort !== 'last_activity' || direction !== 'desc') && (
          <div className="cp-applied">
            {filters.aiModel && <strong>{filters.aiModel}</strong>}{' '}
            {filters.aiFrom && (
              <span>
                {filters.aiFrom} — {filters.aiTo}
              </span>
            )}
            {filters.activity === 'quiet' && (
              <span>Без активности за {filters.days ?? '30'} дн.</span>
            )}
            {count > 0 && <span>Фильтров · {count}</span>}
            {sort !== 'last_activity' && (
              <button type="button" className="cp-link" onClick={() => toggleSort(sort)}>
                {
                  {
                    name: 'Имя',
                    activity: 'Число событий',
                    created: 'Дата создания',
                    ai_requests: 'Запросы ИИ',
                    ai_tokens: 'Токены',
                    ai_last: 'Последний запрос',
                  }[sort]
                }{' '}
                <CrmIcon size={14} name={direction === 'asc' ? 'up' : 'down'} />
              </button>
            )}
            <button type="button" className="cp-link" onClick={reset}>
              Сбросить фильтры
            </button>
          </div>
        )}
        {exporting && (
          <span className="cp-progress">
            Готовим таблицу…{' '}
            <button type="button" onClick={cancelExport}>
              Отменить выгрузку
            </button>
          </span>
        )}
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
              <div className="cp-columns">
                {column('name', 'Пользователь')}
                <span>Роль</span>
                {column('last_activity', 'Активность')}
                <span>Доступ</span>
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
            {state.moreError ? (
              <p role="alert" className="admin-inline-error">
                {state.moreError}
              </p>
            ) : null}
            {state.page.next && (
              <footer className="cp-more">
                <span>
                  {state.page.items.length} из {state.page.matchedCount ?? '…'}
                </span>
                <button
                  type="button"
                  className="cp-link"
                  disabled={state.more}
                  onClick={() => void load(state.page.next, true)}
                >
                  {state.more ? 'Загружаем…' : 'Показать ещё'}
                </button>
              </footer>
            )}
          </>
        ) : null}
      </div>
    </section>
  );
}
