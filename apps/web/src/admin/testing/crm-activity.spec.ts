// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CrmRequests, PlatformCrm } from '../CrmRequests';
import { CrmClasses } from '../CrmClasses';
import { CrmUserCard } from '../CrmUserCard';
import { crmProfileFixture } from './crm-user.fixture';
import { crmApi, type CrmRequest } from '../crm-user-api';
const item: CrmRequest = {
  kind: 'account',
  id: 'req',
  targetId: 'a',
  name: 'Иван',
  classTitle: null,
  username: 'ivan',
  title: 'Игра на HTML',
  status: 'active',
  at: '2026-10-12T10:00:00Z',
  image: false,
  isPlatformAdmin: false,
  operation: 'chat',
  provider: 'ollama',
  model: 'test',
  actual: null,
  durationMs: 200,
  input: '13',
  output: null,
  error: null,
  state: 'succeeded',
};
let el: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
});
afterEach(async () => {
  await act(async () => root.unmount());
  el.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const click = (s: string) =>
  act(async () => {
    [...el.querySelectorAll('button')].find((e) => e.textContent?.includes(s))!.click();
  });
const ok = <T>(data: T) => ({ ok: true as const, status: 200, data });
it('loads 20 by default, opens one retained request safely and goes to the exact person and page', async () => {
  const requests = vi
    .spyOn(crmApi, 'requests')
    .mockResolvedValue(ok({ items: [item], next: 'next' }));
  const read = vi.spyOn(crmApi, 'readRequest').mockResolvedValue(
    ok({
      question: '<script>bad()</script>',
      answer: 'Ваша игра',
      files: [{ name: 'game.html', version: 2 }],
      imageReady: true,
    }),
  );
  const denied = vi.fn(),
    renderUser = vi.fn((row: CrmRequest) => row.targetId);
  await act(async () =>
    root.render(
      h(
        PlatformCrm.Provider,
        { value: { denied, renderUser } },
        h(CrmRequests, { from: '2026-10-01', to: '2026-10-12' }),
      ),
    ),
  );
  expect(requests.mock.calls[0]![0].get('limit')).toBe('20');
  expect(read).not.toHaveBeenCalled();
  await click('Игра на HTML');
  expect(el.textContent).toContain('Ваша игра');
  expect(el.querySelector('script')).toBeNull();
  const avatar = el.querySelector<HTMLImageElement>('.crq-person img.cp-avatar')!;
  expect(avatar.getAttribute('src')).toBe('/api/crm/v1/users/account/a/avatar');
  await act(async () => {
    avatar.dispatchEvent(new Event('error'));
  });
  expect(avatar.getAttribute('src')).toMatch(/^\/assets\/avatars\/default\/avatar-\d+\.webp$/);
  expect(el.querySelector('img[alt="Сохранённое изображение ИИ"]')?.getAttribute('src')).toBe(
    '/api/crm/v1/users/account/a/requests/req/image',
  );
  await click('Иван');
  expect(renderUser.mock.calls[0]?.[0]).toBe(item);
  await click('Закрыть');
  await click('Далее');
  expect(requests.mock.lastCall![0].get('cursor')).toBe('next');
  await act(async () => {
    const select = el.querySelector('select')!;
    select.value = '150';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(requests.mock.lastCall![0].get('limit')).toBe('150');
  expect(requests.mock.lastCall![0].has('cursor')).toBe(false);
});
it.each([false, true])(
  'uses the authorized student correspondence view (journal %s)',
  async (allowed) => {
    const profile = crmProfileFixture('student');
    vi.spyOn(crmApi, 'profile').mockResolvedValue(ok({ ...profile, canReadAiRequests: allowed }));
    const requests = vi.spyOn(crmApi, 'requests').mockResolvedValue(ok({ items: [], next: null }));
    const messages = vi.spyOn(crmApi, 'content').mockResolvedValue(ok({ items: [], next: null }));
    const denied = vi.fn();
    await act(async () =>
      root.render(
        h(CrmUserCard, {
          kind: 'student',
          targetId: profile.id,
          classroomId: 'class',
          pane: 'messages',
          onAccessDenied: denied,
        }),
      ),
    );
    expect(requests).toHaveBeenCalledTimes(allowed ? 1 : 0);
    if (allowed) {
      expect(requests.mock.calls[0]![0].get('target')).toBe(profile.id);
      expect(requests.mock.calls[0]![0].get('kind')).toBe('student');
      await click('Все сообщения');
    } else {
      expect(el.textContent).not.toContain('По запросам');
    }
    expect(messages).toHaveBeenCalledOnce();
    expect(messages.mock.calls[0]![1]).toBe('messages');
    expect(denied).not.toHaveBeenCalled();
  },
);
it('does not request the platform feed from teacher or organization contexts', async () => {
  const read = vi.spyOn(crmApi, 'requests');
  await act(async () =>
    root.render(h(CrmRequests, { subject: { kind: 'student', targetId: 'a' } })),
  );
  expect(read).not.toHaveBeenCalled();
});
it('shows separate class memberships, school work and exact seat instead of a linked personal account', async () => {
  const seat = vi.fn(() => 'Учебная карточка'),
    project = vi.fn(() => 'Прочитать проект');
  vi.spyOn(crmApi, 'classes').mockResolvedValue(
    ok({
      items: [
        {
          id: 'room',
          role: 'student',
          status: 'active',
          seatId: 'seat',
          name: 'Иван',
          access: 'active',
          projects: 2,
          requests: 3,
          title: 'Клуб',
          assignments: 1,
          actions: [],
          work: [
            {
              title: 'Светофор',
              personal: false,
              projectId: 'pr',
              submitted: true,
              at: item.at,
              module: 'electronics',
            },
          ],
        },
      ],
    }),
  );
  await act(async () =>
    root.render(
      h(CrmClasses, {
        subject: { kind: 'account', targetId: 'a' },
        denied: vi.fn(),
        seat,
        project,
      }),
    ),
  );
  await click('Клуб');
  expect(el.textContent).toContain('Светофор');
  await click('Открыть учебный профиль');
  const exact = { kind: 'student', targetId: 'seat' };
  expect(seat).toHaveBeenCalledWith(exact);
  expect(project).toHaveBeenCalledWith(exact, 'pr');
});
