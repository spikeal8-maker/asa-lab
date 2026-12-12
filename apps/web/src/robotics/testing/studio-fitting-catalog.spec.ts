import { readFileSync } from 'node:fs';
import { Box3, Mesh, Raycaster, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { parseStudioAssembly } from '@asa-lab/robotics/document';
import { fittingLabels, type Fitting } from '../studio-fittings';
import { bareChassis } from '../studio-garage';
import { disposeStudioModel } from '../studio-model-resources';
import { createStudioRover, bakeStudioRover } from '../studio-rover';

// [type, drop below mounting face, height above mounting face, width across flats or diameter]
const sizes = [
  ['screw8', 8, 3, 5.5],
  ['screw12', 12, 3, 5.5],
  ['screw16', 16, 3, 5.5],
  ['screw20', 20, 3, 5.5],
  ['screw30', 30, 3, 5.5],
  ['nut', 0, 2.4, 5.5],
  ['washer', 0, 0.5, 7],
  ['spacer10', 0, 10, 5],
  ['spacer20', 0, 20, 5],
  ['spacer30', 0, 30, 5],
] as const;

const fittings: Fitting[] = sizes.map(([type], i) => ({
  type,
  id: 'm3-' + (i + 1),
  x: i * 10 - 45,
  y: 0,
  z: 12,
}));

describe('Studio M3 fitting catalogue', () => {
  it('keeps version 1 and all fitting IDs when restoring the active and parked designs', () => {
    const settings = { fittings };
    const entries = [
      { id: 'custom-1', name: 'Круглый', model: 'round', settings },
      { id: 'custom-2', name: 'Прямоугольный', model: 'user', settings },
    ];
    const doc = {
      version: 1,
      selected: 'round',
      arms: {},
      rovers: { round: settings },
      garage: { active: 'custom-1', entries, original: { fittings: fittings.slice(0, 1) } },
    };
    expect(parseStudioAssembly(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
    expect(new Set(Object.values(fittingLabels)).size).toBe(sizes.length);
    for (const type of ['spacer15', 'screw9', 'washer7', 'toString', null]) {
      const invalid = { ...fittings[0], type };
      expect(() =>
        parseStudioAssembly({ ...doc, rovers: { round: { fittings: [invalid] } } }),
      ).toThrow('Неизвестный тип крепежа');
    }
  });

  it.each(['user', 'round'] as const)(
    'builds matching %s field and editor parts with correct shaft, bore and external dimensions',
    async (model) => {
      const bytes = readFileSync('apps/web/src/robotics/assets/studio-constructor/geometry.bin.gz');
      vi.stubGlobal('fetch', async () => new Response(new Uint8Array(bytes)));
      try {
        const settings = { ...bareChassis(model), fittings };
        const editor = await createStudioRover(model, settings);
        const field = await bakeStudioRover(model, settings);
        try {
          const deck = new Box3().setFromObject(field.getObjectByName('chassis')!).max.y;
          for (const [i, [type, length, height, width]] of sizes.entries()) {
            const fitting = fittings[i]!;
            const part = field.getObjectByName(fitting.id)!;
            const preview = editor.parts.get(fitting.id)!;
            expect(preview.position.toArray()).toEqual(part.position.toArray());
            expect((preview.children[0] as Mesh).userData.selection.id).toBe(fitting.id);
            const box = new Box3().setFromObject(part);
            expect((deck - box.min.y) * 1000, type).toBeCloseTo(length, 3);
            expect((box.max.y - deck) * 1000, type).toBeCloseTo(height, 3);
            expect((box.max.z - box.min.z) * 1000, type).toBeCloseTo(width, 3);
            const hit = (radius: number) =>
              new Raycaster(
                new Vector3(part.position.x + radius / 1000, deck + 0.05, part.position.z),
                new Vector3(0, -1, 0),
              ).intersectObject(part).length > 0;
            expect(hit(0), type).toBe(length > 0);
            if (!length) {
              expect(hit(1.55), type).toBe(type !== 'washer');
              expect(hit(1.65), type).toBe(true);
            }
          }
        } finally {
          disposeStudioModel(editor.group);
          disposeStudioModel(field);
        }
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );
});
