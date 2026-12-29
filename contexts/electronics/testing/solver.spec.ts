import { describe, expect, it, vi } from 'vitest';
import * as linearSystem from '../domain/linear-system';
import * as linearDcModels from '../domain/models/linear-dc-models';
import {
  parseElectronicsDocument,
  type ComponentKind,
  type ElectronicsDocument,
  type SchematicComponent,
  type Terminal,
} from '../domain/document';
import { buildNetlist, terminalKey } from '../domain/netlist';
import { electricalModelFor } from '../domain/model-registry';
import {
  canonicalElectricalModelRegistry,
  electricalModelIdentityForComponent,
  electricalModelRegistryEntries,
} from '../domain/model-identity';
import {
  ledCurrentForSeriesResistance,
  ledBrightnessPercent,
  ordinaryLedProfile,
  ORDINARY_LED_PROFILES,
  rgbLedProfile,
  type OrdinaryLedColour,
  type RgbLedChannel,
} from '../domain/led-model';
import {
  prepareCircuitSolve,
  createArduinoOperatingPointReuse,
  createArduinoQualityLayoutOwner,
  takeArduinoQualityReceipt,
  arduinoQualityDictionaryKeys,
  releaseArduinoQualityReceipt,
  solveCircuit,
  solveCircuitWithHeldArduino,
  solveRcCircuitWithHeldArduino,
} from '../domain/solver';
import { arduinoSnapshotFromState } from '../domain/arduino-model';
import { advanceArduinoRuntime } from '../domain/arduino-program-runtime';
import {
  compileCircuit,
  createArduinoQualityTraversal,
  verifyCircuitQuality,
} from '../domain/simulation';
import type { ArduinoRuntimeState } from '../domain/arduino-program-runtime';
import {
  canonicalPhotoresistorProfileRegistry,
  photoresistorIlluminanceLux,
  photoresistorResistanceAtIlluminanceOhm,
  photoresistorResistanceOhm,
  PHOTORESISTOR_BRIGHT_RESISTANCE_OHM,
  PHOTORESISTOR_DARK_RESISTANCE_OHM,
  PHOTORESISTOR_PROFILE,
} from '../domain/photoresistor-model';
import {
  canonicalNonlinearDcProfileRegistry,
  DIODE_JUNCTION_PROFILES,
  nonlinearDcBranchesForComponent,
} from '../domain/models/nonlinear-dc-models';
import {
  canonicalIncandescentLampProfileRegistry,
  incandescentLampResistanceOhm,
  INCANDESCENT_LAMP_PROFILE,
} from '../domain/models/incandescent-lamp-model';

describe('advance-local immutable solve preparation', () => {
  const bytes = (value: unknown) =>
    JSON.stringify(value, (_key, entry) =>
      typeof entry === 'number' && Object.is(entry, -0) ? { negativeZero: true } : entry,
    );

  it.each([
    [
      'ordinary LED colour',
      component('load', 'led', 2),
      { stateProperties: { ledColour: 'blue' } },
    ],
    ['legacy diode knee', component('load', 'diode', 0.7), { value: 0.9 }],
    [
      'diode model profile',
      component('load', 'diode', 0.7, {
        componentTypeId: 'diode-do35',
        pinIds: ['anode', 'cathode'],
      }),
      { componentTypeId: 'diode-do41', modelProfileId: 'generic-rectifier-diode-do41' },
    ],
    [
      'RGB common terminal',
      component('load', 'rgb-led', 0, {
        componentTypeId: 'rgb-led',
        pinIds: ['red', 'common', 'green', 'blue'],
        stateProperties: { commonMode: 'common-cathode' },
      }),
      { stateProperties: { commonMode: 'common-anode' } },
    ],
    [
      'seven-segment common terminal',
      component('load', 'seven-segment', 0, {
        componentTypeId: 'seven-segment-display',
        pinIds: [
          'top-1',
          'top-2',
          'top-3',
          'top-4',
          'top-5',
          'bottom-1',
          'bottom-2',
          'bottom-3',
          'bottom-4',
          'bottom-5',
        ],
        stateProperties: { commonMode: 'common-cathode' },
      }),
      { stateProperties: { commonMode: 'common-anode' } },
    ],
  ] as const)('invalidates observation routing after changing %s', (_name, load, change) => {
    const [anode, cathode] =
      load.kind === 'rgb-led'
        ? ['red', 'common']
        : load.kind === 'seven-segment'
          ? ['top-4', 'top-3']
          : load.componentTypeId
            ? ['anode', 'cathode']
            : ['a', 'b'];
    const original = doc(
      [component('source', 'source', 5), component('resistor', 'resistor', 330), load],
      [
        connect('a', 'source', 'a', 'resistor', 'a'),
        connect('b', 'resistor', 'b', 'load', anode),
        connect('c', 'load', cathode, 'source', 'b'),
      ],
    );
    const preparation = prepareCircuitSolve(original);
    const solve = (document: ElectronicsDocument, prepared = false) =>
      solveCircuitWithHeldArduino(
        document,
        0,
        new Map(),
        undefined,
        undefined,
        undefined,
        prepared ? preparation : undefined,
      );
    expect(bytes(solve(original, true))).toBe(bytes(solve(original)));
    const changed: ElectronicsDocument = {
      ...original,
      components: original.components.map((entry) =>
        entry.id === 'load' ? { ...entry, ...change } : entry,
      ),
    };
    expect(preparation(changed)).toBeUndefined();
    expect(bytes(solve(changed, true))).toBe(bytes(solve(changed)));
    expect(bytes(solve(changed))).not.toBe(bytes(solve(original)));
  });

  it('does not freeze or rewrite caller-owned terminal arrays during preparation', () => {
    const original = series([component('load', 'resistor', 470, { pinIds: ['a', 'b'] })], 5);
    const terminals = original.components.find((entry) => entry.id === 'load')!.pinIds!;
    const before = bytes(original);
    expect(Object.isFrozen(terminals)).toBe(false);
    prepareCircuitSolve(original);
    expect(bytes(original)).toBe(before);
    expect(Object.isFrozen(terminals)).toBe(false);
  });

  it('rejects a stale token after parameter, topology, terminal or model changes', () => {
    const original = series([component('load', 'resistor', 470)], 5);
    const preparation = prepareCircuitSolve(original);
    const changes: ElectronicsDocument[] = [
      {
        ...original,
        components: original.components.map((entry) =>
          entry.id === 'load' ? { ...entry, value: 220 } : entry,
        ),
      },
      { ...original, connections: original.connections.slice(0, 1) },
      {
        ...original,
        components: original.components.map((entry) =>
          entry.id === 'load' ? { ...entry, pinIds: ['a'] } : entry,
        ),
      },
      {
        ...original,
        components: original.components.map((entry) =>
          entry.id === 'load' ? { ...entry, value: -1 } : entry,
        ),
      },
      {
        ...original,
        components: original.components.map((entry) =>
          entry.id === 'load'
            ? { ...entry, kind: 'visual', componentTypeId: 'unknown-model' }
            : entry,
        ),
      },
    ];
    for (const changed of changes) {
      const direct = solveCircuitWithHeldArduino(changed, 0, new Map());
      const stale = solveCircuitWithHeldArduino(
        changed,
        0,
        new Map(),
        undefined,
        undefined,
        undefined,
        preparation,
      );
      expect(bytes(stale)).toBe(bytes(direct));
      expect(bytes(stale)).not.toBe(bytes(solveCircuitWithHeldArduino(original, 0, new Map())));
    }
  });

  it('recomputes generator voltage and Arduino output/high-Z/runtime fault for every frame', () => {
    const generator = component('generator', 'source', 100, {
      componentTypeId: 'signal-generator',
      pinIds: ['signal', 'ground'],
      stateProperties: {
        waveform: 'sine',
        frequencyHz: 100,
        amplitudeVpp: 4,
        dcOffsetVolt: 1,
        outputEnabled: true,
      },
    });
    const source =
      'void setup(){pinMode(13,OUTPUT);digitalWrite(13,HIGH);}void loop(){delay(1000);}';
    const uno = component('uno', 'visual', 5, {
      componentTypeId: 'arduino-uno',
      pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1'],
      stateProperties: { arduinoSource: source },
    });
    const document = doc(
      [generator, uno, component('load', 'resistor', 1000)],
      [
        connect('a', 'generator', 'signal', 'load', 'a'),
        connect('b', 'load', 'b', 'generator', 'ground'),
        connect('gnd', 'uno', 'power-gnd-1', 'generator', 'ground'),
      ],
    );
    const preparation = prepareCircuitSolve(document);
    const initial = advanceArduinoRuntime(source).state;
    const variants = [
      initial,
      { ...initial, outputVoltages: { d13: 0 } },
      { ...initial, pinModes: { d13: 'INPUT' as const }, outputVoltages: {} },
      { ...initial, faults: [{ code: 'arithmetic_error' as const, message: 'division by zero' }] },
    ];
    const frames = variants.flatMap((state) =>
      [0, 2.5].map((time) => {
        const snapshots = new Map([['uno', arduinoSnapshotFromState(state)]]);
        const direct = solveCircuitWithHeldArduino(document, time, snapshots);
        const prepared = solveCircuitWithHeldArduino(
          document,
          time,
          snapshots,
          undefined,
          undefined,
          undefined,
          preparation,
        );
        expect(bytes(prepared)).toBe(bytes(direct));
        return prepared;
      }),
    );
    expect(frames[0]!.solved, JSON.stringify(frames[0]!.diagnostics)).toBe(true);
    expect(
      frames[0]!.components.find((entry) => entry.componentId === 'load')!.voltageDrop,
    ).not.toBe(frames[1]!.components.find((entry) => entry.componentId === 'load')!.voltageDrop);
    expect(
      frames[0]!.components.find((entry) => entry.componentId === 'uno')!.terminalVoltages['d13'],
    ).toBeCloseTo(5, 8);
    expect(
      frames[2]!.components.find((entry) => entry.componentId === 'uno')!.terminalVoltages['d13'],
    ).toBe(0);
    expect(
      frames[4]!.components.find((entry) => entry.componentId === 'uno')!.terminalVoltages['d13'],
    ).toBe(0);
    expect(frames[6]!.status).toBe('invalid');
    expect(frames[6]!.diagnostics.some((entry) => entry.code === 'arduino_arithmetic_error')).toBe(
      true,
    );
  });

  it('keeps carried meter fuse and thermal failure dynamic even at the same physical time', () => {
    const source = component('source', 'source', 3);
    const load = component('load', 'resistor', 100);
    const meter = component('meter', 'visual', 0, {
      componentTypeId: 'multimeter',
      pinIds: ['com', 'v-ohm-ma'],
      stateProperties: { measurementMode: 'dc-current', meterRange: '400ma' },
    });
    const document = doc(
      [source, load, meter],
      [
        connect('a', 'source', 'a', 'load', 'a'),
        connect('b', 'load', 'b', 'meter', 'v-ohm-ma'),
        connect('c', 'meter', 'com', 'source', 'b'),
      ],
    );
    const preparation = prepareCircuitSolve(document);
    const initial = solveRcCircuitWithHeldArduino(document, 0, new Map());
    expect(initial.solved).toBe(true);
    const history = initial.transientState!;
    const blown = {
      ...history,
      multimeterFuses: history.multimeterFuses!.map((entry) => ({
        ...entry,
        fuseState: 'blown' as const,
      })),
    };
    const failed = {
      ...history,
      thermal: history.thermal.map((entry) => ({ ...entry, failureMode: 'open' as const })),
    };
    for (const state of [history, blown, failed]) {
      const direct = solveRcCircuitWithHeldArduino(document, 0, new Map(), state);
      const prepared = solveRcCircuitWithHeldArduino(
        document,
        0,
        new Map(),
        state,
        undefined,
        undefined,
        undefined,
        preparation,
      );
      expect(bytes(prepared)).toBe(bytes(direct));
    }
    const fused = solveRcCircuitWithHeldArduino(
      document,
      0,
      new Map(),
      blown,
      undefined,
      undefined,
      undefined,
      preparation,
    );
    expect(fused.components.find((entry) => entry.componentId === 'meter')!.meterFuseState).toBe(
      'blown',
    );
    const failedFrame = solveRcCircuitWithHeldArduino(
      document,
      0,
      new Map(),
      failed,
      undefined,
      undefined,
      undefined,
      preparation,
    );
    expect(bytes(failedFrame)).not.toBe(bytes(initial));
  });
});

describe('advance-local Arduino algebraic operating point', () => {
  const source = 'void setup(){pinMode(13,OUTPUT);digitalWrite(13,HIGH);}void loop(){delay(1000);}';
  const fixture = () =>
    doc(
      [
        component('uno', 'visual', 5, {
          componentTypeId: 'arduino-uno',
          pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1'],
          stateProperties: { arduinoSource: source },
        }),
        component('r', 'resistor', 330, {
          componentTypeId: 'resistor-axial',
          pinIds: ['lead-1', 'lead-2'],
        }),
        component('led', 'led', 2, {
          componentTypeId: 'led-5mm',
          pinIds: ['anode', 'cathode'],
        }),
      ],
      [
        connect('a', 'uno', 'd13', 'r', 'lead-1'),
        connect('b', 'r', 'lead-2', 'led', 'anode'),
        connect('c', 'led', 'cathode', 'uno', 'power-gnd-1'),
      ],
    );
  const snapshots = (state: ArduinoRuntimeState) =>
    new Map([['uno', arduinoSnapshotFromState(state)]]);
  const encode = (value: unknown) =>
    JSON.stringify(value, (_key, entry) =>
      entry === undefined
        ? { undefined: true }
        : typeof entry === 'number'
          ? Object.is(entry, -0)
            ? { number: '-0' }
            : !Number.isFinite(entry)
              ? { number: String(entry) }
              : entry
          : entry,
    );

  it('binds a one-use quality receipt to the final physical overlay and exact document', () => {
    const document = fixture();
    const reuse = createArduinoOperatingPointReuse();
    const layout = createArduinoQualityLayoutOwner(reuse);
    const state = snapshots(advanceArduinoRuntime(source).state);
    const solve = () =>
      solveRcCircuitWithHeldArduino(
        document,
        0,
        state,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        reuse,
      );
    try {
      const frame = solve();
      expect(frame.transientState).toBeDefined();
      expect(takeArduinoQualityReceipt(layout.owner, frame, { ...document })).toBeUndefined();
      expect(takeArduinoQualityReceipt(layout.owner, frame, document)).toBeUndefined();
      const current = solve();
      const receipt = takeArduinoQualityReceipt(layout.owner, current, document);
      expect(receipt).toBeDefined();
      expect(takeArduinoQualityReceipt(layout.owner, current, document)).toBeUndefined();
      const record = current.components.find(
        (entry) => entry.componentId === 'led',
      )!.terminalVoltages;
      expect(arduinoQualityDictionaryKeys(receipt!, record)).toStrictEqual(Object.keys(record));
      releaseArduinoQualityReceipt(receipt!);
      expect(arduinoQualityDictionaryKeys(receipt!, record)).toBeUndefined();
    } finally {
      layout.dispose();
    }
  });

  it('checks fresh thermal-open records instead of borrowing the closed template layout', () => {
    const document = fixture();
    const compiled = compileCircuit(document);
    const reuse = createArduinoOperatingPointReuse();
    const layout = createArduinoQualityLayoutOwner(reuse);
    const quality = createArduinoQualityTraversal(document, compiled, layout.owner);
    const state = snapshots(advanceArduinoRuntime(source).state);
    const solve = (time: number, physical?: Parameters<typeof solveRcCircuitWithHeldArduino>[3]) =>
      solveRcCircuitWithHeldArduino(
        document,
        time,
        state,
        physical,
        undefined,
        undefined,
        undefined,
        undefined,
        reuse,
      );
    try {
      const first = solve(0);
      quality.verify(first, {});
      const saved = encode(first);
      const failedState = {
        ...first.transientState!,
        thermal: first.transientState!.thermal.map((entry) =>
          entry.componentId === 'led'
            ? { ...entry, failureMode: 'open' as const, accumulatedDamage: 1 }
            : entry,
        ),
      };
      const open = solve(1, failedState);
      const led = open.components.find((entry) => entry.componentId === 'led')!;
      expect(led.current).toBe(0);
      expect(led.terminalCurrents).not.toBe(
        first.components.find((entry) => entry.componentId === 'led')!.terminalCurrents,
      );
      expect(quality.verify(open, { simulationTimeMs: 1 })).toStrictEqual(
        verifyCircuitQuality(document, compiled, open, { simulationTimeMs: 1 }),
      );
      expect(encode(first)).toBe(saved);
      const next = solve(2, open.transientState);
      expect(quality.verify(next, { simulationTimeMs: 2 })).toStrictEqual(
        verifyCircuitQuality(document, compiled, next, { simulationTimeMs: 2 }),
      );
      expect(next.components.find((entry) => entry.componentId === 'led')!.current).toBe(0);
    } finally {
      quality.dispose();
      layout.dispose();
    }
  });

  it('releases pending receipt references on disposal without a solve or replay', () => {
    const document = fixture();
    const reuse = createArduinoOperatingPointReuse();
    const layout = createArduinoQualityLayoutOwner(reuse);
    const frame = solveCircuitWithHeldArduino(
      document,
      1,
      snapshots(advanceArduinoRuntime(source).state),
      undefined,
      undefined,
      undefined,
      undefined,
      reuse,
    );
    const saved = encode(frame);
    const solve = vi.spyOn(linearSystem, 'solveLinear');
    try {
      layout.dispose();
      layout.dispose();
      expect(takeArduinoQualityReceipt(layout.owner, frame, document)).toBeUndefined();
      expect(solve).not.toHaveBeenCalled();
      expect(encode(frame)).toBe(saved);
    } finally {
      solve.mockRestore();
    }
  });

  it('reuses numerical work while rebuilding current controller and independent result objects', () => {
    const document = fixture();
    const reuse = createArduinoOperatingPointReuse();
    const state = advanceArduinoRuntime(source).state;
    const solve = (time: number, current = state) =>
      solveCircuitWithHeldArduino(
        document,
        time,
        snapshots(current),
        undefined,
        undefined,
        undefined,
        undefined,
        reuse,
      );
    const spy = vi.spyOn(linearSystem, 'solveLinear');
    try {
      const first = solve(1);
      expect(first.solved).toBe(true);
      expect(spy).toHaveBeenCalled();
      spy.mockClear();
      const current = { ...state, programCounter: 19, variables: { pupilCounter: 23 } };
      const second = solve(2, current);
      expect(spy).not.toHaveBeenCalled();
      expect(second).not.toBe(first);
      expect(second.components).not.toBe(first.components);
      expect(second.controllerState?.simulationTimeMs).toBe(2);
      expect(second.controllerState?.boards[0]?.runtime).toEqual(current);
      expect(second.iterations).toBe(first.iterations);
      const uncached = solveCircuitWithHeldArduino(document, 2, snapshots(current));
      expect(encode(second)).toBe(encode(uncached));
      spy.mockClear();
      // A new scheduler advance owns a new cache, even for the same document.
      solveCircuitWithHeldArduino(
        document,
        2,
        snapshots(current),
        undefined,
        undefined,
        undefined,
        undefined,
        createArduinoOperatingPointReuse(),
      );
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('returns before generic model reconstruction and shares only frozen electrical subtrees', () => {
    const document = fixture();
    const reuse = createArduinoOperatingPointReuse();
    const state = advanceArduinoRuntime(source).state;
    const solve = (time: number) =>
      solveCircuitWithHeldArduino(
        document,
        time,
        snapshots({ ...state, variables: { currentTime: time } }),
        undefined,
        undefined,
        undefined,
        undefined,
        reuse,
      );
    const first = solve(1);
    const spy = vi.spyOn(linearDcModels, 'createLinearDcDevice');
    try {
      const second = solve(2);
      expect(spy).not.toHaveBeenCalled();
      const third = solve(3);
      expect(third).not.toBe(second);
      expect(third.components).not.toBe(second.components);
      expect(third.components[0]).not.toBe(second.components[0]);
      expect(third.nodes).toBe(second.nodes);
      expect(third.controllerState?.simulationTimeMs).toBe(3);
      expect(third.controllerState?.boards[0]?.runtime.variables).toEqual({ currentTime: 3 });
      for (const result of [first, second, third])
        for (const component of result.components)
          for (const key of [
            'terminalVoltages',
            'terminalCurrents',
            'branchCurrents',
            'branchBrightness',
          ] as const) {
            const values = component[key];
            if (!values) continue;
            expect(Object.isFrozen(values)).toBe(true);
            expect(Reflect.set(values, Object.keys(values)[0] ?? 'newTerminal', 12345)).toBe(false);
          }
      expect(Object.isFrozen(second.nodes)).toBe(true);
      for (const node of second.nodes) {
        expect(Object.isFrozen(node)).toBe(true);
        expect(Object.isFrozen(node.terminals)).toBe(true);
        expect(Reflect.set(node, 'voltage', 12345)).toBe(false);
      }
      // A caller violating a root object's readonly type cannot poison the template.
      Reflect.set(first.components[0]!, 'voltageDrop', 12345);
      Reflect.set(second.components[0]!, 'voltageDrop', 12345);
      const expected = solveCircuitWithHeldArduino(
        document,
        4,
        snapshots({ ...state, variables: { currentTime: 4 } }),
      );
      expect(encode(solve(4))).toBe(encode(expected));
      expect(first.controllerState?.simulationTimeMs).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it.each([330, 150, 149.9999, 100, 10])(
    'preserves original raw stress and diagnostic decisions at resistance %s',
    (resistance) => {
      const original = fixture();
      const document = {
        ...original,
        components: original.components.map((entry) =>
          entry.id === 'r' ? { ...entry, value: resistance } : entry,
        ),
      };
      const snapshot = snapshots(advanceArduinoRuntime(source).state);
      const expected = solveCircuitWithHeldArduino(document, 1, snapshot);
      const reuse = createArduinoOperatingPointReuse();
      for (let repeat = 0; repeat < 3; repeat++)
        expect(
          encode(
            solveCircuitWithHeldArduino(
              document,
              1,
              snapshot,
              undefined,
              undefined,
              undefined,
              undefined,
              reuse,
            ),
          ),
        ).toBe(encode(expected));
      if (expected.diagnostics.some((entry) => entry.code !== 'circuit_ok')) {
        const spy = vi.spyOn(linearDcModels, 'createLinearDcDevice');
        try {
          expect(
            encode(
              solveCircuitWithHeldArduino(
                document,
                1,
                snapshot,
                undefined,
                undefined,
                undefined,
                undefined,
                reuse,
              ),
            ),
          ).toBe(encode(expected));
          expect(spy).toHaveBeenCalled();
        } finally {
          spy.mockRestore();
        }
      }
    },
  );

  it('reuses recurring independent three-port states with exact fresh-solve results', () => {
    const original = fixture();
    const document = {
      ...original,
      components: [
        ...original.components.map((entry) =>
          entry.id === 'uno' ? { ...entry, pinIds: [...entry.pinIds!, 'd12', 'd11'] } : entry,
        ),
        ...[12, 11].flatMap((pin) => [
          component(`r${pin}`, 'resistor', pin === 12 ? 680 : 1000, {
            componentTypeId: 'resistor-axial',
            pinIds: ['lead-1', 'lead-2'],
          }),
          component(`led${pin}`, 'led', 2, {
            componentTypeId: 'led-5mm',
            pinIds: ['anode', 'cathode'],
          }),
        ]),
      ],
      connections: [
        ...original.connections,
        ...[12, 11].flatMap((pin) => [
          connect(`a${pin}`, 'uno', `d${pin}`, `r${pin}`, 'lead-1'),
          connect(`b${pin}`, `r${pin}`, 'lead-2', `led${pin}`, 'anode'),
          connect(`c${pin}`, `led${pin}`, 'cathode', 'uno', 'power-gnd-1'),
        ]),
      ],
    };
    const state = advanceArduinoRuntime(source).state;
    const reuse = createArduinoOperatingPointReuse();
    const solve = (bits: number, prepared: boolean) =>
      solveCircuitWithHeldArduino(
        document,
        bits,
        snapshots({
          ...state,
          variables: { independentPattern: bits },
          pinModes: { d13: 'OUTPUT', d12: 'OUTPUT', d11: 'OUTPUT' },
          outputVoltages: { d13: bits & 1 ? 5 : 0, d12: bits & 2 ? 5 : 0, d11: bits & 4 ? 5 : 0 },
        }),
        undefined,
        undefined,
        undefined,
        undefined,
        prepared ? reuse : undefined,
      );
    const expected = Array.from({ length: 8 }, (_, bits) => solve(bits, false));
    for (let bits = 0; bits < 8; bits++) {
      expect(expected[bits]?.solved).toBe(true);
      expect(encode(solve(bits, true))).toBe(encode(expected[bits]));
    }
    const spy = vi.spyOn(linearSystem, 'solveLinear');
    try {
      // Revisit all combinations in reverse, then repeat the original order.
      for (const bits of [7, 6, 5, 4, 3, 2, 1, 0, 0, 1, 2, 3, 4, 5, 6, 7])
        expect(encode(solve(bits, true))).toBe(encode(expected[bits]));
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('bounds recurring numerical points and evicts the least recently used exact state', () => {
    const document = fixture();
    const state = advanceArduinoRuntime(source).state;
    const reuse = createArduinoOperatingPointReuse();
    const solve = (index: number, prepared: boolean) =>
      solveCircuitWithHeldArduino(
        document,
        10,
        snapshots({ ...state, outputVoltages: { d13: index / 10 } }),
        undefined,
        undefined,
        undefined,
        undefined,
        prepared ? reuse : undefined,
      );
    const expected = Array.from({ length: 33 }, (_, index) => solve(index, false));
    for (let index = 0; index < 32; index++)
      expect(encode(solve(index, true))).toBe(encode(expected[index]));
    expect(encode(solve(0, true))).toBe(encode(expected[0]));
    expect(encode(solve(32, true))).toBe(encode(expected[32]));
    const spy = vi.spyOn(linearSystem, 'solveLinear');
    try {
      expect(encode(solve(0, true))).toBe(encode(expected[0]));
      expect(spy).not.toHaveBeenCalled();
      expect(encode(solve(1, true))).toBe(encode(expected[1]));
      expect(spy).toHaveBeenCalled();
      spy.mockClear();
      expect(encode(solve(0, true))).toBe(encode(expected[0]));
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('invalidates GPIO, high impedance, pull-up, signed zero, tone and runtime faults', () => {
    const document = fixture();
    const reuse = createArduinoOperatingPointReuse();
    const state = advanceArduinoRuntime(source).state;
    const variants: ArduinoRuntimeState[] = [
      state,
      { ...state, outputVoltages: { d13: 0 } },
      { ...state, outputVoltages: { d13: -0 } },
      { ...state, outputVoltages: {} },
      { ...state, pinModes: { d13: 'INPUT' }, outputVoltages: {} },
      { ...state, pinModes: { d13: 'INPUT_PULLUP' }, outputVoltages: {} },
      { ...state, tones: { d13: { frequencyHz: 500 } } },
      { ...state, faults: [{ code: 'arithmetic_error', message: 'division by zero' }] },
      { ...state, outputVoltages: { d13: NaN } },
      { ...state, outputVoltages: { d13: Infinity } },
      state,
    ];
    for (const [index, current] of [...variants, ...[...variants].reverse()].entries()) {
      const expected = solveCircuitWithHeldArduino(document, index, snapshots(current));
      for (let repeat = 0; repeat < 2; repeat++)
        expect(
          encode(
            solveCircuitWithHeldArduino(
              document,
              index,
              snapshots(current),
              undefined,
              undefined,
              undefined,
              undefined,
              reuse,
            ),
          ),
        ).toBe(encode(expected));
    }
  });

  it('drops retained points when supplied diagnostics or a changed document', () => {
    const document = fixture();
    const state = advanceArduinoRuntime(source).state;
    const reuse = createArduinoOperatingPointReuse();
    const solve = (currentDocument = document, current = state) =>
      solveCircuitWithHeldArduino(
        currentDocument,
        10,
        snapshots(current),
        undefined,
        undefined,
        undefined,
        undefined,
        reuse,
      );
    const expected = solveCircuitWithHeldArduino(document, 10, snapshots(state));
    const spy = vi.spyOn(linearSystem, 'solveLinear');
    try {
      for (const invalidate of [
        () =>
          reuse(
            document,
            [],
            snapshots({ ...state, faults: [{ code: 'arithmetic_error', message: 'fault' }] }),
            new Set(),
          ),
        () => solve({ ...document, connections: document.connections.slice(1) }),
      ]) {
        solve();
        solve(document, { ...state, outputVoltages: { d13: 0 } });
        invalidate();
        spy.mockClear();
        expect(encode(solve())).toBe(encode(expected));
        expect(spy).toHaveBeenCalled();
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('rebuilds carried temperature, damage and failed-open observations', () => {
    const document = fixture();
    const snapshot = snapshots(advanceArduinoRuntime(source).state);
    const reuse = createArduinoOperatingPointReuse();
    const initial = solveRcCircuitWithHeldArduino(document, 1, snapshot).transientState!;
    expect(initial.thermal.length).toBeGreaterThan(0);
    for (const thermal of [
      initial.thermal,
      initial.thermal.map((entry) => ({
        ...entry,
        temperatureCelsius: 80,
        accumulatedDamage: 0.123,
      })),
      initial.thermal.map((entry) => ({ ...entry, failureMode: 'open' as const })),
      initial.thermal,
    ]) {
      const carried = { ...initial, thermal };
      const expected = solveRcCircuitWithHeldArduino(document, 2, snapshot, carried);
      const actual = solveRcCircuitWithHeldArduino(
        document,
        2,
        snapshot,
        carried,
        undefined,
        undefined,
        undefined,
        undefined,
        reuse,
      );
      expect(encode(actual)).toBe(encode(expected));
    }
  });

  it('rejects stale document identity, unknown model versions and other electrical models', () => {
    const original = fixture();
    const reuse = createArduinoOperatingPointReuse();
    const snapshot = snapshots(advanceArduinoRuntime(source).state);
    const documents = [
      original,
      {
        ...original,
        components: original.components.map((entry) =>
          entry.id === 'r' ? { ...entry, value: 470 } : entry,
        ),
      },
      { ...original, connections: original.connections.slice(1) },
      {
        ...original,
        components: original.components.map((entry) =>
          entry.id === 'r'
            ? {
                ...entry,
                ...electricalModelIdentityForComponent(entry),
                electricalModelVersion: 999,
              }
            : entry,
        ),
      },
      ...['capacitor', 'lamp', 'photoresistor', 'potentiometer', 'source'].map((kind) => ({
        ...original,
        components: [...original.components, component('other', kind as ComponentKind, 1)],
      })),
      original,
    ];
    for (const document of documents) {
      const expected = solveCircuitWithHeldArduino(document, 0, snapshot);
      for (let repeat = 0; repeat < 2; repeat++)
        expect(
          encode(
            solveCircuitWithHeldArduino(
              document,
              0,
              snapshot,
              undefined,
              undefined,
              undefined,
              undefined,
              reuse,
            ),
          ),
        ).toBe(encode(expected));
    }
  });
});

function component(
  id: string,
  kind: ComponentKind,
  value: number,
  options: Partial<SchematicComponent> = {},
): SchematicComponent {
  return { id, kind, position: { x: 0, y: 0 }, value, ...options };
}

function connect(
  id: string,
  from: string,
  fromTerminal: Terminal,
  to: string,
  toTerminal: Terminal,
) {
  return {
    id,
    from: { componentId: from, terminal: fromTerminal },
    to: { componentId: to, terminal: toTerminal },
    color: '#e3212b',
    vertices: [],
  };
}

function doc(
  components: SchematicComponent[],
  connections: ReturnType<typeof connect>[],
): ElectronicsDocument {
  const parsed = parseElectronicsDocument({
    schemaVersion: 2,
    components,
    connections,
    viewport: { x: 0, y: 0, zoom: 1 },
    simulation: { running: false, maxIterations: 24 },
  });
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.document;
}

function series(parts: SchematicComponent[], voltage = 5): ElectronicsDocument {
  const source = component('source', 'source', voltage);
  const connections = [connect('wire-0', 'source', 'a', parts[0]!.id, 'a')];
  parts.forEach((part, index) => {
    const next = parts[index + 1];
    connections.push(
      next
        ? connect(`wire-${index + 1}`, part.id, 'b', next.id, 'a')
        : connect(`wire-${index + 1}`, part.id, 'b', 'source', 'b'),
    );
  });
  return doc([source, ...parts], connections);
}

function resultFor(document: ElectronicsDocument, componentId: string) {
  return solveCircuit(document).components.find((result) => result.componentId === componentId);
}

function deterministicResistanceSamples(count: number): readonly number[] {
  let state = 0x6d2b79f5;
  const samples = Array.from({ length: count }, () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    const unit = state / 0x1_0000_0000;
    // Exercise decimal values across seven orders of magnitude without relying
    // on a test runner's random seed.
    return Number((10 ** (-2 + unit * 7)).toPrecision(10));
  });
  return [0, ...samples].sort((left, right) => left - right);
}

describe('generic mutable callback observation order', () => {
  it('enumerates a borrowed terminal alias after the resistor stamp', () => {
    const pins: string[] = ['a', 'b'];
    const document: ElectronicsDocument = {
      schemaVersion: 4,
      components: [
        component('source', 'source', 5),
        component('r', 'resistor', 470, { pinIds: pins }),
      ],
      connections: [
        connect('positive', 'source', 'a', 'r', 'a'),
        connect('negative', 'r', 'b', 'source', 'b'),
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
      simulation: { running: false, maxIterations: 24 },
    };
    const original = solveCircuit(document);
    expect(original.solved).toBe(true);
    const expected = {
      ...original,
      components: original.components.map((entry) =>
        entry.componentId === 'r'
          ? {
              ...entry,
              terminalVoltages: {
                b: entry.terminalVoltages.b,
                a: entry.terminalVoltages.a,
              },
            }
          : entry,
      ),
    };
    const stamp = linearDcModels.RESISTOR_DEVICE_MODEL.stampDc;
    let stamps = 0;
    linearDcModels.RESISTOR_DEVICE_MODEL.stampDc = (context, instance) => {
      stamp(context, instance);
      if (instance.componentId === 'r') {
        stamps++;
        pins.splice(0, pins.length, 'b', 'a');
      }
    };
    try {
      const actual = solveCircuit(document);
      expect(stamps).toBeGreaterThan(0);
      expect(actual.solved).toBe(true);
      expect(
        Object.keys(actual.components.find((entry) => entry.componentId === 'r')!.terminalVoltages),
      ).toEqual(['b', 'a']);
      expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
    } finally {
      linearDcModels.RESISTOR_DEVICE_MODEL.stampDc = stamp;
    }
  });

  it('reads each later terminal alias after earlier model observation callbacks', () => {
    const laterPins: string[] = ['a', 'b'];
    const document: ElectronicsDocument = {
      schemaVersion: 4,
      components: [
        component('source', 'source', 5),
        component('first', 'resistor', 470),
        component('later', 'resistor', 470, { pinIds: laterPins }),
      ],
      connections: [
        connect('positive', 'source', 'a', 'first', 'a'),
        connect('series', 'first', 'b', 'later', 'a'),
        connect('negative', 'later', 'b', 'source', 'b'),
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
      simulation: { running: false, maxIterations: 24 },
    };
    const original = solveCircuit(document);
    expect(original.solved).toBe(true);
    const expected = {
      ...original,
      components: original.components.map((entry) =>
        entry.componentId === 'later'
          ? {
              ...entry,
              terminalVoltages: {
                b: entry.terminalVoltages.b,
                a: entry.terminalVoltages.a,
              },
            }
          : entry,
      ),
    };
    const observe = linearDcModels.RESISTOR_DEVICE_MODEL.observe!;
    const observed: string[] = [];
    linearDcModels.RESISTOR_DEVICE_MODEL.observe = (instance, operatingPoint) => {
      observed.push(instance.componentId);
      if (instance.componentId === 'first') laterPins.splice(0, laterPins.length, 'b', 'a');
      return observe(instance, operatingPoint);
    };
    try {
      const actual = solveCircuit(document);
      expect(observed).toEqual(['first', 'later']);
      expect(actual.solved).toBe(true);
      expect(
        Object.keys(
          actual.components.find((entry) => entry.componentId === 'later')!.terminalVoltages,
        ),
      ).toEqual(['b', 'a']);
      expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
    } finally {
      linearDcModels.RESISTOR_DEVICE_MODEL.observe = observe;
    }
  });
});

describe('MATH-10E generator and oscilloscope', () => {
  function instrumentDocument(
    waveform: 'sine' | 'square' | 'triangle' = 'sine',
    outputEnabled = true,
  ): ElectronicsDocument {
    const generator = component('generator', 'source', 100, {
      componentTypeId: 'signal-generator',
      pinIds: ['signal', 'ground'],
      state: outputEnabled,
      stateProperties: {
        waveform,
        frequencyHz: 100,
        amplitudeVpp: 4,
        dcOffsetVolt: 1,
        outputEnabled,
        outputResistanceOhm: 50,
        maxContinuousCurrentAmp: 0.1,
      },
    });
    const scope = component('scope', 'visual', 1, {
      componentTypeId: 'oscilloscope',
      pinIds: ['signal', 'ground'],
      state: true,
      stateProperties: {
        voltsPerDivision: 1,
        timePerDivisionMs: 2,
        triggerLevelVolt: 0,
        displayEnabled: true,
      },
    });
    return doc(
      [generator, scope],
      [
        connect('signal-wire', 'generator', 'signal', 'scope', 'signal'),
        connect('ground-wire', 'generator', 'ground', 'scope', 'ground'),
      ],
    );
  }

  it('solves the selected waveform and exposes a real trace at the scope input', () => {
    const result = solveCircuit(instrumentDocument(), { simulationTimeMs: 2.5 });
    expect(result.solved).toBe(true);
    const generator = result.components.find((entry) => entry.componentId === 'generator');
    const scope = result.components.find((entry) => entry.componentId === 'scope');
    expect(generator).toMatchObject({
      signalWaveform: 'sine',
      signalFrequencyHz: 100,
      signalAmplitudeVpp: 4,
      signalOffsetVolt: 1,
      signalOutputEnabled: true,
      signalInstantaneousVolt: 3,
    });
    expect(scope?.oscilloscopeInputResistanceOhm).toBe(10_000_000);
    expect(scope?.oscilloscopeInputVoltageVolt).toBeCloseTo(3, 4);
    expect(scope?.oscilloscopeFrequencyHz).toBe(100);
    expect(scope?.oscilloscopeAmplitudeVpp).toBe(4);
    expect(scope?.oscilloscopeTrace).toHaveLength(161);
    const traceVoltages = scope?.oscilloscopeTrace?.map((point) => point.voltageVolt) ?? [];
    expect(Math.max(...traceVoltages)).toBeCloseTo(3, 2);
    expect(Math.min(...traceVoltages)).toBeCloseTo(-1, 2);
  });

  it('supports square and triangle waveforms and leaves a disabled output high-impedance', () => {
    const square = solveCircuit(instrumentDocument('square'), { simulationTimeMs: 7.5 });
    expect(
      square.components.find((entry) => entry.componentId === 'generator')?.signalInstantaneousVolt,
    ).toBe(-1);

    const triangle = solveCircuit(instrumentDocument('triangle'), { simulationTimeMs: 5 });
    expect(
      triangle.components.find((entry) => entry.componentId === 'generator')
        ?.signalInstantaneousVolt,
    ).toBe(3);

    const disabled = solveCircuit(instrumentDocument('sine', false), {
      simulationTimeMs: 2.5,
    });
    expect(disabled.solved).toBe(true);
    expect(
      disabled.components.find((entry) => entry.componentId === 'scope')
        ?.oscilloscopeInputVoltageVolt,
    ).toBe(0);
    expect(
      disabled.components.find((entry) => entry.componentId === 'scope')?.oscilloscopeTrace,
    ).toBeUndefined();
  });

  it('plots the calculated waveform after a series resistor instead of requiring a direct wire', () => {
    const direct = instrumentDocument();
    const seriesResistor = component('series-resistor', 'resistor', 10_000_000, {
      componentTypeId: 'resistor-axial',
      pinIds: ['lead-1', 'lead-2'],
    });
    const throughResistor: ElectronicsDocument = {
      ...direct,
      components: [...direct.components, seriesResistor],
      connections: [
        connect('generator-resistor', 'generator', 'signal', 'series-resistor', 'lead-1'),
        connect('resistor-scope', 'series-resistor', 'lead-2', 'scope', 'signal'),
        connect('common-ground', 'generator', 'ground', 'scope', 'ground'),
      ],
    };

    const result = solveCircuit(throughResistor, { simulationTimeMs: 2.5 });
    expect(result.solved).toBe(true);
    const scope = result.components.find((entry) => entry.componentId === 'scope');
    expect(scope?.oscilloscopeTrace).toHaveLength(161);
    expect(scope?.oscilloscopeFrequencyHz).toBe(100);
    // 10 MOhm series and the oscilloscope's 10 MOhm input form a divider;
    // the generator's 50 Ohm output resistance is negligible but included.
    expect(scope?.oscilloscopeAmplitudeVpp).toBeCloseTo(2, 2);
    const traceVoltages = scope?.oscilloscopeTrace?.map((point) => point.voltageVolt) ?? [];
    expect(Math.max(...traceVoltages)).toBeCloseTo(1.5, 2);
    expect(Math.min(...traceVoltages)).toBeCloseTo(-0.5, 2);
  });

  it('upgrades only the known saved instrument placeholders', () => {
    expect(
      electricalModelIdentityForComponent({
        ...component('generator', 'source', 1_000, {
          componentTypeId: 'signal-generator',
        }),
        electricalModelId: 'unsupported',
        electricalModelVersion: 1,
        modelProfileId: 'unsupported-signal-generator',
        modelProfileVersion: 1,
      }),
    ).toMatchObject({ electricalModelId: 'function-generator' });
    expect(
      electricalModelFor(
        component('scope', 'visual', 1, {
          componentTypeId: 'oscilloscope',
          pinIds: ['signal', 'ground'],
        }),
      ),
    ).toMatchObject({ support: 'supported', id: 'oscilloscope' });
  });
});

describe('schema-versioned Electronics document', () => {
  it('normalises an existing schema v1 document without data loss', () => {
    const parsed = parseElectronicsDocument({
      schemaVersion: 1,
      components: [component('r1', 'resistor', 100)],
      connections: [],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.migrated).toBe(true);
    expect(parsed.document).toMatchObject({
      schemaVersion: 4,
      components: [{ id: 'r1', kind: 'resistor', value: 100 }],
      viewport: { x: 0, y: 0, zoom: 1 },
      simulation: { running: false, maxIterations: 24 },
    });
    expect(parsed.document.components[0]).toMatchObject({
      electricalModelId: 'resistor',
      electricalModelVersion: 1,
      modelProfileId: 'legacy-resistor',
      modelProfileVersion: 1,
    });
  });

  it('normalises exact production types into a deterministic versioned model registry', () => {
    const parsed = parseElectronicsDocument({
      schemaVersion: 3,
      components: [
        component('d1', 'diode', 0.7, { componentTypeId: 'diode-do41' }),
        component('motor', 'visual', 0, { componentTypeId: 'dc-motor' }),
      ],
      connections: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      simulation: { running: false, maxIterations: 24 },
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.document.schemaVersion).toBe(4);
    expect(parsed.document.components[0]).toMatchObject({
      electricalModelId: 'diode',
      modelProfileId: 'generic-rectifier-diode-do41',
    });
    expect(parsed.document.components[1]).toMatchObject({
      electricalModelId: 'dc-motor',
      modelProfileId: 'pololu-1117-130-6v',
    });
    expect(electricalModelFor(parsed.document.components[1]!)).toMatchObject({
      support: 'supported',
      topology: 'two-terminal',
    });

    const entries = electricalModelRegistryEntries();
    expect(entries.map((entry) => entry.componentTypeId)).toEqual(
      [...entries.map((entry) => entry.componentTypeId)].sort(),
    );
    expect(canonicalElectricalModelRegistry()).toBe(canonicalElectricalModelRegistry());
  });

  it('upgrades the exact lamp placeholder identity to the versioned 6 V profile', () => {
    expect(
      electricalModelIdentityForComponent(
        component('lamp', 'lamp', 24, {
          componentTypeId: 'incandescent-lamp',
          electricalModelId: 'incandescent-lamp',
          electricalModelVersion: 1,
          modelProfileId: 'generic-incandescent-lamp',
          modelProfileVersion: 1,
        }),
      ),
    ).toMatchObject({
      electricalModelId: 'incandescent-lamp',
      modelProfileId: 't1-bipin-6v-incandescent',
      modelProfileVersion: 2,
    });
  });

  it('upgrades the exact RGB and seven-segment placeholders to independent-junction profiles', () => {
    expect(
      electricalModelIdentityForComponent(
        component('rgb', 'rgb-led', 0, {
          componentTypeId: 'rgb-led',
          electricalModelId: 'rgb-led',
          electricalModelVersion: 1,
          modelProfileId: 'generic-rgb-led',
          modelProfileVersion: 1,
        }),
      ),
    ).toMatchObject({
      electricalModelId: 'rgb-led',
      modelProfileId: 'four-pin-rgb-led-independent-junctions',
      modelProfileVersion: 2,
    });
    expect(
      electricalModelIdentityForComponent(
        component('display', 'seven-segment', 0, {
          componentTypeId: 'seven-segment-display',
          electricalModelId: 'seven-segment',
          electricalModelVersion: 1,
          modelProfileId: 'generic-seven-segment',
          modelProfileVersion: 1,
        }),
      ),
    ).toMatchObject({
      electricalModelId: 'seven-segment',
      modelProfileId: 'single-digit-seven-segment-10pin',
      modelProfileVersion: 2,
    });
  });

  it('preserves a complete future model identity and rejects partial identities', () => {
    const future = parseElectronicsDocument({
      schemaVersion: 4,
      components: [
        component('future', 'visual', 0, {
          componentTypeId: 'future-device',
          electricalModelId: 'future-model',
          electricalModelVersion: 7,
          modelProfileId: 'future-profile',
          modelProfileVersion: 3,
        }),
      ],
      connections: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      simulation: { running: false, maxIterations: 24 },
    });
    expect(future.ok && future.document.components[0]).toMatchObject({
      electricalModelId: 'future-model',
      electricalModelVersion: 7,
      modelProfileId: 'future-profile',
      modelProfileVersion: 3,
    });
    if (future.ok) {
      expect(electricalModelFor(future.document.components[0]!)).toMatchObject({
        id: 'unsupported',
        support: 'unsupported',
      });
    }
    expect(
      parseElectronicsDocument({
        schemaVersion: 4,
        components: [
          component('broken', 'resistor', 100, {
            electricalModelId: 'resistor',
          }),
        ],
        connections: [],
        viewport: { x: 0, y: 0, zoom: 1 },
        simulation: { running: false, maxIterations: 24 },
      }).ok,
    ).toBe(false);
  });

  it('preserves stable ids, three-terminal potentiometers, bends, colors and settings', () => {
    const parsed = parseElectronicsDocument({
      schemaVersion: 2,
      components: [
        component('p1', 'potentiometer', 1000, { wiperPosition: 0.25, name: 'Регулятор' }),
        component('r1', 'resistor', 100),
      ],
      connections: [connect('w1', 'p1', 'wiper', 'r1', 'a')],
      viewport: { x: 15, y: -5, zoom: 1.5 },
      simulation: { running: true, maxIterations: 32 },
    });
    expect(parsed.ok && parsed.document.connections[0]).toMatchObject({
      id: 'w1',
      color: '#e3212b',
      vertices: [],
      from: { componentId: 'p1', terminal: 'wiper' },
    });
    expect(parsed.ok && parsed.document.viewport.zoom).toBe(1.5);
  });

  it('persists 45-degree rotations and rejects angles outside the editor step', () => {
    const accepted = parseElectronicsDocument({
      schemaVersion: 4,
      components: [component('r1', 'resistor', 100, { rotation: 45 })],
      connections: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      simulation: { running: false, maxIterations: 24 },
    });
    expect(accepted.ok && accepted.document.components[0]?.rotation).toBe(45);
    expect(
      parseElectronicsDocument({
        schemaVersion: 4,
        components: [{ ...component('r1', 'resistor', 100), rotation: 30 }],
        connections: [],
        viewport: { x: 0, y: 0, zoom: 1 },
        simulation: { running: false, maxIterations: 24 },
      }).ok,
    ).toBe(false);
  });

  it('rejects malformed documents and dangling endpoint ids', () => {
    expect(parseElectronicsDocument({ schemaVersion: 9, components: [], connections: [] }).ok).toBe(
      false,
    );
    expect(
      parseElectronicsDocument({
        schemaVersion: 1,
        components: [component('r1', 'resistor', 100)],
        connections: [connect('w1', 'r1', 'a', 'missing', 'b')],
      }).ok,
    ).toBe(false);
  });
});

describe('MATH-10A3 multimeter resistance', () => {
  function resistanceCircuit(
    options: {
      resistanceOhm?: number;
      powered?: boolean;
      shorted?: boolean;
      open?: boolean;
    } = {},
  ): ElectronicsDocument {
    const meter = component('meter', 'visual', 0, {
      componentTypeId: 'multimeter',
      pinIds: ['com', 'v-ohm-ma'],
      stateProperties: { measurementMode: 'resistance', meterRange: 'auto' },
    });
    const resistor = component('load', 'resistor', options.resistanceOhm ?? 1_000, {
      componentTypeId: 'resistor-axial',
      pinIds: ['lead-1', 'lead-2'],
    });
    const source = component('battery', 'source', 3, {
      componentTypeId: 'battery-holder-aa-2',
      pinIds: ['BAT-', 'BAT+'],
    });
    if (options.open) return doc([meter], []);
    if (options.shorted) {
      return doc([meter], [connect('short', 'meter', 'v-ohm-ma', 'meter', 'com')]);
    }
    const components = options.powered ? [source, resistor, meter] : [resistor, meter];
    const connections = [
      connect('probe-red', 'meter', 'v-ohm-ma', 'load', 'lead-1'),
      connect('probe-black', 'meter', 'com', 'load', 'lead-2'),
      ...(options.powered
        ? [
            connect('supply-positive', 'battery', 'BAT+', 'load', 'lead-1'),
            connect('supply-negative', 'battery', 'BAT-', 'load', 'lead-2'),
          ]
        : []),
    ];
    return doc(components, connections);
  }

  it('uses its own bounded test source to measure a de-energized resistor', () => {
    const result = solveCircuit(resistanceCircuit({ resistanceOhm: 1_000 }));
    const meter = result.components.find((entry) => entry.componentId === 'meter');
    expect(result.status).toBe('solved');
    expect(meter).toMatchObject({
      measurementMode: 'resistance',
      measurementUnit: 'Ω',
      meterTestVoltageVolt: 1,
      meterResistanceRangeOhm: 50_000_000,
      meterOpenCircuit: false,
      meterExternalPowerPresent: false,
      meterOverload: false,
    });
    expect(meter?.measuredValue).toBeCloseTo(1_000, 3);
    expect(meter?.meterTestCurrentAmp).toBeCloseTo(0.0005, 8);
    expect(result.numericalResidual).toBeLessThanOrEqual(result.numericalTolerance);
  });

  it('reports zero for a short and OL for an open circuit', () => {
    const shorted = solveCircuit(resistanceCircuit({ shorted: true }));
    const open = solveCircuit(resistanceCircuit({ open: true }));
    expect(shorted.components.find((entry) => entry.componentId === 'meter')).toMatchObject({
      measuredValue: 0,
      meterOpenCircuit: false,
    });
    expect(open.components.find((entry) => entry.componentId === 'meter')).toMatchObject({
      measurementMode: 'resistance',
      meterOpenCircuit: true,
      meterOverload: false,
    });
  });

  it('treats a one-terminal source path through a motor as an open circuit, not external power', () => {
    const meter = component('meter', 'visual', 0, {
      componentTypeId: 'multimeter',
      pinIds: ['com', 'v-ohm-ma'],
      stateProperties: { measurementMode: 'resistance', meterRange: 'auto' },
    });
    const motor = component('motor', 'visual', 0, {
      componentTypeId: 'gearmotor',
      pinIds: ['negative', 'positive'],
      stateProperties: { motorAssemblyProfileId: 'adafruit-3777-tt-48to1' },
    });
    const source = component('battery', 'source', 3, {
      componentTypeId: 'battery-holder-aa-2',
      pinIds: ['BAT-', 'BAT+'],
    });
    const result = solveCircuit(
      doc(
        [source, motor, meter],
        [
          connect('source-to-motor', 'battery', 'BAT+', 'motor', 'positive'),
          connect('motor-to-red-probe', 'motor', 'negative', 'meter', 'v-ohm-ma'),
        ],
      ),
    );
    const measurement = result.components.find((entry) => entry.componentId === 'meter');

    expect(result.status).toBe('solved');
    expect(measurement).toMatchObject({
      measurementMode: 'resistance',
      measurementUnit: 'Ω',
      meterTestCurrentAmp: 0,
      meterOpenCircuit: true,
      meterExternalPowerPresent: false,
      meterOverload: false,
    });
    expect(result.diagnostics).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'multimeter_powered_resistance' })]),
    );
  });

  it('measures a potentiometer when a powered motor loop touches it at only one node', () => {
    const meter = component('meter', 'visual', 0, {
      componentTypeId: 'multimeter',
      pinIds: ['com', 'v-ohm-ma'],
      stateProperties: { measurementMode: 'resistance', meterRange: 'auto' },
    });
    const potentiometer = component('pot', 'potentiometer', 1_000, {
      componentTypeId: 'potentiometer',
      pinIds: ['terminal-1', 'wiper', 'terminal-2'],
      wiperPosition: 0.5,
    });
    const motor = component('motor', 'visual', 0, {
      componentTypeId: 'gearmotor',
      pinIds: ['negative', 'positive'],
      stateProperties: { motorAssemblyProfileId: 'adafruit-3777-tt-48to1' },
    });
    const source = component('battery', 'source', 3, {
      componentTypeId: 'battery-holder-aa-2',
      pinIds: ['BAT-', 'BAT+'],
    });
    const result = solveCircuit(
      doc(
        [source, motor, potentiometer, meter],
        [
          connect('source-positive', 'battery', 'BAT+', 'motor', 'positive'),
          connect('source-negative', 'battery', 'BAT-', 'motor', 'negative'),
          connect('red-probe', 'meter', 'v-ohm-ma', 'pot', 'terminal-1'),
          connect('single-shared-node', 'pot', 'terminal-1', 'motor', 'negative'),
          connect('black-probe', 'meter', 'com', 'pot', 'terminal-2'),
        ],
      ),
    );
    const measurement = result.components.find((entry) => entry.componentId === 'meter');

    expect(result.status).toBe('solved');
    expect(measurement).toMatchObject({
      measurementMode: 'resistance',
      measurementUnit: 'Ω',
      meterOpenCircuit: false,
      meterExternalPowerPresent: false,
      meterOverload: false,
    });
    expect(measurement?.measuredValue).toBeCloseTo(1_000, 3);
    expect(result.diagnostics).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'multimeter_powered_resistance' })]),
    );
  });

  it('does not inject a test source into a powered circuit and reports external voltage', () => {
    const result = solveCircuit(resistanceCircuit({ powered: true }));
    const meter = result.components.find((entry) => entry.componentId === 'meter');
    expect(result.status).toBe('solved');
    expect(meter).toMatchObject({
      measurementMode: 'resistance',
      measurementUnit: 'Ω',
      meterTestCurrentAmp: 0,
      meterExternalPowerPresent: true,
      meterOverload: true,
    });
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'multimeter_powered_resistance', severity: 'error' }),
      ]),
    );
  });
});

describe('MATH-10A1 multimeter DC voltage', () => {
  function meterCircuit(reverseProbes = false): ElectronicsDocument {
    const source = component('battery', 'source', 3, {
      componentTypeId: 'battery-holder-aa-2',
      pinIds: ['BAT-', 'BAT+'],
    });
    const meter = component('meter', 'visual', 0, {
      componentTypeId: 'multimeter',
      pinIds: ['com', 'v-ohm-ma'],
      stateProperties: { measurementMode: 'dc-voltage', meterRange: 'auto' },
    });
    return doc(
      [source, meter],
      reverseProbes
        ? [
            connect('red', 'battery', 'BAT-', 'meter', 'v-ohm-ma'),
            connect('black', 'battery', 'BAT+', 'meter', 'com'),
          ]
        : [
            connect('red', 'battery', 'BAT+', 'meter', 'v-ohm-ma'),
            connect('black', 'battery', 'BAT-', 'meter', 'com'),
          ],
    );
  }

  it('measures the source in parallel and includes finite input loading in KCL', () => {
    const result = solveCircuit(meterCircuit());
    const meter = result.components.find((entry) => entry.componentId === 'meter');
    expect(result.status).toBe('solved');
    expect(meter).toMatchObject({
      measurementMode: 'dc-voltage',
      measurementUnit: 'V',
      meterInputResistanceOhm: 10_000_000,
      meterOverload: false,
    });
    expect(meter?.measuredValue).toBeCloseTo(2.999999865, 8);
    expect(meter?.current).toBeCloseTo(0.0000003, 10);
    expect(meter?.terminalCurrents?.['v-ohm-ma']).toBeCloseTo(0.0000003, 10);
    expect(result.numericalResidual).toBeLessThanOrEqual(result.numericalTolerance);
  });

  it('shows a negative reading when the probes are reversed', () => {
    const result = solveCircuit(meterCircuit(true));
    const meter = result.components.find((entry) => entry.componentId === 'meter');
    expect(result.status).toBe('solved');
    expect(meter?.measuredValue).toBeCloseTo(-2.999999865, 8);
    expect(meter?.current).toBeLessThan(0);
  });

  it('upgrades only the known saved unsupported multimeter placeholder', () => {
    const upgraded = electricalModelIdentityForComponent(
      component('meter', 'visual', 0, {
        componentTypeId: 'multimeter',
        electricalModelId: 'unsupported',
        electricalModelVersion: 1,
        modelProfileId: 'unsupported-multimeter',
        modelProfileVersion: 1,
      }),
    );
    expect(upgraded).toEqual({
      electricalModelId: 'digital-multimeter',
      electricalModelVersion: 1,
      modelProfileId: 'asa-two-terminal-dmm',
      modelProfileVersion: 3,
    });
  });
});

describe('MATH-10A2 multimeter DC current', () => {
  function currentCircuit(directlyAcrossSource = false): ElectronicsDocument {
    const source = component('battery', 'source', 3, {
      componentTypeId: 'battery-holder-aa-2',
      pinIds: ['BAT-', 'BAT+'],
    });
    const meter = component('meter', 'visual', 0, {
      componentTypeId: 'multimeter',
      pinIds: ['com', 'v-ohm-ma'],
      stateProperties: { measurementMode: 'dc-current', meterRange: '400ma' },
    });
    const resistor = component('load', 'resistor', 100, {
      componentTypeId: 'resistor-axial',
      pinIds: ['lead-1', 'lead-2'],
    });
    return directlyAcrossSource
      ? doc(
          [source, meter],
          [
            connect('red', 'battery', 'BAT+', 'meter', 'v-ohm-ma'),
            connect('black', 'meter', 'com', 'battery', 'BAT-'),
          ],
        )
      : doc(
          [source, resistor, meter],
          [
            connect('supply', 'battery', 'BAT+', 'load', 'lead-1'),
            connect('series', 'load', 'lead-2', 'meter', 'v-ohm-ma'),
            connect('return', 'meter', 'com', 'battery', 'BAT-'),
          ],
        );
  }

  it('measures series current and includes its burden voltage in the circuit', () => {
    const result = solveCircuit(currentCircuit(), { simulationTimeMs: 1 });
    const meter = result.components.find((entry) => entry.componentId === 'meter');
    expect(result.status).toBe('solved');
    expect(meter).toMatchObject({
      measurementMode: 'dc-current',
      measurementUnit: 'A',
      meterShuntResistanceOhm: 1.8,
      meterFuseRatingAmp: 0.44,
      meterFuseState: 'intact',
      meterOverload: false,
    });
    expect(meter?.measuredValue).toBeCloseTo(3 / (0.45 + 100 + 1.8), 8);
    expect(meter?.meterBurdenVoltageVolt).toBeCloseTo((meter?.measuredValue ?? 0) * 1.8, 8);
  });

  it('opens the fuse after a sustained direct connection across a source', () => {
    const result = solveCircuit(currentCircuit(true), { simulationTimeMs: 100 });
    const meter = result.components.find((entry) => entry.componentId === 'meter');
    expect(result.status).toBe('solved');
    expect(meter).toMatchObject({
      measurementMode: 'dc-current',
      meterFuseState: 'blown',
      meterOverload: true,
    });
    expect(Math.abs(meter?.current ?? 1)).toBeLessThan(1e-9);
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'multimeter_fuse_blown' })]),
    );
    expect(result.transientState?.multimeterFuses?.[0]).toMatchObject({
      componentId: 'meter',
      fuseState: 'blown',
    });
  });
});

describe('photoresistor electrical model', () => {
  it('uses a deterministic versioned GL5528-class illumination profile', () => {
    expect(JSON.parse(canonicalPhotoresistorProfileRegistry())).toEqual({
      registryVersion: 3,
      profiles: [PHOTORESISTOR_PROFILE],
    });
    expect(PHOTORESISTOR_PROFILE.resistanceAt10LuxOhm).toBe(15_000);
    expect(PHOTORESISTOR_PROFILE.gamma).toBe(0.7);
    expect(PHOTORESISTOR_PROFILE.profileVersion).toBe(2);
    expect(
      electricalModelIdentityForComponent(
        component('legacy-ldr', 'photoresistor', 15_000, {
          componentTypeId: 'photoresistor',
          electricalModelId: 'photoresistor',
          electricalModelVersion: 1,
          modelProfileId: 'generic-photoresistor',
          modelProfileVersion: 1,
        }),
      ),
    ).toMatchObject({
      electricalModelId: 'photoresistor',
      modelProfileId: 'generic-photoresistor',
      modelProfileVersion: 2,
    });
  });

  it('maps the logarithmic light control monotonically to finite lux and resistance', () => {
    const ldr = component('ldr', 'photoresistor', 0);
    expect(photoresistorResistanceOhm({ ...ldr, stateProperties: { illumination: 0 } })).toBe(
      PHOTORESISTOR_DARK_RESISTANCE_OHM,
    );
    expect(photoresistorIlluminanceLux({ ...ldr, stateProperties: { illumination: 0 } })).toBe(0);
    expect(photoresistorIlluminanceLux({ ...ldr, stateProperties: { illumination: 1 } })).toBe(
      PHOTORESISTOR_PROFILE.maximumIlluminanceLux,
    );
    expect(
      photoresistorResistanceOhm({ ...ldr, stateProperties: { illumination: 1 } }),
    ).toBeCloseTo(PHOTORESISTOR_BRIGHT_RESISTANCE_OHM, 10);
    const midpoint = photoresistorResistanceOhm({
      ...ldr,
      stateProperties: { illumination: 0.5 },
    });
    expect(Number.isFinite(midpoint)).toBe(true);
    expect(midpoint).toBeLessThan(PHOTORESISTOR_DARK_RESISTANCE_OHM);
    expect(midpoint).toBeGreaterThan(PHOTORESISTOR_BRIGHT_RESISTANCE_OHM);
    const midpointLux = photoresistorIlluminanceLux({
      ...ldr,
      stateProperties: { illumination: 0.5 },
    });
    expect(midpointLux).toBeGreaterThan(30);
    expect(midpointLux).toBeLessThan(32);
  });

  it('matches the profile reference curve at 10, 100 and 1000 lux', () => {
    expect(photoresistorResistanceAtIlluminanceOhm(10)).toBe(15_000);
    expect(photoresistorResistanceAtIlluminanceOhm(100)).toBeCloseTo(2_992.893, 3);
    expect(photoresistorResistanceAtIlluminanceOhm(1_000)).toBeCloseTo(597.161, 3);
    expect(photoresistorResistanceAtIlluminanceOhm(Number.NaN)).toBe(
      PHOTORESISTOR_DARK_RESISTANCE_OHM,
    );
    expect(photoresistorResistanceAtIlluminanceOhm(Number.POSITIVE_INFINITY)).toBe(
      PHOTORESISTOR_DARK_RESISTANCE_OHM,
    );
  });

  it('increases circuit current when illumination increases', () => {
    const dark = resultFor(
      series([component('ldr', 'photoresistor', 0, { stateProperties: { illumination: 0 } })]),
      'ldr',
    );
    const bright = resultFor(
      series([component('ldr', 'photoresistor', 0, { stateProperties: { illumination: 1 } })]),
      'ldr',
    );
    expect(dark?.current).toBeCloseTo(5 / PHOTORESISTOR_DARK_RESISTANCE_OHM, 12);
    expect(bright?.current).toBeCloseTo(5 / PHOTORESISTOR_BRIGHT_RESISTANCE_OHM, 8);
    expect(Math.abs(bright?.current ?? 0)).toBeGreaterThan(Math.abs(dark?.current ?? 0));
  });

  it('keeps a fully illuminated photoresistor conducting within its power rating', () => {
    const circuit = series(
      [component('ldr', 'photoresistor', 0, { stateProperties: { illumination: 1 } })],
      3,
    );
    const result = solveCircuit(circuit, { simulationTimeMs: 5_000 });
    const ldr = result.components.find((entry) => entry.componentId === 'ldr');

    expect(ldr).toMatchObject({ deviceHealth: 'normal', accumulatedDamagePercent: 0 });
    expect(ldr?.current).toBeCloseTo(3 / PHOTORESISTOR_BRIGHT_RESISTANCE_OHM, 8);
    expect(ldr?.powerUtilizationPercent).toBeCloseTo(
      (100 * 3 ** 2) /
        (PHOTORESISTOR_BRIGHT_RESISTANCE_OHM * PHOTORESISTOR_PROFILE.maximumPowerWatt),
      2,
    );
  });

  it('heats during overload, recovers if dimmed early, and stays open after burnout', () => {
    const circuit = (illumination: number) =>
      series([component('ldr', 'photoresistor', 0, { stateProperties: { illumination } })], 9);
    const early = solveCircuit(circuit(1), { simulationTimeMs: 200 });
    const before = early.components.find((entry) => entry.componentId === 'ldr');
    expect(before).toMatchObject({ stressState: 'overcurrent', presentationState: 'warning' });
    expect(before?.temperatureCelsius).toBeGreaterThan(25);
    expect(before?.current).toBeGreaterThan(0);

    const cooled = solveCircuit(circuit(0), {
      simulationTimeMs: 5_000,
      transientState: early.transientState,
    });
    const recovered = cooled.components.find((entry) => entry.componentId === 'ldr');
    expect(recovered?.current).toBeCloseTo(9 / PHOTORESISTOR_DARK_RESISTANCE_OHM, 12);
    expect(recovered?.temperatureCelsius).toBeLessThan(before?.temperatureCelsius ?? 0);

    const burned = solveCircuit(circuit(1), {
      simulationTimeMs: 2_000,
      transientState: early.transientState,
    });
    const failed = burned.components.find((entry) => entry.componentId === 'ldr');
    expect(failed).toMatchObject({ current: 0, power: 0, deviceHealth: 'failed_open' });
    expect(burned.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'component_failed', componentIds: ['ldr'] }),
    );

    const dimmedAfterFailure = solveCircuit(circuit(0), {
      simulationTimeMs: 5_000,
      transientState: burned.transientState,
    });
    expect(
      dimmedAfterFailure.components.find((entry) => entry.componentId === 'ldr'),
    ).toMatchObject({ current: 0, power: 0, deviceHealth: 'failed_open' });
  });

  it('can fail from excess voltage even when dark and below the power rating', () => {
    const circuit = series(
      [component('ldr', 'photoresistor', 0, { stateProperties: { illumination: 0 } })],
      200,
    );
    const dc = resultFor(circuit, 'ldr');
    expect(dc?.power).toBeLessThan(PHOTORESISTOR_PROFILE.maximumPowerWatt);
    expect(dc?.voltageDrop).toBeGreaterThan(PHOTORESISTOR_PROFILE.maximumVoltageVolt);
    expect(dc?.deviceHealth).not.toBe('failed_open');
    const transient = solveCircuit(circuit, { simulationTimeMs: 2_000 });
    expect(transient.components.find((entry) => entry.componentId === 'ldr')).toMatchObject({
      current: 0,
      deviceHealth: 'failed_open',
    });
  });

  it('adds lamp light by distance, preserves an unlinked sensor and goes dark after lamp failure', () => {
    const sensor = (id: string, lampId: string, distanceCm: number) =>
      component(id, 'photoresistor', 0, {
        stateProperties: {
          illumination: 0,
          lightSourceComponentId: lampId,
          lightSourceDistanceCm: distanceCm,
        },
      });
    const circuit = (voltage: number) =>
      doc(
        [
          component('source', 'source', voltage),
          component('lamp', 'lamp', 6, {
            componentTypeId: 'incandescent-lamp',
            pinIds: ['L1', 'L2'],
          }),
          sensor('near', 'lamp', 10),
          sensor('far', 'lamp', 20),
          sensor('missing', 'missing-lamp', 10),
        ],
        [
          connect('lamp-power', 'source', 'a', 'lamp', 'L1'),
          connect('lamp-return', 'lamp', 'L2', 'source', 'b'),
          ...['near', 'far', 'missing'].flatMap((id) => [
            connect(`${id}-power`, 'source', 'a', id, 'a'),
            connect(`${id}-return`, id, 'b', 'source', 'b'),
          ]),
        ],
      );
    const warm = solveCircuit(circuit(6), { simulationTimeMs: 600 });
    const near = warm.components.find((entry) => entry.componentId === 'near')!;
    const far = warm.components.find((entry) => entry.componentId === 'far')!;
    const missing = warm.components.find((entry) => entry.componentId === 'missing')!;
    expect(near.illuminanceLux).toBeGreaterThan(60);
    expect(near.illuminanceLux! / far.illuminanceLux!).toBeCloseTo(4, 3);
    expect(missing.illuminanceLux).toBeUndefined();
    expect(missing.current).toBeCloseTo(6 / PHOTORESISTOR_DARK_RESISTANCE_OHM, 12);

    const failed = solveCircuit(circuit(12), { simulationTimeMs: 2_000 });
    expect(failed.components.find((entry) => entry.componentId === 'lamp')?.filamentState).toBe(
      'burned',
    );
    expect(failed.components.find((entry) => entry.componentId === 'near')).toMatchObject({
      illuminanceLux: 0,
      effectiveResistanceOhm: PHOTORESISTOR_DARK_RESISTANCE_OHM,
    });
  });
});

describe('netlist', () => {
  it('merges every ideal wire endpoint into deterministic nodes', () => {
    const document = doc(
      [component('r1', 'resistor', 100), component('r2', 'resistor', 100)],
      [connect('w1', 'r1', 'b', 'r2', 'a')],
    );
    const netlist = buildNetlist(document);
    expect(netlist.nodeOf.get(terminalKey('r1', 'b'))).toBe(
      netlist.nodeOf.get(terminalKey('r2', 'a')),
    );
  });

  it('persists production variants and joins snapped pins through breadboard groups', () => {
    const parsed = parseElectronicsDocument({
      schemaVersion: 4,
      components: [
        {
          id: 'board',
          kind: 'breadboard',
          componentTypeId: 'breadboard-medium',
          variantId: 'breadboard-medium',
          position: { x: 10, y: 20 },
          value: 0,
          pinIds: ['J1', 'I1'],
          internalConnections: [['J1', 'I1']],
          stateProperties: {},
        },
        {
          id: 'rgb',
          kind: 'rgb-led',
          componentTypeId: 'rgb-led',
          variantId: 'rgb-led',
          position: { x: 30, y: 40 },
          value: 0,
          pinIds: ['red', 'common', 'green', 'blue'],
          stateProperties: {
            red: 20,
            green: 80,
            blue: 55,
            commonMode: 'common-anode',
          },
          holeBindings: { red: { breadboardComponentId: 'board', holeId: 'J1' } },
        },
      ],
      connections: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      simulation: { running: false, maxIterations: 24 },
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.document.components[1]).toMatchObject({
      componentTypeId: 'rgb-led',
      variantId: 'rgb-led',
      stateProperties: { red: 20, green: 80, blue: 55, commonMode: 'common-anode' },
    });
    const netlist = buildNetlist(parsed.document);
    expect(netlist.nodeOf.get(terminalKey('rgb', 'red'))).toBe(
      netlist.nodeOf.get(terminalKey('board', 'J1')),
    );
    expect(netlist.nodeOf.get(terminalKey('board', 'J1'))).toBe(
      netlist.nodeOf.get(terminalKey('board', 'I1')),
    );
  });

  it('collapses a long chain of wires without recursion and leaves every open lead isolated', () => {
    const ids = Array.from({ length: 12000 }, (_, i) => 'r' + String(i).padStart(5, '0'));
    const network = buildNetlist({
      ...doc([component('sample', 'resistor', 100)], []),
      components: ids.map((id) => component(id, 'resistor', 100)),
      connections: ids.slice(1).map((id, i) => connect('w' + i, ids[i]!, 'a', id, 'a')),
    });
    const joined = network.nodeOf.get(terminalKey(ids[0]!, 'a'))!;
    expect(network.nodeCount).toBe(ids.length + 1);
    expect(network.terminalsByNode.get(joined)).toHaveLength(ids.length);
    const open = new Set(ids.map((id) => network.nodeOf.get(terminalKey(id, 'b'))));
    expect(open.size).toBe(ids.length);
    expect(open.has(undefined)).toBe(false);
    expect(open.has(joined)).toBe(false);
  });

  it('assigns the same canonical node ids regardless of component and wire order', () => {
    const components = [component('source', 'source', 5), component('r1', 'resistor', 100)];
    const connections = [
      connect('positive', 'source', 'a', 'r1', 'a'),
      connect('negative', 'r1', 'b', 'source', 'b'),
    ];
    const forward = buildNetlist(doc(components, connections));
    const reordered = buildNetlist(doc([...components].reverse(), [...connections].reverse()));

    expect([...forward.nodeOf.entries()]).toEqual([...reordered.nodeOf.entries()]);
    expect([...forward.terminalsByNode.entries()]).toEqual([
      ...reordered.terminalsByNode.entries(),
    ]);
  });
});

describe('electrical model registry', () => {
  it('marks owner-visible components without an electrical model as unsupported', () => {
    expect(electricalModelFor(component('sensor', 'visual', 0))).toMatchObject({
      support: 'unsupported',
      topology: 'unsupported',
    });
    expect(electricalModelFor(component('board', 'breadboard', 0))).toMatchObject({
      support: 'infrastructure',
      topology: 'connectivity-only',
    });
    expect(
      electricalModelFor(
        component('q1', 'transistor', 100, {
          componentTypeId: 'transistor-npn',
          pinIds: ['collector', 'base', 'emitter'],
        }),
      ),
    ).toMatchObject({
      id: 'npn-transistor',
      support: 'supported',
      topology: 'three-terminal',
      requiredTerminals: ['base', 'collector', 'emitter'],
    });
    expect(
      electricalModelFor(
        component('uno', 'visual', 5, {
          componentTypeId: 'arduino-uno',
          pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1'],
        }),
      ),
    ).toMatchObject({
      id: 'arduino-uno',
      support: 'supported',
      topology: 'multi-junction',
    });
    const sonar = component('sonar', 'visual', 0, {
      componentTypeId: 'ultrasonic-hc-sr04',
      variantId: 'ultrasonic-hc-sr04',
      pinIds: ['vcc', 'trigger', 'echo', 'gnd'],
    });
    expect(electricalModelIdentityForComponent(sonar)).toMatchObject({
      electricalModelId: 'hc-sr04-distance-sensor',
      modelProfileId: 'hc-sr04-canonical-echo-v1',
    });
    expect(electricalModelFor(sonar)).toMatchObject({
      id: 'hc-sr04-distance-sensor',
      support: 'supported',
      topology: 'multi-junction',
      requiredTerminals: ['vcc', 'trigger', 'echo', 'gnd'],
    });
    const pir = component('pir', 'visual', 0, {
      componentTypeId: 'pir-sensor',
      variantId: 'pir-sensor',
      pinIds: ['vcc', 'signal', 'gnd'],
    });
    expect(electricalModelIdentityForComponent(pir)).toMatchObject({
      electricalModelId: 'pir-motion-sensor',
      modelProfileId: 'pir-digital-motion-v1',
    });
    expect(electricalModelFor(pir)).toMatchObject({
      id: 'pir-motion-sensor',
      support: 'supported',
      topology: 'three-terminal',
      requiredTerminals: ['vcc', 'signal', 'gnd'],
    });
    const servo = component('servo', 'visual', 0, {
      componentTypeId: 'servo-motor',
      variantId: 'servo-motor',
      pinIds: ['vcc', 'signal', 'gnd'],
    });
    expect(electricalModelIdentityForComponent(servo)).toMatchObject({
      electricalModelId: 'servo-motor-signal',
      modelProfileId: 'servo-pulse-angle-v1',
    });
    expect(electricalModelFor(servo)).toMatchObject({
      id: 'servo-motor-signal',
      support: 'supported',
      topology: 'multi-junction',
      requiredTerminals: ['vcc', 'signal', 'gnd'],
    });
  });
});

describe('deterministic DC solver', () => {
  it('runs Arduino Uno by itself and exposes the deterministic first D13 output state', () => {
    const result = solveCircuit(
      doc(
        [
          component('uno', 'visual', 5, {
            componentTypeId: 'arduino-uno',
            pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1', 'power-gnd-2', 'gnd-top'],
          }),
        ],
        [],
      ),
    );

    expect(result.solved).toBe(true);
    expect(result.status).toBe('solved');
    const uno = result.components.find((item) => item.componentId === 'uno');
    expect(uno).toMatchObject({ energized: true });
    expect(uno?.terminalVoltages.d13).toBeCloseTo(5, 9);
    expect(uno?.terminalVoltages['power-5v']).toBeCloseTo(5, 9);
    expect(uno?.terminalVoltages['power-3v3']).toBeCloseTo(3.3, 9);
    expect(result.diagnostics.map((item) => item.code)).not.toContain('unsupported_component');
  });

  it('fails closed when an Arduino sketch uses an unsupported command', () => {
    const result = solveCircuit(
      doc(
        [
          component('uno', 'visual', 5, {
            name: 'Плата управления',
            componentTypeId: 'arduino-uno',
            pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1'],
            stateProperties: {
              arduinoSource: 'void loop() { servo.write(90); }',
            },
          }),
        ],
        [],
      ),
    );

    expect(result.solved).toBe(false);
    expect(result.status).toBe('unsupported');
    expect(result.components).toEqual([]);
    expect(result.nodes).toEqual([]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'arduino_program_unsupported',
        severity: 'error',
        componentIds: ['uno'],
      }),
    );
  });

  it('solves a real Arduino output selected by switch dispatch', () => {
    const result = solveCircuit(
      doc(
        [
          component('uno', 'visual', 5, {
            componentTypeId: 'arduino-uno',
            pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1'],
            stateProperties: {
              arduinoSource:
                'void setup(){pinMode(13,OUTPUT);}void loop(){switch(2){case 2:digitalWrite(13,HIGH);break;default:digitalWrite(13,LOW);}delay(1);}',
            },
          }),
        ],
        [],
      ),
      { simulationTimeMs: 10 },
    );
    expect(result.solved).toBe(true);
    expect(
      result.components.find((entry) => entry.componentId === 'uno')!.terminalVoltages!.d13,
    ).toBeCloseTo(5, 9);
    expect(result.diagnostics.map((entry) => entry.code)).not.toContain(
      'arduino_program_unsupported',
    );
  });

  it('keeps valid but unsupported Arduino syntax distinct from compile errors', () => {
    const result = solveCircuit(
      doc(
        [
          component('uno', 'visual', 5, {
            componentTypeId: 'arduino-uno',
            pinIds: ['d2', 'd13', 'power-5v', 'power-3v3', 'power-gnd-1'],
            stateProperties: {
              arduinoSource: `
                void loop() {
                  goto done;
                  done: digitalWrite(13, LOW);
                }
              `,
            },
          }),
        ],
        [],
      ),
    );

    expect(result).toMatchObject({ solved: false, status: 'unsupported' });
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'arduino_program_unsupported' }),
    );
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain(
      'arduino_program_compile_error',
    );
  });

  it('reports malformed Arduino source as a compile error instead of an electrical failure', () => {
    const result = solveCircuit(
      doc(
        [
          component('uno', 'visual', 5, {
            name: 'Плата управления',
            componentTypeId: 'arduino-uno',
            pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1'],
            stateProperties: {
              arduinoSource:
                'void setup() { pinMode(13, OUTPUT); } void loop() { digitalWrite(13, HIGH) }',
            },
          }),
        ],
        [],
      ),
    );

    expect(result).toMatchObject({ solved: false, status: 'invalid' });
    expect(result.components).toEqual([]);
    expect(result.nodes).toEqual([]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'arduino_program_compile_error',
        severity: 'error',
        componentIds: ['uno'],
      }),
    );
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain(
      'nonconvergent_topology',
    );
  });

  it('allows a timed Arduino feedback program without requiring a DC fixed point', () => {
    const result = solveCircuit(
      doc(
        [
          component('uno', 'visual', 5, {
            componentTypeId: 'arduino-uno',
            pinIds: ['d2', 'd13', 'power-5v', 'power-3v3', 'power-gnd-1'],
            stateProperties: {
              arduinoSource: `
                void setup() { pinMode(13, OUTPUT); }
                void loop() {
                  if (digitalRead(2) == HIGH) {
                    digitalWrite(13, LOW);
                  } else {
                    digitalWrite(13, HIGH);
                  }
                  delay(100);
                }
              `,
            },
          }),
        ],
        [connect('feedback', 'uno', 'd13', 'uno', 'd2')],
      ),
    );

    expect(result).toMatchObject({ solved: true, status: 'solved' });
    expect(result.components[0]?.terminalVoltages.d13).toBeCloseTo(5);
    expect(
      result.diagnostics.some((entry) => entry.code === 'arduino_feedback_nonconvergent'),
    ).toBe(false);
  });

  it('fails closed when an Arduino loop exceeds the runtime operation budget', () => {
    const result = solveCircuit(
      doc(
        [
          component('uno', 'visual', 5, {
            componentTypeId: 'arduino-uno',
            pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1'],
            stateProperties: {
              arduinoSource: 'int count = 0; void loop() { while (1) { count++; } }',
            },
          }),
        ],
        [],
      ),
      { simulationTimeMs: 1 },
    );

    expect(result).toMatchObject({ solved: false, status: 'invalid' });
    expect(result.components).toEqual([]);
    expect(result.nodes).toEqual([]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'arduino_statement_budget_exceeded',
        severity: 'error',
        componentIds: ['uno'],
      }),
    );
  });

  it('models a resistor-less LED on Arduino D13 and reports physical burnout', () => {
    const result = solveCircuit(
      doc(
        [
          component('uno', 'visual', 5, {
            componentTypeId: 'arduino-uno',
            pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1', 'power-gnd-2', 'gnd-top'],
          }),
          component('led', 'led', 2, {
            componentTypeId: 'led-5mm',
            pinIds: ['anode', 'cathode'],
          }),
        ],
        [
          connect('d13-anode', 'uno', 'd13', 'led', 'anode'),
          connect('cathode-ground', 'led', 'cathode', 'uno', 'gnd-top'),
        ],
      ),
    );

    expect(result.solved).toBe(true);
    expect(result.components.find((item) => item.componentId === 'led')).toMatchObject({
      lit: true,
      stressState: 'burned',
    });
    expect(result.diagnostics.map((item) => item.code)).toEqual(
      expect.arrayContaining(['led_overcurrent', 'led_burnout']),
    );
  });

  it('turns the D13 LED off when the Arduino program starts with LOW', () => {
    const result = solveCircuit(
      doc(
        [
          component('uno', 'visual', 5, {
            componentTypeId: 'arduino-uno',
            pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1'],
            stateProperties: { arduinoSource: 'void loop() { digitalWrite(13, LOW); }' },
          }),
          component('led', 'led', 2),
        ],
        [
          connect('d13-anode', 'uno', 'd13', 'led', 'a'),
          connect('cathode-ground', 'led', 'b', 'uno', 'power-gnd-1'),
        ],
      ),
    );

    expect(result.solved).toBe(true);
    expect(result.components.find((item) => item.componentId === 'led')).toMatchObject({
      lit: false,
      current: 0,
    });
  });

  it('carries Arduino globals and output latches between solver clock samples', () => {
    const document = doc(
      [
        component('uno', 'visual', 5, {
          componentTypeId: 'arduino-uno',
          pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1'],
          stateProperties: {
            arduinoSource: `
              int count = 0;
              void setup() { pinMode(13, OUTPUT); }
              void loop() {
                count++;
                if (count % 2 == 1) {
                  digitalWrite(13, HIGH);
                } else {
                  digitalWrite(13, LOW);
                }
                delay(100);
              }
            `,
          },
        }),
      ],
      [],
    );

    const first = solveCircuit(document, { simulationTimeMs: 1 });
    const second = solveCircuit(document, {
      simulationTimeMs: 100,
      transientState: first.transientState,
      controllerState: first.controllerState,
    });
    const controllerOnly = solveCircuit(document, {
      simulationTimeMs: 100,
      controllerState: first.controllerState,
    });
    const replayed = solveCircuit(document, { simulationTimeMs: 100 });

    expect(first.controllerState?.boards[0]?.runtime.variables.count).toBe(1);
    expect(
      first.components.find((entry) => entry.componentId === 'uno')?.terminalVoltages.d13,
    ).toBeCloseTo(5, 9);
    expect(second.controllerState?.boards[0]?.runtime.variables.count).toBe(2);
    expect(
      second.components.find((entry) => entry.componentId === 'uno')?.terminalVoltages.d13,
    ).toBeCloseTo(0, 9);
    expect(controllerOnly.controllerState?.boards[0]?.runtime.variables.count).toBe(2);
    expect(
      controllerOnly.components.find((entry) => entry.componentId === 'uno')?.terminalVoltages.d13,
    ).toBeCloseTo(0, 9);
    expect(JSON.stringify(second)).toBe(JSON.stringify(replayed));
  });

  it('reads a pressed button on every Uno digital input and drives a programmed output', () => {
    for (let pin = 0; pin <= 13; pin += 1) {
      const input = `d${pin}`;
      const output = pin === 13 ? 'd12' : 'd13';
      const circuit = (pressed: boolean) =>
        doc(
          [
            component('uno', 'visual', 5, {
              componentTypeId: 'arduino-uno',
              pinIds: [input, output, 'power-5v', 'power-3v3', 'power-gnd-1'],
              stateProperties: {
                arduinoSource: `
                  void setup() { pinMode(${pin === 13 ? 12 : 13}, OUTPUT); }
                  void loop() {
                    if (digitalRead(${pin}) == HIGH) {
                      digitalWrite(${pin === 13 ? 12 : 13}, HIGH);
                    } else {
                      digitalWrite(${pin === 13 ? 12 : 13}, LOW);
                    }
                  }
                `,
              },
            }),
            component('button', 'button', 0, { state: pressed }),
            component('pull-down', 'resistor', 10_000),
          ],
          [
            connect('button-high', 'uno', 'power-5v', 'button', 'a'),
            connect('button-input', 'button', 'b', 'uno', input),
            connect('pull-down-input', 'pull-down', 'a', 'uno', input),
            connect('pull-down-ground', 'pull-down', 'b', 'uno', 'power-gnd-1'),
          ],
        );

      const released = resultFor(circuit(false), 'uno');
      const pressed = resultFor(circuit(true), 'uno');
      expect(released?.terminalVoltages[input], input).toBeCloseTo(0, 5);
      expect(released?.terminalVoltages[output], output).toBeCloseTo(0, 5);
      expect(pressed?.terminalVoltages[input], input).toBeGreaterThan(4.9);
      expect(pressed?.terminalVoltages[output], output).toBeGreaterThan(4.9);
    }
  });

  it('uses the Uno internal pull-up for a button wired directly to ground', () => {
    const circuit = (pressed: boolean) =>
      doc(
        [
          component('uno', 'visual', 5, {
            componentTypeId: 'arduino-uno',
            pinIds: ['d2', 'd13', 'power-5v', 'power-3v3', 'power-gnd-1'],
            stateProperties: {
              arduinoSource: `
                void setup() {
                  pinMode(2, INPUT_PULLUP);
                  pinMode(13, OUTPUT);
                }
                void loop() {
                  if (digitalRead(2) == LOW) {
                    digitalWrite(13, HIGH);
                  } else {
                    digitalWrite(13, LOW);
                  }
                }
              `,
            },
          }),
          component('button', 'button', 0, { state: pressed }),
        ],
        [
          connect('button-input', 'uno', 'd2', 'button', 'a'),
          connect('button-ground', 'button', 'b', 'uno', 'power-gnd-1'),
        ],
      );

    const released = resultFor(circuit(false), 'uno');
    const pressed = resultFor(circuit(true), 'uno');
    expect(released?.terminalVoltages.d2).toBeGreaterThan(4.9);
    expect(released?.terminalVoltages.d13).toBeCloseTo(0, 5);
    expect(pressed?.terminalVoltages.d2).toBeCloseTo(0, 2);
    expect(pressed?.terminalVoltages.d13).toBeGreaterThan(4.9);
  });

  it('reads a potentiometer on every analog input and applies its value to a PWM load', () => {
    for (let pin = 0; pin <= 5; pin += 1) {
      const analogInput = `a${pin}`;
      const result = solveCircuit(
        doc(
          [
            component('uno', 'visual', 5, {
              componentTypeId: 'arduino-uno',
              pinIds: [analogInput, 'd9', 'd13', 'power-5v', 'power-3v3', 'power-gnd-1'],
              stateProperties: {
                arduinoSource: `
                  float sensor = 0;
                  void setup() { pinMode(9, OUTPUT); }
                  void loop() {
                    sensor = analogRead(A${pin});
                    analogWrite(9, map(sensor, 0, 1023, 0, 255));
                  }
                `,
              },
            }),
            component('pot', 'potentiometer', 10_000, { wiperPosition: 0.25 }),
            component('load', 'resistor', 10_000),
          ],
          [
            connect('pot-high', 'uno', 'power-5v', 'pot', 'a'),
            connect('pot-ground', 'pot', 'b', 'uno', 'power-gnd-1'),
            connect('pot-wiper', 'pot', 'wiper', 'uno', analogInput),
            connect('pwm-load', 'uno', 'd9', 'load', 'a'),
            connect('load-ground', 'load', 'b', 'uno', 'power-gnd-1'),
          ],
        ),
      );
      const uno = result.components.find((entry) => entry.componentId === 'uno');
      expect(result.solved, analogInput).toBe(true);
      expect(uno?.terminalVoltages[analogInput], analogInput).toBeCloseTo(3.75, 2);
      expect(uno?.terminalVoltages.d9, analogInput).toBeGreaterThan(3.6);
      expect(
        result.components.find((entry) => entry.componentId === 'load')?.current,
      ).toBeGreaterThan(0.0003);
    }
  });

  it('fails closed when the document contains an unsupported electrical component', () => {
    const result = solveCircuit(
      doc(
        [
          component('source', 'source', 5),
          component('r1', 'resistor', 1000),
          component('sensor', 'visual', 0, { componentTypeId: 'unsupported-test-component' }),
        ],
        [connect('w1', 'source', 'a', 'r1', 'a'), connect('w2', 'r1', 'b', 'source', 'b')],
      ),
    );

    expect(result.solved).toBe(false);
    expect(result.status).toBe('unsupported');
    expect(result.current).toBe(0);
    expect(result.components).toEqual([]);
    expect(result.nodes).toEqual([]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'unsupported_component',
        severity: 'error',
        componentIds: ['sensor'],
        anchors: [{ kind: 'component', id: 'sensor' }],
      }),
    );
  });

  it('keeps a supported LED circuit running when an existing unconnected DC motor is present', () => {
    const result = solveCircuit(
      doc(
        [
          component('source', 'source', 3),
          component('led', 'led', 2, {
            componentTypeId: 'led-5mm',
            pinIds: ['anode', 'cathode'],
          }),
          component('motor', 'visual', 0, {
            componentTypeId: 'dc-motor',
            pinIds: ['negative', 'positive'],
            electricalModelId: 'unsupported',
            electricalModelVersion: 1,
            modelProfileId: 'unsupported-dc-motor',
            modelProfileVersion: 1,
          }),
        ],
        [
          connect('positive', 'source', 'a', 'led', 'anode'),
          connect('negative', 'led', 'cathode', 'source', 'b'),
        ],
      ),
    );

    expect(result.status).toBe('solved');
    expect(result.diagnostics.map((item) => item.code)).not.toContain('unsupported_component');
    expect(result.components.find((item) => item.componentId === 'led')).toMatchObject({
      lit: true,
      stressState: 'burned',
    });
    expect(result.components.find((item) => item.componentId === 'motor')).toMatchObject({
      energized: false,
      speedPercent: 0,
      direction: 'stopped',
    });
  });

  it('advances the owner motor through the shared transient solver', () => {
    const motorDocument = doc(
      [
        component('source', 'source', 6),
        component('motor', 'visual', 6, {
          componentTypeId: 'dc-motor',
          pinIds: ['negative', 'positive'],
        }),
      ],
      [
        connect('positive', 'source', 'a', 'motor', 'positive'),
        connect('negative', 'motor', 'negative', 'source', 'b'),
      ],
    );
    const result = solveCircuit(motorDocument, { simulationTimeMs: 500 });

    expect(result.status).toBe('solved');
    expect(result.components.find((item) => item.componentId === 'motor')).toMatchObject({
      energized: true,
      direction: 'clockwise',
      motorOperatingMode: 'running',
      windingFailureMode: 'none',
    });
    const motor = result.components.find((item) => item.componentId === 'motor');
    expect(motor?.voltageDrop).toBeCloseTo(6, 9);
    expect(motor?.current).toBeCloseTo(0.0718, 3);
    expect(motor?.motorRpm).toBeCloseTo(11_471.7, 0);
    expect(motor?.motorAngularPhaseRadian).toBeGreaterThanOrEqual(0);
    expect(motor?.motorAngularPhaseRadian).toBeLessThan(2 * Math.PI);
    expect(result.transientState?.motors).toHaveLength(1);
    expect(result.transientAnalysis).toMatchObject({
      acceptedSteps: 500,
      rejectedSteps: 0,
      minStepMs: 1,
      maxStepMs: 1,
    });
  });

  it('drives the owner coin vibration motor and reports mechanical vibration', () => {
    const vibrationMotorDocument = doc(
      [
        component('source', 'source', 3),
        component('vibration', 'visual', 3, {
          componentTypeId: 'vibration-motor',
          pinIds: ['negative', 'positive'],
          stateProperties: {
            motorAssemblyProfileId: 'precision-microdrives-310-101-3v',
          },
        }),
      ],
      [
        connect('positive', 'source', 'a', 'vibration', 'positive'),
        connect('negative', 'vibration', 'negative', 'source', 'b'),
      ],
    );
    const result = solveCircuit(vibrationMotorDocument, { simulationTimeMs: 500 });
    const vibrationMotor = result.components.find((item) => item.componentId === 'vibration');

    expect(result.status).toBe('solved');
    expect(vibrationMotor).toMatchObject({
      energized: true,
      direction: 'clockwise',
      motorOperatingMode: 'running',
      windingFailureMode: 'none',
      operatingVoltageMinVolt: 2.5,
      operatingVoltageMaxVolt: 3.8,
      motorVoltageState: 'normal',
    });
    expect(vibrationMotor?.vibrationFrequencyHz).toBeCloseTo(200, 0);
    expect(vibrationMotor?.vibrationAccelerationG).toBeCloseTo(0.8, 1);
    expect(vibrationMotor?.vibrationLevelPercent).toBeCloseTo(100, 0);
    expect(vibrationMotor?.current).toBeCloseTo(0.075, 2);

    const reversedDocument = doc(
      [
        component('source', 'source', 3),
        component('vibration', 'visual', 3, {
          componentTypeId: 'vibration-motor',
          pinIds: ['negative', 'positive'],
        }),
      ],
      [
        connect('positive', 'source', 'a', 'vibration', 'negative'),
        connect('negative', 'vibration', 'positive', 'source', 'b'),
      ],
    );
    const reversedResult = solveCircuit(reversedDocument, { simulationTimeMs: 500 });
    const reversed = reversedResult.components.find((item) => item.componentId === 'vibration');
    expect(reversed).toMatchObject({ energized: true, direction: 'counterclockwise' });
    expect(reversed?.vibrationFrequencyHz).toBeCloseTo(
      vibrationMotor?.vibrationFrequencyHz ?? 0,
      6,
    );
    expect(reversedResult.diagnostics.map((diagnostic) => diagnostic.code)).not.toContain(
      'motor_reverse_polarity',
    );

    const belowStartDocument = doc(
      [
        component('source', 'source', 1.5),
        component('vibration', 'visual', 3, {
          componentTypeId: 'vibration-motor',
          pinIds: ['negative', 'positive'],
        }),
      ],
      [
        connect('positive', 'source', 'a', 'vibration', 'positive'),
        connect('negative', 'vibration', 'negative', 'source', 'b'),
      ],
    );
    const belowStartResult = solveCircuit(belowStartDocument, { simulationTimeMs: 500 });
    const belowStart = belowStartResult.components.find((item) => item.componentId === 'vibration');
    expect(belowStart).toMatchObject({
      direction: 'stopped',
      motorOperatingMode: 'stopped',
      vibrationFrequencyHz: 0,
      vibrationLevelPercent: 0,
      motorVoltageState: 'below_range',
      startingVoltageMinVolt: 2.3,
    });
    expect(Math.abs(belowStart?.current ?? 0)).toBeGreaterThan(0);
  });

  it('advances the confirmed 1:48 gearmotor and reports its output shaft separately', () => {
    const gearmotorDocument = doc(
      [
        component('source', 'source', 6),
        component('gearmotor', 'visual', 6, {
          componentTypeId: 'gearmotor',
          pinIds: ['negative', 'positive'],
          stateProperties: { motorAssemblyProfileId: 'adafruit-3777-tt-48to1' },
        }),
      ],
      [
        connect('positive', 'source', 'a', 'gearmotor', 'positive'),
        connect('negative', 'gearmotor', 'negative', 'source', 'b'),
      ],
    );
    const result = solveCircuit(gearmotorDocument, { simulationTimeMs: 500 });
    const gearmotor = result.components.find((item) => item.componentId === 'gearmotor');

    expect(result.status).toBe('solved');
    expect(gearmotor).toMatchObject({
      energized: true,
      direction: 'clockwise',
      motorOperatingMode: 'running',
      windingFailureMode: 'none',
      operatingVoltageMinVolt: 3,
      operatingVoltageMaxVolt: 6,
    });
    expect(gearmotor?.motorRpm).toBeGreaterThan(0);
    expect(gearmotor?.outputRpm).toBeGreaterThan(0);
    expect((gearmotor?.motorRpm ?? 0) / (gearmotor?.outputRpm ?? 1)).toBeCloseTo(48, 3);
    expect(gearmotor?.outputMechanicalPowerWatt).toBeLessThanOrEqual(
      gearmotor?.motorMechanicalPowerWatt ?? 0,
    );
    expect(gearmotor?.transmissionEfficiency).toBeGreaterThan(0);
    expect(result.transientState?.motors).toHaveLength(1);
  });

  it('treats 12 V as destructive for the confirmed 3-6 V gearmotor profile', () => {
    const gearmotorDocument = doc(
      [
        component('source', 'source', 12),
        component('gearmotor', 'visual', 6, {
          componentTypeId: 'gearmotor',
          pinIds: ['negative', 'positive'],
          stateProperties: { motorAssemblyProfileId: 'adafruit-3777-tt-48to1' },
        }),
      ],
      [
        connect('positive', 'source', 'a', 'gearmotor', 'positive'),
        connect('negative', 'gearmotor', 'negative', 'source', 'b'),
      ],
    );
    const firstSecond = solveCircuit(gearmotorDocument, { simulationTimeMs: 1_000 });
    const running = firstSecond.components.find((item) => item.componentId === 'gearmotor');

    expect(running).toMatchObject({
      operatingVoltageMinVolt: 3,
      operatingVoltageMaxVolt: 6,
      motorVoltageState: 'overvoltage',
      windingFailureMode: 'none',
    });
    expect(running?.accumulatedDamagePercent).toBeGreaterThan(0);
    expect(running?.temperatureCelsius).toBeLessThan(90);
    expect(firstSecond.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'motor_overvoltage',
        componentIds: ['gearmotor'],
        suggestedAction: expect.stringContaining('рассчитан на 3–6 В'),
      }),
    );

    let failed = firstSecond;
    for (let simulationTimeMs = 2_000; simulationTimeMs <= 20_000; simulationTimeMs += 1_000) {
      if (!failed.transientState) throw new Error('gearmotor transient state missing');
      failed = solveCircuit(gearmotorDocument, {
        simulationTimeMs,
        transientState: failed.transientState,
      });
      if (
        failed.components.find((item) => item.componentId === 'gearmotor')?.windingFailureMode ===
        'winding_open'
      ) {
        break;
      }
    }
    expect(failed.components.find((item) => item.componentId === 'gearmotor')).toMatchObject({
      current: 0,
      motorVoltageState: 'overvoltage',
      windingFailureMode: 'winding_open',
      stressState: 'burned',
      deviceHealth: 'failed_open',
      damageState: 'failed',
      presentationState: 'failed',
    });
  });

  it('marks a 23 V unloaded motor as destructive overvoltage instead of healthy', () => {
    const motorDocument = doc(
      [
        component('source', 'source', 23),
        component('motor', 'visual', 6, {
          componentTypeId: 'dc-motor',
          pinIds: ['negative', 'positive'],
        }),
      ],
      [
        connect('positive', 'source', 'a', 'motor', 'positive'),
        connect('negative', 'motor', 'negative', 'source', 'b'),
      ],
    );
    const result = solveCircuit(motorDocument, { simulationTimeMs: 500 });
    const motor = result.components.find((item) => item.componentId === 'motor');

    expect(result.status).toBe('solved');
    expect(motor).toMatchObject({
      operatingVoltageMinVolt: 3,
      operatingVoltageMaxVolt: 12,
      motorVoltageState: 'overvoltage',
      stressState: 'overvoltage',
      deviceHealth: 'overvoltage',
      damageState: 'destructive_preview',
      presentationState: 'destructive',
      windingFailureMode: 'none',
    });
    expect(motor?.temperatureCelsius).toBeLessThan(90);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'motor_overvoltage',
        severity: 'error',
        componentIds: ['motor'],
      }),
    );

    const afterFourSeconds = solveCircuit(motorDocument, { simulationTimeMs: 4_000 });
    if (!afterFourSeconds.transientState) throw new Error('motor transient state missing at 4 s');
    const afterEightSeconds = solveCircuit(motorDocument, {
      simulationTimeMs: 8_000,
      transientState: afterFourSeconds.transientState,
    });
    if (!afterEightSeconds.transientState) throw new Error('motor transient state missing at 8 s');
    const afterTwelveSeconds = solveCircuit(motorDocument, {
      simulationTimeMs: 12_000,
      transientState: afterEightSeconds.transientState,
    });
    if (!afterTwelveSeconds.transientState)
      throw new Error('motor transient state missing at 12 s');
    const failed = solveCircuit(motorDocument, {
      simulationTimeMs: 13_000,
      transientState: afterTwelveSeconds.transientState,
    });
    const failedMotor = failed.components.find((item) => item.componentId === 'motor');
    expect(failedMotor).toMatchObject({
      voltageDrop: -23,
      current: 0,
      motorVoltageState: 'overvoltage',
      windingFailureMode: 'winding_open',
      stressState: 'burned',
      deviceHealth: 'failed_open',
      damageState: 'failed',
      presentationState: 'failed',
    });
    expect(failed.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'motor_overvoltage',
        severity: 'error',
        componentIds: ['motor'],
      }),
    );
  });

  it('reports signed reverse RPM and carries rotor coast after power is removed', () => {
    const direct = doc(
      [
        component('source', 'source', 6),
        component('motor', 'visual', 6, {
          componentTypeId: 'dc-motor',
          pinIds: ['negative', 'positive'],
        }),
      ],
      [
        connect('positive', 'source', 'a', 'motor', 'positive'),
        connect('negative', 'motor', 'negative', 'source', 'b'),
      ],
    );
    const reverse = doc(Array.from(direct.components), [
      connect('reverse-positive', 'source', 'a', 'motor', 'negative'),
      connect('reverse-negative', 'motor', 'positive', 'source', 'b'),
    ]);
    const reversed = solveCircuit(reverse, { simulationTimeMs: 500 });
    expect(reversed.components.find((item) => item.componentId === 'motor')).toMatchObject({
      direction: 'counterclockwise',
    });
    expect(reversed.components.find((item) => item.componentId === 'motor')?.motorRpm).toBeLessThan(
      -11_000,
    );

    const accelerated = solveCircuit(direct, { simulationTimeMs: 500 });
    if (!accelerated.transientState) throw new Error('motor transient state missing');
    const disconnected = doc(Array.from(direct.components), []);
    const coasting = solveCircuit(disconnected, {
      simulationTimeMs: 600,
      transientState: accelerated.transientState,
    });
    const coastingMotor = coasting.components.find((item) => item.componentId === 'motor');
    expect(coastingMotor).toMatchObject({
      direction: 'clockwise',
      motorOperatingMode: 'coasting',
    });
    expect(coastingMotor?.motorRpm).toBeGreaterThan(0);
    expect(coastingMotor?.motorRpm).toBeLessThan(11_472);
  });

  it('fails before matrix assembly when a production component has an incomplete pin map', () => {
    const result = solveCircuit(
      doc(
        [
          component('source', 'source', 3, {
            componentTypeId: 'battery-holder-aa-2',
            pinIds: ['BAT+'],
          }),
        ],
        [],
      ),
    );

    expect(result.status).toBe('invalid');
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'invalid_terminal_contract',
        componentIds: ['source'],
      }),
    );
  });

  it('solves parallel sources through their finite internal resistance', () => {
    const result = solveCircuit(
      doc(
        [
          component('source-5v', 'source', 5, {
            stateProperties: { internalResistanceOhm: 0.2 },
          }),
          component('source-9v', 'source', 9, {
            stateProperties: { internalResistanceOhm: 0.2 },
          }),
          component('load', 'resistor', 1000),
        ],
        [
          connect('p1', 'source-5v', 'a', 'load', 'a'),
          connect('n1', 'source-5v', 'b', 'load', 'b'),
          connect('p2', 'source-9v', 'a', 'load', 'a'),
          connect('n2', 'source-9v', 'b', 'load', 'b'),
        ],
      ),
    );

    expect(result.solved).toBe(true);
    expect(result.status).toBe('solved');
    expect(result.components.find((item) => item.componentId === 'source-5v')).toMatchObject({
      deviceHealth: 'overheated',
      damageState: 'destructive_preview',
      presentationState: 'destructive',
    });
    expect(result.diagnostics.map((item) => item.code)).toContain('source_overload');
    expect(result.components.every((item) => Number.isFinite(item.current))).toBe(true);
  });

  it('adds finite source voltages in series with declared polarity', () => {
    const source = (id: string): SchematicComponent =>
      component(id, 'source', 3, {
        componentTypeId: 'battery-holder-aa-2',
        pinIds: ['BAT-', 'BAT+'],
      });
    const result = solveCircuit(
      doc(
        [source('source-a'), source('source-b'), component('load', 'resistor', 100)],
        [
          connect('load-in', 'source-a', 'BAT+', 'load', 'a'),
          connect('load-out', 'load', 'b', 'source-b', 'BAT-'),
          connect('series-link', 'source-b', 'BAT+', 'source-a', 'BAT-'),
        ],
      ),
    );

    expect(result.status).toBe('solved');
    expect(result.components.find((item) => item.componentId === 'load')?.current).toBeCloseTo(
      6 / 100.9,
      9,
    );
    for (const sourceId of ['source-a', 'source-b']) {
      expect(result.components.find((item) => item.componentId === sourceId)).toMatchObject({
        sourceOperatingMode: 'delivering',
        deviceHealth: 'normal',
      });
    }
    expect(result.diagnostics.map((item) => item.code)).not.toContain('conflicting_sources');
  });

  it('models an opposing source as absorbing current and anchors the conflict to its island', () => {
    const sourceA = component('source-a', 'source', 3, {
      componentTypeId: 'battery-holder-aa-2',
      pinIds: ['BAT-', 'BAT+'],
    });
    const sourceB = component('source-b', 'source', 1.5, {
      componentTypeId: 'battery-holder-aa-1',
      pinIds: ['BAT-', 'BAT+'],
    });
    const unrelated = component('unrelated', 'source', 3, {
      componentTypeId: 'battery-holder-aa-2',
      pinIds: ['BAT-', 'BAT+'],
    });
    const result = solveCircuit(
      doc(
        [sourceB, unrelated, component('load', 'resistor', 100), sourceA],
        [
          connect('load-in', 'source-a', 'BAT+', 'load', 'a'),
          connect('load-out', 'load', 'b', 'source-b', 'BAT+'),
          connect('opposing-link', 'source-b', 'BAT-', 'source-a', 'BAT-'),
        ],
      ),
    );

    expect(result.status).toBe('solved');
    expect(result.components.find((item) => item.componentId === 'load')?.current).toBeCloseTo(
      1.5 / 100.675,
      9,
    );
    expect(result.components.find((item) => item.componentId === 'source-a')).toMatchObject({
      sourceOperatingMode: 'delivering',
    });
    expect(result.components.find((item) => item.componentId === 'source-b')).toMatchObject({
      sourceOperatingMode: 'absorbing',
    });
    expect(result.components.find((item) => item.componentId === 'unrelated')).toMatchObject({
      current: 0,
      sourceOperatingMode: 'idle',
    });
    expect(result.diagnostics.find((item) => item.code === 'conflicting_sources')).toMatchObject({
      severity: 'warning',
      componentIds: ['source-a', 'source-b'],
    });
  });

  it('shares a load between equal parallel sources without a false conflict', () => {
    const source = (id: string): SchematicComponent =>
      component(id, 'source', 3, {
        componentTypeId: 'battery-holder-aa-2',
        pinIds: ['BAT-', 'BAT+'],
      });
    const result = solveCircuit(
      doc(
        [source('source-a'), source('source-b'), component('load', 'resistor', 29.775)],
        [
          connect('a-positive', 'source-a', 'BAT+', 'load', 'a'),
          connect('a-negative', 'source-a', 'BAT-', 'load', 'b'),
          connect('b-positive', 'source-b', 'BAT+', 'load', 'a'),
          connect('b-negative', 'source-b', 'BAT-', 'load', 'b'),
        ],
      ),
    );

    expect(result.status).toBe('solved');
    expect(result.components.find((item) => item.componentId === 'load')?.current).toBeCloseTo(
      0.1,
      9,
    );
    for (const sourceId of ['source-a', 'source-b']) {
      const sourceResult = result.components.find((item) => item.componentId === sourceId);
      expect(sourceResult).toMatchObject({
        sourceOperatingMode: 'delivering',
        stressState: 'normal',
      });
      expect(sourceResult?.current).toBeCloseTo(0.05, 9);
    }
    expect(result.diagnostics.map((item) => item.code)).not.toContain('conflicting_sources');
  });

  it('calculates loaded AA-holder voltage from cell internal resistance', () => {
    const battery = component('battery', 'source', 3, {
      componentTypeId: 'battery-holder-aa-2',
      pinIds: ['BAT-', 'BAT+'],
    });
    const load = component('load', 'resistor', 29.55);
    const result = solveCircuit(
      doc(
        [battery, load],
        [
          connect('positive', 'battery', 'BAT+', 'load', 'a'),
          connect('negative', 'load', 'b', 'battery', 'BAT-'),
        ],
      ),
    );
    const sourceResult = result.components.find((item) => item.componentId === 'battery');

    expect(result.status).toBe('solved');
    expect(sourceResult).toMatchObject({
      internalResistanceOhm: 0.45,
      internalPower: 0.0045,
      stressState: 'normal',
    });
    expect(sourceResult?.current).toBeCloseTo(0.1, 9);
    expect(sourceResult?.voltageDrop).toBeCloseTo(2.955, 9);
    expect(sourceResult?.voltageSag).toBeCloseTo(0.045, 9);
  });

  it('anchors a short circuit only to the overloaded source among independent circuits', () => {
    const source = (id: string): SchematicComponent =>
      component(id, 'source', 3, {
        componentTypeId: 'battery-holder-aa-2',
        pinIds: ['BAT-', 'BAT+'],
      });
    const result = solveCircuit(
      doc(
        [
          source('shorted-source'),
          source('loaded-source'),
          source('open-source'),
          component('load', 'resistor', 220, {
            componentTypeId: 'resistor-axial',
            pinIds: ['lead-1', 'lead-2'],
          }),
        ],
        [
          connect('short', 'shorted-source', 'BAT+', 'shorted-source', 'BAT-'),
          connect('loaded-positive', 'loaded-source', 'BAT+', 'load', 'lead-1'),
          connect('loaded-negative', 'load', 'lead-2', 'loaded-source', 'BAT-'),
        ],
      ),
    );

    expect(result.status).toBe('solved');
    const shortDiagnostics = result.diagnostics.filter(
      (diagnostic) => diagnostic.code === 'short_circuit',
    );
    expect(shortDiagnostics.length).toBeGreaterThan(0);
    expect(shortDiagnostics.every((diagnostic) => diagnostic.componentIds?.length === 1)).toBe(
      true,
    );
    expect(
      shortDiagnostics.every((diagnostic) => diagnostic.componentIds?.[0] === 'shorted-source'),
    ).toBe(true);
    expect(result.components.find((item) => item.componentId === 'shorted-source')).toMatchObject({
      deviceHealth: 'overheated',
      damageState: 'destructive_preview',
      presentationState: 'destructive',
    });
    expect(result.components.find((item) => item.componentId === 'loaded-source')).toMatchObject({
      deviceHealth: 'normal',
      damageState: 'none',
      presentationState: 'normal',
    });
    expect(result.components.find((item) => item.componentId === 'open-source')).toMatchObject({
      current: 0,
      deviceHealth: 'normal',
      damageState: 'none',
      presentationState: 'normal',
    });
    const damagingDiagnostics = result.diagnostics.filter(
      (diagnostic) => diagnostic.severity === 'error' || diagnostic.severity === 'warning',
    );
    expect(
      damagingDiagnostics.every(
        (diagnostic) =>
          !diagnostic.componentIds?.includes('loaded-source') &&
          !diagnostic.componentIds?.includes('open-source'),
      ),
    ).toBe(true);
  });

  it('uses the CR2032 source profile under load', () => {
    const battery = component('battery', 'source', 3, {
      componentTypeId: 'battery-3v',
      pinIds: ['negative', 'positive'],
    });
    const load = component('load', 'resistor', 987);
    const result = solveCircuit(
      doc(
        [battery, load],
        [
          connect('positive', 'battery', 'positive', 'load', 'a'),
          connect('negative', 'load', 'b', 'battery', 'negative'),
        ],
      ),
    );
    const sourceResult = result.components.find((item) => item.componentId === 'battery');

    expect(result.status).toBe('solved');
    expect(sourceResult).toMatchObject({
      internalResistanceOhm: 13,
      internalPower: 0.000117,
      stressState: 'warning',
    });
    expect(sourceResult?.current).toBeCloseTo(0.003, 9);
    expect(sourceResult?.voltageDrop).toBeCloseTo(2.961, 9);
    expect(sourceResult?.voltageSag).toBeCloseTo(0.039, 9);
  });

  it('reports a bounded numerical residual for a solved circuit', () => {
    const result = solveCircuit(
      series([component('r1', 'resistor', 220), component('led1', 'led', 2)], 5),
    );
    expect(result.status).toBe('solved');
    expect(result.numericalResidual).toBeLessThanOrEqual(result.numericalTolerance);
  });
  it('applies Ohm law', () => {
    const result = solveCircuit(series([component('r1', 'resistor', 1000)], 5));
    expect(result.solved).toBe(true);
    expect(result.current).toBeCloseTo(0.005, 6);
    expect(
      resultFor(series([component('r1', 'resistor', 1000)], 5), 'r1')?.voltageDrop,
    ).toBeCloseTo(5, 6);
  });

  it('solves series resistors', () => {
    const result = solveCircuit(
      series([component('r1', 'resistor', 100), component('r2', 'resistor', 200)], 6),
    );
    expect(result.current).toBeCloseTo(0.02, 6);
    expect(result.components.find((item) => item.componentId === 'r2')?.voltageDrop).toBeCloseTo(
      4,
      6,
    );
  });

  it('solves two parallel resistive branches', () => {
    const document = doc(
      [
        component('source', 'source', 6),
        component('r1', 'resistor', 300),
        component('r2', 'resistor', 600),
      ],
      [
        connect('w1', 'source', 'a', 'r1', 'a'),
        connect('w2', 'source', 'a', 'r2', 'a'),
        connect('w3', 'r1', 'b', 'source', 'b'),
        connect('w4', 'r2', 'b', 'source', 'b'),
      ],
    );
    const result = solveCircuit(document);
    expect(result.solved).toBe(true);
    expect(result.current).toBeCloseTo(0.03, 6);
    expect(result.components.find((item) => item.componentId === 'r1')?.current).toBeCloseTo(
      0.02,
      6,
    );
    expect(result.components.find((item) => item.componentId === 'r2')?.current).toBeCloseTo(
      0.01,
      6,
    );
    const sourcePower = result.components.find((item) => item.componentId === 'source')?.power ?? 0;
    const loadPower = result.components
      .filter((item) => item.componentId !== 'source')
      .reduce((sum, item) => sum + (item.power ?? 0), 0);
    expect(loadPower).toBeCloseTo(sourcePower, 9);
  });

  it('reports the midpoint voltage of a divider', () => {
    const document = series(
      [component('r1', 'resistor', 1000), component('r2', 'resistor', 1000)],
      10,
    );
    const r1 = resultFor(document, 'r1');
    expect(r1?.terminalVoltages.b).toBeCloseTo(5, 5);
  });

  it('opens and closes a switch', () => {
    const open = solveCircuit(
      series([component('s1', 'switch', 0, { state: false }), component('r1', 'resistor', 100)], 5),
    );
    const closed = solveCircuit(
      series([component('s1', 'switch', 0, { state: true }), component('r1', 'resistor', 100)], 5),
    );
    expect(open.current).toBe(0);
    expect(open.diagnostics.map((item) => item.code)).not.toContain('open_circuit');
    expect(open.diagnostics.map((item) => item.code)).toContain('circuit_ok');
    expect(closed.current).toBeCloseTo(0.05, 4);
  });

  it('models a Tinkercad-compatible zero-ohm resistor as a closed finite branch', () => {
    const result = solveCircuit(series([component('r1', 'resistor', 0)], 5));
    const resistor = result.components.find((item) => item.componentId === 'r1');

    expect(result).toMatchObject({ solved: true, status: 'solved' });
    expect(result.diagnostics.map((item) => item.code)).not.toContain('invalid_property');
    expect(resistor?.current).toBeGreaterThan(1_000);
    expect(Number.isFinite(resistor?.current)).toBe(true);
  });

  it('models a normally-open button', () => {
    const released = solveCircuit(
      series([component('b1', 'button', 0, { state: false }), component('r1', 'resistor', 200)], 5),
    );
    const pressed = solveCircuit(
      series([component('b1', 'button', 0, { state: true }), component('r1', 'resistor', 200)], 5),
    );
    expect(released.current).toBe(0);
    expect(pressed.current).toBeCloseTo(0.025, 5);
  });

  it('models all four physical button pins as two permanent sides and one momentary bridge', () => {
    const button = component('button', 'button', 0, {
      componentTypeId: 'button-tactile-6mm',
      pinIds: ['SW-A1', 'SW-A2', 'SW-B1', 'SW-B2'],
      internalConnections: [
        ['SW-A1', 'SW-A2'],
        ['SW-B1', 'SW-B2'],
      ],
    });
    const circuit = (pressed: boolean) =>
      doc(
        [
          component('source', 'source', 5),
          { ...button, state: pressed },
          component('r1', 'resistor', 200),
        ],
        [
          connect('w1', 'source', 'a', 'button', 'SW-A2'),
          connect('w2', 'button', 'SW-B2', 'r1', 'a'),
          connect('w3', 'r1', 'b', 'source', 'b'),
        ],
      );

    expect(solveCircuit(circuit(false)).current).toBe(0);
    expect(solveCircuit(circuit(true)).current).toBeCloseTo(0.025, 5);
  });

  it('lights an LED only while the physical four-pin button is pressed', () => {
    const circuit = (pressed: boolean) =>
      doc(
        [
          component('source', 'source', 3),
          component('button', 'button', 0, {
            componentTypeId: 'button-tactile-6mm',
            pinIds: ['SW-A1', 'SW-A2', 'SW-B1', 'SW-B2'],
            internalConnections: [
              ['SW-A1', 'SW-A2'],
              ['SW-B1', 'SW-B2'],
            ],
            state: pressed,
          }),
          component('resistor', 'resistor', 220, {
            componentTypeId: 'resistor-axial',
            pinIds: ['lead-1', 'lead-2'],
          }),
          component('led', 'led', 2, {
            componentTypeId: 'led-5mm',
            pinIds: ['anode', 'cathode'],
            stateProperties: { ledColour: 'red' },
          }),
        ],
        [
          connect('source-button', 'source', 'a', 'button', 'SW-A2'),
          connect('button-resistor', 'button', 'SW-B2', 'resistor', 'lead-1'),
          connect('resistor-led', 'resistor', 'lead-2', 'led', 'anode'),
          connect('led-return', 'led', 'cathode', 'source', 'b'),
        ],
      );

    expect(resultFor(circuit(false), 'led')).toMatchObject({ lit: false, current: 0 });
    expect(resultFor(circuit(true), 'led')).toMatchObject({ lit: true });
  });

  it.each([47.3, 137.42, 681.9, 2_200.5])(
    'keeps a physical button momentary for an arbitrary %s ohm LED branch',
    (resistance) => {
      const circuit = (pressed: boolean) =>
        doc(
          [
            component('source', 'source', 5),
            component('button', 'button', 0, {
              componentTypeId: 'button-tactile-6mm',
              pinIds: ['SW-A1', 'SW-A2', 'SW-B1', 'SW-B2'],
              internalConnections: [
                ['SW-A1', 'SW-A2'],
                ['SW-B1', 'SW-B2'],
              ],
              state: pressed,
            }),
            component('resistor', 'resistor', resistance, {
              componentTypeId: 'resistor-axial',
              pinIds: ['lead-1', 'lead-2'],
            }),
            component('led', 'led', 2, {
              componentTypeId: 'led-5mm',
              pinIds: ['anode', 'cathode'],
              stateProperties: { ledColour: 'green' },
            }),
          ],
          [
            connect('source-button', 'source', 'a', 'button', 'SW-A2'),
            connect('button-resistor', 'button', 'SW-B2', 'resistor', 'lead-1'),
            connect('resistor-led', 'resistor', 'lead-2', 'led', 'anode'),
            connect('led-return', 'led', 'cathode', 'source', 'b'),
          ],
        );

      const released = resultFor(circuit(false), 'led');
      const pressed = resultFor(circuit(true), 'led');
      expect(released).toMatchObject({ current: 0, brightness: 0, lit: false });
      expect(pressed?.current).toBeGreaterThan(0);
      expect(pressed?.brightness).toBeGreaterThan(0);
      expect(pressed?.lit).toBe(true);
    },
  );

  it('connects an SPDT common terminal to exactly one selected throw', () => {
    const circuit = (right: boolean) =>
      doc(
        [
          component('source', 'source', 5),
          component('switch', 'switch', 0, {
            componentTypeId: 'switch-spdt',
            pinIds: ['throw-left', 'common', 'throw-right'],
            state: right,
          }),
          component('left-load', 'resistor', 500),
          component('right-load', 'resistor', 1000),
        ],
        [
          connect('source-common', 'source', 'a', 'switch', 'common'),
          connect('left', 'switch', 'throw-left', 'left-load', 'a'),
          connect('left-return', 'left-load', 'b', 'source', 'b'),
          connect('right', 'switch', 'throw-right', 'right-load', 'a'),
          connect('right-return', 'right-load', 'b', 'source', 'b'),
        ],
      );

    expect(solveCircuit(circuit(false)).current).toBeCloseTo(0.01, 5);
    expect(solveCircuit(circuit(true)).current).toBeCloseTo(0.005, 5);
  });

  it('routes an SPDT common pin to exactly one LED branch', () => {
    const circuit = (right: boolean) =>
      doc(
        [
          component('source', 'source', 5),
          component('switch', 'switch', 0, {
            componentTypeId: 'switch-spdt',
            pinIds: ['throw-left', 'common', 'throw-right'],
            state: right,
          }),
          component('left-resistor', 'resistor', 330),
          component('left-led', 'led', 2, { stateProperties: { ledColour: 'red' } }),
          component('right-resistor', 'resistor', 330),
          component('right-led', 'led', 2, { stateProperties: { ledColour: 'green' } }),
        ],
        [
          connect('source-common', 'source', 'a', 'switch', 'common'),
          connect('left-r', 'switch', 'throw-left', 'left-resistor', 'a'),
          connect('left-led', 'left-resistor', 'b', 'left-led', 'a'),
          connect('left-return', 'left-led', 'b', 'source', 'b'),
          connect('right-r', 'switch', 'throw-right', 'right-resistor', 'a'),
          connect('right-led', 'right-resistor', 'b', 'right-led', 'a'),
          connect('right-return', 'right-led', 'b', 'source', 'b'),
        ],
      );

    expect(resultFor(circuit(false), 'left-led')?.lit).toBe(true);
    expect(resultFor(circuit(false), 'right-led')?.lit).toBe(false);
    expect(resultFor(circuit(true), 'left-led')?.lit).toBe(false);
    expect(resultFor(circuit(true), 'right-led')?.lit).toBe(true);
  });

  it.each([73.25, 317.6, 999.9, 4_321.125])(
    'routes exactly one SPDT LED branch with arbitrary %s ohm loads',
    (resistance) => {
      const circuit = (right: boolean) =>
        doc(
          [
            component('source', 'source', 5),
            component('switch', 'switch', 0, {
              componentTypeId: 'switch-spdt',
              pinIds: ['throw-left', 'common', 'throw-right'],
              state: right,
            }),
            component('left-resistor', 'resistor', resistance),
            component('left-led', 'led', 2, { stateProperties: { ledColour: 'red' } }),
            component('right-resistor', 'resistor', resistance),
            component('right-led', 'led', 2, { stateProperties: { ledColour: 'blue' } }),
          ],
          [
            connect('source-common', 'source', 'a', 'switch', 'common'),
            connect('left-r', 'switch', 'throw-left', 'left-resistor', 'a'),
            connect('left-led', 'left-resistor', 'b', 'left-led', 'a'),
            connect('left-return', 'left-led', 'b', 'source', 'b'),
            connect('right-r', 'switch', 'throw-right', 'right-resistor', 'a'),
            connect('right-led', 'right-resistor', 'b', 'right-led', 'a'),
            connect('right-return', 'right-led', 'b', 'source', 'b'),
          ],
        );

      const leftSelected = {
        left: resultFor(circuit(false), 'left-led'),
        right: resultFor(circuit(false), 'right-led'),
      };
      const rightSelected = {
        left: resultFor(circuit(true), 'left-led'),
        right: resultFor(circuit(true), 'right-led'),
      };
      expect(leftSelected.left?.current).toBeGreaterThan(0);
      expect(leftSelected.left?.brightness).toBeGreaterThan(0);
      expect(leftSelected.right).toMatchObject({ current: 0, brightness: 0, lit: false });
      expect(rightSelected.right?.current).toBeGreaterThan(0);
      expect(rightSelected.right?.brightness).toBeGreaterThan(0);
      expect(rightSelected.left).toMatchObject({ current: 0, brightness: 0, lit: false });
    },
  );

  it.each([
    [0, 5],
    [0.5, 2.5],
    [1, 0],
  ])('solves potentiometer wiper position %s', (position, expectedVoltage) => {
    const document = doc(
      [
        component('source', 'source', 5),
        component('pot', 'potentiometer', 1000, { wiperPosition: position }),
      ],
      [connect('w1', 'source', 'a', 'pot', 'a'), connect('w2', 'pot', 'b', 'source', 'b')],
    );
    expect(resultFor(document, 'pot')?.terminalVoltages.wiper).toBeCloseTo(expectedVoltage, 3);
  });

  it('dims a red LED continuously across the usable travel of a 1 kOhm potentiometer', () => {
    const samples = Array.from({ length: 19 }, (_, index) => 0.1 + index * 0.05).map((position) => {
      const document = doc(
        [
          component('battery', 'source', 3, {
            componentTypeId: 'battery-holder-aa-2',
            pinIds: ['BAT-', 'BAT+'],
          }),
          component('led', 'led', 2, {
            componentTypeId: 'led-5mm',
            pinIds: ['anode', 'cathode'],
            stateProperties: { ledColour: 'red' },
          }),
          component('pot', 'potentiometer', 1000, {
            componentTypeId: 'potentiometer',
            pinIds: ['terminal-1', 'wiper', 'terminal-2'],
            wiperPosition: position,
          }),
        ],
        [
          connect('positive', 'battery', 'BAT+', 'led', 'anode'),
          connect('limited', 'led', 'cathode', 'pot', 'terminal-1'),
          connect('return', 'pot', 'wiper', 'battery', 'BAT-'),
        ],
      );
      const result = solveCircuit(document);
      const led = result.components.find((item) => item.componentId === 'led');
      expect(result).toMatchObject({ solved: true, status: 'solved' });
      expect(led?.lit).toBe(true);
      expect(Number.isFinite(led?.current)).toBe(true);
      expect(Number.isFinite(led?.brightness)).toBe(true);
      return led?.brightness ?? 0;
    });

    for (let index = 1; index < samples.length; index += 1) {
      expect(samples[index]).toBeLessThan(samples[index - 1] ?? 0);
      expect((samples[index - 1] ?? 0) - (samples[index] ?? 0)).toBeLessThan(15);
    }
    expect(samples.at(-1)).toBeGreaterThan(20);
  });

  it('conducts a forward diode and treats safe reverse bias as a normal blocking state', () => {
    const forward = solveCircuit(
      series([component('r1', 'resistor', 430), component('d1', 'diode', 0.7)], 5),
    );
    const reverseDocument = doc(
      [
        component('source', 'source', 5),
        component('r1', 'resistor', 430),
        component('d1', 'diode', 0.7),
      ],
      [
        connect('w1', 'source', 'a', 'r1', 'a'),
        connect('w2', 'r1', 'b', 'd1', 'b'),
        connect('w3', 'd1', 'a', 'source', 'b'),
      ],
    );
    const reverse = solveCircuit(reverseDocument);
    expect(forward.current).toBeGreaterThan(0.009);
    expect(reverse.current).toBe(0);
    expect(forward.components.find((item) => item.componentId === 'd1')?.junctionState).toBe(
      'conducting',
    );
    expect(reverse.components.find((item) => item.componentId === 'd1')?.junctionState).toBe(
      'reverse_blocking',
    );
    expect(reverse.diagnostics.map((item) => item.code)).not.toContain('reverse_polarity');
    expect(reverse.diagnostics.map((item) => item.code)).not.toContain('diode_reverse_breakdown');
    expect(reverse.diagnostics.map((item) => item.code)).not.toContain('open_circuit');
    expect(reverse.diagnostics.map((item) => item.code)).toContain('circuit_ok');
  });

  it('uses distinct versioned DO-35 and DO-41 electrical profiles', () => {
    const do35 = nonlinearDcBranchesForComponent(
      component('do35', 'diode', 0.7, { componentTypeId: 'diode-do35' }),
    )[0];
    const do41 = nonlinearDcBranchesForComponent(
      component('do41', 'diode', 0.7, { componentTypeId: 'diode-do41' }),
    )[0];

    expect(do35).toMatchObject({
      nominalCurrentAmp: 0.2,
      repetitivePeakReverseVoltage: 100,
      emitsLight: false,
    });
    expect(do41).toMatchObject({
      nominalCurrentAmp: 1,
      repetitivePeakReverseVoltage: 1000,
      emitsLight: false,
    });
    expect(DIODE_JUNCTION_PROFILES['generic-signal-diode-do35']).not.toEqual(
      DIODE_JUNCTION_PROFILES['generic-rectifier-diode-do41'],
    );
    expect(canonicalNonlinearDcProfileRegistry()).toBe(canonicalNonlinearDcProfileRegistry());
    for (const profile of Object.values(DIODE_JUNCTION_PROFILES)) {
      for (let index = 1; index < profile.forwardSegments.length; index += 1) {
        const previous = profile.forwardSegments[index - 1]!;
        const current = profile.forwardSegments[index]!;
        const boundaryCurrent = current.minimumCurrentAmp;
        expect(previous.kneeVoltage + previous.dynamicResistanceOhm * boundaryCurrent).toBeCloseTo(
          current.kneeVoltage + current.dynamicResistanceOhm * boundaryCurrent,
          10,
        );
      }
    }
  });

  it('reports destructive reverse voltage only for the profile whose limit is exceeded', () => {
    const reverseCircuit = (componentTypeId: 'diode-do35' | 'diode-do41') =>
      doc(
        [
          component('source', 'source', 120),
          component('r1', 'resistor', 100_000),
          component('diode', 'diode', 0.7, {
            componentTypeId,
            pinIds: ['anode', 'cathode'],
          }),
        ],
        [
          connect('positive', 'source', 'a', 'r1', 'a'),
          connect('reverse', 'r1', 'b', 'diode', 'cathode'),
          connect('return', 'diode', 'anode', 'source', 'b'),
        ],
      );

    const do35 = solveCircuit(reverseCircuit('diode-do35'));
    const do41 = solveCircuit(reverseCircuit('diode-do41'));
    expect(do35).toMatchObject({ solved: true, status: 'solved' });
    expect(resultFor(reverseCircuit('diode-do35'), 'diode')).toMatchObject({
      stressState: 'burned',
      deviceHealth: 'reverse_damaged',
      damageState: 'destructive_preview',
      presentationState: 'destructive',
      continuousCurrentLimitAmp: 0.2,
      reverseVoltageLimitVolt: 100,
      junctionState: 'reverse_breakdown',
    });
    expect(do35.diagnostics.map((item) => item.code)).toContain('diode_reverse_breakdown');
    expect(do41.diagnostics.map((item) => item.code)).not.toContain('diode_reverse_breakdown');
  });

  it('solves NPN cutoff, active and saturation regions with real B/C/E currents', () => {
    const transistor = component('q1', 'transistor', 100, {
      componentTypeId: 'transistor-npn',
      pinIds: ['collector', 'base', 'emitter'],
      stateProperties: {
        currentGain: 100,
        baseEmitterVoltage: 0.7,
        saturationVoltage: 0.2,
        maxCollectorCurrent: 0.2,
      },
    });
    const circuit = (baseResistance: number, collectorResistance = 470) =>
      doc(
        [
          component('source', 'source', 5),
          component('rb', 'resistor', baseResistance),
          component('rc', 'resistor', collectorResistance),
          transistor,
        ],
        [
          connect('s-rc', 'source', 'a', 'rc', 'a'),
          connect('rc-c', 'rc', 'b', 'q1', 'collector'),
          connect('s-rb', 'source', 'a', 'rb', 'a'),
          connect('rb-b', 'rb', 'b', 'q1', 'base'),
          connect('e-s', 'q1', 'emitter', 'source', 'b'),
        ],
      );
    const cutoffDocument = doc(
      [
        component('source', 'source', 5),
        component('rb', 'resistor', 10_000),
        component('rc', 'resistor', 470),
        transistor,
      ],
      [
        connect('s-rc', 'source', 'a', 'rc', 'a'),
        connect('rc-c', 'rc', 'b', 'q1', 'collector'),
        connect('b-rb', 'q1', 'base', 'rb', 'a'),
        connect('rb-gnd', 'rb', 'b', 'source', 'b'),
        connect('e-s', 'q1', 'emitter', 'source', 'b'),
      ],
    );

    const cutoff = resultFor(cutoffDocument, 'q1');
    const active = resultFor(circuit(100_000), 'q1');
    const saturation = resultFor(circuit(1_000, 220), 'q1');

    expect(cutoff).toMatchObject({
      operatingRegion: 'cutoff',
      baseCurrent: 0,
      collectorCurrent: 0,
      emitterCurrent: 0,
    });
    expect(active?.operatingRegion).toBe('active');
    expect(active?.baseCurrent ?? 0).toBeGreaterThan(0.00004);
    expect(active?.collectorCurrent ?? 0).toBeGreaterThan((active?.baseCurrent ?? 0) * 100);
    expect(active?.collectorCurrent).toBeCloseTo(
      (active?.baseCurrent ?? 0) * (active?.effectiveCurrentGain ?? 0),
      6,
    );
    expect(active?.effectiveCurrentGain ?? 0).toBeGreaterThan(100);
    expect(active?.earlyVoltage).toBe(100);
    expect(active?.emitterCurrent).toBeCloseTo(
      (active?.baseCurrent ?? 0) + (active?.collectorCurrent ?? 0),
      6,
    );
    expect(active?.terminalVoltages).toMatchObject({ emitter: 0 });
    expect(
      (active?.terminalCurrents?.base ?? 0) +
        (active?.terminalCurrents?.collector ?? 0) +
        (active?.terminalCurrents?.emitter ?? 0),
    ).toBeCloseTo(0, 8);
    expect(saturation?.operatingRegion).toBe('saturation');
    expect(saturation?.voltageDrop ?? 1).toBeGreaterThanOrEqual(0.2);
    expect(saturation?.voltageDrop ?? 1).toBeLessThan(0.25);
    expect(saturation?.collectorCurrent ?? 0).toBeGreaterThan(0.02);
  });

  it('diagnoses unsafe reverse base bias and collector overcurrent', () => {
    const transistor = component('q1', 'transistor', 100, {
      componentTypeId: 'transistor-npn',
      pinIds: ['collector', 'base', 'emitter'],
      stateProperties: { currentGain: 100, maxCollectorCurrent: 0.2 },
    });
    const reverse = solveCircuit(
      doc(
        [component('source', 'source', 9), component('r', 'resistor', 1_000), transistor],
        [
          connect('e-plus', 'source', 'a', 'q1', 'emitter'),
          connect('b-minus', 'q1', 'base', 'source', 'b'),
          connect('c-r', 'q1', 'collector', 'r', 'a'),
          connect('r-minus', 'r', 'b', 'source', 'b'),
        ],
      ),
    );
    const overloaded = solveCircuit(
      doc(
        [
          component('source', 'source', 5),
          component('rb', 'resistor', 100),
          component('rc', 'resistor', 10),
          transistor,
        ],
        [
          connect('s-rc', 'source', 'a', 'rc', 'a'),
          connect('rc-c', 'rc', 'b', 'q1', 'collector'),
          connect('s-rb', 'source', 'a', 'rb', 'a'),
          connect('rb-b', 'rb', 'b', 'q1', 'base'),
          connect('e-s', 'q1', 'emitter', 'source', 'b'),
        ],
      ),
    );
    expect(reverse.diagnostics.map((item) => item.code)).toContain('transistor_reverse_bias');
    expect(overloaded.diagnostics.map((item) => item.code)).toContain('transistor_overcurrent');
    expect(overloaded.components.find((item) => item.componentId === 'q1')).toMatchObject({
      presentationState: 'destructive',
      damageState: 'destructive_preview',
    });
  });

  it('lights an LED at normal current and diagnoses overcurrent', () => {
    const normal = solveCircuit(
      series([component('r1', 'resistor', 300), component('led1', 'led', 2)], 5),
    );
    const unsafe = solveCircuit(
      series([component('r1', 'resistor', 20), component('led1', 'led', 2)], 5),
    );
    expect(normal.components.find((item) => item.componentId === 'led1')?.lit).toBe(true);
    expect(normal.diagnostics.map((item) => item.code)).toContain('circuit_ok');
    expect(unsafe.diagnostics.map((item) => item.code)).toContain('led_overcurrent');
  });

  it('matches safe, overcurrent and destructive ordinary LED operating points', () => {
    const operatingPoint = (resistance: number) =>
      solveCircuit(
        series([component('r1', 'resistor', resistance), component('led', 'led', 2)], 5),
      );
    const safe = operatingPoint(220);
    const overcurrent = operatingPoint(100);
    const burned = operatingPoint(0);
    const ledResult = (result: ReturnType<typeof solveCircuit>) =>
      result.components.find((item) => item.componentId === 'led');

    expect(ledResult(safe)).toMatchObject({
      junctionState: 'conducting',
      continuousCurrentLimitAmp: 0.02,
      destructiveCurrentLimitAmp: 0.12,
      reverseVoltageLimitVolt: 5,
      stressState: 'normal',
      deviceHealth: 'normal',
      damageState: 'none',
      presentationState: 'normal',
    });
    expect(safe.diagnostics.map((item) => item.code)).not.toContain('led_near_limit');
    expect(ledResult(overcurrent)).toMatchObject({
      stressState: 'overcurrent',
      deviceHealth: 'warning',
      damageState: 'destructive_preview',
      presentationState: 'destructive',
    });
    expect(overcurrent.diagnostics.map((item) => item.code)).toContain('led_overcurrent');
    expect(overcurrent.diagnostics.map((item) => item.code)).not.toContain('led_burnout');
    expect(ledResult(burned)).toMatchObject({
      stressState: 'burned',
      deviceHealth: 'overheated',
      damageState: 'destructive_preview',
      presentationState: 'destructive',
    });
    expect(burned.diagnostics.map((item) => item.code)).toEqual(
      expect.arrayContaining(['led_overcurrent', 'led_burnout']),
    );
    expect(burned.diagnostics.find((item) => item.code === 'led_burnout')?.message).toContain(
      'разрушительный предел',
    );
  });

  it('solves LEDs in series and independent parallel resistor branches', () => {
    const seriesResult = solveCircuit(
      series(
        [
          component('r-series', 'resistor', 220),
          component('led-series-1', 'led', 2),
          component('led-series-2', 'led', 2),
        ],
        5,
      ),
    );
    const parallelDocument = doc(
      [
        component('source', 'source', 5),
        component('r-left', 'resistor', 220),
        component('led-left', 'led', 2),
        component('r-right', 'resistor', 470),
        component('led-right', 'led', 2),
      ],
      [
        connect('left-positive', 'source', 'a', 'r-left', 'a'),
        connect('left-led', 'r-left', 'b', 'led-left', 'a'),
        connect('left-negative', 'led-left', 'b', 'source', 'b'),
        connect('right-positive', 'source', 'a', 'r-right', 'a'),
        connect('right-led', 'r-right', 'b', 'led-right', 'a'),
        connect('right-negative', 'led-right', 'b', 'source', 'b'),
      ],
    );
    const parallelResult = solveCircuit(parallelDocument);
    const seriesLed1 = seriesResult.components.find((item) => item.componentId === 'led-series-1');
    const seriesLed2 = seriesResult.components.find((item) => item.componentId === 'led-series-2');
    const left = parallelResult.components.find((item) => item.componentId === 'led-left');
    const right = parallelResult.components.find((item) => item.componentId === 'led-right');

    expect(seriesLed1?.current).toBeCloseTo(seriesLed2?.current ?? 0, 8);
    expect(seriesLed1?.lit).toBe(true);
    expect(seriesLed2?.lit).toBe(true);
    expect(left?.current ?? 0).toBeGreaterThan(right?.current ?? 0);
    expect(parallelResult.current).toBeCloseTo((left?.current ?? 0) + (right?.current ?? 0), 5);
  });

  it('derives ordinary LED brightness from current and colour-specific forward voltage', () => {
    const red = solveCircuit(
      series(
        [
          component('r1', 'resistor', 220),
          component('led1', 'led', 2, {
            stateProperties: { ledColour: 'red' },
          }),
        ],
        5,
      ),
    );
    const led = red.components.find((item) => item.componentId === 'led1');
    expect(led?.current).toBeGreaterThan(0.012);
    expect(led?.brightness).toBeGreaterThan(70);
    expect(led?.branchBrightness?.led).toBe(led?.brightness);
  });

  it('keeps every ordinary LED colour electrically distinct and brightness continuous', () => {
    expect(ORDINARY_LED_PROFILES.red.kneeVoltage).toBeLessThan(
      ORDINARY_LED_PROFILES.green.kneeVoltage,
    );
    expect(ORDINARY_LED_PROFILES.green.kneeVoltage).toBeLessThan(
      ORDINARY_LED_PROFILES.blue.kneeVoltage,
    );
    const profile = ordinaryLedProfile('red');
    const currents = [0, 1e-9, 1e-7, 1e-5, 1e-4, 1e-3, 5e-3, 1e-2, 2e-2];
    const brightness = currents.map((current) => ledBrightnessPercent(current, profile));

    expect(brightness[0]).toBe(0);
    expect(brightness[1]).toBeGreaterThan(0);
    for (let index = 1; index < brightness.length; index += 1) {
      expect(brightness[index]).toBeGreaterThan(brightness[index - 1] ?? -1);
    }
    expect(brightness.at(-1)).toBe(100);
    for (const ledProfile of Object.values(ORDINARY_LED_PROFILES)) {
      const segments = ledProfile.linearSegments ?? [];
      for (let index = 1; index < segments.length; index += 1) {
        const previous = segments[index - 1]!;
        const current = segments[index]!;
        const boundaryCurrent = current.minimumCurrentAmp;
        expect(previous.kneeVoltage + previous.dynamicResistanceOhm * boundaryCurrent).toBeCloseTo(
          current.kneeVoltage + current.dynamicResistanceOhm * boundaryCurrent,
          10,
        );
      }
    }
  });

  it.each(Object.keys(ORDINARY_LED_PROFILES) as OrdinaryLedColour[])(
    'solves arbitrary decimal resistance values continuously for a %s LED',
    (colour) => {
      const profile = ordinaryLedProfile(colour);
      const resistances = deterministicResistanceSamples(64);
      const samples = resistances.map((resistance) => {
        const document = series(
          [
            component('resistor', 'resistor', resistance),
            component('led', 'led', 2, { stateProperties: { ledColour: colour } }),
          ],
          5,
        );
        const result = solveCircuit(document);
        const resistor = result.components.find((item) => item.componentId === 'resistor');
        const led = result.components.find((item) => item.componentId === 'led');
        const expectedCurrent = ledCurrentForSeriesResistance(5, resistance, profile);
        const expectedBrightness = ledBrightnessPercent(expectedCurrent, profile);

        expect(result).toMatchObject({ solved: true, status: 'solved' });
        expect(Number.isFinite(resistor?.current)).toBe(true);
        expect(Number.isFinite(led?.current)).toBe(true);
        expect(Number.isFinite(led?.brightness)).toBe(true);
        // The matrix includes the solver's closed-contact and GMIN terms. At a
        // literal 0 ohm input their combined numerical contribution remains
        // below 10 microamps, while the owner-observed values are reported to
        // 0.1 mA. Non-zero arbitrary values retain the tighter tolerance.
        const currentTolerance = resistance === 0 ? 1e-5 : 5.1e-7;
        expect(Math.abs((led?.current ?? 0) - expectedCurrent)).toBeLessThanOrEqual(
          currentTolerance,
        );
        expect(Math.abs((resistor?.current ?? 0) - (led?.current ?? 0))).toBeLessThanOrEqual(1e-6);
        expect(led?.brightness).toBeCloseTo(expectedBrightness, 1);
        expect((resistor?.voltageDrop ?? 0) + (led?.voltageDrop ?? 0)).toBeCloseTo(5, 5);
        return { current: led?.current ?? 0, brightness: led?.brightness ?? 0 };
      });

      for (let index = 1; index < samples.length; index += 1) {
        expect(samples[index]?.current).toBeLessThanOrEqual(samples[index - 1]?.current ?? 0);
        expect(samples[index]?.brightness).toBeLessThanOrEqual(samples[index - 1]?.brightness ?? 0);
      }
    },
  );

  it('keeps a 3 V blue LED visibly dim through a 1 kOhm resistor', () => {
    const result = solveCircuit(
      series(
        [
          component('r1', 'resistor', 1000),
          component('led1', 'led', 2, {
            stateProperties: { ledColour: 'blue' },
          }),
        ],
        3,
      ),
    );
    const led = result.components.find((item) => item.componentId === 'led1');

    expect(led?.current).toBeGreaterThan(0.0001);
    expect(led?.current).toBeLessThan(0.001);
    expect(led?.lit).toBe(true);
    expect(led?.brightness).toBeGreaterThan(0);
    expect(led?.brightness).toBeLessThan(20);
  });

  it('keeps a 3 V red LED faintly visible through a 1 kOhm resistor', () => {
    const result = solveCircuit(
      series(
        [
          component('r1', 'resistor', 1000),
          component('led1', 'led', 2, {
            stateProperties: { ledColour: 'red' },
          }),
        ],
        3,
      ),
    );
    const led = result.components.find((item) => item.componentId === 'led1');

    expect(led?.lit).toBe(true);
    expect(led?.brightness).toBeGreaterThan(15);
    expect(led?.brightness).toBeLessThan(35);
  });

  it('drives the owner AA holder and LED pins with real polarity', () => {
    const source = component('battery', 'source', 3, {
      componentTypeId: 'battery-holder-aa-2',
      pinIds: ['BAT-', 'BAT+'],
    });
    const led = component('led', 'led', 2, {
      componentTypeId: 'led-5mm',
      pinIds: ['anode', 'cathode'],
      stateProperties: { ledColour: 'red' },
    });
    const forward = solveCircuit(
      doc(
        [source, led],
        [
          connect('positive', 'battery', 'BAT+', 'led', 'anode'),
          connect('negative', 'led', 'cathode', 'battery', 'BAT-'),
        ],
      ),
    );
    const reverse = solveCircuit(
      doc(
        [source, led],
        [
          connect('negative', 'battery', 'BAT-', 'led', 'anode'),
          connect('positive', 'led', 'cathode', 'battery', 'BAT+'),
        ],
      ),
    );

    expect(forward.components.find((item) => item.componentId === 'led')).toMatchObject({
      lit: true,
      brightness: 100,
    });
    expect(forward.diagnostics.map((item) => item.code)).toContain('led_overcurrent');
    expect(reverse.components.find((item) => item.componentId === 'led')).toMatchObject({
      lit: false,
      brightness: 0,
      junctionState: 'reverse_blocking',
    });
    expect(reverse.diagnostics.map((item) => item.code)).not.toContain('reverse_polarity');
  });

  it.each([
    [1, 1.5],
    [2, 3],
    [3, 4.5],
    [4, 6],
    [6, 9],
    [8, 12],
  ] as const)('applies %d AA cells as a real %.1f V series source', (cells, voltage) => {
    const source = component('battery', 'source', voltage, {
      componentTypeId: `battery-holder-aa-${cells}`,
      pinIds: ['BAT-', 'BAT+'],
      stateProperties: { cells },
    });
    const resistor = component('resistor', 'resistor', 220, {
      componentTypeId: 'resistor-axial',
      pinIds: ['lead-1', 'lead-2'],
      stateProperties: { powerRatingWatt: 0.25 },
    });
    const led = component('led', 'led', 2, {
      componentTypeId: 'led-5mm',
      pinIds: ['anode', 'cathode'],
      stateProperties: { ledColour: 'red' },
    });
    const result = solveCircuit(
      doc(
        [source, resistor, led],
        [
          connect('positive', 'battery', 'BAT+', 'resistor', 'lead-1'),
          connect('limited', 'resistor', 'lead-2', 'led', 'anode'),
          connect('negative', 'led', 'cathode', 'battery', 'BAT-'),
        ],
      ),
    );
    const sourceResult = result.components.find((item) => item.componentId === 'battery');
    const resistorResult = result.components.find((item) => item.componentId === 'resistor');
    const ledResult = result.components.find((item) => item.componentId === 'led');

    expect(result).toMatchObject({ solved: true, status: 'solved' });
    expect(sourceResult?.internalResistanceOhm).toBeCloseTo(cells * 0.225, 9);
    expect((sourceResult?.voltageDrop ?? 0) + (sourceResult?.voltageSag ?? 0)).toBeCloseTo(
      voltage,
      9,
    );
    expect(resistorResult?.current).toBeCloseTo(ledResult?.current ?? 0, 6);
    expect(sourceResult?.current).toBeCloseTo(resistorResult?.current ?? 0, 6);
    expect((resistorResult?.voltageDrop ?? 0) + (ledResult?.voltageDrop ?? 0)).toBeCloseTo(
      sourceResult?.voltageDrop ?? 0,
      6,
    );
  });

  it('reports quarter-watt resistor loading and clears it for a higher rated part', () => {
    const nearLimit = solveCircuit(
      series(
        [
          component('resistor', 'resistor', 220, {
            stateProperties: { powerRatingWatt: 0.25 },
          }),
        ],
        7.2,
      ),
    );
    const overloaded = solveCircuit(
      series(
        [
          component('resistor', 'resistor', 220, {
            stateProperties: { powerRatingWatt: 0.25 },
          }),
        ],
        12,
      ),
    );
    const uprated = solveCircuit(
      series(
        [
          component('resistor', 'resistor', 220, {
            stateProperties: { powerRatingWatt: 1 },
          }),
        ],
        12,
      ),
    );
    const overloadedResistor = overloaded.components.find(
      (item) => item.componentId === 'resistor',
    );
    const nearLimitResistor = nearLimit.components.find((item) => item.componentId === 'resistor');
    const upratedResistor = uprated.components.find((item) => item.componentId === 'resistor');

    expect(nearLimitResistor).toMatchObject({
      stressState: 'warning',
      deviceHealth: 'warning',
      presentationState: 'warning',
    });
    expect(nearLimit.diagnostics.map((item) => item.code)).toContain('resistor_near_limit');
    expect(overloadedResistor?.power).toBeCloseTo(144 / 220, 9);
    expect(overloadedResistor?.powerUtilizationPercent).toBeCloseTo((144 / 220 / 0.25) * 100, 2);
    expect(overloadedResistor).toMatchObject({
      stressState: 'burned',
      deviceHealth: 'overheated',
      damageState: 'destructive_preview',
      presentationState: 'destructive',
    });
    expect(overloaded.diagnostics.map((item) => item.code)).toContain('resistor_overload');
    expect(upratedResistor).toMatchObject({ stressState: 'normal' });
    expect(uprated.diagnostics.map((item) => item.code)).not.toContain('resistor_overload');
  });

  it('solves a complete LED circuit through breadboard contact groups', () => {
    const board = component('board', 'breadboard', 0, {
      componentTypeId: 'breadboard-small',
      pinIds: ['P1', 'P2', 'N1', 'N2', 'J1', 'I1', 'J2', 'I2'],
      internalConnections: [
        ['P1', 'P2'],
        ['N1', 'N2'],
        ['J1', 'I1'],
        ['J2', 'I2'],
      ],
    });
    const source = component('battery', 'source', 5, {
      componentTypeId: 'battery-holder-aa-3',
      pinIds: ['BAT-', 'BAT+'],
      holeBindings: {
        'BAT+': { breadboardComponentId: 'board', holeId: 'P1' },
        'BAT-': { breadboardComponentId: 'board', holeId: 'N1' },
      },
    });
    const resistor = component('resistor', 'resistor', 220, {
      componentTypeId: 'resistor-axial',
      pinIds: ['lead-1', 'lead-2'],
      holeBindings: {
        'lead-1': { breadboardComponentId: 'board', holeId: 'J1' },
        'lead-2': { breadboardComponentId: 'board', holeId: 'J2' },
      },
    });
    const led = component('led', 'led', 2, {
      componentTypeId: 'led-5mm',
      pinIds: ['anode', 'cathode'],
      stateProperties: { ledColour: 'red' },
      holeBindings: {
        anode: { breadboardComponentId: 'board', holeId: 'I2' },
        cathode: { breadboardComponentId: 'board', holeId: 'N2' },
      },
    });
    const result = solveCircuit(
      doc([board, source, resistor, led], [connect('rail-to-row', 'board', 'P2', 'board', 'I1')]),
    );

    expect(result.status).toBe('solved');
    expect(result.current).toBeGreaterThan(0.012);
    expect(
      resultFor(
        doc([board, source, resistor, led], [connect('rail-to-row', 'board', 'P2', 'board', 'I1')]),
        'led',
      )?.lit,
    ).toBe(true);
  });

  it('keeps an isolated LED dark without inventing terminal voltage', () => {
    const isolated = solveCircuit(
      doc(
        [
          component('source', 'source', 5),
          component('led', 'led', 2, {
            componentTypeId: 'led-5mm',
            pinIds: ['anode', 'cathode'],
            stateProperties: { ledColour: 'red' },
          }),
        ],
        [],
      ),
    );
    const led = isolated.components.find((item) => item.componentId === 'led');
    expect(led?.terminalVoltages['anode']).toBe(0);
    expect(led?.terminalVoltages['cathode']).toBe(0);
    expect(led?.voltageDrop).toBe(0);
    expect(led?.current).toBe(0);
    expect(led?.brightness).toBe(0);
    expect(led?.lit).toBe(false);
  });

  it('solves RGB channels electrically and leaves unpowered channels dark', () => {
    const document = doc(
      [
        component('source', 'source', 5),
        component('r-red', 'resistor', 220),
        component('rgb', 'rgb-led', 0, {
          componentTypeId: 'rgb-led',
          pinIds: ['red', 'common', 'green', 'blue'],
          stateProperties: { commonMode: 'common-cathode' },
        }),
      ],
      [
        connect('w1', 'source', 'a', 'r-red', 'a'),
        connect('w2', 'r-red', 'b', 'rgb', 'red'),
        connect('w3', 'rgb', 'common', 'source', 'b'),
      ],
    );
    const rgb = resultFor(document, 'rgb');
    expect(rgb?.branchCurrents?.red).toBeGreaterThan(0.013);
    expect(rgb?.branchBrightness?.red).toBeGreaterThan(70);
    expect(rgb?.branchBrightness?.green).toBe(0);
    expect(rgb?.branchBrightness?.blue).toBe(0);
  });

  it('matches the Tinkercad 3 V direct-red RGB burnout current', () => {
    const circuit = doc(
      [
        component('source', 'source', 3),
        component('rgb', 'rgb-led', 0, {
          componentTypeId: 'rgb-led',
          pinIds: ['red', 'common', 'green', 'blue'],
          stateProperties: { commonMode: 'common-cathode' },
        }),
      ],
      [
        connect('positive', 'source', 'a', 'rgb', 'red'),
        connect('common', 'rgb', 'common', 'source', 'b'),
      ],
    );
    const result = solveCircuit(circuit);
    const rgb = resultFor(circuit, 'rgb');

    expect(result).toMatchObject({ solved: true, status: 'solved' });
    expect(rgb?.branchCurrents?.red).toBeCloseTo(1.07, 2);
    expect(rgb?.branchBrightness?.red).toBe(100);
    expect(rgb?.branchBrightness?.green).toBe(0);
    expect(rgb?.branchBrightness?.blue).toBe(0);
    expect(rgb?.stressState).toBe('burned');
    expect(result.diagnostics.map((item) => item.code)).toContain('led_burnout');
  });

  it('mixes red and blue in the 3 V RCBG owner wiring', () => {
    const circuit = doc(
      [
        component('source', 'source', 3),
        component('r-red', 'resistor', 220),
        component('rgb', 'rgb-led', 0, {
          componentTypeId: 'rgb-led',
          pinIds: ['red', 'common', 'green', 'blue'],
          stateProperties: { commonMode: 'common-cathode', pinLayout: 'RCBG' },
        }),
      ],
      [
        connect('positive-red', 'source', 'a', 'r-red', 'a'),
        connect('red-channel', 'r-red', 'b', 'rgb', 'red'),
        connect('positive-blue', 'source', 'a', 'rgb', 'blue'),
        connect('common-return', 'rgb', 'common', 'source', 'b'),
      ],
    );
    const result = solveCircuit(circuit);
    const rgb = resultFor(circuit, 'rgb');

    expect(result).toMatchObject({ solved: true, status: 'solved' });
    expect(rgb?.branchCurrents?.red).toBeGreaterThan(0);
    expect(rgb?.branchCurrents?.blue).toBeGreaterThan(0);
    expect(rgb?.branchCurrents?.green).toBe(0);
    expect(rgb?.branchBrightness?.red).toBeGreaterThan(0);
    expect(rgb?.branchBrightness?.blue).toBeGreaterThan(rgb?.branchBrightness?.red ?? 100);
    expect(rgb?.stressState).toBe('warning');
    expect(result.diagnostics.map((item) => item.code)).toContain('led_near_limit');
    expect(result.diagnostics.map((item) => item.code)).not.toContain('led_burnout');
  });

  it.each(['red', 'green', 'blue'] as const)(
    'changes only the %s RGB channel monotonically across the resistor sweep',
    (channel) => {
      const sample = (resistance: number) =>
        solveCircuit(
          doc(
            [
              component('source', 'source', 5),
              component('resistor', 'resistor', resistance),
              component('rgb', 'rgb-led', 0, {
                componentTypeId: 'rgb-led',
                pinIds: ['red', 'common', 'green', 'blue'],
                stateProperties: { commonMode: 'common-cathode' },
              }),
            ],
            [
              connect('positive', 'source', 'a', 'resistor', 'a'),
              connect('channel', 'resistor', 'b', 'rgb', channel),
              connect('common', 'rgb', 'common', 'source', 'b'),
            ],
          ),
        );
      const results = [10_000, 1_000, 330, 220, 100, 0].map(sample);
      const brightness = results.map(
        (result) =>
          result.components.find((item) => item.componentId === 'rgb')?.branchBrightness?.[
            channel
          ] ?? 0,
      );

      for (const result of results) {
        const rgb = result.components.find((item) => item.componentId === 'rgb');
        expect(result).toMatchObject({ solved: true, status: 'solved' });
        expect(result.diagnostics.map((item) => item.code)).not.toContain('invalid_property');
        expect(Number.isFinite(rgb?.branchCurrents?.[channel])).toBe(true);
        for (const other of ['red', 'green', 'blue'] as const) {
          if (other !== channel) expect(rgb?.branchBrightness?.[other]).toBe(0);
        }
      }
      for (let index = 1; index < brightness.length; index += 1) {
        expect(brightness[index]).toBeGreaterThanOrEqual(brightness[index - 1] ?? 0);
      }
      expect(brightness[0]).toBeGreaterThan(0);
      expect(brightness.at(-1)).toBe(100);
    },
  );

  it.each(['red', 'green', 'blue'] as RgbLedChannel[])(
    'calculates the %s RGB channel for arbitrary decimal resistance values',
    (channel) => {
      const profile = rgbLedProfile(channel);
      const samples = deterministicResistanceSamples(48).map((resistance) => {
        const document = doc(
          [
            component('source', 'source', 5),
            component('resistor', 'resistor', resistance),
            component('rgb', 'rgb-led', 0, {
              componentTypeId: 'rgb-led',
              pinIds: ['red', 'common', 'green', 'blue'],
              stateProperties: { commonMode: 'common-cathode' },
            }),
          ],
          [
            connect('positive', 'source', 'a', 'resistor', 'a'),
            connect('channel', 'resistor', 'b', 'rgb', channel),
            connect('common', 'rgb', 'common', 'source', 'b'),
          ],
        );
        const result = solveCircuit(document);
        const rgb = result.components.find((item) => item.componentId === 'rgb');
        const current = rgb?.branchCurrents?.[channel] ?? 0;
        const brightness = rgb?.branchBrightness?.[channel] ?? 0;
        const expectedCurrent =
          (5 - profile.kneeVoltage) / (Math.max(0.0001, resistance) + profile.dynamicResistanceOhm);

        expect(result).toMatchObject({ solved: true, status: 'solved' });
        expect(Math.abs(current - expectedCurrent)).toBeLessThanOrEqual(5.1e-7);
        expect(brightness).toBeCloseTo(ledBrightnessPercent(expectedCurrent, profile), 1);
        for (const other of ['red', 'green', 'blue'] as const) {
          if (other !== channel) {
            expect(rgb?.branchCurrents?.[other]).toBe(0);
            expect(rgb?.branchBrightness?.[other]).toBe(0);
          }
        }
        return { current, brightness };
      });

      for (let index = 1; index < samples.length; index += 1) {
        expect(samples[index]?.current).toBeLessThanOrEqual(samples[index - 1]?.current ?? 0);
        expect(samples[index]?.brightness).toBeLessThanOrEqual(samples[index - 1]?.brightness ?? 0);
      }
    },
  );

  it('keeps equal 220 ohm green and blue branches visibly mixed from a 3 V AA holder', () => {
    const document = doc(
      [
        component('source', 'source', 3),
        component('r-green', 'resistor', 220),
        component('r-blue', 'resistor', 220),
        component('rgb', 'rgb-led', 0, {
          componentTypeId: 'rgb-led',
          pinIds: ['red', 'common', 'green', 'blue'],
          stateProperties: { commonMode: 'common-cathode', pinLayout: 'RCBG' },
        }),
      ],
      [
        connect('positive-green', 'source', 'a', 'r-green', 'a'),
        connect('green-channel', 'r-green', 'b', 'rgb', 'green'),
        connect('positive-blue', 'source', 'a', 'r-blue', 'a'),
        connect('blue-channel', 'r-blue', 'b', 'rgb', 'blue'),
        connect('common-return', 'rgb', 'common', 'source', 'b'),
      ],
    );

    const result = solveCircuit(document);
    const rgb = result.components.find((item) => item.componentId === 'rgb');
    const greenBrightness = rgb?.branchBrightness?.green ?? 0;
    const blueBrightness = rgb?.branchBrightness?.blue ?? 0;

    expect(result).toMatchObject({ solved: true, status: 'solved' });
    expect(rgb?.branchBrightness?.red).toBe(0);
    expect(greenBrightness).toBeGreaterThan(0);
    expect(blueBrightness).toBeGreaterThanOrEqual(greenBrightness * 0.45);
    expect(blueBrightness).toBeLessThan(greenBrightness);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['circuit_ok']);
  });

  it('mixes all RGB channels for common-cathode and common-anode wiring', () => {
    for (const commonMode of ['common-cathode', 'common-anode'] as const) {
      const components = [
        component('source', 'source', 5),
        component('r-red', 'resistor', 220),
        component('r-green', 'resistor', 220),
        component('r-blue', 'resistor', 220),
        component('rgb', 'rgb-led', 0, {
          componentTypeId: 'rgb-led',
          pinIds: ['red', 'common', 'green', 'blue'],
          stateProperties: { commonMode },
        }),
      ];
      const connections =
        commonMode === 'common-cathode'
          ? [
              connect('positive-red', 'source', 'a', 'r-red', 'a'),
              connect('red-channel', 'r-red', 'b', 'rgb', 'red'),
              connect('positive-green', 'source', 'a', 'r-green', 'a'),
              connect('green-channel', 'r-green', 'b', 'rgb', 'green'),
              connect('positive-blue', 'source', 'a', 'r-blue', 'a'),
              connect('blue-channel', 'r-blue', 'b', 'rgb', 'blue'),
              connect('common-return', 'rgb', 'common', 'source', 'b'),
            ]
          : [
              connect('common-positive', 'source', 'a', 'rgb', 'common'),
              connect('red-channel', 'rgb', 'red', 'r-red', 'a'),
              connect('red-return', 'r-red', 'b', 'source', 'b'),
              connect('green-channel', 'rgb', 'green', 'r-green', 'a'),
              connect('green-return', 'r-green', 'b', 'source', 'b'),
              connect('blue-channel', 'rgb', 'blue', 'r-blue', 'a'),
              connect('blue-return', 'r-blue', 'b', 'source', 'b'),
            ];

      const rgb = resultFor(doc(components, connections), 'rgb');
      expect(rgb?.lit, commonMode).toBe(true);
      expect(rgb?.branchCurrents?.red, commonMode).toBeGreaterThan(0);
      expect(rgb?.branchCurrents?.green, commonMode).toBeGreaterThan(0);
      expect(rgb?.branchCurrents?.blue, commonMode).toBeGreaterThan(0);
      expect(rgb?.branchCurrents?.red, commonMode).toBeGreaterThan(
        rgb?.branchCurrents?.green ?? Number.POSITIVE_INFINITY,
      );
      expect(rgb?.branchCurrents?.green, commonMode).toBeGreaterThan(
        rgb?.branchCurrents?.blue ?? Number.POSITIVE_INFINITY,
      );
      expect(rgb?.branchBrightness?.red, commonMode).toBeGreaterThan(0);
      expect(rgb?.branchBrightness?.green, commonMode).toBeGreaterThan(0);
      expect(rgb?.branchBrightness?.blue, commonMode).toBeGreaterThan(0);
    }
  });

  it('drives each seven-segment cell from its real pin and never invents a glyph', () => {
    const display = component('display', 'seven-segment', 0, {
      componentTypeId: 'seven-segment-display',
      pinIds: [
        'top-1',
        'top-2',
        'top-3',
        'top-4',
        'top-5',
        'bottom-1',
        'bottom-2',
        'bottom-3',
        'bottom-4',
        'bottom-5',
      ],
      stateProperties: { commonMode: 'common-cathode' },
    });
    const powered = doc(
      [component('source', 'source', 5), component('r-a', 'resistor', 330), display],
      [
        connect('w1', 'source', 'a', 'r-a', 'a'),
        connect('w2', 'r-a', 'b', 'display', 'top-4'),
        connect('w3', 'display', 'top-3', 'source', 'b'),
      ],
    );
    const unpowered = doc([component('source', 'source', 5), display], []);
    const poweredResult = resultFor(powered, 'display');
    const unpoweredResult = resultFor(unpowered, 'display');
    expect(poweredResult?.branchBrightness?.a).toBeGreaterThan(0);
    expect(poweredResult?.branchBrightness?.b).toBe(0);
    expect(poweredResult?.terminalVoltages['top-3']).toBeCloseTo(
      poweredResult?.terminalVoltages['bottom-3'] ?? Number.NaN,
      12,
    );
    expect(Object.values(unpoweredResult?.branchBrightness ?? {})).toEqual(
      expect.arrayContaining([0, 0, 0, 0, 0, 0, 0, 0]),
    );
    expect(unpoweredResult?.lit).toBe(false);
  });

  it('drives a common-anode seven-segment branch with the opposite polarity', () => {
    const display = component('display', 'seven-segment', 0, {
      componentTypeId: 'seven-segment-display',
      pinIds: [
        'top-1',
        'top-2',
        'top-3',
        'top-4',
        'top-5',
        'bottom-1',
        'bottom-2',
        'bottom-3',
        'bottom-4',
        'bottom-5',
      ],
      stateProperties: { commonMode: 'common-anode' },
    });
    const circuit = doc(
      [component('source', 'source', 5), component('r-dp', 'resistor', 330), display],
      [
        connect('common-positive', 'source', 'a', 'display', 'top-3'),
        connect('dp-resistor', 'display', 'bottom-5', 'r-dp', 'a'),
        connect('return', 'r-dp', 'b', 'source', 'b'),
      ],
    );
    const result = resultFor(circuit, 'display');

    expect(result?.branchBrightness?.dp).toBeGreaterThan(0);
    for (const segment of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) {
      expect(result?.branchBrightness?.[segment]).toBe(0);
    }
    expect(result?.terminalVoltages['top-3']).toBeCloseTo(
      result?.terminalVoltages['bottom-3'] ?? Number.NaN,
      12,
    );
  });

  it('uses one deterministic T-1 6 V electrothermal lamp profile', () => {
    expect(JSON.parse(canonicalIncandescentLampProfileRegistry())).toEqual({
      registryVersion: 1,
      profiles: [INCANDESCENT_LAMP_PROFILE],
    });
    expect(INCANDESCENT_LAMP_PROFILE.ratedPowerWatt).toBeCloseTo(
      INCANDESCENT_LAMP_PROFILE.ratedVoltageVolt * INCANDESCENT_LAMP_PROFILE.ratedCurrentAmp,
      12,
    );
    expect(incandescentLampResistanceOhm(INCANDESCENT_LAMP_PROFILE.ambientCelsius)).toBeCloseTo(
      INCANDESCENT_LAMP_PROFILE.coldResistanceOhm,
      12,
    );
    expect(
      incandescentLampResistanceOhm(INCANDESCENT_LAMP_PROFILE.ratedFilamentTemperatureCelsius),
    ).toBeCloseTo(INCANDESCENT_LAMP_PROFILE.hotResistanceOhm, 12);
  });

  it('warms smoothly, raises filament resistance and cools after disconnection', () => {
    const lamp = component('lamp1', 'lamp', 6, {
      componentTypeId: 'incandescent-lamp',
      pinIds: ['L1', 'L2'],
    });
    const button = component('button', 'button', 0, { state: true });
    const source = component('source', 'source', 6);
    const circuit = (buttonState: boolean) =>
      doc(
        [source, { ...button, state: buttonState }, lamp],
        [
          connect('w1', 'source', 'a', 'button', 'a'),
          connect('w2', 'button', 'b', 'lamp1', 'L1'),
          connect('w3', 'lamp1', 'L2', 'source', 'b'),
        ],
      );
    const powered = circuit(true);
    const cold = solveCircuit(powered, { simulationTimeMs: 1 });
    const warm = solveCircuit(powered, { simulationTimeMs: 500 });
    const coldLamp = cold.components.find((item) => item.componentId === 'lamp1');
    const warmLamp = warm.components.find((item) => item.componentId === 'lamp1');
    expect(coldLamp?.brightness).toBeLessThan(1);
    expect(warmLamp).toMatchObject({
      lit: true,
      filamentState: 'lit',
      ratedVoltageVolt: 6,
      ratedCurrentAmp: 0.25,
      ratedPowerWatt: 1.5,
    });
    expect(warmLamp?.brightness).toBeGreaterThan(90);
    expect(warmLamp?.effectiveResistanceOhm).toBeGreaterThan(
      coldLamp?.effectiveResistanceOhm ?? Number.POSITIVE_INFINITY,
    );
    expect(warmLamp?.current).toBeGreaterThan(0.24);
    expect(warmLamp?.current).toBeLessThan(0.27);

    const disconnected = circuit(false);
    const cooling = solveCircuit(disconnected, {
      simulationTimeMs: 650,
      transientState: warm.transientState,
    });
    const cool = solveCircuit(disconnected, {
      simulationTimeMs: 2_500,
      transientState: cooling.transientState,
    });
    const coolingLamp = cooling.components.find((item) => item.componentId === 'lamp1');
    const coolLamp = cool.components.find((item) => item.componentId === 'lamp1');
    expect(coolingLamp?.brightness).toBeGreaterThan(coolLamp?.brightness ?? 100);
    expect(coolLamp).toMatchObject({ lit: false, filamentState: 'cold', current: 0 });
  });

  it('warns on overvoltage and opens the circuit after visible filament burnout', () => {
    const overloadedLamp = component('lamp1', 'lamp', 6, {
      componentTypeId: 'incandescent-lamp',
      pinIds: ['L1', 'L2'],
    });
    const overloaded = doc(
      [component('source', 'source', 12), overloadedLamp],
      [connect('w1', 'source', 'a', 'lamp1', 'L1'), connect('w2', 'lamp1', 'L2', 'source', 'b')],
    );
    const warning = solveCircuit(overloaded, { simulationTimeMs: 100 });
    expect(warning.diagnostics.map((item) => item.code)).toContain('lamp_overvoltage');
    expect(warning.components.find((item) => item.componentId === 'lamp1')?.filamentState).not.toBe(
      'burned',
    );
    const failed = solveCircuit(overloaded, { simulationTimeMs: 2_000 });
    expect(failed.diagnostics.map((item) => item.code)).toContain('lamp_burnout');
    expect(failed.components.find((item) => item.componentId === 'lamp1')).toMatchObject({
      current: 0,
      brightness: 0,
      lit: false,
      deviceHealth: 'failed_open',
      filamentState: 'burned',
    });
  });

  it('calculates a finite destructive preview for a direct source short', () => {
    const short = solveCircuit(
      doc(
        [
          component('source', 'source', 3, {
            componentTypeId: 'battery-holder-aa-2',
            pinIds: ['BAT-', 'BAT+'],
          }),
        ],
        [connect('w1', 'source', 'BAT+', 'source', 'BAT-')],
      ),
    );

    expect(short.status).toBe('solved');
    const sourceResult = short.components.find((item) => item.componentId === 'source');
    expect(sourceResult).toMatchObject({
      voltageDrop: 0,
      internalResistanceOhm: 0.45,
      internalPower: 20,
      voltageSag: 3,
      deviceHealth: 'overheated',
      damageState: 'destructive_preview',
      presentationState: 'destructive',
    });
    expect(sourceResult?.current).toBeCloseTo(6.666667, 6);
    expect(short.diagnostics.map((item) => item.code)).toEqual(
      expect.arrayContaining(['short_circuit', 'source_overload']),
    );
  });

  it('keeps an open circuit neutral while diagnosing no source and invalid property', () => {
    const open = solveCircuit(
      doc(
        [component('source', 'source', 5), component('r1', 'resistor', 100)],
        [connect('w1', 'source', 'a', 'r1', 'a')],
      ),
    );
    const noSource = solveCircuit(doc([component('r1', 'resistor', 100)], []));
    const invalid = solveCircuit(series([component('pot1', 'potentiometer', 0)], 5));
    expect(open.diagnostics.map((item) => item.code)).not.toContain('open_circuit');
    expect(open.diagnostics.map((item) => item.code)).toContain('circuit_ok');
    expect(noSource.diagnostics.map((item) => item.code)).toContain('no_source');
    expect(invalid.diagnostics.map((item) => item.code)).toContain('invalid_property');
  });

  it('returns byte-for-byte deterministic results', () => {
    const document = series([component('r1', 'resistor', 470), component('led1', 'led', 2)], 9);
    expect(JSON.stringify(solveCircuit(document))).toBe(JSON.stringify(solveCircuit(document)));
  });

  it('solves the maximum supported 300-component document without losing numerical validity', () => {
    const resistors = Array.from({ length: 299 }, (_, index) =>
      component(`r-${String(index).padStart(3, '0')}`, 'resistor', 1000),
    );
    const result = solveCircuit(series(resistors, 5));
    expect(result.status).toBe('solved');
    expect(result.current).toBeCloseTo(5 / 299_000, 6);
    expect(result.numericalResidual).toBeLessThanOrEqual(result.numericalTolerance);
  });
});
