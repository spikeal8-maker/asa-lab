/* @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import {
  advanceElectronicsToHorizon,
  createElectronicsAdvanceSession,
  type ElectronicsTimedState,
} from '@asa-lab/electronics/engine';
import { circuitStateMessage } from '../simulation-failure';
import { beforeAll, expect, it } from 'vitest';
import { parseElectronicsDocument, analyseCircuit } from '@asa-lab/electronics';
import {
  configureProductionLibrary,
  type OwnerCatalogManifest,
} from '../production-manifest-adapter';
import { schematicLayout } from '../schematic-layout';
import {
  addComponentToDocument,
  terminalPositionInDocument,
  sceneBounds,
} from '../workbench-document';
import { assemblies, buildAssembly, type Assembly } from '../assemblies';
import type { SchematicDocument } from '../../api';
beforeAll(() =>
  configureProductionLibrary(
    JSON.parse(
      readFileSync('apps/web/public/assets/electronics/component-database/catalog.json', 'utf8'),
    ) as OwnerCatalogManifest,
  ),
);
const blank: SchematicDocument = {
  schemaVersion: 4,
  components: [],
  connections: [],
  simulation: { running: false, maxIterations: 24 },
  viewport: { x: 0, y: 0, zoom: 1 },
};
it.each(['reverse-pair', 'reverse-four-dc-motor'])(
  'changes load on an already running shaft without restarting %s',
  (id) => {
    const doc = buildAssembly(
      blank,
      assemblies.find((a) => a.id === id)!,
    );
    const parsed = parseElectronicsDocument({
      ...doc,
      components: doc.components.map((c) => (c.id === 'left' ? { ...c, state: true } : c)),
    });
    if (!parsed.ok) throw Error(parsed.message);
    const document = parsed.document;
    const gear = id === 'reverse-pair';
    const load = gear ? 0.008 : 0.0004;
    let state: ElectronicsTimedState | undefined;
    let at = 0;
    function drive(operation?: string, payload?: number | boolean) {
      const session = createElectronicsAdvanceSession(document, {
        requestedHorizonMicroseconds: at + 150000,
        ...(state ? { state } : {}),
        ...(operation && payload !== undefined
          ? { inputEvents: [{ targetId: 'motor', operation, payload, atMicroseconds: at + 1 }] }
          : {}),
      });
      try {
        let frame;
        do {
          frame = session.step();
        } while (!frame);
        if (frame.executionStatus !== 'ready') throw Error(JSON.stringify(frame.diagnostics));
        expect(frame.observation.quality.passed).toBe(true);
        at += 150000;
        state = structuredClone(frame.state);
        const get = (key: string) =>
          frame.observation.components.find((p) => p.componentId === key)!;
        if (gear) expect(Math.abs(get('second').outputRpm!)).toBeGreaterThan(1);
        return get('motor');
      } finally {
        session.dispose();
      }
    }
    drive();
    // Fork the same spinning state. A DC motor may still be accelerating at 150 ms.
    const initial = structuredClone(state);
    const free = drive();
    state = initial;
    at = 150000;
    const loaded = drive('outputLoadTorqueNewtonMeter', load);
    expect(loaded.outputLoadTorqueNewtonMeter).toBe(load);
    expect(Math.abs(loaded.outputRpm!)).toBeLessThan(Math.abs(free.outputRpm!));
    expect(Math.abs(loaded.current)).toBeGreaterThan(Math.abs(free.current));
    expect(drive('shaftLocked', true).outputRpm).toBe(0);
    const released = drive('shaftLocked', false);
    expect(released.direction).toBe(free.direction);
    expect(released.outputLoadTorqueNewtonMeter).toBe(load);
    expect(Math.abs(drive('outputLoadTorqueNewtonMeter', 0).outputRpm!)).toBeGreaterThan(
      Math.abs(released.outputRpm!),
    );
  },
  20000,
);

it.each(['reverse-four-gearmotor', 'reverse-four-dc-motor'])(
  'holds an overloaded shaft still on 4 AA for either direction, then restarts %s',
  (id) => {
    const doc = buildAssembly(
      blank,
      assemblies.find((a) => a.id === id)!,
    );
    for (const key of ['left', 'right']) {
      const parsed = parseElectronicsDocument({
        ...doc,
        components: doc.components.map((c) =>
          c.id === key
            ? { ...c, state: true }
            : c.id === 'motor'
              ? {
                  ...c,
                  stateProperties: {
                    ...c.stateProperties,
                    outputLoadTorqueNewtonMeter: id.endsWith('gearmotor') ? 0.095 : 0.005,
                  },
                }
              : c,
        ),
      });
      if (!parsed.ok) throw Error(parsed.message);
      const start = advanceElectronicsToHorizon(parsed.document, {
        requestedHorizonMicroseconds: 25000,
      });
      if (start.executionStatus !== 'ready') throw Error(JSON.stringify(start.diagnostics));
      expect(start.observation.quality.passed).toBe(true);
      const motor = start.observation.components.find((c) => c.componentId === 'motor')!;
      expect(motor.outputRpm).toBe(0);
      expect(Math.abs(motor.current)).toBeGreaterThan(0.1);
      expect(start.observation.diagnostics).toContainEqual(
        expect.objectContaining({ code: 'motor_stalled', severity: 'warning' }),
      );
      const free = advanceElectronicsToHorizon(parsed.document, {
        state: start.state,
        requestedHorizonMicroseconds: 75000,
        inputEvents: [
          {
            atMicroseconds: 25001,
            operation: 'outputLoadTorqueNewtonMeter',
            targetId: 'motor',
            payload: 0,
          },
        ],
      });
      if (free.executionStatus !== 'ready') throw Error(JSON.stringify(free.diagnostics));
      expect(free.observation.quality.passed).toBe(true);
      expect(free.observation.components.find((c) => c.componentId === 'motor')?.direction).toBe(
        key === 'left' ? 'clockwise' : 'counterclockwise',
      );
    }
  },
  20000,
);

it.each(assemblies)('$id', (recipe) => {
  const d = buildAssembly(blank, recipe);
  for (const w of d.connections) {
    const point = (e: typeof w.from) =>
      terminalPositionInDocument(
        d,
        d.components.find((c) => c.id === e.componentId)!,
        e.terminal,
      )!;
    const path = [point(w.from), ...(w.vertices ?? []), point(w.to)];
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!,
        b = path[i]!;
      expect(a.x === b.x || a.y === b.y).toBe(true);
      expect(a).not.toEqual(b);
      const next = path[i + 1];
      if (next) {
        expect(
          (b.x - a.x) * (next.x - b.x) + (b.y - a.y) * (next.y - b.y),
          w.id,
        ).toBeGreaterThanOrEqual(0);
      }
    }
  }
  const parsed = parseElectronicsDocument(JSON.parse(JSON.stringify(d)));
  if (!parsed.ok) throw Error(parsed.message);
  expect(() => buildAssembly(d, recipe)).toThrow();
  const singlePack = recipe.id.startsWith('reverse-four-');
  if (singlePack) {
    expect(d.components.filter((c) => c.kind === 'source').map((c) => c.componentTypeId)).toEqual([
      'battery-holder-aa-4',
    ]);
    expect(d.components.filter((c) => c.kind === 'button')).toHaveLength(2);
    expect(d.components.some((c) => c.componentTypeId === 'arduino-uno')).toBe(false);
    expect(
      d.components.find((c) => c.id === 'driver')?.stateProperties?.regulatorJumperInstalled,
    ).toBe(true);
  }
  const states = recipe.id.startsWith('reverse') ? ['', 'left', 'right', 'both'] : ['', 'key'];
  for (const key of states) {
    const doc = {
      ...parsed.document,
      components: parsed.document.components.map((c) =>
        c.kind === 'button' ? { ...c, state: key === c.id || key === 'both' } : c,
      ),
    };
    const a = analyseCircuit(doc, { simulationTimeMs: 5 });
    expect(a.quality.passed).toBe(true);
    expect(a.status).toBe('solved');
    const part = (id: string) => a.components.find((x) => x.componentId === id)!;
    if (singlePack) {
      const rail = part('driver').terminalVoltages;
      expect(Number(rail['+5V']) - Number(rail.GND)).toBeGreaterThanOrEqual(4.5);
      expect(Number(rail['+5V']) - Number(rail.GND)).toBeLessThan(5);
      expect(Number(rail['+12V']) - Number(rail.GND)).toBeLessThan(6.4);
      expect(Math.sign(Number(rail.OUT1) - Number(rail.OUT2))).toBe(
        key === 'left' ? 1 : key === 'right' ? -1 : 0,
      );
      expect(a.diagnostics.map((t) => t.code)).toEqual(['circuit_ok']);
      const withPack = (voltage: number, lowDropoutRegulator: boolean) =>
        analyseCircuit(
          {
            ...doc,
            components: doc.components.map((c) =>
              c.id === 'bat'
                ? {
                    ...c,
                    value: voltage,
                    stateProperties: { ...c.stateProperties, internalResistanceOhm: 1.2 },
                  }
                : c.id === 'driver'
                  ? { ...c, stateProperties: { ...c.stateProperties, lowDropoutRegulator } }
                  : c,
            ),
          },
          { simulationTimeMs: 5 },
        );
      // At 5.6 V only the educational LDO has enough headroom to start.
      const loaded = withPack(5.6, true);
      expect(loaded.quality.passed).toBe(true);
      expect(loaded.diagnostics.map((t) => t.code)).toEqual(['circuit_ok']);
      expect(
        Math.sign(loaded.components.find((c) => c.componentId === 'motor')!.motorRpm!) || 0,
      ).toBe(key === 'left' ? 1 : key === 'right' ? -1 : 0);
      const depleted = withPack(4.4, true);
      expect(depleted.quality.passed).toBe(true);
      expect(depleted.components.find((c) => c.componentId === 'motor')?.motorRpm).toBe(0);
      expect(depleted.diagnostics).toContainEqual(
        expect.objectContaining({
          code: 'l298n_logic_supply',
          message: expect.stringContaining('VS'),
        }),
      );
      const flat = withPack(5.6, false);
      expect(flat.quality.passed).toBe(true);
      expect(flat.components.find((c) => c.componentId === 'motor')?.motorRpm).toBe(0);
      expect(flat.diagnostics.some((t) => t.code === 'l298n_logic_supply')).toBe(true);
    }
    switch (recipe.id) {
      case 'reverse-pair': {
        const sign = key === 'left' ? 1 : key === 'right' ? -1 : 0;
        expect(
          doc.components.filter((c) => c.kind === 'source').map((c) => c.componentTypeId),
        ).toEqual(['battery-holder-aa-4']);
        expect(doc.components.filter((c) => c.kind === 'button')).toHaveLength(2);
        expect(Math.sign(part('motor').motorRpm!)).toBe(sign);
        expect(Math.sign(part('second').motorRpm!)).toBe(sign);
        // The current can exceed the continuous rating at spin-up.
        // Both output shafts must accelerate through the brief voltage sag.
        expect(circuitStateMessage(a)).toBeNull();
        if (sign !== 0) {
          expect(part('bat').current).toBeGreaterThan(1);
          expect(a.diagnostics).toContainEqual(
            expect.objectContaining({ code: 'source_overload', severity: 'warning' }),
          );
          const steady = analyseCircuit(doc, { simulationTimeMs: 300 });
          expect(steady.quality.passed).toBe(true);
          expect(steady.diagnostics.map((t) => t.code)).toEqual(['circuit_ok']);
          for (const id of ['motor', 'second'])
            expect(
              steady.components.find((c) => c.componentId === id)!.outputRpm! * sign,
            ).toBeGreaterThan(100);
        }
        break;
      }
      case 'reverse-four-vibration-motor':
      case 'reverse-four-gearmotor':
      case 'reverse-four-dc-motor':
      case 'reverse':
        expect(Math.sign(part('motor').motorRpm!)).toBe(
          key === 'left' ? 1 : key === 'right' ? -1 : 0,
        );
        break;
      case 'fet':
        expect(part('fet').operatingRegion).toBe(key ? 'ohmic' : 'cutoff');
        expect(part('led').current).toBeCloseTo(key ? 0.00859 : 0, 4);
        break;
      case 'light':
      case 'blink':
        expect(part('led').brightness).toBeGreaterThan(0);
        break;
      case 'supply':
        expect(part('r').current).toBeCloseTo(0.005, 5);
        break;
      case 'tone':
        expect(part('piezo').frequencyHz).toBe(440);
        break;
      case 'bell':
        expect(part('bz').frequencyHz).toBe(key ? 2300 : 0);
        break;
      case 'square':
      case 'sine':
      case 'triangle':
        expect(part('scope').oscilloscopeFrequencyHz).toBe(100);
        break;
    }
    if (!doc.components.some((p) => p.kind === 'button')) break;
  }
});

it.each([
  ['regulated-power-supply'],
  ['battery-holder-aa-1', 'battery-holder-aa-1', 'battery-holder-aa-2'],
  ['battery-holder-aa-2', 'battery-holder-aa-3'],
  ['battery-9v'],
])(
  'drives both gearbox outputs forward and back from %s with the same two buttons',
  (...types: string[]) => {
    const recipe = assemblies.find((a) => a.id === 'reverse-pair')!;
    const d = buildAssembly(blank, recipe);
    const series = types.length > 1;
    const supply = types[0] === 'regulated-power-supply';
    const packs = types.map((type, i) => {
      const part = addComponentToDocument(d, type, { x: 140, y: 200 * i }, 'pack' + i).component;
      return {
        ...part,
        value: supply ? 6 : series ? Number(type.slice(-1)) * 1.5 : 9,
        stateProperties: {
          ...part.stateProperties,
          ...(supply ? { outputEnabled: true, currentLimitAmp: 3, voltageSetpointVolt: 6 } : {}),
        },
      };
    });
    const replace = (e: (typeof d.connections)[number]['from']) => {
      if (e.componentId !== 'bat') return e;
      const pos = e.terminal === 'BAT+';
      return {
        componentId: (pos ? packs[0] : packs.at(-1))!.id,
        terminal: series ? e.terminal : pos ? 'positive' : 'negative',
      };
    };
    for (const key of ['left', 'right']) {
      const parsed = parseElectronicsDocument({
        ...d,
        components: [
          ...d.components
            .filter((c) => c.id !== 'bat')
            .map((c) => (c.kind === 'button' ? { ...c, state: c.id === key } : c)),
          ...packs,
        ],
        connections: [
          ...d.connections.map((w) => ({ ...w, from: replace(w.from), to: replace(w.to) })),
          ...packs.slice(1).map((c, i) => ({
            id: 'bridge' + i,
            from: { componentId: packs[i]!.id, terminal: 'BAT-' },
            to: { componentId: c.id, terminal: 'BAT+' },
          })),
        ],
      });
      if (!parsed.ok) throw Error(parsed.message);
      const steady = analyseCircuit(parsed.document, { simulationTimeMs: 300 });
      expect(steady.status).toBe('solved');
      expect(steady.quality.passed).toBe(true);
      const drives = steady.components.filter(
        (c) => c.componentId === 'motor' || c.componentId === 'second',
      );
      expect(drives).toHaveLength(2);
      for (const drive of drives) expect(Math.sign(drive.outputRpm!)).toBe(key === 'left' ? 1 : -1);
      const overvoltage = !supply && types.length <= 2;
      expect(steady.diagnostics.some((d) => d.code === 'motor_overvoltage')).toBe(overvoltage);
    }
  },
);

it('keeps distinct signal and ground and joins contacts through a board', () => {
  const pair = buildAssembly(
    blank,
    assemblies.find((r) => r.id === 'sine')!,
  );
  const { document, component } = addComponentToDocument(
    pair,
    'breadboard-small',
    { x: 300, y: 710 },
    'board',
  );
  const [a, b] = component.internalConnections![0]!;
  const [signal, ground] = pair.connections;
  const layout = schematicLayout({
    ...document,
    connections: [
      ground!,
      { ...signal!, to: { componentId: 'board', terminal: a } },
      { ...signal!, id: 'bridge', from: { componentId: 'board', terminal: b } },
    ],
  });
  expect(layout.nets).toHaveLength(2);
  expect(layout.rows).toHaveLength(2);
  for (const pin of ['signal', 'ground']) {
    const pins = layout.rows.map((row) => row.pins.find((p) => p.pin === pin)!.net);
    expect(pins[0]).toBe(pins[1]);
  }
});
it('draws separate contacts for both outputs of the driver and the two buttons', () => {
  const d = buildAssembly(
    blank,
    assemblies.find((r) => r.id === 'reverse')!,
  );
  const layout = schematicLayout(d);
  expect(layout.nets).toHaveLength(7);
  expect(layout.rows.find((r) => r.component.id === 'driver')!.pins).toHaveLength(7);
});

it('fits outer wire bends without expanding component selection bounds', () => {
  const d = buildAssembly(
    blank,
    assemblies.find((a) => a.id === 'light')!,
  );
  const before = sceneBounds(d);
  const routed = {
    ...d,
    connections: d.connections.map((w) => ({
      ...w,
      vertices: [
        { x: -470, y: -370 },
        { x: 1710, y: 1350 },
      ],
    })),
  };
  expect(sceneBounds(routed)).toEqual(before);
  expect(sceneBounds(routed, true)).toEqual({ minX: -470, minY: -370, maxX: 1710, maxY: 1350 });
});

// Reproduce a resistor opening between clock observations. The branches share
// ground, so losing one source must not reset every winding or rotor.
it.each([
  ['dc-motor', false],
  ['vibration-motor', false],
  ['dc-motor', true],
  ['vibration-motor', true],
] as const)('continues after a series resistor fails under %s (parallel: %s)', (type, parallel) => {
  const branch: Pick<Assembly, 'parts' | 'wires'> = parallel
    ? {
        parts: [],
        wires: [
          ['link', 'lead-2', 'other', 'positive'],
          ['other', 'negative', 'cell', 'negative'],
        ],
      }
    : {
        parts: [['aa', 'battery-holder-aa-2', 100, 500]],
        wires: [
          ['aa', 'BAT+', 'other', 'positive'],
          ['other', 'negative', 'aa', 'BAT-'],
          ['cell', 'negative', 'aa', 'BAT-'],
        ],
      };
  const d = buildAssembly(blank, {
    id: 'source-trip',
    title: 'Перегрузка последовательного резистора',
    guide: '',
    parts: [
      ['cell', 'battery-3v', 100, 150],
      [
        'link',
        'resistor-axial',
        250,
        150,
        { value: 5, stateProperties: { powerRatingWatt: 0.001 } },
      ],
      ['motor', type, 425, 150],
      ...branch.parts,
      ['other', 'dc-motor', 425, 500],
    ],
    wires: [
      ['cell', 'positive', 'link', 'lead-1'],
      ['link', 'lead-2', 'motor', 'positive'],
      ['motor', 'negative', 'cell', 'negative'],
      ...branch.wires,
    ],
  });
  const parsed = parseElectronicsDocument(d);
  if (!parsed.ok) throw Error(parsed.message);
  const document = parsed.document;
  function run(requestedHorizonMicroseconds: number, state?: ElectronicsTimedState) {
    const session = createElectronicsAdvanceSession(document, {
      requestedHorizonMicroseconds,
      ...(state ? { state } : {}),
    });
    try {
      let frame = session.step();
      for (let n = 0; !frame && n < 1000; n++) frame = session.step();
      if (frame?.executionStatus !== 'ready') throw Error(JSON.stringify(frame?.diagnostics));
      expect(frame.observation.quality.passed).toBe(true);
      return frame;
    } finally {
      session.dispose();
    }
  }
  const early = run(25_000);
  expect(early.observation.diagnostics).toContainEqual(
    expect.objectContaining({ code: 'source_overload', componentIds: ['cell'] }),
  );
  // Only the undersized resistor is close to failure. The source stays intact.
  const c = early.state.continuation!;
  const clock = JSON.parse(c.serializedState) as {
    physicalState: { thermal: { componentId: string; accumulatedDamage: number }[] };
  };
  clock.physicalState.thermal.find((t) => t.componentId === 'link')!.accumulatedDamage = 0.99999;
  const after = run(30_000, {
    ...early.state,
    continuation: { ...c, serializedState: JSON.stringify(clock) },
  });
  const part = (id: string) => after.observation.components.find((p) => p.componentId === id)!;
  expect(part('link')).toMatchObject({ deviceHealth: 'failed_open', current: 0 });
  expect(part('cell')).toMatchObject({ deviceHealth: 'normal', current: 0 });
  if (type === 'dc-motor') expect(part('motor').outputRpm).toBeGreaterThan(0);
  expect(part('other').outputRpm).toBeGreaterThan(0);
  if (parallel) {
    expect(part('motor').current).toBeCloseTo(-part('other').current, 9);
    if (type === 'dc-motor') expect(part('motor').current).toBe(0);
    else expect(Math.abs(part('motor').current)).toBeGreaterThan(0.001);
  } else {
    expect(part('motor').current).toBe(0);
    expect(part('other').current).toBeGreaterThan(0);
    expect(part('other').outputRpm).toBeGreaterThan(
      early.observation.components.find((p) => p.componentId === 'other')!.outputRpm!,
    );
  }
  expect(circuitStateMessage(after.observation)?.code).toBe('component_failed');
  expect(after.observation.diagnostics).toContainEqual(
    expect.objectContaining({ code: 'component_failed', componentIds: ['link'] }),
  );
});
