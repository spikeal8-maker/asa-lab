import { test, expect, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { PNG } from 'pngjs';
import { expectFullCodePane, savedButtonCircuit } from './fixtures/electronics-preview';
import { adminDashboardFixture } from '../apps/web/src/admin/testing/admin-dashboard.fixture';
import {
  crmProfileFixture,
  crmDashboardFixture,
} from '../apps/web/src/admin/testing/crm-user.fixture';
import {
  catalogUserFixture,
  catalogPageFixture,
} from '../apps/web/src/admin/testing/admin-user-catalog.fixture';
import { usageOverviewFixture } from '../apps/web/src/admin/testing/ai-usage-overview.fixture';
import type { AdminProductDashboard } from '../apps/web/src/admin/admin-api';
import { adminDashboardDateBounds } from '../packages/contracts/src/admin-dashboard-period';
import { createEmptyThreeDDocument, createThreeDNode } from '../contexts/three-d/domain/document';

const ACCOUNT = '20000000-0000-4000-8000-000000000001';
const OTHER = '20000000-0000-4000-8000-000000000002';
const MODEL = '20000000-0000-4000-8000-000000000008';
const WORKSPACE = '10000000-0000-4000-8000-000000000001';
const SCHOOL = '10000000-0000-4000-8000-000000000002';
const evidence = 'reports/playwright/admin-dashboard';
test.beforeAll(() => mkdirSync(evidence, { recursive: true }));

async function fixture(page: Page) {
  const dist = resolve('apps/web/dist');
  let account = ACCOUNT,
    holdAccess = false,
    holdDashboard = false,
    failDashboard = false,
    empty = false;
  let accessCalls = 0;
  let catalogMode = false,
    sample = false;
  let directoryMode = false,
    bound = false;
  const exportQueries: URLSearchParams[] = [];
  let crmConflict = false;
  const catalogQueries: URLSearchParams[] = [];
  const accessQueue: Array<(status?: number) => Promise<void>> = [];
  const dashboardQueue: Array<() => Promise<void>> = [];
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://127.0.0.1:4612') return route.abort();
    if (!url.pathname.startsWith('/api/')) {
      const file = resolve(
        dist,
        `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`,
      );
      if (!file.startsWith(`${dist}${sep}`) || !existsSync(file)) return route.abort();
      return route.fulfill({ path: file });
    }
    const reply = (data: unknown, status = 200) => route.fulfill({ json: data, status });
    const path = url.pathname;
    if (path === '/api/admin/v1/ai/usage-overview') {
      if (!url.search) return reply(usageOverviewFixture());
      const from = url.searchParams.get('from')!,
        to = url.searchParams.get('to')!;
      const at = new Date(Date.parse(to) + 3600000).toISOString();
      const totals = { requests: 1, people: 1, failed: 0, input: '241', output: '1265' };
      const series = Array.from(
        { length: 1 + (Date.parse(to) - Date.parse(from)) / 86400000 },
        (_, i) => {
          const date = new Date(Date.parse(from) + i * 86400000)
            .toISOString()
            .slice(0, 16)
            .replace('T', ' ');
          return {
            ...(date.startsWith(to)
              ? totals
              : { requests: 0, people: 0, failed: 0, input: null, output: null }),
            at: date,
          };
        },
      );
      return reply({
        ...totals,
        schemaVersion: 2,
        timeZone: 'Europe/Moscow',
        from,
        to,
        generatedAt: at,
        journalFrom: at,
        completed: 1,
        pending: 0,
        durationMs: 4300,
        unknownInput: 0,
        unknownOutput: 0,
        modelCount: 1,
        series,
        models: [{ ...totals, name: 'test-model', points: { [series.at(-1)!.at]: 1 } }],
        recent: [
          {
            at,
            model: 'test-model',
            actual: null,
            provider: null,
            operation: 'chat',
            status: 'succeeded',
            error: null,
            durationMs: 4300,
            input: '241',
            output: '1265',
          },
        ],
        switches: 0,
        transitions: [],
        search: { web: 0, images: 0, weather: 0 },
        files: { created: 1, edits: 0 },
      });
    }
    if (path === '/api/crm/v1/requests')
      return reply({
        items: [
          {
            kind: 'account',
            id: WORKSPACE,
            targetId: OTHER,
            name: 'Ирина Семёнова',
            username: 'irina',
            status: 'active',
            isPlatformAdmin: false,
            classTitle: null,
            title: 'Моя первая игра',
            at: '2026-10-24T11:14:00Z',
            operation: 'chat',
            provider: 'ollama',
            model: 'test-model',
            actual: null,
            input: '208',
            output: '641',
            durationMs: 4300,
            state: 'succeeded',
            image: false,
            error: null,
          },
        ],
        next: null,
      });
    if (path.endsWith('/requests/' + WORKSPACE + '/file'))
      return reply({
        name: 'game.html',
        version: 2,
        content:
          '<h1>Сцена 2</h1><script>document.querySelector("h1").textContent="Версия 2"</script>',
      });
    if (path.endsWith('/requests/' + WORKSPACE))
      return reply({
        title: 'Моя первая игра',
        question: 'Сделай игру',
        answer: 'Готово',
        imageReady: false,
        files: [{ name: 'game.html', version: 2 }],
      });
    if (path.startsWith('/api/crm/v1/responsibilities/')) {
      const [, , , , , kind, scope, target] = path.split('/');
      return reply({
        kind,
        scopeId: scope,
        targetId: target,
        role: 'member',
        state: route.request().method() === 'PUT' ? route.request().postDataJSON().state : 'active',
        version: 'a'.repeat(64),
        allowedRoles: kind === 'classroom' ? ['co_teacher'] : ['member', 'educator'],
      });
    }
    if (path === '/api/crm/v1/recover') return reply({ changed: true }, 201);
    if (path === '/api/crm/v1/users/account/' + OTHER + '/access')
      return reply({
        action: 'issue',
        token: 'x'.repeat(43),
        expiresAt: new Date(Date.now() + 900000).toISOString(),
      });
    if (path.startsWith('/api/crm/v1/users/')) {
      const kind = path.includes('/student/') ? 'student' : 'account';
      if (path.endsWith('/classes'))
        return reply({
          items: [
            {
              id: SCHOOL,
              role: 'student',
              title: 'Программирование и робототехника',
              status: 'active',
              seatId: WORKSPACE,
              name: 'Яков',
              access: 'active',
              projects: 2,
              requests: 8,
              assignments: 3,
              work: [
                {
                  title: 'Мой робот',
                  personal: false,
                  projectId: OTHER,
                  module: 'robotics',
                  submitted: true,
                  at: '2026-10-28T09:00:00Z',
                },
              ],
              actions: [
                {
                  action: 'project.saved',
                  title: 'Мой робот',
                  at: '2026-10-28T08:34:11Z',
                  count: 3,
                },
              ],
            },
          ],
        });
      if (path.endsWith('/dashboard')) {
        const d = crmDashboardFixture(kind);
        if (!sample) return reply(d);
        const first = url.searchParams.get('from') || d.period.from.slice(0, 10),
          last = url.searchParams.get('to') || d.period.to.slice(0, 10);
        const days = 1 + (Date.parse(last) - Date.parse(first)) / 86400000;
        const dates = Array.from({ length: days }, (_, i) =>
          new Date(Date.parse(first) + i * 86400000).toISOString().slice(0, 10),
        );
        const actions = [
          1, 2, 2, 0, 1, 1, 2, 4, 3, 1, 2, 0, 0, 1, 3, 2, 2, 1, 4, 7, 5, 3, 0, 1, 2, 4, 2, 3, 6, 5,
        ];
        const ai = [
          0, 0, 0, 1, 2, 1, 0, 0, 1, 1, 0, 0, 0, 1, 2, 0, 1, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 2, 0,
        ];
        return reply({
          ...d,
          totals: {
            ...d.totals,
            events: dates.reduce((s, _, i) => s + actions[i % actions.length]!, 0),
            aiRequests: dates.reduce((s, _, i) => s + ai[i % ai.length]!, 0),
          },
          period: { days, from: first, to: last, timeZone: 'Europe/Moscow' },
          activity: dates.map((date, i) => ({
            date,
            events: actions[i % actions.length],
            aiRequests: ai[i % ai.length],
          })),
          latestActions: [
            ...d.latestActions.map((v) => ({ ...v, occurredAt: last + 'T11:59:00Z' })),
            { eventType: 'project.open', module: 'robotics', occurredAt: last + 'T10:27:00Z' },
            { eventType: 'auth.login', module: 'portal', occurredAt: last + 'T10:10:00Z' },
          ],
        });
      }
      if (path.endsWith('/email') || path.endsWith('/email/cancel'))
        return reply({
          accountId: OTHER,
          email: 'profile@example.test',
          verified: true,
          pending: {
            id: WORKSPACE,
            email: 'new.long.pending.email.for.layout.review@example.test',
            purpose: 'change',
            state: path.endsWith('/cancel') ? 'cancelled' : 'sent',
            expiresAt: '2030-01-01T12:00:00Z',
            createdAt: '2026-10-25T10:00:00Z',
          },
        });

      if (path.endsWith('/detail') || path.endsWith('/notes')) {
        const category = url.searchParams.get('category');
        const notes = category === 'notes' || path.endsWith('/notes');
        const next = url.searchParams.has('cursor');
        return reply({
          items: notes
            ? [
                {
                  id: OTHER,
                  key: `note:${OTHER}`,
                  text: 'Сохранённая учебная заметка',
                  occurredAt: '2026-10-25T10:00:00Z',
                },
              ]
            : category === 'ai'
              ? [
                  {
                    id: next ? ACCOUNT : OTHER,
                    key: `ai:${next ? ACCOUNT : OTHER}`,
                    type: 'ai',
                    status: 'failed',
                    model: null,
                    inputTokens: null,
                    outputTokens: null,
                    errorCode: 'ai_ollama_timeout',
                    occurredAt: '2026-10-25T10:00:00Z',
                  },
                ]
              : category === 'publications'
                ? [
                    {
                      id: OTHER,
                      key: `publication:${OTHER}`,
                      type: 'publication',
                      title: 'Сохранённая публикация ученика',
                      projectId: OTHER,
                      revision: 2,
                      occurredAt: '2026-10-25T10:00:00Z',
                    },
                  ]
                : [
                    {
                      id: OTHER,
                      key: `version:${OTHER}`,
                      type: 'version',
                      title: 'Сохранённая работа ученика',
                      projectId: OTHER,
                      revision: 2,
                      occurredAt: '2026-10-25T10:00:00Z',
                    },
                  ],
          next: category === 'ai' && !next ? 'seat-ai-next' : null,
          canWrite: notes,
          version: 'a'.repeat(64),
        });
      }
      if (path.endsWith('/profile'))
        return crmConflict
          ? reply(
              {
                error: {
                  code: 'crm_conflict',
                  message: 'Данные уже изменились. Обновите карточку.',
                },
              },
              409,
            )
          : reply({
              ...crmProfileFixture(kind),
              ...route.request().postDataJSON(),
              version: 'b'.repeat(64),
            });
      if (path.endsWith('/content')) {
        const category = url.searchParams.get('category'),
          next = url.searchParams.has('cursor');
        return reply({
          items:
            category === 'messages'
              ? [
                  {
                    id: next ? 'message-two' : 'message-one',
                    threadId: '20000000-0000-4000-8000-000000000005',
                    requestId: '20000000-0000-4000-8000-000000000006',
                    role: next ? 'assistant' : 'user',
                    text: next
                      ? 'Полный ответ искусственного интеллекта'
                      : 'Очень длинный вопрос ученика: <script>window.__crmInjected = true</script>',
                    state: 'complete',
                    occurredAt: '2026-10-25T10:00:00Z',
                  },
                ]
              : category === 'projects'
                ? [
                    {
                      id: '20000000-0000-4000-8000-000000000003',
                      title: 'Полная учебная работа по электронике',
                      module: 'electronics',
                      status: 'active',
                      occurredAt: '2026-10-25T10:00:00Z',
                      updatedAt: '2026-10-26T10:00:00Z',
                      snapshotRevision: 3,
                      usage: { openCount: 7, activeSeconds: 180 },
                    },
                    ...(path.includes('/users/account/')
                      ? [
                          {
                            id: MODEL,
                            title: 'Корпус датчика',
                            module: 'three-d',
                            status: 'active',
                            occurredAt: '2026-10-25T10:00:00Z',
                            updatedAt: '2026-10-26T10:00:00Z',
                          },
                        ]
                      : []),
                  ]
                : [],
          next: category === 'messages' && !next ? 'crm-next' : null,
        });
      }
      if (path.endsWith('/projects/20000000-0000-4000-8000-000000000003/snapshot'))
        return route.fulfill({
          contentType: 'image/png',
          body: Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aAnsAAAAASUVORK5CYII=',
            'base64',
          ),
        });
      if (
        path === '/api/crm/v1/users/student/' + WORKSPACE + '/projects/' + OTHER &&
        !url.searchParams.has('classroomId')
      )
        return reply({
          projectId: OTHER,
          title: 'Мой робот',
          module: 'robotics',
          source: 'draft',
          revision: 4,
          updatedAt: '2026-10-28T09:00:00Z',
          document: { motors: 2 },
        });
      if (path.endsWith('/projects/' + OTHER) && url.searchParams.get('versionId') === OTHER)
        return reply({
          projectId: OTHER,
          title: 'Сохранённая работа ученика',
          module: 'three-d',
          revision: 2,
          source: 'saved_version',
          updatedAt: '2026-10-25T10:00:00Z',
          document: { ...createEmptyThreeDDocument(), nodes: [createThreeDNode('box', 'frozen')] },
        });
      if (path.endsWith('/projects/' + MODEL))
        return reply({
          projectId: MODEL,
          title: 'Корпус датчика',
          module: 'three-d',
          revision: 6,
          source: 'draft',
          updatedAt: '2026-10-26T10:00:00Z',
          document: { ...createEmptyThreeDDocument(), nodes: [createThreeDNode('box', 'housing')] },
        });
      if (path.includes('/projects/')) {
        const projectId = '20000000-0000-4000-8000-000000000003';
        return reply({
          projectId,
          title: 'Полная учебная работа по электронике',
          module: 'electronics',
          revision: 3,
          source: url.searchParams.has('versionId') ? 'saved_version' : 'draft',
          updatedAt: '2026-10-25T10:00:00Z',
          ...savedButtonCircuit(projectId, 3),
        });
      }
      return reply(
        url.searchParams.has('classroomId')
          ? {
              ...crmProfileFixture(kind),
              canEdit: false,
              canManageCapabilities: false,
              linkedIdentities: [],
            }
          : crmProfileFixture(kind),
      );
    }
    if (path === '/api/auth/me')
      return reply({
        authenticated: true,
        user: {
          id: account,
          email: 'admin@example.test',
          displayName: 'Администратор с длинным русским именем',
        },
        account: { id: account, email: 'admin@example.test', displayName: 'Администратор' },
        capabilities: [
          { capability: 'creator', state: 'verified' },
          { capability: 'platform_admin', state: 'verified' },
        ],
        workspaces: [
          { workspaceId: WORKSPACE, kind: 'personal', title: 'Личное пространство', role: 'owner' },
        ],
        activeWorkspace: { workspaceId: WORKSPACE, kind: 'personal' },
        navigation: { classes: false, classroomManagement: false, contentAuthoring: false },
        timeZone: 'Europe/Moscow',
      });
    if (path === '/api/auth/refresh') return reply({ error: { code: 'unauthorized' } }, 401);
    if (path === '/api/class-join/me') return reply({ authenticated: false });
    if (path === '/api/account/presentation')
      return reply({ motion: 'system', sidebar: 'expanded', revision: 0 });
    if (path === '/api/auth/max/status')
      return reply({
        linked: false,
        verifiedAt: null,
        firstAuthenticatedAt: null,
        promptDue: false,
        promptDismissedUntil: null,
        available: false,
      });
    if (path === '/api/admin/v1/logs/trend') {
      return reply({
        coverage: 'partial',
        from: '2026-10-25T08:00:00Z',
        to: '2026-10-25T23:10:00Z',
        points: [{ at: '2026-10-25T10:00:00Z', counts: { robotics: 2, ai: 3 } }],
      });
    }
    if (path === '/api/admin/v1/me') {
      accessCalls++;
      const permissions = [
        'administration.open',
        'administration.scopes.read',
        'administration.accounts.read',
        'administration.accounts.manage',
        'administration.organizations.read',
        'administration.security.read',
        'administration.audit.read',
        'administration.operations.read',
      ];
      const profile = {
        administrator: true,
        principalId: account,
        accountId: account,
        displayName: 'Администратор',
        activeWorkspaceId: WORKSPACE,
        scopes: [
          { kind: 'platform', id: null, title: 'ASA Lab', role: 'platform_admin', permissions },
          {
            kind: 'organization',
            id: SCHOOL,
            title: 'Школа с длинным названием для проверки области управления',
            role: 'school_admin',
            permissions,
          },
        ],
      };
      if (holdAccess)
        return new Promise<void>((done) =>
          accessQueue.push(async (status = 200) => {
            await reply(status === 200 ? profile : { error: { code: 'denied' } }, status);
            done();
          }),
        );
      return reply(profile);
    }
    if (path === '/api/admin/v1/dashboard') {
      const range = (url.searchParams.get('range') ?? '24h') as AdminProductDashboard['range'];
      const marker =
        account === ACCOUNT && url.searchParams.get('scopeKind') === 'platform' ? 8 : 42;
      const baseFixture = adminDashboardFixture(range, marker, empty);
      const custom =
        range === 'custom'
          ? adminDashboardDateBounds(
              url.searchParams.get('fromDate'),
              url.searchParams.get('toDate'),
              Date.parse('2026-11-01T01:00:00Z'),
            )
          : null;
      const fixture = custom
        ? {
            ...baseFixture,
            from: custom.from.toISOString(),
            to: custom.to.toISOString(),
            bucketSeconds: custom.bucketSeconds,
          }
        : baseFixture;
      const dashboard =
        marker === 8
          ? {
              ...fixture,
              aiUsage: {
                journalFrom: fixture.from,
                requests: empty ? 0 : 11,
                completed: empty ? 0 : 9,
                people: empty ? 0 : 4,
                points: empty ? [] : [{ at: fixture.from, requests: 11, completed: 9, people: 4 }],
              },
            }
          : fixture;
      if (holdDashboard)
        return new Promise<void>((done) =>
          dashboardQueue.push(async () => {
            await reply(dashboard);
            done();
          }),
        );
      return failDashboard
        ? reply({ error: { code: 'offline', message: 'Недоступно' } }, 503)
        : reply(dashboard);
    }
    if (/^\/api\/admin\/v1\/users\/(account|student)\/[^/]+\/history$/.test(path)) {
      const category = url.searchParams.get('category');
      const next = url.searchParams.has('cursor');
      return reply({
        coverage: 'retained',
        asOf: '2026-10-25T12:00:00.123456Z',
        next: next ? null : 'history-next',
        items: [
          {
            key: `${category}:${next ? 'second' : 'first'}`,
            id: next ? 'second' : 'first',
            occurredAt: '2026-10-24T12:00:00.000001Z',
            type:
              category === 'ai' ? 'ai' : category === 'publications' ? 'publication' : 'version',
            title:
              category === 'ai'
                ? null
                : 'Очень длинное название сохранённой учебной работы по электронике и программированию',
            projectId: '20000000-0000-4000-8000-000000000003',
            module: 'electronics',
            revision: 3,
            provider: 'ollama',
            requestedModel: 'long-model-name-for-responsive-layout:latest',
            model: null,
            inputTokens: null,
            outputTokens: '0',
            status: 'failed',
            errorCode: 'ai_ollama_timeout',
            durationMs: '15000',
          },
        ],
      });
    }
    if (path === '/api/admin/v1/users-export') {
      exportQueries.push(url.searchParams);
      return reply({
        count: 61,
        csv:
          '\uFEFF"Тип записи";"Имя"\r\n' +
          Array.from({ length: 61 }, (_, i) => `"Ученическое место";"Строка ${i}"`).join('\r\n'),
      });
    }
    if (path === '/api/admin/v1/users-filter-options')
      return reply({
        classes: [
          {
            id: '40000000-0000-4000-8000-000000000001',
            title: 'Очень длинное название учебного класса для фильтрации',
          },
        ],
        organizations: [{ id: SCHOOL, title: 'Организация цифровых лабораторий' }],
      });
    if (path === '/api/admin/v1/organization-class-bindings') {
      if (route.request().method() === 'PUT') {
        bound = !!route.request().postDataJSON().workspaceId;
        return reply({ ok: true });
      }
      return reply({
        classes: [
          {
            id: '40000000-0000-4000-8000-000000000001',
            title: 'Учебный класс цифровой лаборатории',
            workspaceId: bound ? SCHOOL : null,
          },
        ],
        organizations: [{ id: SCHOOL, title: 'Организация цифровых лабораторий' }],
      });
    }
    if (path === '/api/admin/v1/users') {
      catalogQueries.push(url.searchParams);
      if (!catalogMode) return reply(catalogPageFixture());
      const organization = url.searchParams.get('scopeKind') === 'organization';
      const shared = '20000000-0000-4000-8000-000000000002';
      const accountUser = catalogUserFixture(
        'account',
        shared,
        'Яков — длинное русское имя пользователя административного каталога',
      );
      const student = catalogUserFixture(
        'student',
        shared,
        'Анна — длинное имя ученицы цифровой лаборатории',
      );
      let items = url.searchParams.has('cursor')
        ? [
            catalogUserFixture(
              'student',
              '20000000-0000-4000-8000-000000000003',
              'Следующая ученица',
            ),
          ]
        : [accountUser, ...(organization && !(directoryMode && bound) ? [] : [student])];
      if (sample) {
        items = [
          'Яков Лебедев',
          'Анна Котова',
          'Ирина Семёнова',
          'Андрей Громов',
          'Мария Горина',
          'Ольга Миронова',
          'Софья Лукина',
          'Игорь Орлов',
          'Лев Ковалёв',
          'Галина Павлова',
          'Михаил Данилов',
          'Алиса Леонова',
        ].map((name, i) => {
          const learner = [1, 4, 6, 7, 9].includes(i);
          const user = catalogUserFixture(
            learner ? 'student' : 'account',
            shared.slice(0, -2) + String(i + 2).padStart(2, '0'),
            name,
          );
          const email =
            ['yakov', '', 'irina', 'gromov', '', 'olga', '', '', 'lev', '', 'danilov', 'alisa'][i] +
            '@example.test';
          return {
            ...user,
            lastActivityAt:
              i === 11
                ? null
                : new Date(Date.parse('2026-10-25T11:00:00Z') - i * i * 14320000).toISOString(),
            classTitle: learner ? ['Робототехника', 'Электроника', 'Моделирование'][i % 3]! : null,
            email: learner ? null : email,
            account: user.account ? { ...user.account, email } : null,
          };
        });
        if (url.searchParams.get('activity') === 'recent')
          items = items.filter((x) => x.lastActivityAt);
        if (url.searchParams.get('students') === 'exclude')
          items = items.filter((x) => x.kind !== 'student');
        if (url.searchParams.get('students') === 'only')
          items = items.filter((x) => x.kind === 'student');
      }
      const kind = url.searchParams.get('kind');
      if (kind === 'accounts') items = items.filter((item) => item.kind === 'account');
      if (kind === 'students') items = items.filter((item) => item.kind === 'student');
      if (url.searchParams.get('status') === 'inactive') items = [];
      const search = url.searchParams.get('search')?.toLowerCase();
      if (search)
        items = items.filter(
          (item) => item.displayName.toLowerCase().includes(search) || item.email?.includes(search),
        );
      const catalog = catalogPageFixture(
        items,
        sample || url.searchParams.has('cursor') || kind !== 'all' || organization || search
          ? null
          : 'fixture-next',
        organization && !directoryMode,
      );
      return reply(
        directoryMode
          ? {
              ...catalog,
              matchedCount: sample ? items.length : 61,
              items: catalog.items.map((item) => ({
                ...item,
                aiRequests: item.kind === 'account' ? 3 : 1,
                aiLastAt: '2026-10-25T10:00:00Z',
                aiInputTokens: '241',
                aiOutputTokens: '1265',
                classIds: [SCHOOL],
                acquisitionLatest: {
                  source: 'school',
                  medium: 'email',
                  campaign: 'autumn-2026',
                  observedAt: '2026-10-25T10:00:00Z',
                },
              })),
              analytics: {
                accounts: 31,
                students: 30,
                linkedRecords: 2,
                ageUnknown: 30,
                emailAbsent: 30,
                sourceUnknown: 60,
                activeInPeriod: sample ? items.filter((x) => x.lastActivityAt).length : 9,
                activeObserved: sample ? items.filter((x) => x.lastActivityAt).length : 12,
                aiRequests: 4,
                aiTokenCovered: 2,
                aiInputTokens: '90071992547409931234567890',
                aiOutputTokens: null,
                periodDays: Number(url.searchParams.get('days') ?? 30),
                roles: { learner: 30, creator: 10 },
                referrers: { unknown: 60, 'https://example.test': 1 },
                tools: { electronics: 12 },
                devices: { desktop: 12, unknown: 49 },
                ageGroups: { unknown: 30, '18–34': 31 },
                loginMethods: { password: 12 },
                registrationMethods: { password: 3, max: 1 },
                acquisition: {
                  retentionDays: 90,
                  status: 'collecting_current_document',
                  observedRecords: 2,
                  unknownRecords: 59,
                  observations: 2,
                  sources: { school: 2 },
                  mediums: { email: 2 },
                  campaigns: { 'autumn-2026': 2 },
                },
                daily: Array.from(
                  { length: Number(url.searchParams.get('days') ?? 30) },
                  (_, i) => ({
                    date: new Date(Date.UTC(2026, 6, 1 + i)).toISOString().slice(0, 10),
                    events: i,
                    registrations: 1,
                  }),
                ),
              },
            }
          : catalog,
      );
    }
    if (path.startsWith('/api/admin/v1/accounts/') && path.endsWith('/crm')) {
      const user = catalogUserFixture('account', '20000000-0000-4000-8000-000000000002');
      return reply({
        ...user.account,
        ...(sample ? { username: 'yakov' } : {}),
        email: 'profile@example.test',
        firstAuthenticatedAt: user.createdAt,
        organizations: [],
        sessions: [],
        activity: [],
        ipAddresses: [],
        notes: [],
        max: { linked: false, verifiedAt: null },
        moduleUsage: [],
      });
    }
    if (
      path === '/api/admin/v1/accounts' ||
      path === '/api/admin/v1/organizations' ||
      path === '/api/admin/v1/audit'
    )
      return reply({ items: [], next: null });
    return reply({ items: [], next: null });
  });
  return {
    directory: (people = false) => {
      sample = people;
      directoryMode = true;
      catalogMode = true;
    },
    exportQueries: () => exportQueries,
    catalog: (value: boolean) => {
      catalogMode = value;
    },
    catalogQueries: () => catalogQueries,
    crmConflict: (value: boolean) => {
      crmConflict = value;
    },
    holdAccess: (value: boolean) => {
      holdAccess = value;
    },
    accessCalls: () => accessCalls,
    releaseAccess: async (status = 200) => {
      const next = accessQueue.shift();
      if (!next) throw new Error('No pending access fixture');
      await next(status);
    },
    pendingAccess: () => accessQueue.length,
    holdDashboard: (value: boolean) => {
      holdDashboard = value;
    },
    pendingDashboard: () => dashboardQueue.length,
    releaseDashboard: async () => {
      const next = dashboardQueue.shift();
      if (!next) throw new Error('No pending dashboard fixture');
      await next();
    },
    account: (value: string) => {
      account = value;
    },
    error: (value: boolean) => {
      failDashboard = value;
    },
    empty: (value: boolean) => {
      empty = value;
    },
  };
}
const learning = (page: Page) =>
  page.getByRole('heading', { name: 'Учебные инструменты', exact: true });
async function noPageOverflow(page: Page) {
  const dimensions = await page.evaluate(() => ({
    page: {
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    },
    layout: [
      ...document.querySelectorAll(
        '.admin-page, .admin-dashboard, .admin-dashboard > *, .admin-dashboard-grid, .admin-chart-card, .admin-chart-canvas',
      ),
    ].map((element) => {
      const bounds = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        className: element.className,
        width: Math.round(bounds.width),
        right: Math.round(bounds.right),
        client: element.clientWidth,
        scroll: element.scrollWidth,
        minWidth: style.minWidth,
        overflowX: style.overflowX,
      };
    }),
  }));
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
    JSON.stringify(dimensions),
  ).toBe(true);
}

for (const width of [1440, 1024, 390, 320]) {
  test(`admin overview shows today's attendance and charts without scrolling at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await fixture(page);
    await page.goto('/#/admin');
    await expect(learning(page)).toBeVisible();
    await noPageOverflow(page);
    const attendance = page.getByRole('region', { name: 'Посещаемость за выбранный период' });
    await expect(attendance).toBeInViewport();
    await expect(page.getByText('Посещаемость сегодня', { exact: true })).toHaveCount(0);
    const overviewHeader = page.locator('.admin-dashboard-heading');
    await expect(overviewHeader.getByRole('heading', { level: 1 })).toContainText('Обзор');
    await expect(overviewHeader.getByRole('combobox', { name: 'Период дашборда' })).toBeVisible();
    await expect(
      attendance.getByRole('article').filter({ hasText: 'Входы по коду класса' }),
    ).toContainText('24');
    await expect(
      attendance.getByRole('article').filter({ hasText: 'Созданные ученические места' }),
    ).toContainText('32');
    await expect(page.locator('.admin-chart-card').first().getByRole('heading')).toHaveText(
      'Активные пользователи',
    );
    await expect(page.getByRole('heading', { name: 'Активные пользователи' })).toBeInViewport();
    await expect(page.getByRole('heading', { name: 'Новые пользователи и места' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Использование ИИ' })).toBeVisible();
    const usage = page.getByLabel('Использование ИИ за период');
    await expect(usage).toContainText('Запросы 11');
    await expect(usage).toContainText('Ответы 9');
    await expect(usage).toContainText('Пользователи 4');
    await expect(page.getByRole('combobox', { name: 'Период дашборда' })).toHaveValue('today');
    await expect(page.locator('.admin-range-interval')).toHaveText(
      '25.10.2026, 03:00 — 26.10.2026, 02:10 МСК',
    );
    const learningCard = page.locator('.admin-chart-card').filter({ has: learning(page) });
    const plot = learningCard.locator('.admin-chart-canvas');
    await expect
      .poll(() =>
        plot.evaluate((node) =>
          Math.abs(node.clientWidth - (node.querySelector('svg')?.viewBox.baseVal.width ?? 0)),
        ),
      )
      .toBeLessThanOrEqual(1);
    await expect(learningCard.locator('.admin-chart-time-label').first()).toHaveText('03:00');
    await expect(learningCard.locator('.admin-chart-time-label').last()).toHaveText('02:00');
    const timeAxes = await page.locator('.admin-chart-canvas:visible svg').evaluateAll((charts) =>
      charts.map((chart) => {
        const bounds = chart.getBoundingClientRect();
        return {
          left: bounds.left,
          right: bounds.right,
          labels: [...chart.querySelectorAll('.admin-chart-time-label')].map((label) => {
            const box = label.getBoundingClientRect();
            return { left: box.left, right: box.right, text: label.textContent };
          }),
        };
      }),
    );
    for (const axis of timeAxes) {
      expect(axis.labels.length).toBeGreaterThanOrEqual(2);
      for (const [index, label] of axis.labels.entries()) {
        expect(label.left, label.text ?? '').toBeGreaterThanOrEqual(axis.left);
        expect(label.right, label.text ?? '').toBeLessThanOrEqual(axis.right);
        if (index > 0)
          expect(label.left, `${axis.labels[index - 1]!.text} / ${label.text}`).toBeGreaterThan(
            axis.labels[index - 1]!.right,
          );
      }
    }
    await expect(learningCard.getByRole('button', { name: 'Scratch', exact: true })).toBeVisible();
    await expect(
      learningCard.getByRole('button', { name: 'Робототехника', exact: true }),
    ).toBeVisible();
    const chips = await learningCard.locator('.admin-chart-legend button').evaluateAll((buttons) =>
      buttons.map((button) => ({
        top: button.getBoundingClientRect().top,
        width: button.getBoundingClientRect().width,
      })),
    );
    expect(chips.every((chip) => chip.width < 150)).toBe(true);
    if (width >= 1440) {
      expect(new Set(chips.map((chip) => Math.round(chip.top))).size).toBe(1);
      const first = page.locator('.admin-chart-card').first();
      const title = await first.getByRole('heading').boundingBox();
      const controls = await first.getByRole('combobox').boundingBox();
      expect(
        Math.abs(title!.y + title!.height / 2 - controls!.y - controls!.height / 2),
      ).toBeLessThanOrEqual(4);
    }
    await expect(learningCard.getByRole('button', { name: 'Шахматы', exact: true })).toHaveCount(0);
    const games = page
      .locator('.admin-chart-card')
      .filter({ has: page.getByRole('heading', { name: 'Игры', exact: true }) });
    await expect(games.getByRole('button', { name: 'Шахматы', exact: true })).toBeVisible();
    expect(
      await page
        .locator('.admin-chart-canvas svg path')
        .evaluateAll((paths) =>
          paths.every((path) => /^#[0-9a-f]{6}$/.test(path.getAttribute('stroke') ?? '')),
        ),
    ).toBe(true);
    expect(
      await page
        .locator('.admin-chart-canvas, .admin-range-picker')
        .evaluateAll((nodes) => nodes.every((node) => node.scrollWidth <= node.clientWidth)),
    ).toBe(true);
    expect(
      await plot
        .locator('.admin-chart-time-label')
        .first()
        .evaluate((node) => parseFloat(getComputedStyle(node).fontSize)),
    ).toBeGreaterThanOrEqual(12);
    const errors = page.locator('.admin-chart-card').filter({
      has: page.getByRole('heading', { name: 'Ошибки по системам' }),
    });
    const errorPlot = errors.locator('.admin-chart-canvas');
    await expect(errorPlot).toBeVisible();
    const plotBefore = (await errorPlot.boundingBox())!;
    const header = errors.locator('header');
    const headerBefore = (await header.boundingBox())!;
    const cardBefore = (await errors.boundingBox())!;
    await errorPlot.hover({ position: { x: 48 + ((plotBefore.width - 96) * 10) / 23, y: 90 } });
    const readout = header.locator('.admin-chart-readout-content');
    await expect(readout).toContainText('13:00 — 25.10.2026, 14:00 МСК');
    await expect(readout).toContainText('Ошибки 5');
    await expect(readout).toContainText('Активные пользователи 27');
    const plotAfter = (await errorPlot.boundingBox())!;
    const headerAfter = (await header.boundingBox())!;
    const readoutBox = (await readout.boundingBox())!;
    expect(readoutBox.width).toBeGreaterThan(0);
    expect(readoutBox.x + readoutBox.width).toBeCloseTo(headerAfter.x + headerAfter.width, 0);
    expect(readoutBox.y + readoutBox.height).toBeLessThanOrEqual(plotAfter.y);
    expect(Math.abs(plotAfter.height - 191)).toBeLessThanOrEqual(1);
    expect(headerAfter.height).toBeCloseTo(headerBefore.height, 0);
    expect((await errors.boundingBox())!.height).toBeCloseTo(cardBefore.height, 0);
    const siblings = await header
      .locator(':scope > :not(.admin-chart-readout)')
      .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()));
    for (const box of siblings) {
      if (box.top < readoutBox.y + readoutBox.height && box.bottom > readoutBox.y)
        expect(box.right).toBeLessThanOrEqual(readoutBox.x);
    }
    await expect(page.getByText('Подсчёт по доступным записям', { exact: false })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'IP-адреса пользователей' })).toBeVisible();
    await expect(
      page.locator('.admin-dashboard-network article').filter({ hasText: 'Разные IP' }),
    ).toContainText('—');
    if (width === 1440 || width === 390)
      await page.screenshot({ path: `${evidence}/overview-${width}.png`, fullPage: true });
    if (width === 1440) {
      const users = page.locator('.admin-chart-card').first();
      await users.getByRole('button', { name: 'Как считается «Активные пользователи»' }).hover();
      await expect(users.getByText('В каждом интервале', { exact: false })).toBeVisible();
      await users.getByRole('combobox', { name: 'Показатель пользователей' }).selectOption('time');
      await users.locator('.admin-chart-canvas').press('ArrowRight');
      await expect(users.locator('.admin-chart-readout')).toContainText('Аккаунты 2');
      await games.getByRole('combobox', { name: 'Показатель «Игры»' }).selectOption('both');
      await expect(games.locator('svg path[stroke-dasharray]')).toHaveCount(2);
      const systemPicker = errors.getByLabel('Система в журнале ошибок');
      await systemPicker.click();
      await errors.getByRole('button', { name: 'ИИ', exact: true }).click();
      await expect(systemPicker).toContainText('ИИ');
      await expect(errors.locator('svg rect[fill]')).toHaveCount(1);
    }
    if (width === 390 || width === 320) {
      await page.getByRole('button', { name: 'Открыть меню', exact: true }).click();
      await expect(page.getByRole('dialog', { name: 'Основная навигация' })).toBeVisible();
    }
    const nav = page.locator('.portal-sidebar .portal-nav');
    expect(await nav.evaluate((node) => getComputedStyle(node).scrollbarWidth)).toBe('none');
    const last = page.locator('.portal-admin-subnav-item').last();
    await last.focus();
    await expect(last).toBeInViewport();
    await noPageOverflow(page);
  });
}

for (const width of [1440, 1024, 390, 320]) {
  test(`compact CRM directory and accessible account/student dialogs at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const f = await fixture(page);
    f.directory();
    await page.goto('/#/admin/users');
    const account = page.locator(`[data-actor-key="account:${OTHER}"]`);
    const student = page.locator(`[data-actor-key="student:${OTHER}"]`);
    await expect(account.locator('button.admin-user-row')).toBeInViewport();
    await expect(student.locator('button.admin-user-row')).toBeInViewport();
    await expect(
      page.locator('.cp-directory details:visible,.cp-directory select:visible,.cp-directory .crq'),
    ).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /Пользователи 61/ })).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Аналитика выбранных записей', exact: true }),
    ).toBeHidden();
    expect(
      await page.locator('.admin-user-list').evaluate((list) => getComputedStyle(list).maxHeight),
    ).toBe('none');
    await noPageOverflow(page);
    if (width === 1440 || width === 390)
      await page.screenshot({
        path: `${evidence}/crm-compact-directory-${width}.png`,
        fullPage: true,
      });
    for (const row of [account, student]) {
      const trigger = row.locator('button.admin-user-row');
      await trigger.click();
      const dialog = row.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('heading', { level: 2 })).toContainText(/Яков|Анна/);
      await expect(
        dialog.getByRole('button', { name: 'Закрыть карточку пользователя', exact: true }),
      ).toBeVisible();
      const dashboard = dialog.getByRole('region', { name: 'Обзор пользователя', exact: true });
      await expect(dashboard).toBeVisible();
      await expect(dashboard.getByRole('img')).toHaveCount(2);
      await expect(dashboard.locator('circle[tabindex="0"]')).toHaveCount(2);
      await dashboard.locator('circle[tabindex="0"]').first().focus();
      await page.keyboard.press('End');
      await expect(
        dashboard.locator('svg[role=img]').first().locator('circle').last(),
      ).toHaveAttribute('tabindex', '0');
      expect(
        await dashboard
          .locator('.crm-person-dates')
          .first()
          .evaluate((node) => parseFloat(getComputedStyle(node).fontSize)),
      ).toBeGreaterThanOrEqual(12);
      await expect(dashboard).toContainText('Сохранение проекта');
      if (width >= 1024) {
        const charts = dashboard.locator('.crm-person-chart');
        expect((await charts.nth(0).boundingBox())!.y).toBe((await charts.nth(1).boundingBox())!.y);
      }
      expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      await noPageOverflow(page);
      if (width === 1440 || width === 390)
        await page.screenshot({
          path: `${evidence}/crm-dialog-${row === account ? 'account' : 'student'}-${width}.png`,
          fullPage: true,
        });
      await dialog
        .getByRole(row === account ? 'tab' : 'button', { name: 'Профиль', exact: true })
        .click();
      await expect(dialog.getByRole('textbox', { name: 'Имя', exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
  });
}

for (const width of [1440, 1024, 390, 320]) {
  test(`full CRM profile actual AI transcript and project reader at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const f = await fixture(page);
    f.catalog(true);
    await page.goto('/#/admin/users');
    const account = page.locator('[data-actor-key="account:20000000-0000-4000-8000-000000000002"]');
    await account.locator('button.admin-user-row').click();
    await account.getByRole('tab', { name: 'Профиль', exact: true }).click();
    const card = account.getByRole('region', { name: 'Полная карточка пользователя', exact: true });
    await expect(card.getByRole('textbox', { name: 'Имя', exact: true })).toHaveValue(/Полное имя/);
    await expect(card.getByText('36 лет', { exact: true })).toBeVisible();
    await expect(account.getByRole('tab')).toHaveCount(9);
    await expect(account.getByRole('tab', { name: 'Классы', exact: true })).toBeVisible();
    await expect(card.getByRole('navigation', { name: 'Разделы CRM' })).toHaveCount(0);
    await card
      .getByRole('textbox', { name: 'Имя', exact: true })
      .fill('Изменённое полное имя пользователя');
    await card
      .getByRole('textbox', { name: 'Причина изменения', exact: true })
      .fill('Обращение пользователя');
    f.crmConflict(true);
    await card.getByRole('button', { name: 'Сохранить профиль', exact: true }).click();
    await expect(card.getByRole('alert')).toContainText('Данные уже изменились');
    await expect(card.getByRole('textbox', { name: 'Имя', exact: true })).toHaveValue(
      'Изменённое полное имя пользователя',
    );
    await noPageOverflow(page);
    if (width === 1440 || width === 390)
      await page.screenshot({ path: `${evidence}/crm-profile-${width}.png`, fullPage: true });
    await account.getByRole('tab', { name: 'Безопасность и доступ', exact: true }).click();
    await account.getByRole('button', { name: 'Вход', exact: true }).click();
    await expect(
      account.getByRole('button', { name: 'Назначить администратором', exact: true }),
    ).toBeVisible();
    await account.getByRole('button', { name: 'Роли', exact: true }).click();
    await expect(
      card.getByRole('region', { name: 'Смена электронной почты', exact: true }),
    ).toContainText('Ожидает подтверждения: new.long.pending.email.for.layout.review@example.test');
    await expect(
      card.getByRole('region', { name: 'Смена электронной почты', exact: true }),
    ).toContainText('Текущий адрес: profile@example.test');
    const responsibilities = account.getByRole('region', {
      name: 'Роли в организациях и классах',
      exact: true,
    });
    await responsibilities
      .getByRole('textbox', { name: 'Поиск организации или класса по названию', exact: true })
      .fill('Организация цифровых лабораторий');
    await responsibilities.getByRole('button', { name: 'Найти по названию', exact: true }).click();
    await responsibilities
      .getByRole('combobox', { name: 'Название области', exact: true })
      .selectOption(SCHOOL);
    await responsibilities.getByRole('button', { name: 'Загрузить доступ', exact: true }).click();
    await responsibilities
      .getByRole('combobox', { name: 'Роль', exact: true })
      .selectOption('educator');
    await responsibilities
      .getByRole('textbox', { name: 'Причина изменения', exact: true })
      .fill('Назначение ответственности');
    await responsibilities.getByRole('button', { name: 'Назначить', exact: true }).click();
    await expect(responsibilities.getByRole('status')).toContainText('Доступ сохранён');
    await noPageOverflow(page);
    if (width === 1440 || width === 390)
      await page.screenshot({ path: `${evidence}/crm-access-${width}.png`, fullPage: true });
    await account.getByRole('tab', { name: 'Классы', exact: true }).click();
    await account.getByRole('button', { name: /Программирование и робототехника/ }).click();
    await expect(account.getByText('Сохранён проект', { exact: false }).first()).toBeVisible();
    await noPageOverflow(page);
    if (width === 1440 || width === 390)
      await page.screenshot({ path: `${evidence}/crm-classes-${width}.png`, fullPage: true });
    await account.getByRole('button', { name: 'Просмотр проекта', exact: true }).click();
    const preview = page.getByRole('dialog', { name: 'Просмотр проекта', exact: true });
    await expect(preview).toContainText('Черновик 4');
    await expect(preview.getByRole('region', { name: 'Сохранённые данные проекта' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
    await account.getByRole('button', { name: 'Открыть учебный профиль и работы' }).click();
    const schoolProfile = account.getByRole('navigation', { name: 'Разделы CRM' });
    await expect(schoolProfile.getByRole('button', { name: 'Публикации и история' })).toBeVisible();
    await schoolProfile.getByRole('button', { name: 'Проекты', exact: true }).click();
    await expect(account.locator('.classroom-work-card')).toHaveCount(1);
    await noPageOverflow(page);
    await account.getByRole('tab', { name: 'Переписка с ИИ', exact: true }).click();
    await account.getByRole('button', { name: /Моя первая игра/ }).click();
    await expect(account.getByText('Сделай игру', { exact: true })).toBeVisible();
    if (width === 1440 || width === 390)
      await page.screenshot({ path: `${evidence}/crm-transcript-${width}.png`, fullPage: true });
    await account.getByRole('button', { name: 'Все сообщения', exact: true }).click();
    await expect(
      account.getByText('Очень длинный вопрос ученика:', { exact: false }),
    ).toBeVisible();
    await account.getByRole('button', { name: 'Ещё записи', exact: true }).click();
    await expect(
      account.getByText('Полный ответ искусственного интеллекта', { exact: true }),
    ).toBeVisible();
    expect(await page.evaluate(() => '__crmInjected' in window)).toBe(false);
    await noPageOverflow(page);
    await account.getByRole('tab', { name: 'Проекты', exact: true }).click();
    const project = account
      .locator('.classroom-work-card')
      .filter({ hasText: 'Полная учебная работа по электронике' });
    await expect(project.getByRole('img', { name: 'Электроника' })).toBeVisible();
    await expect(project.getByText('Открытий 7')).toBeVisible();
    await expect(project.getByText('Время 3 мин')).toBeVisible();
    await expect(project.locator('img')).toBeVisible();
    await expect
      .poll(() => project.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0);
    await noPageOverflow(page);
    await project.screenshot({ path: `${evidence}/crm-project-card-${width}.png` });
    const open = project.getByRole('button', { name: /^Предпросмотр работы / });
    await open.click();
    await expect(
      preview.getByRole('heading', { name: 'Полная учебная работа по электронике' }),
    ).toBeInViewport();
    const toolbar = preview
      .locator('.work-preview-head')
      .getByRole('toolbar', { name: 'Просмотр схемы' });
    await expect(toolbar.getByRole('button', { name: 'Перезапустить схему' })).toBeInViewport();
    await expect(toolbar.getByRole('button', { name: 'Остановить' })).toBeVisible();
    const board = preview.getByTestId('public-electronics-scene');
    await expect(board).toBeInViewport();
    await expect(preview.getByTestId('public-electronics-component')).toHaveCount(4);
    const input = preview.getByTestId('public-input-b');
    const brightness = async () =>
      Number(
        await preview
          .locator('[data-component-id="l"] [data-led-brightness]')
          .first()
          .getAttribute('data-led-brightness'),
      );
    await expect(input).toBeVisible();
    await input.focus();
    await page.keyboard.down('Space');
    try {
      await expect.poll(brightness).toBeGreaterThan(0);
      await preview.screenshot({ path: `${evidence}/crm-electronics-${width}.png` });
    } finally {
      await page.keyboard.up('Space');
    }
    await expect.poll(brightness).toBe(0);
    const fit = await board.getAttribute('viewBox');
    await board.hover();
    await page.mouse.wheel(0, -150);
    await expect(board).not.toHaveAttribute('viewBox', fit!);
    await toolbar.getByRole('button', { name: 'Код', exact: true }).click();
    await expect(preview.locator('code')).toContainText('void setup()');
    await expectFullCodePane(preview.locator('.public-electronics-code'));
    await page.keyboard.press('Escape');
    await expect(preview).toBeVisible();
    await expect(preview.locator('pre.crm-document')).toHaveCount(0);
    await preview
      .getByRole('button', { name: 'Полные данные проекта — только просмотр', exact: true })
      .click();
    await expect(preview.locator('pre.crm-document')).toContainText(
      'Полное сохранённое содержимое',
    );
    await page.keyboard.press('Escape');
    await expect(preview.locator('pre.crm-document')).toHaveCount(0);
    await expect(preview).toBeVisible();
    await expect(
      preview.getByRole('button', { name: /Опубликовать|Открыть в редакторе/ }),
    ).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
    await expect(open).toBeFocused();
    await expect
      .poll(() => page.workers().filter((w) => w.url().includes('simulation.worker')).length)
      .toBe(0);
    const model = account.getByRole('button', { name: 'Предпросмотр работы Корпус датчика' });
    await model.click();
    const scene = preview.getByTestId('three-d-presentation');
    await expect(scene.locator('canvas')).toBeInViewport();
    // The saved cube uses the editor's visible workplane. In a viewer only
    // the model should remain, with clear white space around it.
    const frame = PNG.sync.read(await scene.locator('canvas').screenshot());
    const rgb = (x: number, y: number) => {
      const offset = (Math.floor(y * frame.height) * frame.width + Math.floor(x * frame.width)) * 4;
      return [...frame.data.subarray(offset, offset + 3)];
    };
    expect(rgb(0.5, 0.5)).not.toEqual([255, 255, 255]);
    for (const x of [0.05, 0.95]) {
      for (const y of [0.05, 0.95]) expect(rgb(x, y)).toEqual([255, 255, 255]);
    }
    const start = await scene.getAttribute('data-camera-state');
    await scene.locator('canvas').press('ArrowRight');
    await expect(scene).not.toHaveAttribute('data-camera-state', start!);
    expect(await preview.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await preview.screenshot({ path: evidence + '/crm-model-' + width + '.png' });
    await preview.getByRole('button', { name: 'Закрыть', exact: true }).click();
    await expect(model).toBeFocused();
    await account.getByRole('tab', { name: 'Входы и действия', exact: true }).click();
    await expect(
      account.getByRole('heading', { name: 'Все входы и устройства', exact: true }),
    ).toBeVisible();
    await expect(account.getByRole('heading', { name: 'Все действия', exact: true })).toBeVisible();
    await noPageOverflow(page);
    await account.getByRole('tab', { name: 'Заметки', exact: true }).click();
    await expect(account.getByPlaceholder('Добавить внутренний комментарий')).toBeVisible();
    await noPageOverflow(page);
    await account
      .getByRole('button', { name: 'Закрыть карточку пользователя', exact: true })
      .click();
    const student = page.locator('[data-actor-key="student:20000000-0000-4000-8000-000000000002"]');
    await student.locator('button.admin-user-row').click();
    await student.getByRole('button', { name: 'Профиль', exact: true }).click();
    await expect(
      student
        .getByRole('region', { name: 'Полная карточка пользователя', exact: true })
        .getByText('11 лет', { exact: true }),
    ).toBeVisible();
    await student.getByRole('button', { name: 'Заметки', exact: true }).click();
    await expect(
      student.getByRole('region', { name: 'Учебные заметки', exact: true }),
    ).toContainText('Сохранённая учебная заметка');
    await student
      .getByRole('textbox', { name: 'Новая учебная заметка', exact: true })
      .fill('Проверенная учебная заметка');
    await student
      .getByRole('textbox', { name: 'Причина добавления', exact: true })
      .fill('Учебное наблюдение');
    await student.getByRole('button', { name: 'Добавить заметку', exact: true }).click();
    await student.getByRole('button', { name: 'Публикации и история', exact: true }).click();
    await expect(student.getByText('Сохранённая работа ученика', { exact: false })).toBeVisible();
    const savedVersion = student.getByRole('button', {
      name: 'Просмотр сохранённой версии',
      exact: true,
    });
    await savedVersion.click();
    await expect(preview).toContainText('Сохранённая версия 2');
    await expect(
      preview.getByRole('button', { name: 'Скачать документ JSON', exact: true }),
    ).toBeVisible();
    await expect(preview.locator('dialog.cp-info[open]')).toHaveCount(0);
    await expect(preview.locator('pre.crm-document')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(preview).toHaveCount(0);
    await expect(savedVersion).toBeFocused();
    await noPageOverflow(page);
    await student.getByRole('button', { name: 'Безопасность и доступ', exact: true }).click();
    await expect(
      student.getByRole('button', { name: 'Приостановить доступ ученика', exact: true }),
    ).toBeDisabled();
    await noPageOverflow(page);
    if (width === 1440 || width === 390)
      await page.screenshot({ path: `${evidence}/crm-seat-access-${width}.png`, fullPage: true });
    await student.getByRole('button', { name: 'Входы и действия', exact: true }).click();
    await expect(
      student.getByRole('heading', { name: 'Все входы и устройства', exact: true }),
    ).toBeVisible();
    await noPageOverflow(page);
  });
}

test('admin overview applies calendar dates to both analytics and errors', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await fixture(page);
  await page.goto('/#/admin');
  await expect(learning(page)).toBeVisible();
  const header = page.locator('.admin-dashboard-heading');
  await header.getByRole('button', { name: 'Даты', exact: true }).click();
  const form = header.getByRole('form', { name: 'Диапазон дат по Москве' });
  await form.getByLabel('С даты').fill('2026-10-25');
  await form.getByLabel('По дату включительно').fill('2026-10-26');
  const trend = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      url.pathname.endsWith('/logs/trend') &&
      url.searchParams.get('from') === '2026-10-24T21:00:00.000Z'
    );
  });
  const bounds = await form.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(320);
  await form.getByRole('button', { name: 'Показать' }).click();
  const params = new URL((await trend).url()).searchParams;
  expect(params.get('to')).toBe('2026-10-26T21:00:00.000Z');
  expect(params.get('bucketSeconds')).toBe('21600');
  await expect(header.locator('.admin-range-interval')).toHaveText('25.10.2026 — 26.10.2026 МСК');
  await expect(page.getByRole('heading', { name: 'Ошибки по системам' })).toBeVisible();
  await expect(
    page.getByText('Журнал за этот период может быть неполным.', { exact: false }),
  ).toBeVisible();
  await noPageOverflow(page);
});

test('admin overview keeps matching refresh charts, then shows clear error/retry/empty states', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const f = await fixture(page);
  await page.goto('/#/admin');
  await expect(learning(page)).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { chart: Element | null }).chart =
      document.querySelector('.admin-chart-card');
  });
  f.holdDashboard(true);
  await page.getByRole('button', { name: 'Обновить', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Пока показаны предыдущие данные');
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { chart: Element }).chart ===
        document.querySelector('.admin-chart-card'),
    ),
  ).toBe(true);
  await expect.poll(() => f.pendingDashboard()).toBe(1);
  f.holdDashboard(false);
  await f.releaseDashboard();
  f.error(true);
  await page.getByRole('button', { name: 'Обновить', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Показаны предыдущие данные');
  await expect(learning(page)).toBeVisible();
  await noPageOverflow(page);
  f.empty(true);
  f.error(false);
  await page.getByRole('button', { name: 'Обновить', exact: true }).click();
  await expect(page.locator('.admin-chart-empty').first()).toBeVisible();
  await noPageOverflow(page);
  // An actual range change has no matching previous data and must show loading/error.
  f.holdDashboard(true);
  await page.getByRole('combobox', { name: 'Период дашборда' }).selectOption('7d');
  await expect(page.getByText('Собираем реальные показатели', { exact: true })).toBeVisible();
  await expect(learning(page)).toHaveCount(0);
  await expect.poll(() => f.pendingDashboard()).toBe(1);
  await f.releaseDashboard();
  await expect(learning(page)).toBeVisible();
  f.error(true);
  f.holdDashboard(false);
  await page.getByRole('combobox', { name: 'Период дашборда' }).selectOption('1y');
  await expect(page.getByRole('alert')).toContainText('Дашборд не загрузился');
  f.error(false);
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect(learning(page)).toBeVisible();
  await noPageOverflow(page);
});

for (const status of [401, 403]) {
  test(`admin navigation preserves verified shell while rechecking and revokes on ${status}`, async ({
    page,
  }) => {
    const f = await fixture(page);
    await page.goto('/#/admin');
    await expect(learning(page)).toBeVisible();
    await page.evaluate(() => {
      (window as unknown as { sidebar: Element | null }).sidebar =
        document.querySelector('.portal-sidebar');
    });
    const calls = f.accessCalls();
    f.holdAccess(true);
    await page.evaluate(() => {
      window.location.hash = '/admin/users';
    });
    await expect.poll(() => f.accessCalls()).toBeGreaterThan(calls);
    await expect.poll(() => f.pendingAccess()).toBe(1);
    expect(
      await page.evaluate(
        () =>
          (window as unknown as { sidebar: Element }).sidebar ===
          document.querySelector('.portal-sidebar'),
      ),
    ).toBe(true);
    await expect(page.getByText('Проверяем права доступа', { exact: true })).toHaveCount(0);
    await expect(page.locator('.portal-admin-subnav-item').first()).toBeVisible();
    await f.releaseAccess(status);
    if (status === 403)
      await expect(
        page.getByRole('heading', { name: 'Нет административного доступа', exact: true }),
      ).toBeVisible();
    else await expect(page.locator('.portal-admin-subnav-item')).toHaveCount(0);
    await expect(page.locator('.admin-chart-card')).toHaveCount(0);
  });
}

test('late old-account grants never populate a new canonical identity', async ({ page }) => {
  const f = await fixture(page);
  await page.goto('/#/admin');
  await expect(learning(page)).toBeVisible();
  f.holdAccess(true);
  await page.evaluate(() => {
    window.location.hash = '/admin/users';
  });
  await expect.poll(() => f.pendingAccess()).toBe(1);
  f.account(OTHER);
  await page.evaluate(() => window.dispatchEvent(new Event('asa-account-verification-required')));
  await expect.poll(() => f.pendingAccess()).toBe(2);
  await expect(page.locator('.portal-admin-subnav-item')).toHaveCount(0);
  await f.releaseAccess();
  await expect(page.locator('.portal-admin-subnav-item')).toHaveCount(0);
  f.holdAccess(false);
  await f.releaseAccess();
  await expect(page.locator('.portal-admin-subnav-item').first()).toBeVisible();
  await page.evaluate(() => {
    window.location.hash = '/admin';
  });
  await expect(learning(page)).toBeVisible();
  await expect(page.locator('.admin-dashboard-kpis strong').first()).toHaveText('42');
});

test('scope change discards old refresh data and ignores its late dashboard response', async ({
  page,
}) => {
  const f = await fixture(page);
  await page.goto('/#/admin');
  await expect(learning(page)).toBeVisible();
  f.holdDashboard(true);
  await page.getByRole('button', { name: 'Обновить', exact: true }).click();
  await expect.poll(() => f.pendingDashboard()).toBe(1);
  await page.getByRole('combobox', { name: 'Область управления' }).selectOption({ index: 1 });
  await expect.poll(() => f.pendingDashboard()).toBe(2);
  await expect(learning(page)).toHaveCount(0);
  await f.releaseDashboard();
  await expect(learning(page)).toHaveCount(0);
  await f.releaseDashboard();
  await expect(learning(page)).toBeVisible();
  await expect(page.locator('.admin-dashboard-kpis strong').first()).toHaveText('42');
});

for (const width of [1440, 1024, 390, 320]) {
  test(`unified users catalog typed rows server filters pagination and layout at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const f = await fixture(page);
    f.catalog(true);
    await page.goto('/#/admin/users');
    const account = page.locator('[data-actor-key="account:20000000-0000-4000-8000-000000000002"]');
    const student = page.locator('[data-actor-key="student:20000000-0000-4000-8000-000000000002"]');
    await expect(account).toBeVisible();
    await expect(student).toBeVisible();
    await expect(student.getByRole('button')).toHaveCount(1);
    await expect(student).toContainText('Доступ выдан');
    await noPageOverflow(page);
    await student.locator('button.admin-user-row').click();
    await student.getByRole('button', { name: 'Публикации и история', exact: true }).click();
    const history = student.getByRole('region', { name: 'Сохранённая история ученика' });
    await expect(history.getByText('Сохранённая версия', { exact: false })).toBeVisible();
    await history.getByRole('button', { name: 'Публикации', exact: true }).click();
    await expect(history.getByText('Версия публикации', { exact: false })).toBeVisible();
    const aiRead = page.waitForRequest((request) => {
      const url = new URL(request.url());
      return (
        url.pathname === `/api/crm/v1/users/student/${OTHER}/detail` &&
        url.searchParams.get('category') === 'ai' &&
        url.searchParams.get('classroomId') === SCHOOL
      );
    });
    await history.getByRole('button', { name: 'Использование ИИ', exact: true }).click();
    await aiRead;
    await expect(history.getByText('вход: неизвестно', { exact: false })).toBeVisible();
    await expect(history.getByText('ai_ollama_timeout', { exact: false })).toBeVisible();
    await history.getByRole('button', { name: 'Показать ещё', exact: true }).click();
    await expect(history.getByRole('listitem')).toHaveCount(2);
    await expect(history.getByRole('button', { name: 'Показать ещё', exact: true })).toHaveCount(0);
    await student
      .getByRole('button', { name: 'Закрыть карточку пользователя', exact: true })
      .click();
    await page.getByRole('button', { name: 'Фильтры', exact: true }).click();
    await noPageOverflow(page);
    if (width === 1440 || width === 390)
      await page.screenshot({ path: `${evidence}/users-${width}.png`, fullPage: true });
    await page.getByRole('button', { name: 'Показать ещё', exact: true }).click();
    await expect(page.locator('.admin-user-list > *')).toHaveCount(3);
    expect(f.catalogQueries().at(-1)!.get('cursor')).toBe('fixture-next');
    await page.getByRole('button', { name: 'Сортировка', exact: true }).click();
    await page.getByRole('combobox', { name: 'Сортировка', exact: true }).selectOption('name');
    await expect.poll(() => f.catalogQueries().at(-1)!.get('sort')).toBe('name');
    expect(f.catalogQueries().at(-1)!.has('cursor')).toBe(false);
    await account.locator('button.admin-user-row').click();
    await expect(
      account.getByRole('tab', { name: 'Безопасность и доступ', exact: true }),
    ).toBeVisible();
    await account.getByRole('tab', { name: 'Публикации и история', exact: true }).click();
    await expect(
      account
        .getByRole('region', { name: 'История пользователя' })
        .getByText('Сохранённая версия', { exact: false }),
    ).toBeVisible();
    await noPageOverflow(page);
    if (width === 1440 || width === 390)
      await page.screenshot({ path: `${evidence}/account-history-${width}.png`, fullPage: true });
    await account
      .getByRole('button', { name: 'Закрыть карточку пользователя', exact: true })
      .click();
    await page.getByRole('button', { name: 'Основные', exact: true }).click();
    await page.getByRole('combobox', { name: 'Тип записи', exact: true }).selectOption('students');
    await expect(account).toHaveCount(0);
    await expect(student).toBeVisible();
    await page.getByRole('combobox', { name: 'Область управления' }).selectOption({ index: 1 });
    await expect(page.getByRole('status')).toContainText(
      'связь классов с организацией не подтверждена',
    );
    // A different administrative scope mounts a fresh, compact directory.
    await page.getByRole('button', { name: 'Фильтры', exact: true }).click();
    await expect(page.getByRole('combobox', { name: 'Тип записи', exact: true })).toHaveValue(
      'all',
    );
    await expect(account).toBeVisible();
    await expect(student).toHaveCount(0);
    await page.getByRole('combobox', { name: 'Тип записи', exact: true }).selectOption('students');
    await expect(
      page.getByText('Каталог ученических мест в этой области недоступен', { exact: true }),
    ).toBeVisible();
    await expect(account).toHaveCount(0);
    await expect(student).toHaveCount(0);
    await noPageOverflow(page);
  });
}

for (const width of [1440, 1024, 390, 320]) {
  test(`CRM filtered analytics full CSV and explicit organization binding at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const f = await fixture(page);
    f.directory();
    await page.goto('/#/admin/users');
    await expect(page.getByRole('heading', { name: /Пользователи 61/ })).toBeVisible();
    await page.getByRole('button', { name: 'Фильтры', exact: true }).click();
    await page
      .getByRole('combobox', { name: 'Возможность или роль', exact: true })
      .selectOption('learner');
    await expect.poll(() => f.catalogQueries().at(-1)?.get('role')).toBe('learner');
    await page.getByRole('button', { name: 'Профиль', exact: true }).click();
    await page.getByRole('combobox', { name: 'Возраст', exact: true }).selectOption('unknown');
    await expect.poll(() => f.catalogQueries().at(-1)?.get('age')).toBe('unknown');
    await page.getByRole('button', { name: 'Классы', exact: true }).click();
    await page.getByRole('button', { name: 'Найти значения фильтра', exact: true }).click();
    await page
      .getByRole('combobox', { name: 'Класс', exact: true })
      .selectOption('40000000-0000-4000-8000-000000000001');
    await expect
      .poll(() => f.catalogQueries().at(-1)?.get('classId'))
      .toBe('40000000-0000-4000-8000-000000000001');
    await page.getByRole('button', { name: 'Готово', exact: true }).click();
    const ready = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Скачать все результаты (CSV)', exact: true }).click();
    const download = await ready;
    const file = await download.path();
    expect(file).not.toBeNull();
    const csv = readFileSync(file!, 'utf8');
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('Строка 60');
    expect(csv.split('\r\n')).toHaveLength(62);
    expect(f.exportQueries().at(-1)?.get('classId')).toBe('40000000-0000-4000-8000-000000000001');
    await page.getByRole('button', { name: 'О пользователях', exact: true }).click();
    const stats = page.getByRole('button', { name: 'Статистика каталога', exact: true });
    await stats.click();
    const analytics = page.getByRole('region', {
      name: 'Аналитика выбранных записей',
      exact: true,
    });
    // A named section without an explicit role is exposed as a region.
    await expect(analytics).toBeVisible();
    await expect(analytics).toContainText('это не число уникальных людей');
    const events = analytics.getByRole('group', {
      name: 'Сохранённые события по дням UTC',
      exact: true,
    });
    const records = analytics.getByRole('group', {
      name: 'Создано аккаунтов и ученических мест по дням UTC',
      exact: true,
    });
    await expect(events).toBeVisible();
    await expect(records).toBeVisible();
    await expect(events.locator('circle')).toHaveCount(30);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Фильтры', exact: true }).click();
    await page.getByRole('button', { name: 'Основные', exact: true }).click();
    await page.getByRole('combobox', { name: 'Период', exact: true }).selectOption('90');
    await page.getByRole('button', { name: 'Готово', exact: true }).click();
    await page.getByRole('button', { name: 'О пользователях', exact: true }).click();
    if (await stats.isVisible()) await stats.click();
    await expect(events.locator('circle')).toHaveCount(90);
    await expect(records.locator('circle')).toHaveCount(90);
    await events.locator('circle').nth(10).focus();
    await expect(analytics.locator('.crm-analytics-chart-value').last()).toContainText('UTC: 10');
    await page.keyboard.press('Tab');
    await expect(analytics.locator('.crm-analytics-chart-value').last()).toContainText('UTC: 11');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Фильтры', exact: true }).click();
    await page.getByRole('button', { name: 'Основные', exact: true }).click();
    await page.getByRole('combobox', { name: 'Период', exact: true }).selectOption('7');
    await page.getByRole('button', { name: 'Готово', exact: true }).click();
    await page.getByRole('button', { name: 'О пользователях', exact: true }).click();
    if (await stats.isVisible()) await stats.click();
    await expect(events.locator('circle')).toHaveCount(7);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Фильтры', exact: true }).click();
    await page.getByRole('button', { name: 'Основные', exact: true }).click();
    await page.getByRole('combobox', { name: 'Период', exact: true }).selectOption('30');
    await page.getByRole('button', { name: 'Готово', exact: true }).click();
    await page.getByRole('button', { name: 'О пользователях', exact: true }).click();
    if (await stats.isVisible()) await stats.click();
    await expect(events.locator('circle')).toHaveCount(30);
    await analytics.getByText('Наблюдения источников и кампаний', { exact: true }).click();
    await expect(analytics).toContainText('Хранение: 90 дней');
    await page.keyboard.press('Escape');
    await expect(
      page.locator('.admin-user-list').getByText('Метки браузера за 90 дней:', { exact: false }),
    ).toHaveCount(0);
    await noPageOverflow(page);
    await page.screenshot({ path: `${evidence}/crm-directory-${width}.png`, fullPage: true });
    await page.goto('/#/admin/organizations');
    await page.getByText('Связь классов с организациями', { exact: true }).click();
    await page.getByRole('button', { name: 'Найти классы и организации', exact: true }).click();
    const manager = page.locator('.crm-directory-bindings');
    await manager
      .getByRole('combobox', { name: 'Класс', exact: true })
      .selectOption('40000000-0000-4000-8000-000000000001');
    await manager
      .getByRole('combobox', { name: 'Организация класса', exact: true })
      .selectOption(SCHOOL);
    await manager
      .getByRole('textbox', { name: 'Причина изменения', exact: true })
      .fill('Явное поручение владельца организации');
    await manager.getByRole('button', { name: 'Сохранить привязку', exact: true }).click();
    await expect(manager.getByRole('status')).toContainText('Привязка сохранена');
    await noPageOverflow(page);
    if (width === 1440 || width === 390)
      await page.screenshot({ path: `${evidence}/crm-binding-${width}.png`, fullPage: true });
    await page.goto('/#/admin/users');
    await page.getByRole('button', { name: 'Фильтры', exact: true }).click();
    await page.getByRole('combobox', { name: 'Область управления' }).selectOption({ index: 1 });
    const student = page.locator('[data-actor-key="student:20000000-0000-4000-8000-000000000002"]');
    await expect(student).toBeVisible();
    await expect(
      student.getByRole('button', { name: 'История проектов, публикаций и ИИ' }),
    ).toHaveCount(0);
    await student.locator('button.admin-user-row').click();
    await expect(student.locator('.crm-full-card')).toBeVisible();
    await student.getByRole('button', { name: 'Профиль', exact: true }).click();
    await expect(student.getByRole('textbox', { name: 'Имя', exact: true })).toBeDisabled();
    await expect(
      student.getByRole('button', { name: 'Публикации и история', exact: true }),
    ).toBeVisible();
    await student.getByRole('button', { name: 'Безопасность и доступ', exact: true }).click();
    await expect(
      student.getByRole('button', { name: 'Приостановить доступ ученика', exact: true }),
    ).toHaveCount(0);
    await expect(
      student.getByText('Изменение доступа недоступно.', { exact: false }),
    ).toBeVisible();
    await noPageOverflow(page);
  });
}

test('catalog CSV cancellation blocks a late download', async ({ page }) => {
  const f = await fixture(page);
  f.catalog(true);
  let finish!: () => Promise<void>;
  await page.route('**/api/admin/v1/users-export?*', async (route) => {
    await new Promise<void>((resolve) => {
      finish = async () => {
        resolve();
      };
    });
    await route.fulfill({ json: { csv: 'late', count: 1 } }).catch(() => {});
  });
  await page.goto('/#/admin/users');
  await page.getByRole('button', { name: 'Скачать все результаты (CSV)', exact: true }).click();
  await page.getByRole('button', { name: 'Отменить выгрузку', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Скачать все результаты (CSV)', exact: true }),
  ).toBeEnabled();
  let downloads = 0;
  page.on('download', () => {
    downloads++;
  });
  await expect.poll(() => typeof finish).toBe('function');
  await finish();
  await page.getByRole('button', { name: 'О пользователях', exact: true }).click();
  await expect(page.getByText('Максимум 10 000 строк', { exact: false })).toBeVisible();
  expect(downloads).toBe(0);
});

for (const width of [1440, 390]) {
  test(`AI report controls stay readable in light and dark themes at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const data = await fixture(page);
    data.directory();
    await page.goto('/#/admin/ai');
    const check = async (name: string) => {
      const button = page.getByRole('button', { name, exact: true });
      await expect(button).toBeVisible();
      const contrast = await button.evaluate((element) => {
        const { color, backgroundColor } = getComputedStyle(element);
        const luminance = (rgb: string) => {
          if (!/^rgb\(/.test(rgb)) throw new Error('Expected opaque button colors, got ' + rgb);
          return rgb.match(/\d+/g)!.reduce((sum, channel, index) => {
            const c = Number(channel) / 255;
            const linear = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            return sum + linear * [0.2126, 0.7152, 0.0722][index]!;
          }, 0);
        };
        const a = luminance(color),
          b = luminance(backgroundColor);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      });
      expect(contrast, name).toBeGreaterThanOrEqual(4.5);
      return button;
    };
    for (const colorScheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.mouse.move(1, 1);
      await expect(page.locator('.aia-plot')).toHaveCount(3);
      await check('7 дней');
      await check('Применить');
      const weekly = await check('Недельный отчёт UTC');
      await noPageOverflow(page);
      await page.screenshot({
        path: `${evidence}/ai-period-${colorScheme}-${width}.png`,
        fullPage: true,
      });
      const help = page.getByText('Как считаем', { exact: true });
      await help.press('Enter');
      await expect(page.getByText(/Один принятый запрос/)).toBeVisible();
      await help.press('Enter');
      await weekly.click();
      await expect(page.locator('.asa-ai-usage-cards')).toBeVisible();
      await page.mouse.move(1, 1);
      const back = await check('Вернуться к аналитике по Москве');
      await noPageOverflow(page);
      await back.click();
      await expect(page.locator('.aia-plot')).toHaveCount(3);
    }
  });

  test(`CRM request opens account and administrator-assisted recovery at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const f = await fixture(page);
    f.directory();
    await page.goto('/#/admin/ai');
    const feed = page.getByRole('region', { name: 'Журнал запросов ИИ' }).first();
    const batch = feed.getByRole('combobox', { name: 'Запросов на странице' });
    await expect(batch).toHaveValue('20');
    await batch.selectOption('150');
    await feed.getByRole('button', { name: /Моя первая игра/ }).click();
    await expect(feed.getByText('Сделай игру', { exact: true })).toBeVisible();
    await noPageOverflow(page);
    await feed.screenshot({ path: `${evidence}/crm-requests-${width}.png` });
    await feed.getByRole('button', { name: /game.html/ }).click();
    await expect(feed.locator('pre')).toContainText('Сцена 2');
    await feed.getByRole('button', { name: 'Запустить в изоляции' }).click();
    const src = feed
      .frameLocator('iframe[title="Предпросмотр game.html"]')
      .frameLocator('iframe[title="Приложение"]');
    await expect(src.locator('h1')).toHaveText('Версия 2');
    await noPageOverflow(page);
    const download = page.waitForEvent('download');
    await feed.getByRole('button', { name: 'Скачать оригинал' }).click();
    expect((await download).suggestedFilename()).toBe('game.html');
    await feed.getByRole('button', { name: 'Открыть карточку: Ирина Семёнова' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('tab', { name: 'Безопасность и доступ' }).click();
    const support = dialog.getByRole('region', { name: 'Восстановление и удаление' });
    await support.getByRole('button', { name: 'Создать ссылку восстановления' }).click();
    await expect(
      support.getByRole('button', { name: 'Создать ссылку восстановления' }),
    ).toBeEnabled();
    await support.scrollIntoViewIfNeeded();
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: `${evidence}/crm-support-${width}.png` });
    await support.getByLabel('Основание для журнала').fill('Контрольный пример');
    await support.getByLabel('Ваш пароль администратора').fill('fixture password');
    await support.getByRole('button', { name: 'Создать ссылку восстановления' }).click();
    const link = await support.getByLabel(/Ссылка видна один раз/).inputValue();
    expect(link).toBe('http://127.0.0.1:4612/?recover-account#' + 'x'.repeat(43));
    await page.goto(link);
    await expect(page.getByRole('heading', { name: 'Новый пароль' })).toBeVisible();
    await expect(page).toHaveURL('http://127.0.0.1:4612/');
    await page.getByLabel('Новый пароль', { exact: true }).fill('new fixture password');
    await page.getByLabel('Повторите пароль').fill('new fixture password');
    await page.getByRole('button', { name: 'Сохранить новый пароль' }).click();
    await expect(page.getByRole('heading', { name: 'Пароль изменён' })).toBeVisible();
    await page.route('**/api/auth/me', (route) =>
      route.fulfill({ json: { authenticated: false } }),
    );
    await page.getByRole('link', { name: 'Перейти ко входу' }).click();
    await expect(page.getByRole('heading', { name: 'Вход', exact: true })).toBeVisible();
  });
}

for (const width of [1440, 390]) {
  test(`people only directory search, filters and drill down at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const f = await fixture(page);
    f.directory(true);
    await page.goto('/#/admin/users');
    const list = page.locator('.admin-user-list');
    const rows = list.locator('.admin-user-row');
    await expect(rows).toHaveCount(12);
    await expect(page.locator('.cp-directory')).not.toContainText('Последние запросы');
    await expect(list).not.toContainText('Токены');
    await expect(
      page.locator('.cp-directory details:visible,.cp-directory select:visible'),
    ).toHaveCount(0);
    await noPageOverflow(page);
    await page.screenshot({ path: `${evidence}/crm-people-${width}.png` });
    await rows.first().click();
    const card = page.getByRole('dialog');
    await expect(
      card.getByRole('region', { name: 'Обзор пользователя' }).getByRole('img'),
    ).toHaveCount(2);
    await expect(card.getByText('Моя первая игра', { exact: true })).toBeVisible();
    await page.screenshot({ path: `${evidence}/crm-overview-${width}.png` });
    await card.getByRole('button', { name: 'Изменить период активности' }).click();
    await noPageOverflow(page);
    const changed = page.waitForRequest(
      (r) =>
        r.url().includes('/dashboard?') && r.url().includes('from=') && r.url().includes('to='),
    );
    await card.getByRole('button', { name: '7 дней', exact: true }).click();
    const range = new URL((await changed).url()).searchParams;
    expect(Date.parse(range.get('to')!) - Date.parse(range.get('from')!)).toBe(6 * 86400000);
    await expect(card.getByRole('button', { name: 'Изменить период активности' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(card.locator('.crm-person-chart').first().locator('circle')).toHaveCount(7);
    await card.getByRole('tab', { name: 'Классы' }).click();
    await card.getByRole('button', { name: /Программирование и робототехника/ }).click();
    await expect(card.getByText('Мой робот', { exact: true })).toBeVisible();
    await page.screenshot({ path: `${evidence}/crm-class-${width}.png` });
    await page.keyboard.press('Escape');
    const recent = page.getByRole('button', { name: 'Активны за 30 дн. 11', exact: true });
    await recent.click();
    await expect(rows).toHaveCount(11);
    await recent.click();
    await expect(rows).toHaveCount(12);
    await page.getByRole('button', { name: 'Без учеников', exact: true }).click();
    await expect(rows).toHaveCount(7);
    await page.getByLabel('Поиск пользователей').fill('irina@example.test');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('Ирина Семёнова');
    await noPageOverflow(page);
  });
}
