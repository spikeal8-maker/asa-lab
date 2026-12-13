// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { crmApi } from '../crm-user-api';
import { crmProfileFixture, crmDashboardFixture } from './crm-user.fixture';
import { AdminUsersCatalog } from '../AdminUsersCatalog';
import {
  adminApi,
  type AdminScope,
  type AdminCatalogPage,
  type AdminApiResult,
} from '../admin-api';
import { catalogUserFixture, catalogPageFixture } from './admin-user-catalog.fixture';
let host: HTMLDivElement, root: Root;
const scope: AdminScope = {
  kind: 'platform',
  id: null,
  title: 'ASA Lab',
  role: 'platform_admin',
  permissions: ['administration.accounts.read'],
};
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(crmApi, 'dashboard').mockResolvedValue({
    ok: true,
    status: 200,
    data: crmDashboardFixture('student'),
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const ok = (page: AdminCatalogPage) => ({ ok: true as const, status: 200, data: page });
const renderAccount = vi.fn((user: ReturnType<typeof catalogUserFixture>) =>
  createElement('article', { 'data-account-key': user.actorKey }, user.displayName),
);
async function show(selected = scope, denied = vi.fn()) {
  await act(async () =>
    root.render(
      createElement(AdminUsersCatalog, {
        scope: selected,
        version: 0,
        onAccessDenied: denied,
        renderAccount,
      }),
    ),
  );
}
async function button(text: string) {
  await act(async () =>
    [...host.querySelectorAll('button')]
      .find(
        (item) =>
          !item.closest('[hidden]') &&
          (item.getAttribute('aria-label') === text ||
            item.textContent === text ||
            (text === 'Полная карточка пользователя' && item.matches('.admin-user-row'))),
      )!
      .click(),
  );
}
async function select(label: string, value: string) {
  const node = [...host.querySelectorAll('label')]
    .find((item) => item.textContent?.startsWith(label))!
    .querySelector('select')!;
  await act(async () => {
    node.value = value;
    node.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
it('keeps server ordering, typed same-UUID Account and Seat entries, and account-only rendering', async () => {
  const ordinary = catalogUserFixture('account', undefined, 'Я — аккаунт');
  const account = { ...ordinary, email: null, account: { ...ordinary.account!, email: null } };
  const seat = {
    ...catalogUserFixture('student', account.id, 'А — ученическое место'),
    login: 'nonpublic-fixture-value',
  };
  vi.spyOn(adminApi, 'users').mockResolvedValue(ok(catalogPageFixture([account, seat])));
  renderAccount.mockClear();
  await show();
  expect(host.textContent!.indexOf('Я — аккаунт')).toBeLessThan(
    host.textContent!.indexOf('А — ученическое место'),
  );
  expect(renderAccount).toHaveBeenCalledTimes(1);
  expect(host.textContent!.includes(seat.login)).toBe(false);
  expect(
    host.querySelector('[data-actor-key^="student:"] button')?.getAttribute('aria-haspopup'),
  ).toBe('dialog');
  expect(host.textContent).toContain('Доступ выдан');
});
it('loads every server page with its opaque cursor, no first-50 client sort', async () => {
  const rows = Array.from({ length: 50 }, (_, i) =>
    catalogUserFixture(
      'student',
      `20000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      `Строка ${i}`,
    ),
  );
  const api = vi
    .spyOn(adminApi, 'users')
    .mockResolvedValueOnce(ok(catalogPageFixture(rows, 'opaque')))
    .mockResolvedValueOnce(
      ok(
        catalogPageFixture([catalogUserFixture('student', '20000000-0000-4000-8000-999999999999')]),
      ),
    );
  await show();
  await button('Показать ещё');
  expect(api.mock.calls[1]![0].cursor).toBe('opaque');
  expect(host.querySelectorAll('[role="listitem"]')).toHaveLength(51);
  expect(host.querySelectorAll('[data-actor-key]')).toHaveLength(51);
});
it('sends server filters/sort/direction and resets cursor for every criteria change', async () => {
  const api = vi
    .spyOn(adminApi, 'users')
    .mockResolvedValue(ok(catalogPageFixture([catalogUserFixture('student')], 'old')));
  await show();
  for (const [label, value, field] of [
    ['Тип записи', 'students', 'kind'],
    ['Состояние записи', 'inactive', 'status'],
    ['Сортировка', 'name', 'sort'],
    ['Направление', 'asc', 'direction'],
  ] as const) {
    await select(label, value);
    expect(api.mock.calls.at(-1)![0]).toMatchObject({ [field]: value, cursor: null });
  }
});
it('clears stale scope rows immediately and ignores its late page; exposes honest unavailable coverage', async () => {
  let resolve!: (result: AdminApiResult<AdminCatalogPage>) => void;
  const delayed = new Promise<AdminApiResult<AdminCatalogPage>>((done) => {
    resolve = done;
  });
  vi.spyOn(adminApi, 'users')
    .mockReturnValueOnce(delayed)
    .mockResolvedValueOnce(ok(catalogPageFixture([], null, true)));
  await show();
  await show({ ...scope, kind: 'organization', id: 'school' });
  await act(async () => resolve(ok(catalogPageFixture([catalogUserFixture('student')]))));
  expect(host.querySelector('[data-actor-key]')).toBeNull();
  expect(host.textContent).toContain('связь классов с организацией не подтверждена');
  vi.mocked(adminApi.users).mockResolvedValue(ok(catalogPageFixture([], null, true)));
  await select('Тип записи', 'students');
  expect(host.textContent).not.toContain('0 учеников');
});
it('shows loading/error/retry/empty states and preserves rows on pagination error', async () => {
  const api = vi
    .spyOn(adminApi, 'users')
    .mockResolvedValueOnce({
      ok: false,
      status: 503,
      error: { code: 'unavailable', message: 'safe' },
    })
    .mockResolvedValueOnce(ok(catalogPageFixture([catalogUserFixture('student')], 'more')))
    .mockResolvedValueOnce({
      ok: false,
      status: 503,
      error: { code: 'unavailable', message: 'safe' },
    });
  await show();
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  await button('Повторить');
  await button('Показать ещё');
  expect(host.querySelector('[data-actor-key]')).not.toBeNull();
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  api.mockResolvedValueOnce(ok(catalogPageFixture()));
  await select('Тип записи', 'accounts');
  expect(host.textContent).toContain('Пользователи не найдены');
});
it.each([401, 403])('revokes rows on %s rather than retaining prior page', async (status) => {
  const denied = vi.fn();
  vi.spyOn(adminApi, 'users')
    .mockResolvedValueOnce(ok(catalogPageFixture([catalogUserFixture('student')], 'more')))
    .mockResolvedValueOnce({ ok: false, status, error: { code: 'denied', message: 'safe' } });
  await show(scope, denied);
  await button('Показать ещё');
  expect(denied).toHaveBeenCalledOnce();
  expect(host.querySelector('[data-actor-key]')).toBeNull();
});

it('uses structured device fields once and keeps the fallback when they are absent', async () => {
  const seat = {
    ...catalogUserFixture('student'),
    browser: 'Chrome',
    operatingSystem: 'Windows',
    deviceCategory: 'desktop',
    lastDevice: 'Chrome · Windows',
  };
  vi.spyOn(adminApi, 'users').mockResolvedValue(ok(catalogPageFixture([seat])));
  await show();
  expect(host.textContent).not.toContain('Chrome');
  vi.spyOn(crmApi, 'profile').mockResolvedValue({
    ok: true,
    status: 200,
    data: crmProfileFixture('student'),
  });
  await button('Полная карточка пользователя');
  await button('Устройство и источник визита');
  expect(host.textContent).toContain('Chrome · Windows · Компьютер');
  expect(host.textContent!.match(/Chrome/g)).toHaveLength(1);
  vi.mocked(adminApi.users).mockResolvedValue(
    ok(
      catalogPageFixture([{ ...seat, browser: null, operatingSystem: null, deviceCategory: null }]),
    ),
  );
  await select('Тип записи', 'students');
  await button('Полная карточка пользователя');
  await button('Устройство и источник визита');
  expect(host.textContent).toContain('Chrome · Windows');
});

it('keeps the exact row DOM during same-criteria refresh but clears it immediately for actor changes', async () => {
  let resolve!: (value: AdminApiResult<AdminCatalogPage>) => void;
  const api = vi
    .spyOn(adminApi, 'users')
    .mockResolvedValue(ok(catalogPageFixture([catalogUserFixture('account')])));
  await show();
  const row = host.querySelector('[data-account-key]');
  api.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await act(async () =>
    root.render(
      createElement(AdminUsersCatalog, {
        scope,
        actorId: 'old',
        version: 0,
        onAccessDenied: vi.fn(),
        renderAccount,
      }),
    ),
  );
  await act(async () => resolve(ok(catalogPageFixture([catalogUserFixture('account')]))));
  const verified = host.querySelector('[data-account-key]');
  await act(async () =>
    root.render(
      createElement(AdminUsersCatalog, {
        scope,
        actorId: 'old',
        version: 1,
        onAccessDenied: vi.fn(),
        renderAccount,
      }),
    ),
  );
  expect(host.querySelector('[data-account-key]')).toBe(verified);
  await act(async () =>
    root.render(
      createElement(AdminUsersCatalog, {
        scope,
        actorId: 'new',
        version: 1,
        onAccessDenied: vi.fn(),
        renderAccount,
      }),
    ),
  );
  expect(host.querySelector('[data-account-key]')).toBeNull();
  expect(row).not.toBeNull();
});
it('uses server matched aggregates, clears incompatible age bounds and exposes exact org-class cards without forbidden legacy history', async () => {
  const api = vi.spyOn(adminApi, 'users').mockResolvedValue(
    ok({
      ...catalogPageFixture([catalogUserFixture('student')]),
      matchedCount: 61,
      analytics: {
        accounts: 0,
        students: 61,
        linkedRecords: 0,
        ageUnknown: 61,
        emailAbsent: 61,
        sourceUnknown: 61,
        activeObserved: 12,
        activeInPeriod: 7,
        aiRequests: null,
        aiTokenCovered: null,
        periodDays: 30,
        roles: { learner: 61 },
        referrers: { unknown: 61 },
      },
    }),
  );
  await show({ ...scope, kind: 'organization', id: 'school' });
  expect(host.querySelector('h1')?.textContent).toContain('61');
  await button('Активны за 30 дн. 7');
  expect(api.mock.lastCall?.[0].filters?.activity).toBe('recent');
  await select('Период', '7');
  expect(api.mock.lastCall?.[0].filters).toMatchObject({ activity: 'recent', days: '7' });
  expect(host.textContent).toContain('События за 7 дн.');
  await button('Активны за 7 дн. 7');
  expect(api.mock.lastCall?.[0].filters?.activity).toBe('all');
  await button('О пользователях');
  expect(host.textContent).toContain('считаются отдельно');
  expect(
    [...host.querySelectorAll('button')].some(
      (b) => b.textContent === 'История проектов, публикаций и ИИ',
    ),
  ).toBe(false);
  expect(
    [...host.querySelectorAll('button')].some((b) =>
      b.matches('.admin-user-row[aria-haspopup="dialog"]'),
    ),
  ).toBe(true);
  await select('Возраст', 'unknown');
  expect(api.mock.calls.at(-1)?.[0].filters).toMatchObject({
    age: 'unknown',
    ageMin: '',
    ageMax: '',
  });
  await select('Возможность или роль', 'learner');
  expect(api.mock.calls.at(-1)?.[0].filters?.role).toBe('learner');
});
it('downloads the server full filtered CSV once and ignores an export completing after scope changes', async () => {
  vi.spyOn(adminApi, 'users').mockResolvedValue(
    ok(catalogPageFixture([catalogUserFixture('student')])),
  );
  let finish!: (value: AdminApiResult<{ csv: string; count: number }>) => void;
  const exportApi = vi.spyOn(adminApi, 'exportUsers').mockImplementation(
    () =>
      new Promise((done) => {
        finish = done;
      }),
  );
  const create = vi.fn(() => 'blob:fixture');
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: create });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await show();
  await button('Скачать все результаты (CSV)');
  expect(exportApi).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('Готовим таблицу');
  await show({ ...scope, kind: 'organization', id: 'other' });
  await act(async () =>
    finish({ ok: true, status: 200, data: { csv: '\uFEFFall 61 records', count: 61 } }),
  );
  expect(create).not.toHaveBeenCalled();
  await button('Скачать все результаты (CSV)');
  await act(async () =>
    finish({ ok: true, status: 200, data: { csv: '\uFEFFall 61 records', count: 61 } }),
  );
  expect(create).toHaveBeenCalledTimes(1);
  expect(exportApi.mock.calls.at(-1)?.[0].cursor).toBeNull();
});

it('replaces a ready Seat card when same-scope responsibilities change and ignores late old detail', async () => {
  const seat = catalogUserFixture('student');
  const ready = { ok: true as const, status: 200, data: catalogPageFixture([seat]) };
  const users = vi.spyOn(adminApi, 'users').mockResolvedValue(ready);
  let oldProfile!: (value: Awaited<ReturnType<typeof crmApi.profile>>) => void;
  const profile = vi
    .spyOn(crmApi, 'profile')
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { ...crmProfileFixture('student'), name: 'Old privileged detail' },
    })
    .mockImplementationOnce(
      () =>
        new Promise((r) => {
          oldProfile = r;
        }),
    )
    .mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        ...crmProfileFixture('student'),
        name: 'Current scoped detail',
        canEdit: false,
        canManageCapabilities: false,
      },
    });
  const privileged: AdminScope = {
    ...scope,
    kind: 'organization',
    id: 'same-school',
    role: 'owner',
    permissions: ['administration.accounts.read', 'administration.accounts.manage'],
  };
  await show(privileged);
  await button('Полная карточка пользователя');
  await button('Профиль');
  expect((host.querySelector('.crm-full-form input') as HTMLInputElement).value).toBe(
    'Old privileged detail',
  );
  await button('Обновить карточку'); // Old responsibility still has a read in flight.
  const downgraded: AdminScope = { ...privileged, role: 'school_admin' };
  await show(downgraded); // Same actor, scope ID and ready catalog rows.
  expect(host.querySelector('.crm-full-card')).toBeNull();
  await act(async () =>
    oldProfile({
      ok: true,
      status: 200,
      data: { ...crmProfileFixture('student'), name: 'LATE OLD PRIVATE DATA' },
    }),
  );
  expect(host.textContent).not.toContain('LATE OLD PRIVATE DATA');
  await button('Полная карточка пользователя');
  await button('Профиль');
  expect((host.querySelector('.crm-full-form input') as HTMLInputElement).value).toBe(
    'Current scoped detail',
  );
  await button('Безопасность и доступ');
  expect(host.querySelector('.crm-full-reason')).toBeNull();
  expect(host.textContent).not.toContain('Приостановить доступ ученика');
  const card = host.querySelector('.crm-full-card');
  const before = users.mock.calls.length;
  await show({ ...downgraded, permissions: [...downgraded.permissions].reverse() });
  expect(users).toHaveBeenCalledTimes(before);
  expect(host.querySelector('.crm-full-card')).toBe(card); // Ordering alone is not a grant change.
  let newPage!: (value: AdminApiResult<AdminCatalogPage>) => void;
  users.mockImplementationOnce(
    () =>
      new Promise((r) => {
        newPage = r;
      }),
  );
  await show({ ...downgraded, permissions: ['administration.accounts.read'] });
  expect(host.querySelector('.crm-full-card')).toBeNull();
  expect(host.querySelector('[data-actor-key]')).toBeNull(); // Scrub before a new page arrives.
  await act(async () => newPage(ready));
  expect(host.querySelector('.crm-full-card')).toBeNull();
  expect(profile).toHaveBeenCalledTimes(3);
});

it('cancels an export and ignores its late completion while a replacement export runs', async () => {
  vi.spyOn(adminApi, 'users').mockResolvedValue(ok(catalogPageFixture([])));
  let finish!: (value: AdminApiResult<{ csv: string; count: number }>) => void;
  const api = vi
    .spyOn(adminApi, 'exportUsers')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockImplementationOnce(() => new Promise(() => {}));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await show();
  await button('Скачать все результаты (CSV)');
  const firstSignal = api.mock.calls[0][1]!;
  await button('Отменить выгрузку');
  expect(firstSignal.aborted).toBe(true);
  await button('Скачать все результаты (CSV)');
  await act(async () => finish({ ok: true, status: 200, data: { csv: 'late', count: 1 } }));
  expect(click).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Готовим таблицу…');
  await button('О пользователях');
  expect(host.textContent).toContain('16 МиБ');
});

it('carries the exact AI window and model to the first page, filters students and resets', async () => {
  window.history.replaceState(
    null,
    '',
    '#/admin/users?aiFrom=2025-01-01&aiTo=2025-01-07&aiUse=yes&aiModel=org%2Fmodel%3A1',
  );
  const users = vi.spyOn(adminApi, 'users').mockResolvedValue(ok(catalogPageFixture()));
  await show();
  expect(users.mock.lastCall?.[0]).toMatchObject({
    sort: 'ai_requests',
    filters: { aiModel: 'org/model:1', aiFrom: '2025-01-01', aiTo: '2025-01-07', aiUse: 'yes' },
  });
  await button('Без учеников');
  expect(users.mock.lastCall?.[0]).toMatchObject({
    filters: { students: 'exclude', aiModel: 'org/model:1' },
  });
  await button('Сбросить фильтры');
  expect(users.mock.lastCall?.[0]).toMatchObject({ filters: {}, sort: 'last_activity' });
  expect(window.location.hash).toBe('#/admin/users');
  window.history.replaceState(null, '', '#/');
});

it('offers a 20 row default and composes a 150-row batch through authorized keyset pages', async () => {
  const rows = Array.from({ length: 150 }, (_, i) => catalogUserFixture('student', 'seat-' + i));
  const api = vi
    .spyOn(adminApi, 'users')
    .mockResolvedValueOnce(ok(catalogPageFixture(rows.slice(0, 20), 'next-20')))
    .mockResolvedValueOnce(ok(catalogPageFixture(rows.slice(0, 100), 'next-100')))
    .mockResolvedValueOnce(ok(catalogPageFixture(rows.slice(100))));
  await show();
  expect(api.mock.calls[0]?.[0].limit).toBe(20);
  await select('Загружать по', '150');
  expect(api.mock.calls[1]?.[0]).toMatchObject({ limit: 100, cursor: null });
  expect(api.mock.calls[2]?.[0]).toMatchObject({ limit: 50, cursor: 'next-100' });
  expect(host.querySelectorAll('[role="listitem"]')).toHaveLength(150);
});
