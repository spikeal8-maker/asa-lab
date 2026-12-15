/* @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { analyseCircuit, parseElectronicsDocument } from '@asa-lab/electronics';
import { createElectronicsAdvanceSession } from '@asa-lab/electronics/engine';
import {
  configureProductionLibrary,
  type OwnerCatalogManifest,
} from '../production-manifest-adapter';
import { driveDocument, motors } from './drive-fixtures';
import { addComponentToDocument } from '../workbench-document';
import type { SchematicDocument } from '../../api';

beforeAll(() =>
  configureProductionLibrary(
    JSON.parse(
      readFileSync('apps/web/public/assets/electronics/component-database/catalog.json', 'utf8'),
    ) as OwnerCatalogManifest,
  ),
);
function parse(doc: SchematicDocument) {
  const res = parseElectronicsDocument(JSON.parse(JSON.stringify(doc)));
  if (!res.ok) throw Error(res.message);
  return res.document;
}
function solve(doc: SchematicDocument) {
  const result = analyseCircuit(parse(doc), { simulationTimeMs: 5 });
  expect(result.status, JSON.stringify(result.diagnostics)).toBe('solved');
  expect(result.quality.passed).toBe(true);
  expect(result.numericalResidual).toBeLessThanOrEqual(result.numericalTolerance);
  const component = (id: string) => result.components.find((x) => x.componentId === id)!;
  const rail = component('driver').terminalVoltages;
  const v = (id: string) => Number(rail[id]) - Number(rail.GND);
  return { result, component, v };
}

const sources = [
  ['battery-3v', false],
  ['battery-9v', true],
  ...[1, 2, 3, 4, 6, 8].map((n) => ['battery-holder-aa-' + n, n >= 6] as const),
  ['fresh-4', true],
] as const;
for (const [type, starts] of sources)
  for (const motor of motors)
    it(type + ' · ' + motor + ' · both polarities', () => {
      for (const mask of [1, 2]) {
        const { component } = solve(driveDocument({ supply: [type], mask, motors: [motor] }));
        expect(Math.sign(component('m0').motorRpm!)).toBe(starts ? (mask === 1 ? 1 : -1) : 0);
      }
    });
for (const counts of [
  [1, 1, 1, 1],
  [1, 3],
  [3, 1],
  [2, 2],
  [1, 2, 1],
  [1, 1, 2],
  [2, 1, 1],
  [2, 4],
  [1, 2, 3],
  [3, 3],
  [4, 4],
]) {
  it('series ' + counts.join('+') + ' conserves current and matches the equivalent holder', () => {
    const sum = counts.reduce((a, b) => a + b, 0);
    const name = (n: number) => (sum === 4 ? 'fresh-' + n : 'battery-holder-aa-' + n);
    const reference = solve(driveDocument({ supply: [name(sum)] }));
    const { v, component } = solve(driveDocument({ supply: counts.map(name) }));
    for (const pin of ['+12V', '+5V', 'OUT1', 'OUT2'])
      expect(v(pin)).toBeCloseTo(reference.v(pin), 6);
    for (const i of counts.keys())
      expect(component('s' + i).current).toBeCloseTo(reference.component('s0').current, 6);
    expect(component('m0').motorRpm).toBeCloseTo(reference.component('m0').motorRpm!, 3);
  });
}
for (const motorA of motors)
  for (const motorB of motors) {
    it('four buttons · ' + motorA + ' / ' + motorB + ' · all 16 combinations', () => {
      for (let mask = 0; mask < 16; mask++) {
        const doc = driveDocument({ motors: [motorA, motorB], voltage: 6.4, mask });
        const { v, component } = solve(doc);
        expect(doc.components.filter((c) => c.kind === 'button')).toHaveLength(4);
        for (const i of [0, 1]) {
          const bits = (mask >> (2 * i)) & 3;
          const direction = bits === 1 ? 1 : bits === 2 ? -1 : 0;
          const voltage = v('OUT' + (1 + 2 * i)) - v('OUT' + (2 + 2 * i));
          expect(Math.abs(voltage) < 1e-6 ? 0 : Math.sign(voltage)).toBe(direction);
          expect(Math.sign(component('m' + i).motorRpm!)).toBe(direction);
        }
      }
    });
  }
for (const voltage of [6.4, 7.5, 9, 12]) {
  it('CC/CV supply ' + voltage + ' V · underpowered and normal starts', () => {
    for (const limit of [0, 0.01, 0.02, 0.05, 0.1, 0.3, 0.5, 1.5]) {
      const { component } = solve(driveDocument({ voltage, limit }));
      expect(Math.abs(component('s0').current)).toBeLessThanOrEqual(limit + 0.00001);
      expect(Math.sign(component('m0').motorRpm!)).toBe(limit >= 1.5 ? 1 : 0);
    }
    expect(solve(driveDocument({ voltage, enabled: false })).component('m0').motorRpm).toBe(0);
  });
}
it('unused outputs are absent, open controls on a loaded channel are not implicit LOW', () => {
  const working = driveDocument();
  const reference = solve(working);
  for (const id of ['OUT3', 'OUT4'])
    expect(reference.component('driver').terminalVoltages[id]).toBeUndefined();
  for (const id of ['OUT3', 'OUT4', 'IN3', 'IN4'])
    expect(reference.component('driver').terminalCurrents?.[id]).toBe(0);
  for (const type of ['breadboard-large', 'battery-holder-aa-4', 'resistor-axial']) {
    const { document } = addComponentToDocument(working, type, { x: 300, y: 700 }, 'isolated');
    const extra = solve(document);
    expect(extra.component('m0').current).toBeCloseTo(reference.component('m0').current, 8);
    expect(extra.component('m0').motorRpm).toBe(reference.component('m0').motorRpm);
  }
  for (const pin of [1, 2, 3, 4]) {
    const open = analyseCircuit(
      parse(driveDocument({ motors: ['dc-motor', 'gearmotor'], omitInput: pin })),
      { simulationTimeMs: 5 },
    );
    expect(open.solved).toBe(false);
    expect(open.diagnostics.some((x) => x.message.includes('IN' + pin))).toBe(true);
  }
});
it('two fresh AA pairs in series do not supply unlimited simultaneous starting current', () => {
  for (const supply of [['fresh-4'], ['fresh-2', 'fresh-2']]) {
    const { component, result } = solve(
      driveDocument({ supply, motors: ['gearmotor', 'gearmotor'], mask: 5 }),
    );
    expect(component('m0').motorRpm).toBe(0);
    expect(component('m1').motorRpm).toBe(0);
    expect(result.diagnostics.some((t) => t.code === 'l298n_logic_supply')).toBe(true);
  }
});
for (const motorA of motors)
  for (const motorB of motors)
    for (const mask of [5, 6, 9, 10])
      it('Arduino D4–D7 with D3/D9 servos ' + motorA + ' / ' + motorB + ' mask ' + mask, () => {
        const doc = parse(
          driveDocument({
            motors: [motorA, motorB],
            voltage: 6.4,
            uno: true,
            servos: true,
            mask,
          }),
        );
        const session = createElectronicsAdvanceSession(doc, {
          requestedHorizonMicroseconds: 25000,
        });
        try {
          let frame = session.step();
          for (let n = 0; !frame && n < 1000; n++) frame = session.step();
          if (frame?.executionStatus !== 'ready')
            throw Error('Missing clock observation ' + JSON.stringify(frame?.diagnostics));
          const obs = frame.observation;
          expect(obs.quality.passed).toBe(true);
          const part = (id: string) => obs.components.find((c) => c.componentId === id)!;
          for (const n of [1, 2, 3, 4]) {
            const v = part('driver').terminalVoltages;
            expect(Number(v['IN' + n]) - Number(v.GND)).toBeCloseTo(
              mask & (1 << (n - 1)) ? 5 : 0,
              3,
            );
          }
          expect(Math.sign(part('m0').motorRpm!)).toBe(mask & 1 ? 1 : -1);
          expect(Math.sign(part('m1').motorRpm!)).toBe(mask & 4 ? 1 : -1);
          expect(part('arm3').servoAngleDegrees).toBeCloseTo(30, 1);
          expect(part('arm9').servoAngleDegrees).toBeCloseTo(150, 1);
        } finally {
          session.dispose();
        }
      });

// Exhaust the combinations independently: the order of the motors matters,
// as OUT1/OUT2 and OUT3/OUT4 have their own enable and direction controls.
for (const supply of [
  ['battery-3v'],
  ['battery-9v'],
  ...[1, 2, 3, 4, 6, 8].map((n) => ['battery-holder-aa-' + n]),
  ['fresh-4'],
  ['fresh-2', 'fresh-2'],
  ['fresh-3', 'fresh-1'],
  ['fresh-1', 'fresh-1', 'fresh-1', 'fresh-1'],
  ['battery-holder-aa-2', 'battery-holder-aa-4'],
]) {
  it('all motor pairs and switch masks · ' + supply.join(' + '), () => {
    const low =
      [
        'battery-3v',
        'battery-holder-aa-1',
        'battery-holder-aa-2',
        'battery-holder-aa-3',
        'battery-holder-aa-4',
      ].includes(supply[0]!) && supply.length === 1;
    for (const a of motors)
      for (const b of motors)
        for (let mask = 0; mask < 16; mask++) {
          const { component, result } = solve(driveDocument({ supply, motors: [a, b], mask }));
          const commands = [mask & 3, (mask >> 2) & 3].map((bits) =>
            bits === 1 ? 1 : bits === 2 ? -1 : 0,
          );
          const stalled =
            supply[0]!.startsWith('fresh-') &&
            a !== 'vibration-motor' &&
            b !== 'vibration-motor' &&
            commands.every((dir) => dir !== 0);
          if (stalled)
            expect(result.diagnostics.some((x) => x.code === 'l298n_logic_supply')).toBe(true);
          for (const i of [0, 1]) {
            const actual = component('m' + i).motorRpm!;
            expect(Number.isFinite(actual)).toBe(true);
            expect(Math.sign(actual), [a, b, mask, i].join(' ')).toBe(
              low || stalled ? 0 : commands[i],
            );
          }
        }
  });
}
