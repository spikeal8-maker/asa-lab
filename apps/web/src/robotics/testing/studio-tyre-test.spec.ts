// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import {
  assemblyCalibration,
  createStudioRoboticsProject,
  drivePoint,
  parseRoboticsProject,
  parseStudioAssembly,
  studioRobotGeometry,
  tyrePoint,
  type StudioAssemblyDocument,
  type StudioDriveCalibration,
} from '@asa-lab/robotics/document';
import { createSpatialPhysics } from '@asa-lab/robotics/runtime';
import { MotorSettings } from '../StudioDriveCalibration';
import { assemblyPoint } from '../studio-calibration';
import { readRoverFile, roverFile, tuneAssembly } from '../studio-garage';
import { createStudioEmptyField, setRoboticsPhysicsMode } from '../world';

const field = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
const base = createStudioRoboticsProject(field);
const legacy: StudioDriveCalibration = {
  motor: 'studio',
  forceLimitN: 2,
  radialNPerMm: 15,
  surfaces: { wood: { grip: 0.81, rolling: 0.02 } },
};

it.each(['user', 'round'] as const)(
  'uses the saved %s contact stiffness for each floor in 3D',
  (model) => {
    const profile = {
      ...legacy,
      surfaces: {
        ...legacy.surfaces,
        smooth: { radialNPerMm: 30 },
        carpet: { grip: 0, radialNPerMm: 8 },
      },
    };
    const draft = tuneAssembly({ ...base.studioAssembly!, selected: model }, model, profile);
    const reopened = parseRoboticsProject(
      JSON.parse(
        JSON.stringify({
          ...base,
          studioAssembly: draft,
          world: { ...field, robot: studioRobotGeometry(draft) },
        }),
      ),
    );
    if (!reopened.ok) throw Error(reopened.message);
    const assembly = reopened.project.studioAssembly!;
    const file = readRoverFile(roverFile(model, assembly.rovers?.[model]));
    expect(file.settings.calibration).toEqual(profile);
    for (const [surface, k] of [
      ['wood', 15],
      ['smooth', 30],
      ['carpet', 8],
    ] as const) {
      const world = {
        ...field,
        robot: reopened.project.world.robot,
        field: { ...field.field, surface },
      };
      const point = assemblyPoint(assembly, field.physics, surface)!;
      expect(point.radialNPerMm).toBe(k);
      expect(point.forceLimitN).toBe(2);
      const sim = createSpatialPhysics(world, model, false, undefined, point);
      for (let i = 0; i < 100; i++) sim.step(0, 0);
      const wheel = sim.read().drive!.left;
      expect(wheel.loadN).toBeGreaterThan(0);
      expect(wheel.compressionMeters! * 1000 * k).toBeCloseTo(wheel.loadN!, 2);
    }
    expect(tyrePoint(model, 'carpet', field.physics, profile)).toEqual({ grip: 0, rolling: 0.05 });
    const altered = { ...field.physics, tireFrictionCoefficient: 0.7 };
    expect(tyrePoint(model, 'smooth', altered, profile)).toEqual(
      tyrePoint(model, 'smooth', altered),
    );
    expect(
      drivePoint(model, profile, { ...altered, driveMode: 'ideal' }, 'smooth', 6),
    ).toBeUndefined();
  },
);

it.each([
  {},
  { radialNPerMm: 1.99 },
  { radialNPerMm: 100.1 },
  { radialNPerMm: Infinity },
  { radialNPerMm: '10' },
  { radialNPerMm: 10, grip: -1 },
  { rolling: 0.22 },
  { radialNPerMm: 8, extra: 2 },
])('rejects malformed or out-of-range surface measurements %j', (wood) => {
  const settings = { calibration: { motor: 'kit', surfaces: { wood } } };
  expect(() =>
    parseStudioAssembly({ version: 1, selected: 'user', arms: {}, rovers: { user: settings } }),
  ).toThrow();
  expect(() =>
    readRoverFile(JSON.stringify({ format: 'asa-lab-rover-v1', model: 'user', settings })),
  ).toThrow();
});

function editor() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  let assembly: StudioAssemblyDocument = tuneAssembly(
    { ...base.studioAssembly!, selected: 'user' },
    'user',
    legacy,
  );
  const render = () =>
    act(() =>
      root.render(
        createElement(MotorSettings, {
          assembly,
          model: 'user',
          drive: field.physics,
          surface: 'wood',
          onDrive: () => false,
          onAssembly(value) {
            assembly = parseStudioAssembly(value);
            return true;
          },
        }),
      ),
    );
  render();
  const apply = host.querySelector<HTMLButtonElement>('.studio-tyre-test button')!;
  return {
    apply,
    enter(label: string, value: string) {
      const field = host.querySelector<HTMLInputElement>('[aria-label="' + label + '"]')!;
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          field,
          value,
        );
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    },
    save() {
      act(() => apply.click());
      render();
      return assemblyCalibration(assembly, 'user');
    },
    reset() {
      const btn = Array.from(host.querySelectorAll('button')).find(
        (b) => b.textContent === 'Сбросить настройки шин',
      )!;
      act(() => btn.click());
      return assemblyCalibration(assembly, 'user');
    },
    close() {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

it('commits only complete measurements, accepts comma decimals and resets one surface of an old project', () => {
  const { apply, enter, save, reset, close } = editor();
  try {
    expect(apply.disabled).toBe(true);
    enter('Тяга, Н', '1,2');
    for (const invalid of ['0', '0.5', '2,', '-2']) {
      enter('Прижим, Н', invalid);
      expect(apply.disabled).toBe(true);
    }
    enter('Прижим, Н', '2');
    expect(save()).toEqual({ ...legacy, surfaces: { wood: { grip: 0.6, rolling: 0.02 } } });
    expect(apply.disabled).toBe(true);
    enter('Прижим, Н', '');
    enter('Тяга, Н', '');
    enter('Нагрузка 1, Н', '1');
    enter('Сжатие 1, мм', '0.1');
    enter('Нагрузка 2, Н', '3');
    expect(apply.disabled).toBe(true);
    for (const invalid of ['-1', 'abc', '0.1', '0.11', '2']) {
      enter('Сжатие 2, мм', invalid);
      expect(apply.disabled).toBe(true);
    }
    enter('Сжатие 2, мм', '0,3');
    expect(save()).toEqual({
      ...legacy,
      surfaces: { wood: { grip: 0.6, rolling: 0.02, radialNPerMm: 10 } },
    });
    const result = reset()!;
    expect(result).toEqual({
      motor: 'studio',
      forceLimitN: 2,
      surfaces: { smooth: { radialNPerMm: 15 }, carpet: { radialNPerMm: 15 } },
    });
    expect(drivePoint('user', result, field.physics, 'wood', 6)?.radialNPerMm).toBe(18);
  } finally {
    close();
  }
});

it('keeps a valid zero grip and applies the two estimates atomically at the lower stiffness limit', () => {
  const { enter, save, close } = editor();
  try {
    enter('Прижим, Н', '2');
    enter('Тяга, Н', '0');
    enter('Нагрузка 1, Н', '0');
    enter('Сжатие 1, мм', '0');
    expect(save()).toEqual(legacy);
    enter('Нагрузка 2, Н', '1');
    enter('Сжатие 2, мм', '0.5');
    expect(save()?.surfaces?.wood).toEqual({ grip: 0, rolling: 0.02, radialNPerMm: 2 });
  } finally {
    close();
  }
});
