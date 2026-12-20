// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  api,
  type ApiResult,
  type ModuleSummary,
  type Project,
  type ProjectVersion,
} from '../../api';
import { QuickProjectCreation } from '../../creator-portal/QuickProjectCreation';
import { MyProjectsPage } from '../../pages/MyProjectsPage';

const ok = <T>(data: T): ApiResult<T> => ({ ok: true, status: 200, data });
const classic: Project = {
  id: 'old',
  moduleKey: 'three-d',
  title: 'Старая работа',
  scope: 'personal',
  classroomId: null,
  status: 'active',
  createdAt: '2026-12-18',
  updatedAt: '2026-12-18',
  preview: null,
  copiedFrom: null,
  snapshotRevision: 3,
};
const cad: Project = {
  ...classic,
  id: 'new',
  title: 'Фланец',
  moduleKey: 'cad',
  snapshotRevision: 9,
};
const version: ProjectVersion = {
  id: 'saved',
  label: 'Основание',
  createdAt: '2026-12-20',
  versionNo: 1,
};
const classicModule: ModuleSummary = {
  moduleKey: 'three-d',
  moduleVersion: '1',
  displayName: '3D-моделирование',
  shortDescription: '',
  defaultProjectTitlePrefix: 'Модель',
  projectType: 'three-d-scene',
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
let host: HTMLDivElement;
let root: Root;
const onOpenProject = vi.fn();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  vi.stubGlobal('scrollTo', vi.fn());
  sessionStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  onOpenProject.mockClear();
  vi.spyOn(api, 'listProjects').mockResolvedValue(ok({ items: [classic, cad] }));
  vi.spyOn(api, 'myProjectFeedback').mockResolvedValue(ok({ items: {} }));
  vi.spyOn(api, 'listVersions').mockResolvedValue(ok({ versions: [] }));
  vi.spyOn(api, 'listProjectModules').mockResolvedValue(
    ok({
      items: [
        classicModule,
        {
          ...classicModule,
          moduleKey: 'cad',
          displayName: 'ASA-CAD',
          availability: 'disabled',
          creatable: false,
        },
      ],
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function showList() {
  await act(async () =>
    root.render(
      createElement(QuickProjectCreation, {
        contextKey: 'personal',
        onCreated: vi.fn(),
        children: createElement(MyProjectsPage, {
          view: { kind: 'my-projects', module: 'three-d' },
          onOpenProject,
          onView: vi.fn(),
        }),
      }),
    ),
  );
}

function card(project: Project) {
  const selector = 'summary[aria-label="Действия с проектом ' + project.title + '"]';
  return host.querySelector(selector)!.closest<HTMLElement>('[data-testid="project-card"]')!;
}
function button(label: string, node: HTMLElement = host) {
  return Array.from(node.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;
}
async function history(project: Project) {
  await act(async () => button('Журнал версий', card(project)).click());
}

it('opens both card types after a reload with the pilot off and preserves the server title and snapshot', async () => {
  const create = vi.spyOn(api, 'createProject');
  await showList();
  await act(async () => root.render(null));
  await showList();
  expect(api.listProjects).toHaveBeenCalledWith(
    expect.objectContaining({ scope: 'personal', module: 'models' }),
  );
  expect(host.querySelectorAll('[role="tab"][aria-selected="true"]')).toHaveLength(1);
  const model = card(cad);
  expect(model.querySelector('img')?.getAttribute('src')).toBe('/api/projects/new/snapshot?rev=9');
  expect(model.querySelector('.project-card-title')?.textContent).toBe('Фланец');
  expect(model.textContent).not.toMatch(/Публикация|Дублировать/);
  expect(model.querySelector('button[aria-haspopup="dialog"]')?.getAttribute('aria-label')).toBe(
    'Предпросмотр работы Фланец',
  );
  const link = model.querySelector<HTMLAnchorElement>('.project-card-title a')!;
  expect(link.getAttribute('href')).toBe('/cad/projects/new?returnTo=%2Fprojects');
  await act(async () => link.click());
  expect(onOpenProject).toHaveBeenLastCalledWith('new', 'cad');
  const previous = card(classic).querySelector<HTMLAnchorElement>('.project-card-title a')!;
  expect(previous.getAttribute('href')).toBe('/#/projects/old?module=three-d&filter=three-d');
  await act(async () => previous.click());
  expect(onOpenProject).toHaveBeenLastCalledWith('old', 'three-d');
  expect(create).not.toHaveBeenCalled();
});

it('creates a named checkpoint through Project Core and leaves the classic journal unchanged', async () => {
  const save = vi.spyOn(api, 'createCheckpoint').mockResolvedValue(ok({ version }));
  await showList();
  await history(classic);
  expect(button('Сохранить версию')).toBeUndefined();
  await act(async () => button('Готово').click());
  await history(cad);
  const name = host.querySelector<HTMLInputElement>('#cad-version-name')!;
  expect(name.labels?.[0]?.textContent).toBe('Название версии');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      name,
      ' Основание ',
    );
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    button('Сохранить версию').click();
    button('Сохранить версию')?.click();
  });
  expect(save).toHaveBeenCalledExactlyOnceWith('new', 'Основание');
  expect(host.querySelector('[role="dialog"] [role="status"]')?.textContent).toContain(
    'Версия сохранена',
  );
  expect(host.querySelector('.version-history-panel-list')?.textContent).toContain('Основание');
});

it('requires a fresh journal read after a lost checkpoint response', async () => {
  const save = vi
    .spyOn(api, 'createCheckpoint')
    .mockResolvedValue({ ok: false, status: 0, error: { code: 'offline', message: 'offline' } });
  await showList();
  await history(cad);
  await act(async () => button('Сохранить версию').click());
  expect(button('Сохранить версию').disabled).toBe(true);
  vi.mocked(api.listVersions).mockResolvedValue(ok({ versions: [version] }));
  await act(async () => button('Обновить список версий').click());
  expect(host.querySelector('.version-history-panel-list')?.textContent).toContain('Основание');
  expect(save).toHaveBeenCalledOnce();
});
