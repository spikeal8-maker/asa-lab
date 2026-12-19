/* @vitest-environment jsdom */
import { beforeAll, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyseCircuit, parseElectronicsDocument } from '@asa-lab/electronics';
import { createElectronicsAdvanceSession } from '@asa-lab/electronics/engine';
import { configureProductionLibrary } from '../production-manifest-adapter';
import { normalizeLoadedDocument } from '../use-workbench-project-state';
import { updateSelectionProperties } from '../workbench-document';
import { dualSwitchDrive } from './drive-149';

beforeAll(() =>
  configureProductionLibrary(
    JSON.parse(
      readFileSync('apps/web/public/assets/electronics/component-database/catalog.json', 'utf8'),
    ),
  ),
);
function reopen(mask = 0, classic = false) {
  const saved = JSON.parse(JSON.stringify(dualSwitchDrive(mask)));
  const properties = saved.components[0].stateProperties;
  delete properties.inputPullDowns;
  delete properties.lowDropoutRegulator;
  const loaded = normalizeLoadedDocument(saved);
  expect(loaded.connections).toEqual(saved.connections);
  expect(loaded.connections).toHaveLength(14);
  const doc = classic
    ? updateSelectionProperties(
        loaded,
        { kind: 'component', id: 'driver', ids: ['driver'] },
        { lowDropoutRegulator: false },
      )!
    : loaded;
  const p = parseElectronicsDocument(JSON.parse(JSON.stringify(doc)));
  if (!p.ok) throw Error(p.message);
  return p.document;
}
it('solves a legacy catalog board identically before and after opening it in the editor', () => {
  const doc = dualSwitchDrive(5);
  const properties = doc.components.find((c) => c.id === 'driver')!.stateProperties!;
  delete properties.inputPullDowns;
  delete properties.lowDropoutRegulator;
  const parsed = parseElectronicsDocument(doc);
  if (!parsed.ok) throw Error(parsed.message);
  const raw = analyseCircuit(parsed.document, { simulationTimeMs: 25 });
  expect(raw.quality.passed).toBe(true);
  expect(raw.components).toEqual(analyseCircuit(reopen(5), { simulationTimeMs: 25 }).components);
});

function timed(events: number[][], duration: number) {
  const d = reopen();
  expect(d.components.filter((x) => x.kind === 'source')).toMatchObject([
    { componentTypeId: 'battery-holder-aa-4', value: 6 },
  ]);
  const session = createElectronicsAdvanceSession(d, {
    requestedHorizonMicroseconds: duration,
    inputEvents: events.map(([us, i, open]) => ({
      atMicroseconds: us!,
      targetId: 'sw' + i,
      operation: 'state',
      payload: !!open,
    })),
  });
  try {
    let frame = session.step();
    for (let n = 0; !frame && n < 10000; n++) frame = session.step();
    if (frame?.executionStatus !== 'ready') throw Error(JSON.stringify(frame?.diagnostics));
    const r = frame.observation;
    expect(r.quality.passed).toBe(true);
    // Inrush exceeds the holder's continuous rating for the first few ms.
    // Never hide it, and verify that it clears once both shafts accelerate.
    expect(r.diagnostics.map((x) => x.code)).toEqual(
      duration === 1100 ? ['source_overload'] : ['circuit_ok'],
    );
    return (id: string) => r.components.find((c) => c.componentId === id)!;
  } finally {
    session.dispose();
  }
}
it.each([
  [1, 3, -1, 1],
  [1, 4, -1, -1],
  [2, 3, 1, 1],
  [2, 4, 1, -1],
] as const)(
  '149 · switches %i and %i close in the same clock tick',
  (a, b, sa, sb) => {
    const get = timed(
      [
        [100, a],
        [100, b],
      ],
      350100,
    );
    expect(get('m0').outputRpm! * sa).toBeGreaterThan(200);
    expect(get('m1').outputRpm! * sb).toBeGreaterThan(200);
    expect(get('driver').lit).toBe(true);
    expect(Math.abs(get('s0').current)).toBeGreaterThan(0.25);
  },
  20000,
);
it('149 · real startup sag, then both shafts reverse in one running simulation', () => {
  const start = [
    [100, 1],
    [100, 3],
  ];
  const loaded = timed(start, 1100);
  const pins = loaded('driver').terminalVoltages;
  expect(pins['+12V']! - pins.GND!).toBeLessThan(5);
  expect(pins['+5V']! - pins.GND!).toBeGreaterThan(4.5);
  expect(pins['+12V']!).toBeGreaterThan(pins['+5V']!);
  expect(Math.abs(loaded('s0').current)).toBeGreaterThan(1);
  expect(Math.abs(loaded('m0').outputRpm!)).toBeLessThan(10);
  const reversed = timed(
    [...start, [350100, 1, 1], [350100, 3, 1], [350100, 2], [350100, 4]],
    1400100,
  );
  expect(reversed('m0').outputRpm).toBeGreaterThan(200);
  expect(reversed('m1').outputRpm).toBeLessThan(-200);
}, 30000);
it('149 · all sixteen switch states, including equal-input brake and both directions', () => {
  for (let m = 0; m < 16; m++) {
    const r = analyseCircuit(reopen(m), { simulationTimeMs: 5 });
    expect(r.quality.passed).toBe(true);
    for (let i = 0; i < 2; i++) {
      const bits = (m >> (i * 2)) & 3;
      const sign = bits === 1 ? 1 : bits === 2 ? -1 : 0;
      const rpm = r.components.find((x) => x.componentId === 'm' + i)!.outputRpm!;
      expect(Math.sign(rpm) || 0).toBe(sign === 0 ? 0 : i === 0 ? -sign : sign);
    }
  }
});
it('preserves an explicitly selected 78M05 across save and reopen', () => {
  const r = analyseCircuit(normalizeLoadedDocument(JSON.parse(JSON.stringify(reopen(5, true)))), {
    simulationTimeMs: 5,
  });
  expect(r.quality.passed).toBe(true);
  expect(r.diagnostics.map((d) => d.code)).toContain('l298n_logic_supply');
  for (const id of ['m0', 'm1'])
    expect(r.components.find((c) => c.componentId === id)?.outputRpm).toBe(0);
});
