import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import { Box3, Mesh, Vector3 } from 'three';
import { parseStudioAssembly } from '@asa-lab/robotics/document';
import { bareChassis } from '../studio-garage';
import { type Fitting } from '../studio-fittings';
import { createStudioRover, bakeStudioRover } from '../studio-rover';
import { studioFieldKey, usesPresetCad } from '../studio-field-assembly';
const fittings: Fitting[] = [
  { id: 'm3-1', type: 'screw8', x: 10, y: 2.5, z: -12 },
  { id: 'm3-2', type: 'screw30', x: 15, y: 0, z: -25 },
  { id: 'm3-3', type: 'nut', x: 35, y: 0, z: 30 },
  { id: 'm3-4', type: 'spacer30', x: 42, y: 0, z: -40 },
  { id: 'm3-5', type: 'screw8', x: 24, y: 12, z: 30 },
];
const doc = (items: unknown) =>
  parseStudioAssembly({
    version: 1,
    selected: 'round',
    arms: {},
    rovers: { round: { fittings: items } },
  });
describe('M3 components', () => {
  it('rejects duplicate IDs, unknown parts and impossible positions', () => {
    for (const invalid of [
      { ...fittings[0], x: 100 },
      { ...fittings[0], z: NaN },
      { ...fittings[0], type: 'bolt' },
      { ...fittings[0], id: 'wheelLeft' },
    ])
      expect(() => doc([invalid])).toThrow();
    expect(() => doc([fittings[0], fittings[0]])).toThrow();
    const list = Array.from({ length: 65 }, (_, i) => ({ ...fittings[0], id: 'm3-' + (i + 1) }));
    expect(() => doc(list)).toThrow();
    expect(doc(list.slice(0, 64)).rovers?.round?.fittings).toHaveLength(64);
    const value = doc(fittings);
    expect(value.rovers?.round?.fittings).toEqual(fittings);
    expect(usesPresetCad(value)).toBe(false);
    expect(studioFieldKey(value)).not.toEqual(studioFieldKey(doc(fittings.slice(1))));
  });
  it.each(['user', 'round'] as const)(
    'builds identical selectable fasteners for inspector and baked %s geometry',
    async (model) => {
      const bytes = readFileSync('apps/web/src/robotics/assets/studio-constructor/geometry.bin.gz');
      vi.stubGlobal('fetch', async () => new Response(new Uint8Array(bytes)));
      try {
        const settings = { ...bareChassis(model), fittings };
        const editor = await createStudioRover(model, settings);
        editor.update(0, 'm3-3', false);
        const field = await bakeStudioRover(model, settings);
        const top = new Box3().setFromObject(field.getObjectByName('chassis')!).max.y;
        fittings.forEach((fitting, index) => {
          const mesh = field.getObjectByName(fitting.id)!;
          const part = editor.parts.get(fitting.id)!;
          expect(mesh.position.toArray()).toEqual([
            fitting.x / 1000,
            top + fitting.y / 1000,
            fitting.z / 1000,
          ]);
          expect(part.position.toArray()).toEqual(mesh.position.toArray());
          expect((part.children[0] as Mesh).userData.selection?.id).toBe(fitting.id);
          expect(new Box3().setFromObject(mesh).getSize(new Vector3()).y * 1000).toBeCloseTo(
            [11, 33, 2.4, 30, 11][index]!,
            3,
          );
        });
        const head = (id: string) => (field.getObjectByName(id)!.children[0] as Mesh).geometry;
        expect(head('m3-1')).toBe(head('m3-5'));
        expect(head('m3-1')).not.toBe((editor.parts.get('m3-1')!.children[0] as Mesh).geometry);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );
});
