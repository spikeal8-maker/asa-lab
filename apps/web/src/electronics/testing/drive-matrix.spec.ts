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
import { circuitStateMessage } from '../simulation-failure';
import { normalizeLoadedDocument } from '../use-workbench-project-state';
import { addComponentToDocument, updateSelectionProperties } from '../workbench-document';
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

function timedDrive(document: SchematicDocument) {
  const session = createElectronicsAdvanceSession(parse(document), {
    requestedHorizonMicroseconds: 25_000,
  });
  try {
    let frame = session.step();
    for (let n = 0; !frame && n < 1000; n++) frame = session.step();
    if (frame?.executionStatus !== 'ready') throw Error(JSON.stringify(frame?.diagnostics));
    expect(frame.observation.quality.passed).toBe(true);
    return frame.observation;
  } finally {
    session.dispose();
  }
}

it.each([
  ['fresh-4', 'buttons'],
  ['battery-9v', 'jumper'],
] as const)('two TT motors on %s with only %s to the onboard rail', (source, controls) => {
  for (const [mask, expected] of [
    [0, [0, 0]],
    [1, [1, 0]],
    [2, [-1, 0]],
    [4, [0, 1]],
    [8, [0, -1]],
    [3, [0, 0]],
    [12, [0, 0]],
  ] as const) {
    const doc = driveDocument({
      supply: [source],
      controls,
      motors: ['gearmotor', 'gearmotor'],
      mask,
    });
    expect(doc.components.filter((c) => c.kind === 'source')).toHaveLength(1);
    expect(doc.components.some((c) => c.kind === 'resistor')).toBe(false);
    const { component, v } = solve(doc);
    const driver = component('driver');
    for (let n = 1; n <= 4; n++) {
      const pin = 'IN' + n;
      const active = (mask & (1 << (n - 1))) !== 0;
      expect(v(pin)).toBeCloseTo(active ? v('+5V') : 0, 3);
      expect(driver.terminalCurrents?.[pin]).toBeCloseTo(v(pin) / 10_000, 7);
    }
    const observed = timedDrive(doc);
    for (const [index, direction] of expected.entries()) {
      const id = 'm' + index;
      expect(Math.sign(component(id).outputRpm!)).toBe(direction);
      expect(Math.sign(observed.components.find((c) => c.componentId === id)!.outputRpm!)).toBe(
        direction,
      );
    }
  }
});

it('keeps the classic 78M05 option and distinguishes low logic voltage from start sag', () => {
  function classic(doc: SchematicDocument) {
    return updateSelectionProperties(
      doc,
      { kind: 'component', id: 'driver', ids: ['driver'] },
      { lowDropoutRegulator: false },
    )!;
  }
  const pair = { motors: ['gearmotor', 'gearmotor'], controls: 'buttons' } as const;
  const nominal = solve(
    classic(driveDocument({ ...pair, supply: ['battery-holder-aa-4'], mask: 1 })),
  );
  expect(nominal.v('+5V')).toBeLessThan(4.5);
  expect(circuitStateMessage(nominal.result)?.text).toContain('4,5 В');
  const stalled = solve(classic(driveDocument({ ...pair, supply: ['fresh-4'], mask: 5 })));
  expect(stalled.v('+5V')).toBeGreaterThan(4.5);
  expect(stalled.component('driver').lit).toBe(false);
  expect(circuitStateMessage(stalled.result)?.text).toContain('при пуске');
  expect(
    circuitStateMessage(solve(driveDocument({ ...pair, supply: ['fresh-4'], mask: 1 })).result),
  ).toBeNull();
});

it('independent forward/reverse and brake on each channel with no external resistor pack', () => {
  for (let mask = 0; mask < 16; mask++) {
    const doc = driveDocument({
      supply: ['battery-9v'],
      controls: 'buttons',
      motors: ['gearmotor', 'gearmotor'],
      mask,
    });
    const result = timedDrive(doc);
    for (const i of [0, 1]) {
      const bits = (mask >> (i * 2)) & 3;
      const rpm = result.components.find((c) => c.componentId === 'm' + i)!.outputRpm!;
      expect(Math.sign(rpm)).toBe(bits === 1 ? 1 : bits === 2 ? -1 : 0);
    }
    if (mask === 5) expect(result.diagnostics.some((d) => d.code === 'source_overload')).toBe(true);
  }
});

it('starts both TT shafts from one fresh 4×AA pack when the second button follows spin-up', () => {
  const doc = parse(
    driveDocument({
      supply: ['fresh-4'],
      controls: 'buttons',
      motors: ['gearmotor', 'gearmotor'],
      mask: 0,
    }),
  );
  // A single running circuit, including the input changes and actual rotor inertia.
  const session = createElectronicsAdvanceSession(doc, {
    requestedHorizonMicroseconds: 750_000,
    inputEvents: [
      { atMicroseconds: 100, targetId: 'button1', operation: 'state', payload: true },
      { atMicroseconds: 600_100, targetId: 'button3', operation: 'state', payload: true },
    ],
  });
  try {
    let frame = session.step();
    for (let i = 0; !frame && i < 10000; i++) frame = session.step();
    if (frame?.executionStatus !== 'ready') throw Error(JSON.stringify(frame?.diagnostics));
    const result = frame.observation;
    expect(result.quality.passed).toBe(true);
    for (const id of ['m0', 'm1'])
      expect(result.components.find((c) => c.componentId === id)!.outputRpm).toBeGreaterThan(200);
    expect(
      result.diagnostics.some((d) => d.severity === 'error' || d.code === 'l298n_logic_supply'),
    ).toBe(false);
  } finally {
    session.dispose();
  }
});

it('reopens an existing single jumper circuit and persists an explicit bare-input selection', () => {
  const doc = driveDocument({
    supply: ['battery-9v'],
    controls: 'jumper',
    motors: ['gearmotor', 'gearmotor'],
  });
  const saved = JSON.parse(JSON.stringify(doc));
  delete saved.components.find((part: { id: string }) => part.id === 'driver').stateProperties
    .inputPullDowns;
  const opened = normalizeLoadedDocument(saved);
  expect(opened.connections).toEqual(doc.connections);
  expect(solve(opened).component('m0').outputRpm).toBeGreaterThan(0);
  const strict = updateSelectionProperties(
    opened,
    { kind: 'component', id: 'driver', ids: ['driver'] },
    { inputPullDowns: false },
  )!;
  const reopened = normalizeLoadedDocument(JSON.parse(JSON.stringify(strict)));
  const result = analyseCircuit(parse(reopened), { simulationTimeMs: 5 });
  expect(result.solved).toBe(false);
  expect(result.diagnostics.find((d) => d.code === 'unsupported_topology')?.message).toContain(
    'IN2, IN3, IN4',
  );
  expect(result.diagnostics.find((d) => d.code === 'unsupported_topology')?.message).toContain(
    'подтяжку',
  );
});

it('does not mask an overvoltage or create a missing enable signal with the resistor pack', () => {
  const doc = driveDocument({
    supply: ['battery-9v'],
    controls: 'jumper',
    motors: ['gearmotor', 'gearmotor'],
  });
  const over = {
    ...doc,
    connections: doc.connections.map((w) =>
      w.to.terminal === 'IN1' ? { ...w, from: { ...w.from, terminal: '+12V' } } : w,
    ),
  };
  const missing = {
    ...doc,
    components: doc.components.map((c) =>
      c.id !== 'driver'
        ? c
        : {
            ...c,
            pinIds: [...c.pinIds!, 'ENA'],
            stateProperties: { ...c.stateProperties, enaJumperInstalled: false },
          },
    ),
  };
  for (const [invalid, detail] of [
    [over, 'напряжение'],
    [missing, 'ENA'],
  ] as const) {
    const result = analyseCircuit(parse(invalid), { simulationTimeMs: 5 });
    expect(result.solved).toBe(false);
    expect(result.diagnostics.find((d) => d.code === 'unsupported_topology')?.message).toContain(
      detail,
    );
  }
});

const sources = [
  ['battery-3v', false],
  ['battery-9v', true],
  ...[1, 2, 3, 4, 6, 8].map((n) => ['battery-holder-aa-' + n, n >= 4] as const),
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
it.each([
  [1, false, 0],
  [2, false, 1],
  [2, true, -1],
] as const)(
  'matches first-step power and shaft direction for a vibration motor on %i AA, reversed=%s',
  (cells, reversed, direction) => {
    const template = driveDocument({
      supply: ['battery-holder-aa-' + cells],
      motors: ['vibration-motor'],
    });
    const doc: SchematicDocument = {
      ...template,
      components: template.components.filter((c) => c.id === 's0' || c.id === 'm0'),
      connections: ['positive', 'negative'].map((terminal, i) => ({
        id: 'wire-' + i,
        from: { componentId: 's0', terminal: (i === 0) !== reversed ? 'BAT+' : 'BAT-' },
        to: { componentId: 'm0', terminal },
        color: '#253442',
      })),
    };
    for (const r of [analyseCircuit(parse(doc), { simulationTimeMs: 1 }), timedDrive(doc)]) {
      const motor = r.components.find((c) => c.componentId === 'm0')!;
      const supply = r.components.find((c) => c.componentId === 's0')!;
      expect(r.quality.passed).toBe(true);
      expect(Math.abs(motor.current)).toBeCloseTo(Math.abs(supply.current), 8);
      expect(Math.sign(motor.motorRpm!) || 0).toBe(direction);
      expect(r.quality.powerBalanceResidualWatt).toBeLessThanOrEqual(
        r.quality.powerBalanceToleranceWatt,
      );
    }
  },
);

it.each(['dc-motor', 'gearmotor'] as const)(
  'keeps a failed 0.5 A start visible during a held sample for two %s motors',
  (motor) => {
    const d = driveDocument({
      motors: [motor, motor],
      controls: 'buttons',
      voltage: 6.4,
      limit: 0.5,
      mask: 5,
    });
    for (const r of [solve(d).result, timedDrive(d)]) {
      expect(r.diagnostics.map((x) => x.code)).toEqual(['l298n_logic_supply']);
      expect(circuitStateMessage(r)?.text).toContain('при пуске');
      expect(r.components.find((x) => x.componentId === 'driver')!.lit).toBe(false);
      for (const id of ['m0', 'm1']) {
        const m = r.components.find((x) => x.componentId === id)!;
        expect(m.motorRpm).toBe(0);
        expect(Math.abs(m.voltageDrop)).toBeLessThan(0.01);
      }
    }
  },
);

it('158 · a single jumper runs only channel A, actual TT overvoltage remains visible', () => {
  const doc = driveDocument({
    supply: ['battery-9v'],
    motors: ['gearmotor', 'gearmotor'],
    controls: 'jumper',
    mask: 1,
  });
  const r = analyseCircuit(
    parse({
      ...doc,
      connections: doc.connections.map((w) =>
        w.to.componentId === 'm0'
          ? {
              ...w,
              to: { ...w.to, terminal: w.to.terminal === 'positive' ? 'negative' : 'positive' },
            }
          : w,
      ),
    }),
    { simulationTimeMs: 150 },
  );
  expect(r.components.find((c) => c.componentId === 'm0')!.outputRpm).toBeLessThan(0);
  expect(r.components.find((c) => c.componentId === 'm1')!.outputRpm).toBe(0);
  expect(circuitStateMessage(r)?.text).toContain('выше 6 В');
});

for (const voltage of [6.4, 7.5, 9, 12]) {
  it('CC/CV supply ' + voltage + ' V · underpowered and normal starts', () => {
    for (const limit of [0, 0.01, 0.02, 0.05, 0.1, 0.3, 0.5, 1.5]) {
      const { component } = solve(driveDocument({ voltage, limit }));
      expect(Math.abs(component('s0').current)).toBeLessThanOrEqual(limit + 0.00001);
      expect(Math.sign(component('m0').motorRpm!)).toBe(limit >= 0.5 ? 1 : 0);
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
it('two fresh AA pairs in series still exhibit startup sag with a classic regulator', () => {
  for (const supply of [['fresh-4'], ['fresh-2', 'fresh-2']]) {
    const { component, result } = solve(
      updateSelectionProperties(
        driveDocument({ supply, motors: ['gearmotor', 'gearmotor'], mask: 5 }),
        { kind: 'component', id: 'driver', ids: ['driver'] },
        { lowDropoutRegulator: false },
      )!,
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
      ['battery-3v', 'battery-holder-aa-1', 'battery-holder-aa-2', 'battery-holder-aa-3'].includes(
        supply[0]!,
      ) && supply.length === 1;
    for (const a of motors)
      for (const b of motors)
        for (let mask = 0; mask < 16; mask++) {
          const { component, result } = solve(driveDocument({ supply, motors: [a, b], mask }));
          const commands = [mask & 3, (mask >> 2) & 3].map((bits) =>
            bits === 1 ? 1 : bits === 2 ? -1 : 0,
          );
          if (!low && commands.some(Boolean)) {
            expect(component('driver').lit).toBe(true);
            expect(result.diagnostics.some((x) => x.code === 'l298n_logic_supply')).toBe(false);
          }
          for (const i of [0, 1]) {
            const actual = component('m' + i).motorRpm!;
            expect(Number.isFinite(actual)).toBe(true);
            expect(Math.sign(actual), [a, b, mask, i].join(' ')).toBe(low ? 0 : commands[i]);
          }
        }
  });
}
