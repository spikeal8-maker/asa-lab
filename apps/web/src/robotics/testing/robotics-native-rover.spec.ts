import { readFileSync } from 'node:fs';
import { Mesh, Vector3 } from 'three';
import { expect, it, vi } from 'vitest';
import { bakeStudioRover, roverInspector } from '../studio-rover';

it('bakes the edited assembly in metres with solid labels, a separate wheel pivot and stationary electronics', async () => {
  const packed = readFileSync('apps/web/src/robotics/assets/studio-constructor/geometry.bin.gz');
  vi.stubGlobal('fetch', async () => new Response(Uint8Array.from(packed)));
  try {
    for (const id of ['user', 'round'] as const) {
      const stock = roverInspector(id);
      const settings = {
        parts: { sensor: null },
        placements: { controller: { x: 0.004, y: 0.001, z: 0.014, rotation: 0, deck: 'upper' } },
        explode: 1,
      };
      const current = roverInspector(id, settings);
      expect(current.massKg).toBeLessThan(stock.massKg);
      const wheel = current.slots.find((slot) => slot.id === 'wheelLeft')!;
      expect(wheel.choices.filter((part) => part.allowed).map((part) => part.id)).toEqual([
        id === 'user' ? 'wheel-tt65' : 'wheel-n20-42',
      ]);
      const baked = await bakeStudioRover(id, settings);
      expect(baked.getObjectByName('sensor')).toBeUndefined();
      const controller = baked.getObjectByName('controller')!;
      expect(controller.position.x).toBeCloseTo(0.004);
      expect(controller.position.z).toBeCloseTo(0.014);
      const mountingPoint = controller.getWorldPosition(new Vector3());
      const drive = baked.getObjectByName('wheelLeft')!.getObjectByName('spin')!;
      const pivot = drive.getWorldPosition(new Vector3());
      const point = new Vector3(0, 0.01, 0);
      const before = drive.localToWorld(point.clone());
      drive.rotateX(Math.PI / 2);
      expect(drive.localToWorld(point).distanceTo(before)).toBeCloseTo(Math.SQRT2 * 0.01);
      expect(drive.getWorldPosition(new Vector3()).distanceTo(pivot)).toBe(0);
      expect(controller.getWorldPosition(new Vector3()).distanceTo(mountingPoint)).toBe(0);
      let draws = 0,
        labels = 0;
      baked.traverse((node) => {
        if (node instanceof Mesh) {
          draws++;
          if (node.material.map) labels++;
        }
      });
      expect(draws).toBeLessThan(160);
      expect(labels).toBeGreaterThan(0);
    }
  } finally {
    vi.unstubAllGlobals();
  }
}, 20000);

it('edits the effective mounting deck and retains a relative height after removing the upper plate', async () => {
  const packed = readFileSync('apps/web/src/robotics/assets/studio-constructor/geometry.bin.gz');
  vi.stubGlobal('fetch', async () => new Response(Uint8Array.from(packed)));
  try {
    for (const id of ['user', 'round'] as const) {
      const pose = { deck: 'upper', x: 0.004, y: 0.002, z: 0.014, rotation: 0.5 };
      const settings = { parts: { topPlate: null }, placements: { controller: pose } };
      const placement = roverInspector(id, settings).placement('controller')!;
      expect(placement.decks.map((deck) => deck.id)).not.toContain('upper');
      expect(placement.selected).toEqual({ ...pose, deck: 'base' });
      const selected = { ...placement.selected, x: 0.006 };
      const edited = { ...settings, placements: { controller: selected } };
      const base = placement.decks.find((deck) => deck.id === selected.deck)!;
      const model = await bakeStudioRover(id, edited);
      const controller = model.getObjectByName('controller')!;
      expect(controller.position.toArray()).toEqual([selected.x, base.y + selected.y, selected.z]);
      expect(roverInspector(id, edited).placement('controller')!.selected).toEqual(selected);
    }
  } finally {
    vi.unstubAllGlobals();
  }
}, 20000);
