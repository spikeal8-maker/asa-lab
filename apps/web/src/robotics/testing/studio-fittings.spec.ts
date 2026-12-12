import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import { Box3, Mesh, Raycaster, Vector3 } from 'three';
import { parseStudioAssembly } from '@asa-lab/robotics/document';
import { bareChassis } from '../studio-garage';
import { type Fitting } from '../studio-fittings';
import { fittingConflict, fittingMounts, nearestMount, nextMount } from '../studio-fitting-mounts';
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
  it('respects screw shafts, spacer bores and touching faces along a common guide', () => {
    const screw = { id: 'm3-1', type: 'screw8', x: 0, y: 0, z: 0 } as const;
    expect(fittingConflict([screw], { ...screw, type: 'screw30', y: 30 })).toBe(screw);
    expect(fittingConflict([screw], { ...screw, type: 'screw30', y: 33 })).toBeUndefined();
    expect(fittingConflict([screw], { ...screw, type: 'nut', y: -6.4 })).toBeUndefined();
    expect(fittingConflict([screw], { ...screw, type: 'nut', y: -2 })).toBe(screw);
    const spacer = { ...screw, type: 'spacer30' as const };
    expect(fittingConflict([spacer], { ...screw, y: 30 })).toBeUndefined();
    expect(fittingConflict([spacer], { ...screw, y: 29 })).toBe(spacer);
    expect(fittingConflict([screw], screw, screw.id)).toBeUndefined();
  });
  it.each(['user', 'round'] as const)(
    'uses the %s chassis drilling pattern before loading CAD and skips occupied guides',
    (model) => {
      const mounts = fittingMounts(model);
      expect(mounts).toHaveLength(model === 'user' ? 23 : 47);
      expect(fittingMounts(model, { parts: { chassis: null } })).toEqual([]);
      expect(fittingMounts(model, bareChassis(model))).toBe(mounts);
      const spacer = nextMount(mounts, [], 'spacer30')!;
      const start = nextMount(mounts, [], 'screw8')!;
      expect(Math.hypot(18.5, start.z)).toBeLessThanOrEqual(76);
      expect(spacer).toMatchObject(model === 'user' ? { x: -40, z: -52 } : { x: -44, z: -49 });
      expect(nearestMount(mounts, spacer.x - 1, spacer.z + 0.1)).toBe(spacer);
      const occupied = mounts.map(({ x, z }, i) => ({
        id: 'm3-' + (i + 1),
        type: 'screw8' as const,
        x,
        y: 0,
        z,
      }));
      expect(nextMount(mounts, occupied.slice(0, 1), 'screw8')).toBe(mounts[1]);
      expect(nextMount(mounts, occupied, 'screw8')).toBeUndefined();
      expect(nearestMount([], 0, 0)).toBeUndefined();
      expect(
        parseStudioAssembly({
          version: 1,
          selected: model,
          arms: {},
          rovers: { [model]: { fittings: occupied } },
        }).rovers?.[model]?.fittings,
      ).toEqual(occupied);
    },
  );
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
        const plate = field.getObjectByName('chassis')!;
        const top = new Box3().setFromObject(plate).max.y;
        // Check the baked triangles, including the two wider TT cutouts.
        // The shaft must clear each guide and the head must span the gap.
        const ray = new Raycaster(new Vector3(), new Vector3(0, -1, 0));
        for (const { x, z } of fittingMounts(model, settings)) {
          const hit = (dx: number, dz: number) => {
            ray.ray.origin.set((x + dx) / 1000, top + 0.01, (z + dz) / 1000);
            return ray.intersectObject(plate).length > 0;
          };
          expect(hit(0, 0)).toBe(false);
          for (const side of [-1, 1]) {
            expect(hit(side * 1.5, 0)).toBe(false);
            expect(hit(0, side * 1.5)).toBe(false);
            expect(hit(side * 2.75, 0)).toBe(true);
          }
        }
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
