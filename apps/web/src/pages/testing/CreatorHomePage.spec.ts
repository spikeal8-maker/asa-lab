// @vitest-environment jsdom

import { act, createElement, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersonalProgressSummaryV1 } from '@asa-lab/contracts';
import {
  api,
  type ApiResult,
  type ModuleSummary,
  type Project,
  type SessionPayload,
  type SeatAssignment,
} from '../../api';
import * as apiCall from '../../api-call';
import { CreatorHomePage } from '../CreatorHomePage';
import { QuickProjectCreation, useProjectScroll } from '../../creator-portal/QuickProjectCreation';
import { setTelemetryContext } from '../../telemetry-context';
import type { OwnProgressActor } from '../../creator-portal/personal-progress';
import { PortalHeader } from '../../components/PortalHeader';
import * as avatarSave from '../../components/use-avatar-save';
import { PresentationProvider } from '../../components/PresentationPreferences';
import {
  notifyProfileAvatarChanged,
  PROFILE_AVATAR_CHANGED_EVENT,
} from '../../creator-portal/default-avatars';
import { setPortalSessionKey } from '../../portal-requests';

vi.mock('../../creator-portal/HomePublicShelves', () => ({ HomePublicShelves: () => null }));
vi.mock('../../creator-portal/QuickProjectCreation', async (original) => {
  const actual = await original<typeof import('../../creator-portal/QuickProjectCreation')>();
  return { ...actual, useProjectScroll: vi.fn(() => vi.fn()) };
});
const actor = {
  kind: 'account',
  accountId: 'home-account',
  displayName: 'Ученик',
} satisfies OwnProgressActor;
const session: SessionPayload = {
  authenticated: true,
  user: { id: actor.accountId, displayName: actor.displayName, email: null },
  account: { id: actor.accountId, displayName: actor.displayName, email: null },
  capabilities: [],
  workspaces: [
    { workspaceId: 'personal', kind: 'personal', title: 'Моё пространство', role: 'owner' },
  ],
  activeWorkspace: { workspaceId: 'personal', kind: 'personal' },
  navigation: { classes: false, classroomManagement: false },
  timeZone: 'Europe/Moscow',
};
const success = <T>(data: T): ApiResult<T> => ({ ok: true, status: 200, data });
const failure: ApiResult<never> = {
  ok: false,
  status: 503,
  error: { code: 'unavailable', message: 'Ошибка запроса' },
};
const module3d: ModuleSummary = {
  moduleKey: 'three-d',
  moduleVersion: '1',
  displayName: '3D-моделирование',
  shortDescription: '',
  defaultProjectTitlePrefix: 'Модель',
  projectType: 'three-d',
  schemaVersion: 1,
  editorRoute: '',
  viewerRoute: '',
  safeModeSupported: true,
  availability: 'active',
  previewKind: 'scene',
  iconKey: 'three-d',
  categories: [],
  creatable: true,
};
const moduleCad: ModuleSummary = {
  ...module3d,
  moduleKey: 'cad',
  displayName: 'ASA-CAD',
  projectType: 'cad-document',
  schemaVersion: 4,
};
function availableCad() {
  vi.mocked(api.listProjectModules).mockResolvedValue(success({ items: [module3d, moduleCad] }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        product: 'ASA-CAD',
        cadDocumentSchemaVersion: 4,
        editorRoute: '/cad/projects/:projectId',
        host: { asaLabProjectCore: true },
      }),
    ),
  );
}
function project(title: string, moduleKey = 'electronics'): Project {
  return {
    id: title,
    title,
    moduleKey,
    scope: 'personal',
    classroomId: null,
    status: 'active',
    createdAt: '2026-11-12',
    updatedAt: '2026-11-12',
    preview: null,
    snapshotRevision: null,
    copiedFrom: {
      projectId: 'source',
      title: 'Длинное исходное название работы',
      author: 'Александра Константинопольская',
      at: '2026-11-12',
    },
  };
}
function progressSummary(): PersonalProgressSummaryV1 {
  return {
    scope: { kind: 'account', accountId: actor.accountId },
    asOf: '2026-11-12',
    availability: 'available',
    metrics: {
      everPublishedWorks: { availability: 'available', value: 0 },
      currentLikes: { availability: 'available', value: 0 },
      createdCopies: { availability: 'available', value: 0 },
      activePublicWorks: { availability: 'available', value: 0 },
    },
    coverage: {
      everPublishedWorks: {
        basis: 'confirmed_publication_revisions',
        completeness: 'complete',
        knownSince: null,
        limitations: [],
      },
      currentLikes: {
        basis: 'current_publication_likes',
        completeness: 'complete',
        knownSince: null,
        limitations: [],
      },
      createdCopies: {
        basis: 'durable_publication_copy_receipts',
        completeness: 'complete',
        knownSince: null,
        limitations: [],
      },
      activePublicWorks: {
        basis: 'current_catalog_visibility',
        completeness: 'complete',
        knownSince: null,
        limitations: [],
      },
    },
    personalRating: { availability: 'not_enabled', value: null },
    groups: { availability: 'available', items: [], hasMore: false, nextCursor: null },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}
let host: HTMLDivElement;
let root: Root;
let frames: string[];
const onCreated = vi.fn();
const onNavigate = vi.fn();
const onOpenProject = vi.fn();
const onAllProjects = vi.fn();
const onLoggedOut = vi.fn();
const reactTestGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
function ready(workspaceId = 'personal') {
  setTelemetryContext({ kind: 'account', accountId: actor.accountId, workspaceId }, true, 'home');
}
function Harness({ shell = false }: { shell?: boolean }) {
  useLayoutEffect(() => {
    frames.push(host.textContent ?? '');
  });
  const page = createElement(CreatorHomePage, {
    session,
    actor,
    onNavigate,
    onOpenProject,
    onAllProjects,
    onOpenWork: vi.fn(),
    onOpenCourse: vi.fn(),
  });
  return createElement(QuickProjectCreation, {
    contextKey: 'own-context',
    onCreated,
    children: shell
      ? createElement(PresentationProvider, {
          actor: actor.accountId,
          children: createElement(
            'div',
            { className: 'portal-shell' },
            createElement(PortalHeader, {
              session,
              progressActor: actor,
              active: 'home',
              canTeach: false,
              onNavigate,
              onSessionChanged: vi.fn(),
              onLoggedOut,
            }),
            page,
          ),
        })
      : page,
  });
}
async function render() {
  await act(async () => root.render(createElement(Harness)));
}
function section(key: string) {
  return host.querySelector(`[data-module="${key}"]`)!;
}
function createButton(key: string) {
  return section(key).querySelector<HTMLButtonElement>('.home-create-button')!;
}
async function startCadCreation(clicks = 1) {
  await act(async () => {
    for (let i = 0; i < clicks; i++) createButton('three-d').click();
    await vi.dynamicImportSettled();
  });
}
beforeEach(() => {
  reactTestGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  frames = [];
  ready();
  sessionStorage.clear();
  vi.clearAllMocks();
  vi.spyOn(apiCall, 'call').mockResolvedValue(success(progressSummary()));
  vi.spyOn(api, 'accountAvatar').mockResolvedValue(success({ avatarDataUrl: null }));
  vi.spyOn(api, 'listProjectModules').mockResolvedValue(success({ items: [module3d] }));
  vi.spyOn(api, 'listProjects').mockResolvedValue(success({ items: [] }));
  vi.spyOn(api, 'attendedAssignments').mockResolvedValue(success({ items: [] }));
  vi.spyOn(api, 'accountQuizzes').mockResolvedValue(success({ items: [] }));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setTelemetryContext(null, false, 'unknown');
  vi.restoreAllMocks();
  delete window.chooseAsaCadEditor;
  vi.unstubAllGlobals();
  reactTestGlobal.IS_REACT_ACT_ENVIRONMENT = false;
});

describe('Personal Home sections', () => {
  it('starts the real shell and empty Home with one summary and one avatar read, preserving Knowledge navigation', async () => {
    vi.mocked(apiCall.call).mockImplementation(async (path) =>
      success(
        path === '/api/account/presentation'
          ? { motion: 'system', sidebar: 'expanded', revision: 0 }
          : progressSummary(),
      ),
    );
    await act(async () => root.render(createElement(Harness, { shell: true })));
    expect(host.querySelector('.portal-header')).not.toBeNull();
    expect(host.querySelector('#portal-sidebar [data-testid="profile-metric-strip"]')).toBeNull();
    expect(
      host.querySelector('#portal-sidebar .portal-sidebar-metric-slot[data-state="empty"]'),
    ).not.toBeNull();
    expect(
      vi.mocked(apiCall.call).mock.calls.filter(([path]) => path === '/api/progress/rating'),
    ).toHaveLength(1);
    expect(host.querySelector('[data-testid="personal-rating-trigger"]')).toBeNull();
    expect(
      vi.mocked(apiCall.call).mock.calls.filter(([path]) => path === '/api/progress/summary'),
    ).toHaveLength(1);
    expect(api.accountAvatar).toHaveBeenCalledTimes(1);
    expect(host.querySelector('main')?.firstElementChild?.className).toBe('creator-module-feed');
    expect(host.querySelector('.access-personal-start')).toBeNull();
    const knowledge = host.querySelector<HTMLAnchorElement>(
      '.portal-header a[href="/#/knowledge"]',
    );
    expect(knowledge).not.toBeNull();
    await act(async () => knowledge!.click());
    expect(onNavigate).toHaveBeenCalledWith('knowledge');
    await act(async () => notifyProfileAvatarChanged('/updated-own-avatar.webp'));
    expect(
      host.querySelectorAll(
        '.portal-header img[src="/updated-own-avatar.webp"], #portal-sidebar img[src="/updated-own-avatar.webp"]',
      ).length,
    ).toBeGreaterThanOrEqual(2);
    expect(api.accountAvatar).toHaveBeenCalledTimes(1);
  });

  it.each([200, 503])(
    'retires the Header logout from previous grants without locking or clearing the next logout after late %i',
    async (status) => {
      setPortalSessionKey('header-logout-first-grants');
      vi.mocked(apiCall.call).mockRestore();
      const realCall = apiCall.call;
      vi.spyOn(apiCall, 'call').mockImplementation((path, init) =>
        path === '/api/auth/logout'
          ? realCall(path, init)
          : Promise.resolve(
              success(
                path === '/api/account/presentation'
                  ? { motion: 'system', sidebar: 'expanded', revision: 0 }
                  : progressSummary(),
              ),
            ),
      );
      const previous = deferred<Response>();
      const current = deferred<Response>();
      const transport = vi
        .spyOn(globalThis, 'fetch')
        .mockReturnValueOnce(previous.promise)
        .mockReturnValueOnce(current.promise);
      const logout = () => host.querySelector<HTMLButtonElement>('.portal-account-logout')!;
      try {
        await act(async () => root.render(createElement(Harness, { shell: true })));
        await act(async () => logout().click());
        expect(logout().disabled).toBe(true);
        expect(logout().textContent).toContain('Выходим…');
        expect(transport).toHaveBeenCalledTimes(1);
        await act(async () => setPortalSessionKey('header-logout-new-grants'));
        expect(logout().disabled).toBe(false);
        // Returning to the same grant value does not revive the retired request owner.
        await act(async () => setPortalSessionKey('header-logout-first-grants'));
        await act(async () => logout().click());
        expect(transport).toHaveBeenCalledTimes(2);
        expect(logout().disabled).toBe(true);
        await act(async () => previous.resolve(Response.json({ ok: true }, { status })));
        expect(onLoggedOut).not.toHaveBeenCalled();
        expect(logout().disabled).toBe(true);
        expect(logout().textContent).toContain('Выходим…');
        expect(host.textContent).not.toContain('сессия не завершена');
        expect(host.textContent).not.toContain('Не удалось выйти');
        await act(async () => current.resolve(Response.json({ ok: true })));
        expect(onLoggedOut).toHaveBeenCalledOnce();
        expect(logout().disabled).toBe(false);
      } finally {
        await act(async () => {
          previous.resolve(Response.json({}, { status: 503 }));
          current.resolve(Response.json({}, { status: 503 }));
        });
      }
    },
  );

  it('rejects a pending avatar save from previous grants while the same Account saves in its new session', async () => {
    setPortalSessionKey('avatar-save-first-grants');
    vi.mocked(apiCall.call).mockImplementation(async (path) =>
      success(
        path === '/api/account/presentation'
          ? { motion: 'system', sidebar: 'expanded', revision: 0 }
          : progressSummary(),
      ),
    );
    vi.mocked(api.accountAvatar)
      .mockResolvedValueOnce(success({ avatarDataUrl: '/initial-avatar.webp' }))
      .mockResolvedValue(success({ avatarDataUrl: '/current-session-avatar.webp' }));
    const previous = deferred<Awaited<ReturnType<typeof api.updateAccountAvatar>>>();
    const current = deferred<Awaited<ReturnType<typeof api.updateAccountAvatar>>>();
    const update = vi
      .spyOn(api, 'updateAccountAvatar')
      .mockReturnValueOnce(previous.promise)
      .mockReturnValueOnce(current.promise);
    const saved = vi.fn();
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    let saving!: ReturnType<typeof avatarSave.useAvatarSave>;
    const useAvatarSave = avatarSave.useAvatarSave;
    // Observe the actual Header hook and callback without replacing its implementation.
    vi.spyOn(avatarSave, 'useAvatarSave').mockImplementation((options) => {
      saving = useAvatarSave({
        ...options,
        onAccountSaved: (url) => {
          saved(url);
          options.onAccountSaved(url);
        },
      });
      return saving;
    });
    const imagesWith = (url: string) =>
      host.querySelectorAll(`.portal-header img[src="${url}"], #portal-sidebar img[src="${url}"]`);
    const avatarEvents = () =>
      dispatch.mock.calls
        .map(([event]) => event)
        .filter((event) => event.type === PROFILE_AVATAR_CHANGED_EVENT);

    await act(async () => root.render(createElement(Harness, { shell: true })));
    expect(api.accountAvatar).toHaveBeenCalledTimes(1);
    let previousSave!: Promise<boolean>;
    await act(async () => {
      previousSave = saving.save({ kind: 'account', dataUrl: '/previous-save.webp' });
    });
    expect(saving.saving).toBe(true);
    await act(async () => setPortalSessionKey('avatar-save-new-grants'));
    expect(api.accountAvatar).toHaveBeenCalledTimes(2);
    expect(imagesWith('/current-session-avatar.webp').length).toBeGreaterThanOrEqual(2);
    const savingAfterHandoff = saving.saving;
    let currentSave!: Promise<boolean>;
    await act(async () => {
      currentSave = saving.save({ kind: 'account', dataUrl: '/new-save.webp' });
    });

    await act(async () => previous.resolve(success({ avatarDataUrl: '/previous-save.webp' })));
    expect(saved).not.toHaveBeenCalled();
    expect(avatarEvents()).toHaveLength(0);
    expect(imagesWith('/previous-save.webp')).toHaveLength(0);
    expect(imagesWith('/current-session-avatar.webp').length).toBeGreaterThanOrEqual(2);
    expect(await previousSave).toBe(false);
    expect(savingAfterHandoff).toBe(false);
    expect(update).toHaveBeenCalledTimes(2);
    expect(saving.saving).toBe(true);

    await act(async () => current.resolve(success({ avatarDataUrl: '/new-save.webp' })));
    expect(await currentSave).toBe(true);
    expect(saved).toHaveBeenCalledExactlyOnceWith('/new-save.webp');
    expect(avatarEvents()).toHaveLength(1);
    expect(imagesWith('/new-save.webp').length).toBeGreaterThanOrEqual(2);
    expect(saving.saving).toBe(false);
    expect(saving.error).toBeNull();
    expect(api.accountAvatar).toHaveBeenCalledTimes(2);
  });

  it('renders completed module reads independently and keeps existing work when creation is unavailable', async () => {
    const pending = deferred<Awaited<ReturnType<typeof api.listProjects>>>();
    vi.mocked(api.listProjects).mockImplementation((options) =>
      options?.module === 'models'
        ? pending.promise
        : Promise.resolve(
            options?.module === 'electronics'
              ? success({ items: [project('Моя схема')] })
              : options?.module === 'blocks'
                ? failure
                : success({ items: [] }),
          ),
    );
    await render();
    expect(host.querySelectorAll('.creator-module-section')).toHaveLength(4);
    expect(section('electronics').textContent).toContain('Моя схема');
    expect(section('electronics').querySelector('.project-card-origin')?.textContent).toBe(
      'Копия работы «Длинное исходное название работы», автор Александра Константинопольская',
    );
    expect(createButton('electronics').disabled).toBe(true);
    expect(section('electronics').textContent).toContain('Сейчас недоступно');
    expect(section('three-d').textContent).toContain('Загружаем проекты');
    expect(section('blocks').textContent).toContain('Проекты этой среды сейчас не загрузились');
    expect(section('robotics').textContent).toContain('Пока нет программ');
    expect(vi.mocked(useProjectScroll).mock.lastCall?.[0]).toBe(false);
    await act(async () => pending.resolve(success({ items: [] })));
    expect(vi.mocked(useProjectScroll).mock.lastCall?.[0]).toBe(true);
    const before = vi.mocked(api.listProjects).mock.calls.length;
    vi.mocked(api.listProjects).mockResolvedValue(
      success({ items: [project('Загруженная программа', 'blocks')] }),
    );
    await act(async () =>
      section('blocks').querySelector<HTMLButtonElement>('.home-module-error button')!.click(),
    );
    expect(api.listProjects).toHaveBeenCalledTimes(before + 1);
    expect(vi.mocked(api.listProjects).mock.lastCall?.[0]?.module).toBe('blocks');
    expect(section('blocks').textContent).toContain('Загруженная программа');
    expect(section('electronics').textContent).toContain('Моя схема');
  });

  it('distinguishes a module-catalog error from confirmed unavailability and retains four useful entry points', async () => {
    vi.mocked(api.listProjectModules)
      .mockResolvedValueOnce(failure)
      .mockResolvedValueOnce(success({ items: [module3d] }));
    await render();
    expect(host.querySelectorAll('.creator-module-section')).toHaveLength(4);
    expect(host.querySelector('.access-personal-start')).toBeNull();
    expect(host.textContent).not.toContain('Открыть знания');
    expect(host.textContent).not.toContain('Открыть обучение');
    expect(host.textContent).not.toContain('Заданий для продолжения пока нет');
    for (const node of host.querySelectorAll('.home-module-availability'))
      expect(node.textContent).toBe('Не удалось проверить доступность среды.');
    expect(host.textContent).not.toContain('Сейчас недоступно');
    await act(async () =>
      host.querySelector<HTMLButtonElement>('.portal-create-notice button')!.click(),
    );
    expect(createButton('three-d').disabled).toBe(false);
    expect(section('electronics').textContent).toContain('Сейчас недоступно');
    await act(async () =>
      section('electronics').querySelector<HTMLButtonElement>('.home-module-all')!.click(),
    );
    expect(onAllProjects).toHaveBeenCalledWith('electronics');
  });

  it('waits for initial summary, actionable work and module availability before restoring scroll', async () => {
    const pendingSummary = deferred<ApiResult<PersonalProgressSummaryV1>>();
    const pendingWork = deferred<Awaited<ReturnType<typeof api.attendedAssignments>>>();
    const pendingModules = deferred<Awaited<ReturnType<typeof api.listProjectModules>>>();
    vi.mocked(apiCall.call).mockReturnValue(pendingSummary.promise);
    vi.mocked(api.attendedAssignments).mockReturnValue(pendingWork.promise);
    vi.mocked(api.listProjectModules).mockReturnValue(pendingModules.promise);
    await render();
    expect(vi.mocked(useProjectScroll).mock.lastCall?.[0]).toBe(false);
    expect(section('three-d').textContent).toContain('Пока нет моделей');
    await act(async () => pendingModules.resolve(success({ items: [module3d] })));
    await act(async () => pendingSummary.resolve(success(progressSummary())));
    expect(vi.mocked(useProjectScroll).mock.lastCall?.[0]).toBe(false);
    await act(async () => pendingWork.resolve(success({ items: [] })));
    expect(vi.mocked(useProjectScroll).mock.lastCall?.[0]).toBe(true);
  });

  it('links to a canonical quiz-only next action and keeps its load independent of project failure', async () => {
    vi.mocked(api.listProjects).mockResolvedValue(failure);
    vi.mocked(api.accountQuizzes).mockResolvedValue(
      success({
        items: [
          {
            assignmentId: 'quiz-only',
            title: 'Проверка цепи',
            status: 'open',
            attemptLimit: 2,
            attemptsUsed: 0,
            latestResult: null,
            canonicalState: { workflowState: 'not_started' },
          },
        ],
      } as Awaited<ReturnType<typeof api.accountQuizzes>> extends ApiResult<infer T> ? T : never),
    );
    await render();
    const link = host.querySelector<HTMLAnchorElement>('.personal-progress-next a')!;
    expect(link.textContent).toBe('Начать: Проверка цепи');
    expect(link.getAttribute('href')).toBe('/#/learning?assignment=quiz-only');
    expect(section('three-d').textContent).toContain('Проекты этой среды сейчас не загрузились');
  });

  it('links to a modern Direct quiz from assignments when the legacy quiz endpoint is empty, without starting work', async () => {
    vi.mocked(api.attendedAssignments).mockResolvedValue(
      success({
        items: [
          {
            id: 'modern-quiz',
            title: 'Современный тест',
            activityKind: 'quiz',
            activityRunId: 'modern-run',
            status: 'open',
            projectId: null,
            submittedAt: null,
            classroomTitle: 'Учебная группа',
            canonicalState: null,
          } as SeatAssignment & { classroomTitle: string },
        ],
      }),
    );
    const pendingProof = deferred<Awaited<ReturnType<typeof api.readQuizLearning>>>();
    const proof = vi.spyOn(api, 'readQuizLearning').mockReturnValue(pendingProof.promise);
    const projectStart = vi.spyOn(api, 'startLearningWork');
    const quizStart = vi.spyOn(api, 'startQuizLearning');
    await render();
    expect(api.accountQuizzes).toHaveBeenCalledTimes(1);
    expect(proof).toHaveBeenCalledExactlyOnceWith('modern-run');
    expect(host.querySelector('.personal-progress-next a')).toBeNull();
    expect(vi.mocked(useProjectScroll).mock.lastCall?.[0]).toBe(false);
    await act(async () =>
      pendingProof.resolve(
        success({
          participationId: 'part',
          attempt: null,
          title: 'Современный тест',
          instructions: null,
          canStart: true,
        }),
      ),
    );
    expect(vi.mocked(useProjectScroll).mock.lastCall?.[0]).toBe(true);
    const link = host.querySelector<HTMLAnchorElement>('.personal-progress-next a')!;
    expect(link.textContent).toBe('Начать: Современный тест');
    expect(link.getAttribute('href')).toBe('/#/learning?assignment=modern-quiz');
    expect(projectStart).not.toHaveBeenCalled();
    expect(quizStart).not.toHaveBeenCalled();
  });
});

describe('Home session and creation boundaries', () => {
  it('hides old private cards and retires late lists and next actions across same-ID logout/login', async () => {
    const pendingProjects = deferred<Awaited<ReturnType<typeof api.listProjects>>>();
    const pendingWork = deferred<Awaited<ReturnType<typeof api.attendedAssignments>>>();
    vi.mocked(api.listProjects).mockImplementation((options) =>
      options?.module === 'models'
        ? pendingProjects.promise
        : Promise.resolve(success({ items: [project('PREVIOUS CARD')] })),
    );
    vi.mocked(api.attendedAssignments)
      .mockReturnValueOnce(pendingWork.promise)
      .mockResolvedValue(success({ items: [] }));
    await render();
    expect(host.textContent).toContain('PREVIOUS CARD');
    vi.mocked(api.listProjects).mockResolvedValue(success({ items: [] }));
    frames.length = 0;
    await act(async () => {
      setTelemetryContext(null, false, 'home');
      root.render(createElement(Harness));
    });
    expect(host.textContent).not.toContain('PREVIOUS CARD');
    expect(frames.every((frame) => !frame.includes('PREVIOUS CARD'))).toBe(true);
    await act(async () => ready());
    await act(async () => {
      pendingProjects.resolve(success({ items: [project('LATE PRIVATE')] }));
      pendingWork.resolve(
        success({
          items: [
            {
              id: 'late',
              title: 'LATE ASSIGNMENT',
              status: 'open',
              projectId: 'late',
              submittedAt: null,
            } as SeatAssignment & { classroomTitle: string },
          ],
        }),
      );
    });
    expect(host.textContent).not.toMatch(/PREVIOUS CARD|LATE PRIVATE|LATE ASSIGNMENT/);
    expect(api.listProjects).toHaveBeenCalledTimes(8);
  });

  it('keeps QuickProjectCreation one-flight and reuses the same idempotency key after an uncertain response', async () => {
    const pending = deferred<Awaited<ReturnType<typeof api.createProject>>>();
    const create = vi
      .spyOn(api, 'createProject')
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(
        success({ project: project('Новая модель', 'three-d'), created: false }),
      );
    await render();
    await act(async () => {
      createButton('three-d').click();
      createButton('three-d').click();
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(createButton('three-d').disabled).toBe(true);
    await act(async () => pending.resolve({ ...failure, status: 0 }));
    await act(async () =>
      host.querySelector<HTMLButtonElement>('.portal-create-notice button')!.click(),
    );
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0]![0].idempotencyKey).toBe(create.mock.calls[1]![0].idempotencyKey);
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onCreated.mock.calls[0]![0].title).toBe('Новая модель');
    expect(sessionStorage.getItem('asa-pending-create:own-context')).toBeNull();
  });

  it('waits for the 3D chooser before creating and keeps the old screen on cancel or a failed deployment', async () => {
    availableCad();
    const create = vi.spyOn(api, 'createProject');
    const choice = deferred<string | null>();
    const picker = vi.fn().mockReturnValueOnce(choice.promise).mockResolvedValue('kompas');
    window.chooseAsaCadEditor = picker;
    await render();
    expect(picker).not.toHaveBeenCalled();
    await startCadCreation(2);
    expect(picker).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
    await act(async () => choice.resolve(null));
    expect(createButton('three-d').disabled).toBe(false);
    expect(host.querySelector('.portal-create-notice')).toBeNull();
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
    await startCadCreation();
    expect(host.querySelector('.portal-create-notice')?.textContent).toContain(
      'подключить ASA-CAD',
    );
    expect(create).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('asa-pending-create:own-context')).toBeNull();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('creates through Project Core and retries the same CAD request after a page reload', async () => {
    availableCad();
    const saved = project('Кронштейн', 'cad');
    const create = vi
      .spyOn(api, 'createProject')
      .mockResolvedValueOnce({ ...failure, status: 0 })
      .mockResolvedValueOnce(success({ project: saved, created: false }));
    const picker = vi.fn().mockResolvedValue('fusion');
    window.chooseAsaCadEditor = picker;
    await render();
    await startCadCreation();
    expect(create).toHaveBeenCalledExactlyOnceWith({
      scope: 'personal',
      module: 'cad',
      cadKind: 'part',
      cadEditor: 'fusion',
      automaticTitle: true,
      idempotencyKey: expect.any(String),
    });
    expect(onCreated).not.toHaveBeenCalled();
    await act(async () => root.render(null));
    await render();
    await act(async () =>
      host.querySelector<HTMLButtonElement>('.portal-create-notice button')!.click(),
    );
    expect(picker).toHaveBeenCalledOnce();
    expect(create.mock.calls[1]).toEqual(create.mock.calls[0]);
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(saved, 'fusion');
    expect(sessionStorage.getItem('asa-pending-create:own-context')).toBeNull();
  });

  it('does not send a create when the signed-in session changes while choosing', async () => {
    availableCad();
    const create = vi.spyOn(api, 'createProject');
    const choice = deferred<string>();
    window.chooseAsaCadEditor = () => choice.promise;
    await render();
    await startCadCreation();
    await act(async () => {
      setPortalSessionKey('other-cad-session');
      choice.resolve('kompas');
    });
    expect(create).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('keeps a single 3D creation entry and the CAD card destination without a classic catalogue entry', async () => {
    availableCad();
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
    vi.mocked(api.listProjectModules).mockResolvedValue(success({ items: [moduleCad] }));
    const saved = project('frame', 'cad');
    vi.mocked(api.listProjects).mockImplementation(async (options) =>
      success({ items: options?.module === 'models' ? [saved] : [] }),
    );
    window.chooseAsaCadEditor = vi.fn().mockResolvedValue({ kind: 'assembly', editor: 'kompas' });
    const create = vi
      .spyOn(api, 'createProject')
      .mockResolvedValue(success({ project: saved, created: true }));
    await act(async () => root.render(createElement(Harness, { shell: true })));
    expect(host.querySelectorAll('.portal-create-options button')).toHaveLength(1);
    expect(createButton('three-d').disabled).toBe(false);
    const links = Array.from(
      section('three-d').querySelectorAll<HTMLAnchorElement>('.project-card a'),
    );
    expect(links.length).toBeGreaterThan(0);
    for (const link of links)
      expect(link.getAttribute('href')).toBe('/cad/projects/frame?returnTo=%2Fhome');
    await startCadCreation();
    expect(create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        module: 'cad',
        cadKind: 'assembly',
        cadEditor: 'kompas',
      }),
    );
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(saved, 'kompas');
  });

  it('keeps both model formats on one shelf and routes only new work back to classic when pilot is off', async () => {
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
    vi.mocked(api.listProjectModules).mockResolvedValue(
      success({
        items: [module3d, { ...moduleCad, availability: 'disabled', creatable: false }],
      }),
    );
    const old = project('classic-work', 'three-d');
    const cad = project('saved-cad', 'cad');
    vi.mocked(api.listProjects).mockImplementation(async (options) =>
      success({ items: options?.module === 'models' ? [old, cad] : [] }),
    );
    const create = vi
      .spyOn(api, 'createProject')
      .mockResolvedValue(success({ project: old, created: true }));
    const picker = vi.fn();
    window.chooseAsaCadEditor = picker;
    await render();
    expect(api.listProjects).toHaveBeenCalledTimes(4);
    const shelf = section('three-d');
    expect(
      shelf.querySelector('a[href="/cad/projects/saved-cad?returnTo=%2Fhome"]'),
    ).not.toBeNull();
    expect(shelf.querySelector('a[href="/#/home/classic-work?module=three-d"]')).not.toBeNull();
    await act(async () => createButton('three-d').click());
    expect(picker).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ module: 'three-d' }));
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(old);
  });
});
