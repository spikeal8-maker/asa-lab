// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AdminAiUsageOverview } from '../AdminAiUsageOverview';
import { call } from '../admin-api';
import { formatUsageTokens, isAiUsageOverview } from '../ai-usage-overview-model';
import { usageOverviewFixture } from './ai-usage-overview.fixture';

vi.mock('../admin-api', () => ({ call: vi.fn() }));
let root: Root;
let host: HTMLDivElement;
const denied = vi.fn();
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(call).mockReset();
  denied.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const render = () =>
  act(async () => {
    root.render(createElement(AdminAiUsageOverview, { onAccessDenied: denied }));
  });
const metric = (name: string) =>
  host.querySelector(`[data-testid="ai-usage-${name}"] .asa-ai-usage-value`)?.textContent;
const click = (name: string) =>
  act(async () => {
    const button = [...host.querySelectorAll('button')].find(
      (entry) => (entry.getAttribute('aria-label') ?? entry.textContent) === name,
    );
    expect(button).toBeTruthy();
    button!.click();
  });

it('renders actual totals and all seven calendar days from one API snapshot', async () => {
  vi.mocked(call).mockResolvedValue({ ok: true, status: 200, data: usageOverviewFixture() });
  await render();
  expect(call).toHaveBeenCalledWith(
    expect.stringMatching(
      /^\/api\/admin\/v1\/ai\/usage-overview\?from=\d{4}-\d\d-\d\d&to=\d{4}-\d\d-\d\d$/,
    ),
    expect.objectContaining({ cache: 'no-store', signal: expect.any(AbortSignal) }),
  );
  expect(metric('requests')).toBe('9');
  expect(metric('input')).toBe('4 500');
  expect(metric('output')).toBe('450');
  expect([...host.querySelectorAll('tbody td')].map((cell) => cell.textContent)).toEqual([
    '1',
    '0',
    '2',
    '1',
    '3',
    '0',
    '2',
  ]);
  expect(host.querySelector('[aria-label="Часовой пояс: UTC"]')?.textContent).toBe('UTC');
  expect(host.querySelector('h2')?.textContent).toBe('Обзор');
  const methodology = host.querySelector<HTMLDetailsElement>('.asa-ai-usage-method');
  expect(methodology?.querySelector('summary')?.textContent).toBe('Как считаем');
  expect(methodology?.open).toBe(false);
  expect(methodology?.textContent).toContain('Повторное чтение сохранённого результата');
  expect(host.querySelector('[aria-label="Обновить данные"]')).not.toBeNull();
  expect(host.textContent).toContain('Сегодняшний день ещё идёт');
  expect(host.textContent).not.toContain('Данных за период нет');
});

it('keeps partial measured zero distinct from entirely unknown token counts', async () => {
  vi.mocked(call).mockResolvedValue({
    ok: true,
    status: 200,
    data: usageOverviewFixture({
      inputTokens: { known: '0', knownOperations: 1, unknownOperations: 8 },
      outputTokens: { known: null, knownOperations: 0, unknownOperations: 9 },
      state: 'partial',
    }),
  });
  await render();
  expect(metric('input')).toBe('0');
  expect(metric('output')).toBe('Неизвестно');
  expect(host.textContent).toContain('Расход известен не полностью');
  expect(host.textContent).toContain('Учтено операций: 1');
  expect(host.textContent).toContain('Без данных: 8');
  expect(host.textContent).toContain('Без данных: 9');
});

it('renders a successful empty period with zero daily buckets, not an error', async () => {
  const data = usageOverviewFixture();
  vi.mocked(call).mockResolvedValue({
    ok: true,
    status: 200,
    data: usageOverviewFixture({
      requests: 0,
      daily: data.daily.map((day) => ({ ...day, requests: 0 })),
      inputTokens: { known: '0', knownOperations: 0, unknownOperations: 0 },
      outputTokens: { known: '0', knownOperations: 0, unknownOperations: 0 },
      state: 'empty',
    }),
  });
  await render();
  expect(metric('requests')).toBe('0');
  expect(host.textContent).toContain('Данных за период нет');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelectorAll('[data-empty="true"]')).toHaveLength(7);
});

it('never turns a source failure or malformed success into zero; retries the real read path', async () => {
  vi.mocked(call).mockResolvedValueOnce({
    ok: false,
    status: 503,
    error: { code: 'ai_usage_unavailable', message: 'PRIVATE_DATABASE_ERROR' },
  });
  await render();
  expect(host.textContent).toContain('Не удалось загрузить данные');
  expect(host.textContent).not.toContain('PRIVATE_DATABASE_ERROR');
  expect(metric('requests')).toBeUndefined();
  vi.mocked(call).mockResolvedValueOnce({ ok: true, status: 200, data: { requests: 0 } });
  await click('Повторить загрузку');
  expect(host.textContent).toContain('Не удалось загрузить данные');
  vi.mocked(call).mockResolvedValueOnce({ ok: true, status: 200, data: usageOverviewFixture() });
  await click('Повторить загрузку');
  expect(metric('requests')).toBe('9');
  expect(call).toHaveBeenCalledTimes(3);
});

it.each([401, 403])(
  'clears displayed aggregates when a refresh loses administrative access (%s)',
  async (status) => {
    vi.mocked(call).mockResolvedValueOnce({ ok: true, status: 200, data: usageOverviewFixture() });
    await render();
    vi.mocked(call).mockResolvedValueOnce({
      ok: false,
      status,
      error: { code: 'denied', message: 'Denied' },
    });
    await click('Обновить данные');
    expect(denied).toHaveBeenCalledOnce();
    expect(metric('requests')).toBeUndefined();
  },
);

it('has a finite loading deadline and ignores a late successful response after timeout', async () => {
  vi.useFakeTimers();
  let finish: (value: Awaited<ReturnType<typeof call>>) => void = () => {
    throw new Error('No request started');
  };
  vi.mocked(call).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  expect(host.textContent).toContain('Загружаем данные');
  expect(metric('requests')).toBeUndefined();
  await act(async () => vi.advanceTimersByTime(15_000));
  expect(host.textContent).toContain('Не удалось загрузить данные');
  await act(async () => finish({ ok: true, status: 200, data: usageOverviewFixture() }));
  expect(metric('requests')).toBeUndefined();
});

it('keeps exact token sums beyond safe JavaScript integers and rejects inconsistent snapshots', () => {
  expect(formatUsageTokens('81064793292668919')).toBe('81 064 793 292 668 919');
  expect(formatUsageTokens('18014398509481982').replace(/\s/g, '')).toBe('18014398509481982');
  expect(formatUsageTokens(null)).toBe('Неизвестно');
  expect(isAiUsageOverview(usageOverviewFixture())).toBe(true);
  expect(isAiUsageOverview(usageOverviewFixture({ requests: 10 }))).toBe(false);
  expect(isAiUsageOverview(usageOverviewFixture({ daily: [] }))).toBe(false);
  expect(
    isAiUsageOverview(
      usageOverviewFixture({
        inputTokens: { known: null, knownOperations: 9, unknownOperations: 0 },
      }),
    ),
  ).toBe(false);
  expect(
    isAiUsageOverview(
      usageOverviewFixture({
        period: {
          from: '2026-10-21T03:00:00Z',
          to: '2026-10-27T12:30:00Z',
          days: 7,
          timeZone: 'UTC',
        },
      }),
    ),
  ).toBe(false);
});

it('shows the interactive period, ordered metadata and drilldown with the same model and days', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2025-01-07T18:00:00Z'));
  const totals = { requests: 1, people: 1, failed: 0, input: '10', output: null };
  const data = {
    ...totals,
    schemaVersion: 2,
    timeZone: 'Europe/Moscow',
    from: '2025-01-01',
    to: '2025-01-07',
    generatedAt: '2025-01-07T18:00:00Z',
    journalFrom: null,
    completed: 1,
    pending: 0,
    durationMs: 500,
    modelCount: 1,
    unknownInput: 0,
    unknownOutput: 1,
    switches: 0,
    transitions: [],
    search: { web: 0, images: 1, weather: 0 },
    files: { created: 0, edits: 1 },
    series: Array.from({ length: 7 }, (_, i) => ({
      ...(i === 0 ? totals : { requests: 0, people: 0, failed: 0, input: null, output: null }),
      at: '2025-01-0' + (i + 1) + ' 00:00',
    })),
    models: [{ ...totals, name: 'org/model:1', points: { '2025-01-01 00:00': 1 } }],
    recent: [
      {
        at: '2025-01-01T10:00:00Z',
        model: 'org/model:1',
        actual: 'alias',
        provider: 'ollama',
        operation: 'chat',
        status: 'succeeded',
        error: null,
        durationMs: 500,
        input: '10',
        output: null,
      },
    ],
  };
  vi.mocked(call)
    .mockResolvedValueOnce({ ok: true, status: 200, data })
    .mockResolvedValueOnce({ ok: true, status: 200, data });
  await render();
  expect(host.querySelectorAll('[role=slider]')).toHaveLength(3);
  expect(host.textContent).toContain('Ответила alias');
  expect(
    host.querySelector('a[aria-label="Пользователи модели org/model:1"]')?.getAttribute('href'),
  ).toBe('/#/admin/users?aiFrom=2025-01-01&aiTo=2025-01-07&aiUse=yes&aiModel=org%2Fmodel%3A1');
  await click('Сегодня');
  expect(vi.mocked(call).mock.lastCall?.[0]).toBe(
    '/api/admin/v1/ai/usage-overview?from=2025-01-07&to=2025-01-07',
  );
  expect(host.querySelector('[role=alert]')).toBeTruthy();
});

it('keeps the fixed UTC report available and returns to selected dates', async () => {
  vi.mocked(call).mockResolvedValue({ ok: true, status: 200, data: usageOverviewFixture() });
  await render();
  await click('Недельный отчёт UTC');
  expect(vi.mocked(call).mock.lastCall?.[0]).toBe('/api/admin/v1/ai/usage-overview');
  await click('Вернуться к аналитике по Москве');
  expect(vi.mocked(call).mock.lastCall?.[0]).toContain('?from=');
});
