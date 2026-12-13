// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Project } from '../../api';
import { call } from '../../api-call';
import { publicProjectsApi } from '../../projects-public/api';
import { ProjectCard } from '../ProjectCard';
import { useHomeProjectActions } from '../useHomeProjectActions';

vi.mock('../../components/ClassroomSubmittedProjectPreview', () => ({
  FreeProjectPreview: () => createElement('div', null, 'Сохранённая версия'),
}));

vi.mock('../../api-call', async (original) => ({
  ...(await original<typeof import('../../api-call')>()),
  call: vi.fn(),
}));

const personal = {
  id: 'my-model',
  title: 'Домик',
  scope: 'personal',
  status: 'active',
  moduleKey: 'three-d',
  preview: null,
  snapshotRevision: null,
} as Project;
const editor = { href: '/#/editor', onNavigate: vi.fn() };
let host: HTMLDivElement, root: Root;
function Home({ project }: { project: Project }) {
  const actions = useHomeProjectActions(vi.fn());
  return createElement(
    'div',
    null,
    createElement(ProjectCard, {
      project,
      open: editor,
      timeLabel: '',
      footerLabel: '',
      menuItems: actions.menuItems(project),
    }),
    actions.dialogs,
  );
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(publicProjectsApi, 'publish');
  vi.spyOn(publicProjectsApi, 'status').mockResolvedValue({
    ok: true,
    status: 200,
    data: { publication: null, canPublish: true, reasonCode: null },
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
async function open(project: Project, readable = true) {
  vi.mocked(call).mockResolvedValue(
    readable
      ? {
          ok: true,
          status: 200,
          data: { projectId: project.id, moduleKey: project.moduleKey, revision: 1 },
        }
      : { ok: false, status: 403, error: { code: 'forbidden', message: 'Нет доступа' } },
  );
  await act(async () => root.render(createElement(Home, { project })));
  const cover = host.querySelector<HTMLButtonElement>('.project-cover-button')!;
  cover.focus();
  await act(async () => cover.click());
  expect(document.querySelector('.work-preview')).not.toBeNull();
  return cover;
}
const publishButton = () =>
  document.querySelector<HTMLButtonElement>('.own-preview-actions button[aria-haspopup="dialog"]');

it('moves from a personal preview into the same publication settings without a write or stacked dialogs', async () => {
  const cover = await open(personal);
  expect(publicProjectsApi.status).toHaveBeenCalledExactlyOnceWith(
    personal.id,
    expect.any(AbortSignal),
  );
  expect(publishButton()?.textContent).toBe('Опубликовать');
  await act(async () => publishButton()!.click());
  expect(document.querySelectorAll('[role=dialog]')).toHaveLength(1);
  expect(document.querySelector('.work-preview')).toBeNull();
  expect(document.querySelector('.project-publish-sheet h2')?.textContent).toBe(
    'Публикация проекта',
  );
  expect(publicProjectsApi.status).toHaveBeenCalledWith(personal.id);
  expect(publicProjectsApi.status).toHaveBeenCalledTimes(2);
  expect(vi.mocked(publicProjectsApi.status).mock.calls[0]?.[1]?.aborted).toBe(true);
  expect(publicProjectsApi.publish).not.toHaveBeenCalled();
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  });
  expect(document.activeElement).toBe(cover);
  expect(document.querySelector('[role=dialog]')).toBeNull();
});

it.each([
  { isLearningWork: true },
  { privateClassroomCopy: true as const },
  { status: 'archived' as const },
])('does not offer publication for protected or non-personal work %o', async (fields) => {
  await open({ ...personal, ...fields });
  expect(publishButton()).toBeNull();
  expect(publicProjectsApi.status).not.toHaveBeenCalled();
});

it('does not offer publication when permission to view was lost', async () => {
  await open(personal, false);
  expect(publishButton()).toBeNull();
  expect(publicProjectsApi.status).not.toHaveBeenCalled();
});

it.each([
  'classroom_safe_mode',
  'publication_forbidden',
  'learning_work_protected',
  'preview_required',
])('does not offer publishing when the server reports %s', async (reasonCode) => {
  vi.mocked(publicProjectsApi.status).mockResolvedValue({
    ok: true,
    status: 200,
    data: { canPublish: false, reasonCode, publication: null },
  });
  await open(personal);
  expect(publishButton()).toBeNull();
  expect(publicProjectsApi.publish).not.toHaveBeenCalled();
});

it.each(['personal' as const, 'classroom' as const])(
  'keeps approval separate for %s student projects',
  async (scope) => {
    vi.mocked(publicProjectsApi.status).mockResolvedValue({
      ok: true,
      status: 200,
      data: { canPublish: true, requiresApproval: true, reasonCode: null, publication: null },
    });
    await open({ ...personal, scope });
    expect(publishButton()?.textContent).toBe('Согласование публикации');
    expect(publicProjectsApi.publish).not.toHaveBeenCalled();
  },
);

it('offers no direct action for class projects outside a student review flow', async () => {
  await open({ ...personal, scope: 'classroom' });
  expect(publishButton()).toBeNull();
});

it('does not assume permission while status is pending or unavailable', async () => {
  let deny!: () => void;
  vi.mocked(publicProjectsApi.status).mockReturnValue(
    new Promise((resolve) => {
      deny = () =>
        resolve({ ok: false, status: 403, error: { code: 'forbidden', message: 'Нет доступа' } });
    }),
  );
  await open(personal);
  expect(publishButton()).toBeNull();
  await act(async () => deny());
  expect(publishButton()).toBeNull();
});

it('rechecks revoked rights on opening settings without sending the publication', async () => {
  await open(personal);
  vi.mocked(publicProjectsApi.status).mockResolvedValue({
    ok: true,
    status: 200,
    data: { canPublish: false, reasonCode: 'classroom_safe_mode', publication: null },
  });
  await act(async () => publishButton()!.click());
  expect(
    host.querySelector<HTMLButtonElement>('[data-testid="publication-publish"]')?.disabled,
  ).toBe(true);
  expect(publicProjectsApi.publish).not.toHaveBeenCalled();
});

it('lets the owner manage a live listing without offering a forbidden new publication', async () => {
  vi.mocked(publicProjectsApi.status).mockResolvedValue({
    ok: true,
    status: 200,
    data: {
      canPublish: false,
      reasonCode: 'publication_forbidden',
      publication: {
        publicationId: 'listing',
        revisionId: 'v1',
        revisionNo: 1,
        versionNo: 1,
        state: 'public',
        publicPath: null,
        publishedAt: '2026-12-01T10:00:00Z',
      },
    },
  });
  await open(personal);
  expect(publishButton()?.textContent).toBe('Управление публикацией');
  await act(async () => publishButton()!.click());
  expect(host.querySelector('[data-testid="publication-revoke"]')).not.toBeNull();
  expect(
    host.querySelector<HTMLButtonElement>('[data-testid="publication-publish"]')?.disabled,
  ).toBe(true);
});
