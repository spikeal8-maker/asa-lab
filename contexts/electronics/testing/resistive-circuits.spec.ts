import { expect, it } from 'vitest';
import type { ElectronicsDocument, SchematicComponent, Terminal } from '../domain/document.js';
import { analyseCircuit } from '../domain/simulation.js';

const source = part('supply', 'source', 5);
function part(id: string, kind: SchematicComponent['kind'], value: number): SchematicComponent {
  return { id, kind, value, position: { x: 0, y: 0 } };
}

function wire(from: string, start: Terminal, to: string, end: Terminal) {
  return {
    id: [from, start, to, end].join('-'),
    from: { componentId: from, terminal: start },
    to: { componentId: to, terminal: end },
  };
}

function circuit(
  components: SchematicComponent[],
  connections: ReturnType<typeof wire>[],
): ElectronicsDocument {
  return {
    schemaVersion: 4,
    simulation: { running: false, maxIterations: 24 },
    viewport: { x: 0, y: 0, zoom: 1 },
    components: [source, ...components],
    connections,
  };
}

function near(actual: number | undefined, expected: number): asserts actual is number {
  if (actual === undefined) throw new Error('Missing electrical reading');
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(
    Math.max(1e-9, Math.abs(expected) * 1e-7),
  );
}

// A bank of parallel strings followed by a separate load. No operating-point
// values from the solver enter the analytical reference.
it.each([
  [1, 1],
  [1, 2],
  [1, 10],
  [2, 1],
  [10, 1],
  [2, 5],
  [5, 2],
  [8, 10],
])('solves %i branches of %i unequal resistors and a shared load', (branches, length) => {
  const load = part('load', 'resistor', 220);
  const components = [load];
  const wires = [wire(load.id, 'b', source.id, 'b')];
  const strings = Array.from({ length: branches }, (_, branch) => {
    const resistors = Array.from({ length }, (_, index) =>
      part('r' + branch + '-' + index, 'resistor', 100 + 33 * branch + 47 * index),
    );
    components.push(...resistors);
    resistors.forEach((r, i) => {
      wires.push(wire(i ? resistors[i - 1]!.id : source.id, i ? 'b' : 'a', r.id, 'a'));
    });
    wires.push(wire(resistors.at(-1)!.id, 'b', load.id, 'a'));
    return { resistors, resistance: resistors.reduce((sum, r) => sum + r.value, 0) };
  });
  const equivalent = 1 / strings.reduce((sum, s) => sum + 1 / s.resistance, 0);
  const current = source.value / (equivalent + load.value);
  const doc = circuit(components, wires);
  const result = analyseCircuit(doc, { simulationTimeMs: 1000 });
  expect(result.status).toBe('solved');
  expect(result.quality.passed).toBe(true);
  const values = new Map(result.components.map((c) => [c.componentId, c]));
  near(values.get(source.id)!.current, current);
  near(values.get(load.id)!.current, current);
  near(values.get(load.id)!.voltageDrop, current * load.value);
  let watts = current ** 2 * load.value;
  for (const branch of strings) {
    const amps = (current * equivalent) / branch.resistance;
    for (const r of branch.resistors) {
      const got = values.get(r.id)!;
      near(got.current, amps);
      near(got.voltageDrop, amps * r.value);
      near(got.power, amps ** 2 * r.value);
      watts += got.power;
    }
  }
  near(watts, source.value * current);
  expect(analyseCircuit(doc, { simulationTimeMs: 1000 })).toEqual(result);
});

it('heats an axial resistor according to I²R and leaves a disconnected neighbour cold', () => {
  const resistor = { ...part('r', 'resistor', 100), stateProperties: { powerRatingWatt: 0.25 } };
  const doc = circuit(
    [resistor, { ...resistor, id: 'spare' }],
    [wire(source.id, 'a', 'r', 'a'), wire('r', 'b', source.id, 'b'), wire('r', 'a', 'spare', 'a')],
  );
  for (const seconds of [1, 4, 8]) {
    const result = analyseCircuit(doc, { simulationTimeMs: seconds * 1000 });
    const hot = result.components.find((c) => c.componentId === 'r')!;
    const spare = result.components.find((c) => c.componentId === 'spare')!;
    near(hot.power, 0.25);
    expect(hot.temperatureCelsius).toBeCloseTo(25 + 55 * (1 - Math.exp(-seconds / 4)), 1);
    near(spare.current, 0);
    near(spare.power, 0);
    expect(spare.temperatureCelsius).toBe(25);
  }
});

it.each(['SW-A1', 'SW-A2'])(
  'switches an LED from %s with a resistor and an independent load',
  (pin) => {
    for (const other of ['SW-B1', 'SW-B2', 'SW-A1', 'SW-A2'].filter((p) => p !== pin)) {
      for (const pressed of [false, true]) {
        const button: SchematicComponent = {
          ...part('key', 'button', 0),
          componentTypeId: 'button-tactile-6mm',
          state: pressed,
          pinIds: ['SW-A1', 'SW-B1', 'SW-A2', 'SW-B2'],
          internalConnections: [
            ['SW-A1', 'SW-A2'],
            ['SW-B1', 'SW-B2'],
          ],
        };
        const doc = circuit(
          [
            button,
            part('r', 'resistor', 330),
            part('led', 'led', 2),
            part('load', 'resistor', 1000),
          ],
          [
            wire(source.id, 'a', button.id, pin),
            wire(button.id, other, 'r', 'a'),
            wire('r', 'b', 'led', 'a'),
            wire('led', 'b', source.id, 'b'),
            wire(source.id, 'a', 'load', 'a'),
            wire('load', 'b', source.id, 'b'),
          ],
        );
        const result = analyseCircuit(doc, { simulationTimeMs: 500 });
        expect(result.quality.passed).toBe(true);
        const values = new Map(result.components.map((c) => [c.componentId, c]));
        const led = values.get('led')!;
        const closed = pressed || other.startsWith('SW-A');
        expect(led.lit).toBe(closed);
        if (closed) expect(led.current).toBeGreaterThan(0.005);
        else near(led.current, 0);
        near(values.get('load')!.current, 0.005);
        near(values.get('r')!.current, led.current);
        near(values.get(source.id)!.current, 0.005 + led.current);
      }
    }
  },
);
