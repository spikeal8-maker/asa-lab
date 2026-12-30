// @vitest-environment jsdom
import { act, createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { it, expect, vi } from 'vitest';
import NumberMemory from './NumberMemory';

const { call, standings } = vi.hoisted(() => ({ call: vi.fn(), standings: vi.fn() }));
vi.mock('../api-call', () => ({
  call: async (path: string, init: RequestInit) => {
    if (path === '/api/games/memory/access')
      return { ok: true, data: { allowed: true, scopes: ['platform'] } };
    if (path.startsWith('/api/games/champions/memory?')) {
      standings();
      return { ok: true, data: { self: { alias: 'Игрок', avatarOnly: true }, leaders: [] } };
    }
    return call(path, init);
  },
}));

it('starts the exposure clock after delivery, hides digits on time and ignores a retired request', async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const click = async (label: string) =>
    act(async () => {
      const button = Array.from(host.querySelectorAll('button')).find(
        (node) => node.textContent === label,
      );
      expect(button).toBeDefined();
      button!.click();
    });
  const advance = async (ms: number) =>
    act(async () => {
      vi.advanceTimersByTime(ms);
    });
  const challenge = { ok: true, data: { number: '100', token: 'round' } };
  const delay = () => {
    let send!: (payload: unknown) => void;
    call.mockReturnValueOnce(
      new Promise((resolve) => {
        send = resolve;
      }),
    );
    return () => send(challenge);
  };
  vi.useFakeTimers();
  try {
    await act(async () =>
      root.render(
        createElement(StrictMode, null, createElement(NumberMemory, { back: () => undefined })),
      ),
    );
    const receive = delay();
    await click('На рекорд');
    await advance(4000);
    expect(host.querySelector('.nm-number')).toBeNull();
    await act(async () => receive());
    await advance(2999);
    expect(host.querySelector('.nm-number')?.textContent).toBe('100');
    await advance(1);
    expect(host.querySelector('.nm-number')).toBeNull();
    expect(host.querySelector('input')).toBe(document.activeElement);
    const allowed = (name: string) =>
      host
        .querySelector('input')!
        .dispatchEvent(new Event(name, { bubbles: true, cancelable: true }));
    expect(allowed('paste')).toBe(false);
    expect(allowed('drop')).toBe(false);
    await click('Завершить');
    const late = delay();
    await click('На рекорд');
    await click('Тренировка');
    await act(async () => late());
    expect(host.querySelector('.nm-meta')?.textContent).toContain('Тренировка');
    await click('Завершить');
    await advance(3100);
    expect(host.querySelector('input')).toBeNull();
    await click('Тренировка');
    await click('Я запомнил');
    expect(allowed('paste')).toBe(true);
    expect(call).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    host.remove();
  }
});

it('checks all 16 levels in 17 requests and reads the new standings only on demand', async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const click = async (label: string) =>
    act(async () => {
      const button = Array.from(host.querySelectorAll('button')).find(
        (b) => b.textContent === label,
      );
      expect(button?.disabled).toBe(false);
      button!.click();
    });
  const challenge = (n: number) => ({ number: '1'.repeat(n), token: 'level-' + n });
  call.mockReset().mockResolvedValueOnce({ ok: true, data: challenge(3) });
  standings.mockClear();
  try {
    await act(async () => root.render(createElement(NumberMemory, { back: () => undefined })));
    expect(standings).toHaveBeenCalledTimes(1);
    await click('На рекорд');
    for (let n = 3; n <= 18; n++) {
      if (n > 3) await click('Дальше · ' + n + (n < 5 ? ' цифры' : ' цифр'));
      await click('Я запомнил');
      for (let i = 0; i < n; i++) await click('1');
      expect(call).toHaveBeenCalledTimes(n - 2);
      call.mockResolvedValueOnce({
        ok: true,
        data: { correct: true, score: n, best: n, next: n < 18 ? challenge(n + 1) : undefined },
      });
      await click('✓');
      expect(JSON.parse(call.mock.lastCall![1].body)).toEqual({
        scope: 'platform',
        token: challenge(n).token,
        answer: challenge(n).number,
      });
    }
    expect(call).toHaveBeenCalledTimes(17);
    await click('К выбору режима');
    expect(host.querySelector('.nm-home')?.textContent).toContain('Личный рекорд · 18 цифр');
    expect(standings).toHaveBeenCalledTimes(1);
    const dialog = host.querySelector('dialog.gp-table')!;
    Object.assign(dialog, { showModal: vi.fn() });
    await click('Достижения');
    expect(standings).toHaveBeenCalledTimes(2);
    await click('Достижения');
    expect(standings).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
