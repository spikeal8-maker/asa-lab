// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { StudioFittings } from '../StudioFittings';
import { fittingMounts } from '../studio-fitting-mounts';
import type { StudioRoverSettings } from '../studio-rover';

it('snaps a draft to a selected or nearest M3 guide, preserves height and accepts free placement', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const saved = vi.fn();
  function Editor() {
    const [settings, setSettings] = useState<StudioRoverSettings>({});
    const [selected, setSelected] = useState<string | null>(null);
    return createElement(StudioFittings, {
      model: 'user',
      settings,
      selected,
      disabled: false,
      onSelect: setSelected,
      onChange(next) {
        saved(next);
        setSettings(next);
      },
    });
  }
  const button = (text: string) =>
    Array.from(container.querySelectorAll('button')).find((button) => button.textContent === text)!;
  const guide = () => container.querySelector<HTMLSelectElement>('[aria-label="Отверстие шасси"]')!;
  const enter = (axis: number, value: string) => {
    const input = container.querySelectorAll('input')[axis];
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  try {
    act(() => root.render(createElement(Editor)));
    act(() => button('+ Добавить').click());
    expect(guide().options).toHaveLength(24);
    expect(guide().value).toBe('0');
    act(() => enter(1, '12.5'));
    act(() => enter(0, '18'));
    expect(guide().value).toBe('');
    act(() => button('К ближайшему').click());
    expect(guide().value).toBe('1');
    expect(saved).toHaveBeenCalledTimes(1);
    act(() => button('Применить').click());
    expect(saved.mock.lastCall?.[0].fittings[0]).toMatchObject({ x: 18.5, y: 12.5, z: 19.5 });
    act(() => {
      guide().value = '12';
      guide().dispatchEvent(new Event('change', { bubbles: true }));
    });
    act(() => button('Применить').click());
    expect(saved.mock.lastCall?.[0].fittings[0]).toMatchObject({ x: -40, y: 12.5, z: -52 });
    act(() => enter(2, '9.25'));
    act(() => button('Применить').click());
    expect(saved.mock.lastCall?.[0].fittings[0]).toMatchObject({ x: -40, y: 12.5, z: 9.25 });
    expect(guide().value).toBe('');
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it('stages the next fastener when all guides are occupied and commits only at a clear height', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const saved = vi.fn();
  const fittings = fittingMounts('round').map(({ x, z }, i) => ({
    id: 'm3-' + (i + 1),
    type: 'screw8' as const,
    x,
    y: 0,
    z,
  }));
  const click = (name: string) => {
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="' + name + '"]')!.click());
  };
  try {
    act(() =>
      root.render(
        createElement(StudioFittings, {
          model: 'round',
          settings: { fittings },
          selected: null,
          disabled: false,
          onSelect: vi.fn(),
          onChange: saved,
        }),
      ),
    );
    click('Добавить крепёж');
    expect(saved).not.toHaveBeenCalled();
    click('Отменить добавление');
    expect(saved).not.toHaveBeenCalled();
    click('Добавить крепёж');
    const guide = container.querySelector<HTMLSelectElement>('[aria-label="Отверстие шасси"]')!;
    const submit = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(submit.disabled).toBe(true);
    expect(guide.options[1].disabled).toBe(true);
    const height = container.querySelectorAll('input')[1];
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(height, '12');
      height.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(guide.options[1].disabled).toBe(false);
    act(() => {
      guide.value = '0';
      guide.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(saved).not.toHaveBeenCalled();
    act(() => submit.click());
    expect(saved.mock.lastCall?.[0].fittings[47]).toMatchObject({
      id: 'm3-48',
      x: -44,
      y: 12,
      z: -49,
    });
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
