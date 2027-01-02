/* @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { parseElectronicsDocument } from '@asa-lab/electronics';
import {
  advanceElectronicsToHorizon,
  createElectronicsAdvanceSession,
  type ElectronicsTimedState,
} from '@asa-lab/electronics/engine';
import { buildAssembly } from '../assemblies';
import { rover } from '../robot-assembly';
import {
  configureProductionLibrary,
  type OwnerCatalogManifest,
} from '../production-manifest-adapter';

beforeAll(() =>
  configureProductionLibrary(
    JSON.parse(
      readFileSync('apps/web/public/assets/electronics/component-database/catalog.json', 'utf8'),
    ) as OwnerCatalogManifest,
  ),
);

function fixture(digital = false) {
  const built = buildAssembly(
    {
      schemaVersion: 4,
      components: [],
      connections: [],
      simulation: { running: false, maxIterations: 24 },
      viewport: { x: 0, y: 0, zoom: 1 },
    },
    rover,
  );
  if (digital)
    for (const part of built.components) {
      if (part.kind === 'potentiometer')
        part.stateProperties = {
          ...part.stateProperties,
          lineSensor: 'digital-v1',
          lineThresholdPercent: part.id === 'lineL' ? 63 : 37,
        };
    }
  return built;
}

type Input = [string, string, string | number];

// The borrowed synchronous clock always performs the complete nonlinear solve.
// The private session may retain a winding layout. Compare every serialized
// continuation, not just the visible direction or a rounded RPM.
function compare(circuit: ReturnType<typeof fixture>) {
  const parsed = parseElectronicsDocument(JSON.parse(JSON.stringify(circuit)));
  if (!parsed.ok) throw Error(parsed.message);
  const document = parsed.document;
  let state: ElectronicsTimedState | undefined;
  let at = 0;
  return (duration: number, ...changes: Input[]) => {
    const requestedHorizonMicroseconds = at + duration;
    const request = {
      requestedHorizonMicroseconds,
      ...(state ? { state } : {}),
      inputEvents: changes.map(([targetId, operation, payload], i) => ({
        atMicroseconds: at + i + 1,
        targetId,
        operation,
        payload,
      })),
    };
    let expected = advanceElectronicsToHorizon(document, request);
    // The borrowed clock returns at a budget boundary, whereas session.step
    // resumes it privately. Input history is already in that continuation.
    for (let i = 0; i < 1000 && expected.executionStatus === 'yielded'; i++)
      expected = advanceElectronicsToHorizon(document, {
        requestedHorizonMicroseconds,
        state: expected.state,
      });
    const session = createElectronicsAdvanceSession(document, request);
    try {
      let result = session.step();
      for (let i = 0; i < 1000 && !result; i++) result = session.step();
      if (!result) throw Error('Controller did not reach the requested horizon');
      expect(result.executionStatus).toBe(expected.executionStatus);
      expect(result.diagnostics).toEqual(expected.diagnostics);
      expect(result.state).toEqual(expected.state);
      expect(result.observation).toEqual(expected.observation);
      if (result.executionStatus === 'ready') {
        expect(result.observation.quality.passed).toBe(true);
        state = JSON.parse(JSON.stringify(result.state)) as ElectronicsTimedState;
        at = requestedHorizonMicroseconds;
      }
      return result;
    } finally {
      session.dispose();
    }
  };
}

it.each([false, true])(
  'matches full drive, echo, load, ADC, braking and servo history (DO=%s)',
  (digital) => {
    const step = compare(fixture(digital));
    const run = (duration: number, ...changes: Input[]) => {
      const result = step(duration, ...changes);
      expect(result.executionStatus).toBe('ready');
      return result.observation?.components
        .filter((c) => c.componentId === 'wheelL' || c.componentId === 'wheelR')
        .map((c) => Math.sign(c.outputRpm!));
    };
    run(0);
    expect(run(94_007)).toEqual([1, 1]);
    run(519, ['lineL', 'wiperPosition', 0.9], ['uno', 'serialRx', 'UC']);
    expect(run(98_433)).toEqual([-1, 1]);
    expect(
      run(104_005, ['lineL', 'wiperPosition', 0.1], ['front', 'distanceMeters', 0.12]),
    ).toEqual([-1, -1]);
    run(92_931, ['rear', 'distanceMeters', 0.1]);
    expect(run(53_117, ['uno', 'serialRx', 'S'])).toEqual([0, 0]);
  },
  30000,
);

it.each([false, true])(
  'matches both echo channels across successive drive windows and a distance change (DO=%s)',
  (digital) => {
    const step = compare(fixture(digital));
    expect(step(0).executionStatus).toBe('ready');
    for (let window = 0; window < 8; window++) {
      const changes: Input[] =
        window === 3
          ? [['front', 'distanceMeters', 0.1]]
          : window === 6
            ? [['rear', 'distanceMeters', 0.12]]
            : [];
      expect(step(25_000, ...changes).executionStatus).toBe('ready');
    }
  },
  30000,
);

it.each(['swapped', 'loaded', 'echo'] as const)(
  'rechecks actual signal wiring at servo edges (%s)',
  (mode) => {
    const circuit = fixture();
    if (mode === 'loaded') {
      // Third terminal on the signal, no longer a two-terminal scalar node.
      circuit.connections.push({
        id: 'extra',
        from: { componentId: 'lift', terminal: 'signal' },
        to: { componentId: 'uno', terminal: 'a3' },
      });
    } else {
      const other = mode === 'swapped' ? 'd10' : 'd2';
      for (const wire of circuit.connections)
        for (const end of [wire.from, wire.to]) {
          if (end.componentId === 'uno') {
            if (end.terminal === 'd9') end.terminal = other;
            else if (end.terminal === other) end.terminal = 'd9';
          }
        }
    }
    const step = compare(circuit);
    expect(step(0).executionStatus).toBe('ready');
    const first = step(43_331);
    if (mode !== 'echo') expect(first.executionStatus).toBe('ready');
    if (first.executionStatus === 'ready')
      step(
        42_127,
        ['uno', 'serialRx', 'U'],
        ['lineL', 'wiperPosition', 0.8],
        ['lineL', 'wiperPosition', 0.15],
        ['front', 'distanceMeters', 0.18],
      );
  },
  15000,
);

it.each([false, true])(
  'matches full drive at sleeping ticks, immediate wake and servo boundaries (DO=%s)',
  (digital) => {
    const step = compare(fixture(digital));
    for (const us of [0, 60_000, 999, 1, 1000, 1001, 16_999, 25_000]) {
      expect(step(us).executionStatus).toBe('ready');
    }
    expect(
      step(25_000, ['front', 'distanceMeters', 0.08], ['uno', 'serialRx', 'UC']).executionStatus,
    ).toBe('ready');
    expect(step(50_000, ['lineR', 'wiperPosition', 0.9]).executionStatus).toBe('ready');
  },
);

it('retains the electrical fault if a bridge enable wire is removed', () => {
  const circuit = fixture();
  circuit.connections = circuit.connections.filter((w) => w.to.terminal !== 'ENB');
  const result = compare(circuit)(98_100);
  expect(result.executionStatus).toBe('fault');
  expect(result.diagnostics[0]?.code).toBe('physical_advance_failed');
});

it.each([false, true])(
  'preserves the full controller state across Serial and echo edges (DO=%s)',
  (digital) => {
    const step = compare(fixture(digital));
    expect(step(0).executionStatus).toBe('ready');
    for (const [i, duration] of [
      25000, 24999, 1, 25000, 25001, 25000, 25000, 25000, 25000, 25000,
    ].entries()) {
      const changes: Input[] =
        i === 1
          ? [['uno', 'serialRx', 'UCF']]
          : i === 3
            ? [
                ['lineL', 'wiperPosition', 0.9],
                ['front', 'distanceMeters', 0.12],
              ]
            : i === 5
              ? [['rear', 'distanceMeters', 0.1]]
              : i === 6
                ? [['uno', 'serialRx', 'DOS']]
                : i === 8
                  ? [
                      ['lineL', 'wiperPosition', 0.1],
                      ['front', 'distanceMeters', 1.2],
                    ]
                  : [];
      expect(step(duration, ...changes).executionStatus).toBe('ready');
    }
  },
  30000,
);
