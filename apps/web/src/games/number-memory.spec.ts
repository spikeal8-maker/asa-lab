// @vitest-environment jsdom
import { act, createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { it, expect, vi } from 'vitest';
import NumberMemory from './NumberMemory';

const call = vi.hoisted(() => vi.fn());
vi.mock('../api-call', () => ({ call }));
vi.mock('./Champions', () => ({
  useCircles: () => ({ ready: true, scope: 'platform' }),
  useScores: () => ({ reload: vi.fn() }),
  Period: () => null,
  Podium: () => null,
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
