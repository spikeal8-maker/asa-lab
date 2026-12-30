import { describe, expect, it } from 'vitest';
import {
  assemblyCalibration,
  parseStudioAssembly,
  createInitialRoboticsProject,
  parseRoboticsProject,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import {
  bareChassis,
  createCopy,
  currentCopy,
  discardCopy,
  openCopy,
  readRoverFile,
  renameCopy,
  roverFile,
  standardAssembly,
  tuneAssembly,
  updateRover,
} from '../studio-garage';
import { roverInspector } from '../studio-rover';

const original: StudioAssemblyDocument = {
  version: 1,
  selected: 'user',
  arms: {},
  rovers: {
    user: {
      parts: { sensor: 'sensor-ping3' },
      placements: { sensor: { x: 0.01, rotation: 0.42 } },
    },
    round: { parts: { sensor: null }, explode: 0.6 },
  },
  armProgram: {
    'arm-parallel': [{ angles: [0, 0, 0, 0], gripper: 0, toolActive: false, durationMs: 500 }],
  },
};
function reopen(value: StudioAssemblyDocument) {
  const result = parseRoboticsProject(
    JSON.parse(JSON.stringify({ ...createInitialRoboticsProject(), studioAssembly: value })),
  );
  if (!result.ok || !result.project.studioAssembly) throw Error('Project did not reopen');
  return result.project.studioAssembly;
}
describe('Studio custom assemblies', () => {
  it.each(['user', 'round'] as const)(
    'builds a bare %s chassis without invisible default hardware',
    (model) => {
      const settings = bareChassis(model);
      const copy = reopen(createCopy(original, 'Шасси', model, true));
      expect(copy.selected).toBe(model);
      expect(copy.rovers?.[model]).toEqual(settings);
      expect(
        roverInspector(model, copy.rovers?.[model])
          .slots.filter((s) => s.installed)
          .map((s) => s.id),
      ).toEqual(['chassis']);
      expect(discardCopy(copy)).toEqual({ ...original, selected: model });
    },
  );
  it('switches between independent same-model copies, original, and round after reopening', () => {
    const a = createCopy(original, 'Альфа', 'user', false);
    expect(a.rovers?.user).toEqual(original.rovers?.user);
    const changed = updateRover(a, 'user', { ...a.rovers?.user, parts: { sensor: null } });
    const b = createCopy(changed, 'Бета', 'user', false);
    const beta = renameCopy(
      updateRover(b, 'user', { parts: { battery: 'battery-3aa' } }),
      'Бета 2',
    );
    const round = reopen(createCopy(beta, 'Круг', 'round', true));
    const first = reopen(openCopy(round, a.garage!.active!));
    expect(currentCopy(first)?.name).toBe('Альфа');
    expect(first.rovers?.user?.parts?.sensor).toBeNull();
    expect(first.rovers?.user?.placements).toEqual(original.rovers?.user?.placements);
    expect(first.rovers?.round).toEqual(original.rovers?.round);
    const second = reopen(openCopy(first, b.garage!.active!));
    expect(currentCopy(second)?.name).toBe('Бета 2');
    expect(second.rovers?.user?.parts).toEqual({ battery: 'battery-3aa' });
    expect(standardAssembly(second).rovers).toEqual(original.rovers);
    expect(discardCopy(second).garage?.entries.map((e) => e.name)).toEqual(['Альфа', 'Круг']);
    expect(second.armProgram).toEqual(original.armProgram);
  });
  it.each(['user', 'round'] as const)(
    'keeps the motor and tyre measurements of two %s copies through file and project saves',
    (model) => {
      const first = {
        motor: { freeRpm: 142, stallMilliNm: 80 },
        radialNPerMm: 12.5,
        forceLimitN: 1.4,
        surfaces: { wood: { grip: 0.62, rolling: 0.03 } },
      };
      const second = {
        motor: { freeRpm: 190, stallMilliNm: 63 },
        radialNPerMm: 20,
        surfaces: { carpet: { grip: 1.1, rolling: 0.07 } },
      };
      const stock = tuneAssembly({ ...original, selected: model }, model, { motor: 'kit' });
      const alpha = tuneAssembly(createCopy(stock, 'Альфа', model, false), model, first);
      const clone = createCopy(alpha, 'Бета', model, false);
      expect(assemblyCalibration(clone, model)).toEqual(first);
      const beta = reopen(tuneAssembly(clone, model, second));
      const a = reopen(openCopy(beta, alpha.garage!.active!));
      const b = reopen(openCopy(a, beta.garage!.active!));
      expect(standardAssembly(b).rovers).toEqual(stock.rovers);

      // Import both files into a different project using the same path as StudioGarageDialog.
      let target = tuneAssembly({ ...original, selected: model }, model, { motor: 'studio' });
      for (const [source, expected] of [
        [a, first],
        [b, second],
      ] as const) {
        expect(assemblyCalibration(source, model)).toEqual(expected);
        expect(currentCopy(source)?.settings.calibration).toEqual(expected);
        const file = readRoverFile(roverFile(model, source.rovers?.[model]));
        expect(file.model).toBe(model);
        const imported = createCopy(target, currentCopy(source)!.name, file.model, false);
        target = reopen(updateRover(imported, file.model, file.settings));
        expect(assemblyCalibration(target, model)).toEqual(expected);
      }
      expect(target.garage!.entries.map((e) => e.settings.calibration)).toEqual([first, second]);
      expect(assemblyCalibration(standardAssembly(target), model)).toEqual({ motor: 'studio' });
    },
  );

  it('leaves the active N20 copy intact while tuning the built-in TT', () => {
    const n20 = { motor: { freeRpm: 120, stallMilliNm: 44 } };
    const tt = { motor: { freeRpm: 210, stallMilliNm: 77 } };
    const active = tuneAssembly(createCopy(original, 'Круг', 'round', false), 'round', n20);
    const changed = tuneAssembly(active, 'user', tt);
    expect(currentCopy(changed)?.settings).toEqual(active.rovers?.round);
    const saved = reopen(changed);
    expect(assemblyCalibration(saved, 'user')).toEqual(tt);
    expect(assemblyCalibration(saved, 'round')).toEqual(n20);
    expect(discardCopy(saved).rovers?.round).toEqual(original.rovers?.round);
  });

  it.each([
    { motor: 'unknown' },
    { motor: { freeRpm: 0, stallMilliNm: 80 } },
    { motor: { freeRpm: 140, stallMilliNm: NaN } },
    { motor: { freeRpm: 140, stallMilliNm: 80, rpm: 120 } },
    { motor: 'kit', forceLimitN: Infinity },
    { motor: 'kit', radialNPerMm: 0 },
    { motor: 'kit', surfaces: { ice: { grip: 0.2, rolling: 0.01 } } },
    { motor: 'kit', surfaces: { wood: { grip: -1, rolling: 0.01 } } },
    { motor: 'kit', surfaces: { smooth: { grip: 0.4, rolling: 0.3 } } },
    { motor: 'kit', surfaces: { carpet: { grip: 1, rolling: 0.05, extra: true } } },
    { motor: 'kit', extra: true },
  ])('refuses invalid calibrations in memory and in imported files: %j', (calibration) => {
    const settings = { calibration };
    expect(() => parseStudioAssembly({ ...original, rovers: { user: settings } })).toThrow();
    const text = JSON.stringify({ format: 'asa-lab-rover-v1', model: 'user', settings });
    expect(() => readRoverFile(text)).toThrow();
  });

  it('preserves untouched defaults and rejects inconsistent imports', () => {
    const stock: StudioAssemblyDocument = { version: 1, selected: 'user', arms: {} };
    const copy = createCopy(stock, 'Копия', 'user', false);
    expect(discardCopy(reopen(copy))).toEqual(stock);
    expect(() => parseStudioAssembly({ ...copy, selected: 'ev3' })).toThrow();
    expect(() =>
      parseStudioAssembly({ ...copy, garage: { ...copy.garage, active: 'custom-999' } }),
    ).toThrow();
    expect(() => parseStudioAssembly(createCopy(copy, 'копия', 'round', true))).toThrow();
    expect(() => parseStudioAssembly(renameCopy(copy, '   '))).toThrow();
    expect(() =>
      parseStudioAssembly({
        ...copy,
        garage: { ...copy.garage, original: { parts: { motorLeft: 'motor-n20' } } },
      }),
    ).toThrow();
    expect(() =>
      parseStudioAssembly({
        ...copy,
        garage: { entries: [...copy.garage!.entries, ...copy.garage!.entries] },
      }),
    ).toThrow();
  });
});
