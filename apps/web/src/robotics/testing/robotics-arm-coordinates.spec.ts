// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { StudioAssemblyDocument } from '@asa-lab/robotics/document';
import { ROBOTICS_MODULE } from '@asa-lab/robotics';
import { StudioAssemblyInspector } from '../StudioAssemblyInspector';
import {
  createManipulatorConfig,
  createManipulatorModel,
  type ArmConfig,
} from '../studio-arm-model.js';

const display = vi.hoisted(() =>
  vi.fn<(id: string, config?: ArmConfig) => Promise<void>>().mockResolvedValue(undefined),
);
vi.mock('../studio-assembly-model', async (original) => ({
  ...(await original<typeof import('../studio-assembly-model')>()),
  StudioAssemblyViewport: class {
    display = display;
    dispose() {}
    fit() {}
    observeWheels() {}
    setOrbitTool() {}
    setActive() {}
  },
}));

function render(value: StudioAssemblyDocument) {
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(
    createElement(StudioAssemblyInspector, {
      active: true,
      value,
      onCommit: () => false,
    }),
  );
  return container;
}

it.each([
  ['arm-articulated', 'suction', 20, [-67, 71, -184]],
  ['arm-parallel', 'pen', -15, [56, 37, -208]],
] as const)(
  'shows signed tool coordinates for the saved %s pose in millimetres',
  (id, tool, angle, expected) => {
    const preset = createManipulatorConfig(id);
    const arm = {
      angles: [angle, ...preset.angles.slice(1)],
      tool,
      toolActive: false,
      gripper: preset.gripper,
    };
    const view = render({ version: 1, selected: id, arms: { [id]: arm } });
    const readout = view.querySelector('[aria-label="Инструмент от основания"]')!;
    expect(Array.from(readout.querySelectorAll('dt'), (node) => node.textContent)).toEqual([
      'X',
      'Y',
      'Z',
    ]);
    expect(Array.from(readout.querySelectorAll('dd'), (node) => Number(node.textContent))).toEqual(
      expected,
    );
    const metres = view
      .querySelector('canvas[data-tool-position]')!
      .getAttribute('data-tool-position')!
      .split(',')
      .map(Number);
    expect(metres.map((value) => Math.round(value * 1000))).toEqual(expected);
  },
);

it('omits manipulator coordinates for a rover', () => {
  const rover = render({ version: 1, selected: 'round', arms: {} });
  expect(
    rover.querySelector('[aria-label="Инструмент от основания"], [data-tool-position]'),
  ).toBeNull();
});

it('installs real arm options and restores their composition from a validated project', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const provider = ROBOTICS_MODULE.provider!;
  const project = provider.createEmptyProject();
  const preset = createManipulatorConfig('arm-articulated');
  let saved: StudioAssemblyDocument = {
    version: 1,
    selected: 'arm-articulated',
    arms: {
      'arm-articulated': {
        angles: preset.angles,
        tool: 'gripper',
        toolActive: false,
        gripper: preset.gripper,
      },
    },
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  function Inspector({ value }: { value: StudioAssemblyDocument }) {
    const [assembly, setAssembly] = useState(value);
    return createElement(StudioAssemblyInspector, {
      active: true,
      value: assembly,
      onCommit(next) {
        const result = provider.validate(
          JSON.parse(JSON.stringify({ ...project, studioAssembly: next })),
        );
        if (!result.ok || !result.payload.studioAssembly)
          throw new Error('Сборка не прошла проверку');
        saved = result.payload.studioAssembly;
        setAssembly(saved);
        return true;
      },
    });
  }
  async function click(selector: string, label: string) {
    const control = [...container.querySelectorAll<HTMLElement>(selector)].find(
      (element) => (element.getAttribute('aria-label') ?? element.textContent?.trim()) === label,
    )!;
    await act(async () => control.click());
  }
  const inventory = () => container.querySelector('[aria-label="Состав сборки"]')?.textContent;
  try {
    await act(async () => root.render(createElement(Inspector, { value: saved, key: 'initial' })));
    expect(container.querySelectorAll('input[type="checkbox"]:checked')).toHaveLength(0);
    await click('button', 'Сборка');
    expect(inventory()).toContain('Захват');
    expect(inventory()).toContain('Поворотно-наклонная кисть');
    await click('button', 'Присоска');
    await click('label:has(input[type="checkbox"])', 'Датчик расстояния');
    expect(inventory()).toContain('Присоска');
    expect(inventory()).toContain('Датчик расстояния');
    expect(inventory()).not.toContain('Захват');
    expect(display).toHaveBeenLastCalledWith(
      'arm-articulated',
      expect.objectContaining({
        tool: 'suction',
        sensors: expect.objectContaining({ distance: true, color: false }),
      }),
      undefined,
      undefined,
      false,
    );
    const assemblyModel = createManipulatorModel(
      { manipulator: display.mock.lastCall![1]! },
      { decorative: false },
    );
    expect(assemblyModel.group.getObjectByName('arm-suction-cup')).toBeDefined();
    expect(assemblyModel.group.getObjectByName('arm-finger-left')).toBeUndefined();
    expect(assemblyModel.group.getObjectByName('arm-sensor-distance')).toBeDefined();
    expect(assemblyModel.group.getObjectByName('arm-sensor-color')).toBeUndefined();

    const flat = saved.arms['arm-articulated']!;
    expect(flat).toMatchObject({ tool: 'suction', sensors: { distance: true } });
    expect(
      provider.validate({
        ...project,
        studioAssembly: {
          ...saved,
          arms: {
            'arm-articulated': { ...flat, sensors: { distance: 'yes' } },
          },
        },
      }).ok,
    ).toBe(false);
    expect(
      provider.validate({
        ...project,
        studioAssembly: {
          ...saved,
          arms: {
            'arm-articulated': { ...flat, sensors: { keyboard: true } },
          },
        },
      }).ok,
    ).toBe(false);

    await click('button', 'Показать или скрыть компоненты');
    expect(container.querySelector('#studio-assembly-library')).toHaveProperty('hidden', true);
    expect(container.querySelector('.studio-assembly-content')).toHaveProperty(
      'dataset.dock',
      'false',
    );
    await click('button', 'Показать или скрыть компоненты');
    expect(inventory()).toContain('Датчик расстояния');

    const reopened = provider.validate(
      JSON.parse(JSON.stringify({ ...project, studioAssembly: saved })),
    );
    if (!reopened.ok || !reopened.payload.studioAssembly) throw new Error('Сборка не открылась');
    expect(reopened.payload.world).toEqual(project.world);
    await act(async () =>
      root.render(
        createElement(Inspector, {
          value: reopened.payload.studioAssembly!,
          key: 'reopened',
        }),
      ),
    );
    await click('button', 'Сборка');
    expect(inventory()).toContain('Присоска');
    expect(inventory()).toContain('Датчик расстояния');
    await click('label:has(input[type="checkbox"])', 'Датчик расстояния');
    expect(inventory()).not.toContain('Датчик расстояния');
    expect(saved.arms['arm-articulated']).not.toHaveProperty('sensors');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
