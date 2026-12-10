// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { StudioAssemblyDocument } from '@asa-lab/robotics/document';
import { StudioAssemblyInspector } from '../StudioAssemblyInspector';
import { createManipulatorConfig } from '../studio-arm-model.js';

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
