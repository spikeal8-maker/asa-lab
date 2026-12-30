import { describe, expect, it } from 'vitest';
import {
  advanceElectronicsToHorizon,
  createElectronicsAdvanceSession,
  type ElectronicsTimedState,
} from '../engine.js';
import { parseElectronicsDocument } from '../domain/document.js';

function circuit({ open = false, load = 0, threshold = 40, rightAnalog = false } = {}) {
  const probe = (id: string, lineSensor: string) => ({
    id,
    kind: 'potentiometer',
    componentTypeId: 'potentiometer',
    pinIds: ['terminal-1', 'terminal-2', 'wiper'],
    value: 10000,
    wiperPosition: 0.1,
    stateProperties: { lineSensor, lineThresholdPercent: threshold },
  });
  const wires = [
    ['left', 'terminal-1', 'uno', 'power-gnd-1'],
    ['right', 'terminal-1', 'uno', 'power-gnd-1'],
    ['right', 'terminal-2', 'uno', 'power-5v'],
    ['left', 'wiper', 'uno', 'd4'],
    ['right', 'wiper', 'uno', 'a1'],
    ...(!open ? [['left', 'terminal-2', 'uno', 'power-5v']] : []),
    ...(load
      ? [
          ['left', 'wiper', 'r', 'a'],
          ['r', 'b', 'uno', 'power-gnd-1'],
        ]
      : []),
  ];
  const components = [
    {
      id: 'uno',
      kind: 'visual',
      componentTypeId: 'arduino-uno',
      value: 5,
      pinIds: ['d13', 'a1', 'd4', 'power-gnd-1', 'power-5v', 'power-3v3'],
      stateProperties: {
        arduinoSource:
          'int l=0;int r=0;int adc=0;void setup(){pinMode(4,INPUT);}void loop(){l=digitalRead(4);r=digitalRead(A1);adc=analogRead(A1);delay(1);}',
      },
    },
    probe('left', 'digital-v1'),
    probe('right', rightAnalog ? 'reflectance-v1' : 'digital-v1'),
    ...(load ? [{ id: 'r', kind: 'resistor', value: load }] : []),
  ];
  const parsed = parseElectronicsDocument({
    schemaVersion: 4,
    components: components.map((c, i) => ({ ...c, position: { x: i * 100, y: 50 } })),
    connections: wires.map(([ca, pa, cb, pb], i) => ({
      id: 'c' + i,
      from: { componentId: ca, terminal: pa },
      to: { componentId: cb, terminal: pb },
    })),
    simulation: { running: false, maxIterations: 24 },
    viewport: { x: 0, y: 0, zoom: 1 },
  });
  if (!parsed.ok) throw Error(parsed.message);
  return parsed.document;
}
function sample(
  doc: ReturnType<typeof circuit>,
  left: number,
  right: number,
  at = 0,
  state?: ElectronicsTimedState,
) {
  const req = {
    requestedHorizonMicroseconds: at + 3000,
    ...(state ? { state } : {}),
    inputEvents: [left, right].map((level, i) => ({
      targetId: i ? 'right' : 'left',
      operation: 'wiperPosition',
      payload: (900 - 8 * level) / 1000,
      atMicroseconds: at + 20 + i,
    })),
  };
  const frame = advanceElectronicsToHorizon(doc, req);
  if (frame.executionStatus !== 'ready') throw Error(JSON.stringify(frame.diagnostics));
  expect(frame.observation.quality.passed).toBe(true);
  const session = createElectronicsAdvanceSession(doc, req);
  try {
    let result = session.step();
    for (let i = 0; !result && i < 100; i++) result = session.step();
    expect(result).toEqual(frame);
  } finally {
    session.dispose();
  }
  const runtime = JSON.parse(frame.state.continuation!.serializedState).boards[0].runtime as {
    variables: Record<string, number>;
  };
  const volts = frame.observation.components.find(
    (c) => c.componentId === 'left',
  )!.terminalVoltages;
  return {
    variables: runtime.variables,
    level: Number(volts.wiper) - Number(volts['terminal-1']),
    state: frame.state,
  };
}
describe('line sensor DO', () => {
  it('switches D4 and A1 independently at the configured threshold through JSON resume', () => {
    const doc = circuit();
    const a = sample(doc, 39, 40);
    expect(a.variables).toMatchObject({ l: 1, r: 0, adc: 5 });
    expect(a.level).toBeCloseTo(4.975, 3);
    const b = sample(doc, 40, 39, 3000, JSON.parse(JSON.stringify(a.state)));
    expect(b.variables).toMatchObject({ l: 0, r: 1, adc: 1018 });
    expect(b.level).toBeCloseTo(0.025, 3);
  });
  it('applications may combine a digital D4 probe and a continuous A1 probe', () => {
    const doc = circuit({ rightAnalog: true });
    expect(sample(doc, 0, 50).variables).toMatchObject({ l: 1, adc: 511 });
    expect(sample(doc, 100, 100).variables).toMatchObject({ l: 0, adc: 102 });
  });
  it('loads the actual output network and does not synthesize HIGH on an unpowered probe', () => {
    const loaded = sample(circuit({ load: 1000 }), 0, 0);
    expect(loaded.level).toBeCloseTo((4.975 * 1000) / (1000 + 49.75), 2);
    expect(loaded.variables).toMatchObject({ l: 1, r: 1 });
    const unpowered = sample(circuit({ open: true }), 0, 0);
    expect(unpowered.level).toBeCloseTo(0, 8);
    expect(unpowered.variables).toMatchObject({ l: 0, r: 1 });
  });
  it('rejects invalid comparator configuration before publishing a reading', () => {
    const frame = advanceElectronicsToHorizon(circuit({ threshold: 120 }), {
      requestedHorizonMicroseconds: 3000,
    });
    expect(frame.executionStatus).toBe('fault');
    expect(JSON.stringify(frame.diagnostics)).toContain('Порог отражения');
  });
});
