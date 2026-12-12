import { describe, expect, it } from 'vitest';
import {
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
  renameCopy,
  standardAssembly,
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
