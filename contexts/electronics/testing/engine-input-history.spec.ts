import { expect, it } from 'vitest';
import {
  advanceElectronicsToHorizon,
  parseElectronicsEngineDocument,
  type ElectronicsTimedInputEvent,
  type ElectronicsTimedState,
} from '../engine';

function circuit() {
  const parsed = parseElectronicsEngineDocument({
    schemaVersion: 4,
    viewport: { x: 0, y: 0, zoom: 1 },
    simulation: { running: false, maxIterations: 24 },
    components: [
      {
        id: 'uno',
        kind: 'visual',
        value: 5,
        position: { x: 0, y: 0 },
        componentTypeId: 'arduino-uno',
        pinIds: ['d2', 'd13', 'a0', 'power-5v', 'power-3v3', 'power-gnd-1'],
        stateProperties: {
          arduinoSource:
            'int key; int adc; void setup(){pinMode(2,INPUT_PULLUP);Serial.begin(9600);}void loop(){key=digitalRead(2);adc=analogRead(A0);delay(1);}',
        },
      },
      { id: 'key', kind: 'button', value: 1, state: false, position: { x: 100, y: 0 } },
      {
        id: 'pot',
        kind: 'potentiometer',
        value: 10000,
        wiperPosition: 0.5,
        position: { x: 200, y: 0 },
      },
    ],
    connections: [
      ['d2', 'key', 'a'],
      ['power-gnd-1', 'key', 'b'],
      ['power-5v', 'pot', 'b'],
      ['power-gnd-1', 'pot', 'a'],
      ['a0', 'pot', 'wiper'],
    ].map(([terminal, componentId, pin], i) => ({
      id: 'wire' + i,
      from: { componentId: 'uno', terminal },
      to: { componentId, terminal: pin },
    })),
  });
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.document;
}
const knob = (atMicroseconds: number, payload: number) => ({
  atMicroseconds,
  targetId: 'pot',
  operation: 'wiperPosition',
  payload,
});
const key = (atMicroseconds: number, payload: boolean) => ({
  atMicroseconds,
  targetId: 'key',
  operation: 'state',
  payload,
});

function run(
  time: number,
  inputEvents: ElectronicsTimedInputEvent[],
  state?: ElectronicsTimedState,
) {
  const result = advanceElectronicsToHorizon(circuit(), {
    state: state && JSON.parse(JSON.stringify(state)),
    inputEvents,
    maxEvents: 1024,
    requestedHorizonMicroseconds: time,
  });
  if (result.executionStatus !== 'ready') throw new Error(JSON.stringify(result.diagnostics));
  return result;
}

it('keeps reading A0 and the direction button after 1024 knob updates in a single run', () => {
  const initial = run(
    2000,
    Array.from({ length: 1024 }, (_, i) => knob(10 + Math.floor(i / 16), i / 1023)),
  );
  const pressed = run(4000, [key(2100, true)], initial.state);
  const raw = JSON.parse(pressed.state.continuation!.serializedState);
  expect(raw.boards[0].runtime.variables).toMatchObject({ key: 0, adc: 1023 });
  const released = run(6000, [key(4100, false), knob(4100, 0)], pressed.state);
  expect(
    JSON.parse(released.state.continuation!.serializedState).boards[0].runtime.variables,
  ).toMatchObject({ key: 1, adc: 0 });
});

it('keeps the last held level, pending order and Serial RX across partitions and JSON resume', () => {
  const trace = [
    key(10, true),
    { atMicroseconds: 20, targetId: 'uno', operation: 'serialRx', payload: 'AB' },
    ...Array.from({ length: 300 }, (_, i) => knob(30 + i, i / 299)),
    key(5000, false),
    key(5000, true),
    knob(5000, 0),
  ];
  const whole = run(6000, trace);
  const first = run(2000, trace);
  const raw = JSON.parse(first.state.continuation!.serializedState);
  expect(raw.inputs.length).toBeLessThan(100);
  expect(raw.inputs.slice(raw.nextInputIndex).map((e: { value: unknown }) => e.value)).toEqual([
    false,
    true,
    0,
  ]);
  expect(run(6000, [], first.state)).toStrictEqual(whole);
  const split = run(2000, trace.slice(0, -3));
  const end = run(6000, trace.slice(-3), split.state);
  expect(end).toStrictEqual(whole);
  const runtime = JSON.parse(end.state.continuation!.serializedState).boards[0].runtime;
  expect(runtime.variables).toMatchObject({ key: 0, adc: 0 });
  expect(runtime.serial.nextRxSequence).toBe(2);
});

it('still rejects oversized, invalid and retroactive inputs without committing them', () => {
  const { state } = run(2000, [key(10, true)]);
  for (const [events, code] of [
    [Array.from({ length: 1025 }, () => knob(2100, 0)), 'invalid_input_history'],
    [[knob(2100, 2), knob(2200, 1)], 'invalid_input_history'],
    [[key(2000, false)], 'retroactive_input'],
  ] as const) {
    const result = advanceElectronicsToHorizon(circuit(), {
      state,
      requestedHorizonMicroseconds: 3000,
      inputEvents: events,
    });
    expect(result.executionStatus).toBe('fault');
    expect(result.diagnostics[0]?.code).toBe(code);
    expect(result.state).toEqual(state);
  }
});
