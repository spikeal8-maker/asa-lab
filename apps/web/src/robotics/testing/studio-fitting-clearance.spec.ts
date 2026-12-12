import { describe, expect, it } from 'vitest';
import { parseStudioAssembly } from '@asa-lab/robotics/document';
import {
  availableMounts,
  fittingConflict,
  fittingMounts,
  nextMount,
} from '../studio-fitting-mounts';
import type { Fitting } from '../studio-fittings';

function at(type: Fitting['type'], x = 0, y = 0, z = 0): Fitting {
  return { id: 'm3-1', type, x, y, z };
}

// Inserting B near A and moving A near B must agree.
function check(a: Fitting, placement: Fitting, collides: boolean) {
  const b = { ...placement, id: 'm3-2' };
  expect(fittingConflict([a, b], b, b.id)).toBe(collides ? a : undefined);
  expect(fittingConflict([a, b], a, a.id)).toBe(collides ? b : undefined);
}

describe('M3 clearances in millimetres', () => {
  it('distinguishes head-to-head, shaft-to-head and end contact on neighbouring axes', () => {
    const screw = at('screw8');
    check(screw, at('screw16', 3.3, 0, 4.4), false); // 5.5 mm centre distance
    check(screw, at('screw16', -3.3, 0, 4.399), true);
    check(screw, at('screw20', 4.25, 3), false);
    check(screw, at('screw20', 4.249, 3), true);
    check(screw, at('screw20', 4.25, 2.999), true);
    check(screw, at('screw12', 1, 15), false);
    check(screw, at('screw12', 1, 14.999), true);
  });

  it('admits only shafts inside a bore, including the washer centre clearance', () => {
    const screw = at('screw12');
    check(screw, at('washer', 0.06, -0.5, -0.08), false);
    check(screw, at('washer', 0.06, -0.5, -0.081), true);
    check(screw, at('washer', 0, -0.499), true);
    check(screw, at('nut', 0, -2.9), false);
    check(screw, at('nut', 0.001, -2.9), true);
    check(screw, at('spacer10', 0, -10), false);
    check(screw, at('spacer10', 0, -10, -0.001), true);
    check(at('washer'), at('nut', 0, 0.5), false);
    check(at('washer'), at('nut', 0, 0.499), true);
  });

  it('uses the hexagonal flats and corners instead of a bounding cylinder', () => {
    const nut = at('nut');
    check(nut, at('spacer20', 0, 0, 5.25), false);
    check(nut, at('spacer20', 0, 0, -5.249), true);
    check(nut, at('spacer20', 5.25), true);
    check(nut, at('spacer20', 10.5 / Math.sqrt(3)), false);
    check(nut, at('screw8', 0, 3, 4.25), false);
    check(nut, at('screw8', 0, 3, 4.249), true);
    // At 15° from a corner the closest point lies beyond the flat's end.
    const angle = Math.PI / 12;
    for (const distance of [1.499, 1.5, 1.501]) {
      const x = 5.5 / Math.sqrt(3) + distance * Math.cos(angle);
      check(nut, at('screw8', -x, 3, distance * Math.sin(angle)), distance < 1.5);
    }
  });

  it.each([
    ['user', 5, 14],
    ['round', 20, 28],
  ] as const)(
    'filters neighbouring holes on %s without invalidating earlier saves',
    (model, first, second) => {
      const mounts = fittingMounts(model);
      const near = mounts[second]!;
      const occupied = at('screw8', mounts[first]!.x, 0, mounts[first]!.z);
      const older = [occupied, { ...at('screw8', near.x, 0, near.z), id: 'm3-2' }];
      const assembly = parseStudioAssembly({
        version: 1,
        selected: model,
        arms: {},
        rovers: { [model]: { fittings: older } },
      });
      expect(assembly.rovers?.[model]?.fittings).toEqual(older);
      expect(availableMounts(mounts, [occupied], 'screw8', 0)).not.toContain(near);
      expect(availableMounts(mounts, [occupied], 'screw8', 3)).toContain(near);
      expect(nextMount([near, mounts[0]!], [occupied], 'screw8')).toBe(mounts[0]);
      for (const type of ['spacer10', 'spacer20', 'spacer30'] as const) {
        expect(nextMount(mounts, [], type)).toBe(mounts.find((mount) => mount.spacer));
      }
    },
  );
});
