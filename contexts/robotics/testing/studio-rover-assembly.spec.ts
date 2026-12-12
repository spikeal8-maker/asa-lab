import { expect, it } from 'vitest';
import { parseStudioAssembly } from '../domain/studio-assembly.js';

it('round trips independent rover configurations and rejects mismatched parts or non-finite mounting poses', () => {
  const legacy = { version: 1, selected: 'round', arms: {} };
  expect(parseStudioAssembly(legacy)).toEqual(legacy);
  const rovers = {
    user: {
      parts: { sensor: 'sensor-ping3', servo: null },
      placements: { controller: { deck: 'upper', x: 0.012, z: 0.03, y: 0, rotation: Math.PI / 2 } },
      explode: 1,
    },
    round: {
      parts: { battery: 'battery-holder-9v-open' },
      lineSensorCount: 3,
      roundLineLayout: 'near',
    },
  };
  expect(parseStudioAssembly(JSON.parse(JSON.stringify({ ...legacy, rovers })))).toEqual({
    ...legacy,
    rovers,
  });
  for (const user of [
    { parts: { motorLeft: 'motor-n20' } },
    { parts: { wheelLeft: 'wheel-n20-42' } },
    { parts: { foreign: null } },
    { placements: { battery: { x: Infinity } } },
    { roundRangeMount: 'unknown' },
    { explode: 2 },
  ]) {
    expect(() => parseStudioAssembly({ ...legacy, rovers: { user } })).toThrow();
  }
});
