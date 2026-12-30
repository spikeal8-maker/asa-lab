// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClassroomWorkCard } from './ClassroomWorkCard';
import { SchoolTimeProvider } from './school-time';

let host: HTMLUListElement;
let root: Root;
const preview = vi.fn();
const open = vi.fn();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('ul');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function render(overrides: Partial<ComponentProps<typeof ClassroomWorkCard>> = {}) {
  const card = createElement(ClassroomWorkCard, {
    projectId: 'p1',
    title: 'Ветряк',
    learner: 'Лев',
    classroom: '6 Б',
    moduleKey: 'electronics',
    moduleLabel: 'Электроника',
    status: createElement('span', null, 'По заданию'),
    createdAt: '2025-12-31T21:15:00Z',
    updatedAt: '2026-03-31T21:45:00Z',
    editor: { onOpen: open },
    onPreview: preview,
    ...overrides,
  });
  await act(async () => {
    root.render(createElement(SchoolTimeProvider, { timeZone: 'Europe/Moscow', children: card }));
  });
}

const metrics = () =>
  [...host.querySelectorAll('.classroom-work-card-details > span')].map((e) => e.textContent);

describe('classroom work cards', () => {
  it('keeps preview, status and class context distinct from the editor action', async () => {
    await render({ archived: true, refresh: 12 });
    const opener = host.querySelector<HTMLButtonElement>('.classroom-work-card-preview')!;
    const editor = host.querySelector<HTMLButtonElement>('button.classroom-work-card-editor')!;
    expect(opener.getAttribute('aria-label')).toBe('Предпросмотр работы Ветряк, Лев · 6 Б');
    expect(host.querySelector('.classroom-work-card-person')?.textContent).toBe('Лев · 6 Б');
    expect(
      opener.querySelector('.classroom-work-card-picture .classroom-work-card-meta')?.textContent,
    ).toBe('По заданиюАрхив');
    expect(opener.querySelector('img')?.getAttribute('src')).toBe(
      '/api/projects/p1/snapshot?refresh=12',
    );
    expect(opener.contains(editor)).toBe(false);
    expect(editor.getAttribute('aria-label')).toBe('Открыть в редакторе: Ветряк');
    expect(editor.textContent).toBe('В редактор');
    expect(editor.querySelector('span')?.title).toBe('Открыть в редакторе');
    await act(async () => editor.click());
    expect(open).toHaveBeenCalledTimes(1);
    expect(preview).not.toHaveBeenCalled();
    await act(async () => opener.click());
    await act(async () => host.querySelector('strong')!.click());
    expect(preview).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('shows the chosen class avatar, then the same seat fallback as the roster on failure', async () => {
    const avatarUrl = '/api/classrooms/c/participants/s/avatars/a/image';
    await render({ author: { seatId: 's', avatarKey: 'asa-avatar-08', avatarUrl } });
    const avatar = host.querySelector<HTMLImageElement>('.classroom-work-card-person img')!;
    expect(avatar.alt).toBe('');
    expect(avatar.getAttribute('loading')).toBe('lazy');
    expect(avatar.getAttribute('src')).toBe(avatarUrl);
    await act(async () => {
      avatar.dispatchEvent(new Event('error'));
    });
    expect(avatar.getAttribute('src')).toBe('/assets/avatars/default/avatar-08.webp');
    expect(host.querySelector('.classroom-work-card-person')?.textContent).toBe('Лев · 6 Б');
  });
  it('keeps the native editor link and an independent student preview on an absent snapshot', async () => {
    await render({
      classroom: undefined,
      revision: null,
      editor: { href: '#/projects/p1', onOpen: open },
    });
    expect(host.querySelector('.classroom-work-card-person')?.textContent).toBe('Лев');
    expect(host.querySelector('img')).toBeNull();
    expect(host.textContent).toContain('Без снимка');
    const link = host.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('#/projects/p1');
    await act(async () => link.click());
    expect(open).toHaveBeenCalledTimes(1);
    expect(preview).not.toHaveBeenCalled();
  });

  it('uses the school timezone for both dates and preserves zero and unknown usage', async () => {
    await render({ usage: { openCount: 0, activeSeconds: 0 } });
    expect(metrics()).toEqual(['Создан 1 янв.', 'Изменён 1 апр.', 'Открытий 0', 'Время 0 мин']);
    expect(host.querySelector('time')?.dateTime).toBe('2025-12-31T21:15:00Z');
    expect(host.querySelector('time')?.parentElement?.title).toContain('2026');
    expect(host.querySelector('[title="Открытия редактора автором"]')?.textContent).toBe(
      'Открытий 0',
    );
    expect(host.querySelector('[title="Активное время автора за все сеансы"]')?.textContent).toBe(
      'Время 0 мин',
    );
    await render({
      createdAt: undefined,
      updatedAt: 'bad',
      usage: { openCount: null, activeSeconds: null },
    });
    expect(metrics()).toEqual(['Создан —', 'Изменён —', 'Открытий —', 'Время —']);
    await render({ usage: { openCount: -1, activeSeconds: Number.NaN } });
    expect(metrics().slice(2)).toEqual(['Открытий —', 'Время —']);
  });

  it.each([
    [1, '<1 мин'],
    [60, '1 мин'],
    [3599, '59 мин'],
    [3600, '1 ч'],
    [7261, '2 ч 1 мин'],
  ] as const)('shows author activity for %i seconds', async (seconds, label) => {
    await render({ usage: { openCount: 12, activeSeconds: seconds } });
    expect(metrics().slice(2)).toEqual(['Открытий 12', 'Время ' + label]);
  });

  it('retains the CRM preview without adding an editor action', async () => {
    await render({
      editor: undefined,
      learner: undefined,
      classroom: undefined,
      status: undefined,
      archived: true,
      snapshotUrl: '/crm/snapshot',
    });
    expect(host.querySelector('.classroom-work-card-editor')).toBeNull();
    expect(
      host.querySelector('.classroom-work-card-title .classroom-work-card-meta')?.textContent,
    ).toBe('Архив');
    expect(host.querySelector('img')?.getAttribute('src')).toBe('/crm/snapshot');
    expect(host.querySelector('button')?.getAttribute('aria-label')).toBe(
      'Предпросмотр работы Ветряк',
    );
  });
});
