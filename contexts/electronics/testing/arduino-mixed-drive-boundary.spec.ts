import { describe, expect, it, vi } from 'vitest';
import { advanceElectronicsToHorizon, createElectronicsAdvanceSession } from '../engine.js';
import { parseElectronicsDocument } from '../domain/document.js';
import { L298N_TERMINALS } from '../domain/models/l298n-dc-model.js';
import * as solver from '../domain/solver.js';

function mixedDrive(sketch: string) {
  const visual = (
    id: string,
    componentTypeId: string,
    pinIds: string[],
    stateProperties = {},
    value = 0,
  ) => ({
    id,
    componentTypeId,
    kind: 'visual',
    pinIds,
    value,
    stateProperties,
  });
  const components = [
    {
      id: 'pack',
      kind: 'source',
      value: 7.4,
      componentTypeId: 'battery-holder-aa-2',
      pinIds: ['BAT-', 'BAT+'],
      stateProperties: {
        cells: 2,
        cellFormat: '18650',
        internalResistanceOhm: 0.1,
        maxContinuousCurrentAmp: 2.55,
      },
    },
    visual('bridge', 'l298n-motor-driver', [...L298N_TERMINALS, 'ENA', 'ENB'], {
      enaJumperInstalled: false,
      enbJumperInstalled: false,
      regulatorJumperInstalled: true,
      inputPullDowns: true,
      lowDropoutRegulator: true,
    }),
    ...['left', 'right'].map((id) =>
      visual(
        id,
        'gearmotor',
        ['negative', 'positive'],
        { motorAssemblyProfileId: 'adafruit-3777-tt-48to1' },
        6,
      ),
    ),
    ...['arm', 'claw'].map((id) => visual(id, 'servo-motor', ['gnd', 'vcc', 'signal'])),
    visual('front', 'ultrasonic-hc-sr04', ['vcc', 'trigger', 'echo', 'gnd'], { distanceMeters: 1 }),
    visual('rear', 'ultrasonic-sensor', ['gnd', 'vcc', 'signal'], { distanceMeters: 0.5 }),
    visual(
      'uno',
      'arduino-uno',
      ['power-gnd-1', 'power-5v', 'power-3v3', ...Array.from({ length: 14 }, (_, i) => 'd' + i)],
      {
        arduinoSource: `#include <Servo.h>
Servo arm; Servo claw;
void setup(){
  pinMode(4,OUTPUT);pinMode(7,OUTPUT);pinMode(8,OUTPUT);pinMode(12,OUTPUT);pinMode(5,OUTPUT);pinMode(6,OUTPUT);
  digitalWrite(4,HIGH);digitalWrite(8,HIGH);analogWrite(5,180); analogWrite(6,180);
  arm.attach(9);claw.attach(10);arm.write(30);claw.write(150);
  ${sketch}
}
void loop(){delay(100);}
`,
      },
      5,
    ),
  ];
  const wires = [
    ['pack', 'BAT+', 'bridge', '+12V'],
    ['pack', 'BAT-', 'bridge', 'GND'],
    ['uno', 'power-gnd-1', 'bridge', 'GND'],
    ...[4, 7, 8, 12, 5, 6].map((pin, i) => [
      'uno',
      'd' + pin,
      'bridge',
      ['IN1', 'IN2', 'IN3', 'IN4', 'ENA', 'ENB'][i]!,
    ]),
    ...['left', 'right'].flatMap((side, i) => [
      ['bridge', 'OUT' + (1 + 2 * i), side, 'positive'],
      ['bridge', 'OUT' + (2 + 2 * i), side, 'negative'],
    ]),
    ...['arm', 'claw', 'front', 'rear'].flatMap((id) => [
      ['bridge', '+5V', id, 'vcc'],
      ['bridge', 'GND', id, 'gnd'],
    ]),
    ['uno', 'd9', 'arm', 'signal'],
    ['uno', 'd10', 'claw', 'signal'],
    ['uno', 'd2', 'front', 'echo'],
    ['uno', 'd13', 'front', 'trigger'],
    ['uno', 'd3', 'rear', 'signal'],
  ];
  const result = parseElectronicsDocument({
    schemaVersion: 4,
    components: components.map((c, i) => ({ ...c, position: { x: 200 + i * 200, y: 300 } })),
    connections: wires.map(([a, p, b, q], i) => ({
      id: 'w' + i,
      from: { componentId: a, terminal: p },
      to: { componentId: b, terminal: q },
    })),
    viewport: { x: 0, y: 0, zoom: 1 },
    simulation: { running: false, maxIterations: 24 },
  });
  if (!result.ok) throw Error(result.message);
  return result.document;
}

describe('Mixed drive PWM boundaries', () => {
  it('solves the new carrier level just once, preserving the old level during integration', () => {
    const doc = mixedDrive('');
    const request = { requestedHorizonMicroseconds: 720 };
    const baseline = advanceElectronicsToHorizon(doc, request);
    expect(baseline.executionStatus).toBe('ready');
    const spy = vi.spyOn(solver, 'solveRcCircuitWithHeldArduino');
    const session = createElectronicsAdvanceSession(doc, request);
    try {
      const next = session.step();
      expect(next).toEqual(baseline);
      expect(next?.observation.quality.passed).toBe(true);
      const edge = spy.mock.calls.filter((call) => call[1] === 0.72);
      expect(edge).toHaveLength(2);
      expect(edge[0]![3]!.simulationTimeMs).toBeLessThan(0.72);
      expect(edge[1]![3]!.simulationTimeMs).toBe(0.72);
      expect(
        next?.observation.components.find((c) => c.componentId === 'bridge')?.terminalVoltages.ENA,
      ).toBeCloseTo(0, 8);
    } finally {
      session.dispose();
      spy.mockRestore();
    }
  });
  it.each([false, true])(
    'observes a sleeping tick once only on dedicated digital wiring (shared=%s)',
    (shared) => {
      const original = mixedDrive('');
      const doc = !shared
        ? original
        : {
            ...original,
            connections: [
              ...original.connections,
              {
                id: 'extra',
                from: { componentId: 'uno', terminal: 'd13' },
                to: { componentId: 'uno', terminal: 'd0' },
              },
            ],
          };
      const request = { requestedHorizonMicroseconds: 2000 };
      const expected = advanceElectronicsToHorizon(doc, request);
      expect(expected.executionStatus).toBe('ready');
      const spy = vi.spyOn(solver, 'solveRcCircuitWithHeldArduino');
      const session = createElectronicsAdvanceSession(doc, request);
      try {
        expect(session.step()).toEqual(expected);
        expect(spy.mock.calls.filter((call) => call[1] === 1)).toHaveLength(shared ? 2 : 1);
        expect(spy.mock.calls.filter((call) => call[1] === 2)).toHaveLength(2);
      } finally {
        session.dispose();
        spy.mockRestore();
      }
    },
  );
  it('keeps the CPU and sensor transitions identical across a serialized pause', () => {
    const doc = mixedDrive(`pinMode(13,OUTPUT);digitalWrite(13,HIGH);delayMicroseconds(10);
   digitalWrite(13,LOW); unsigned long distance=pulseIn(2,HIGH,30000);
   if(distance==5800)digitalWrite(4,LOW);`);
    const request = { requestedHorizonMicroseconds: 7200 };
    const baseline = advanceElectronicsToHorizon(doc, request);
    expect(baseline.executionStatus).toBe('ready');
    const first = createElectronicsAdvanceSession(doc, { requestedHorizonMicroseconds: 720 });
    const mid = first.step();
    first.dispose();
    expect(
      mid?.observation.components.find((c) => c.componentId === 'bridge')?.terminalVoltages.IN1,
    ).toBeGreaterThan(4.9);
    const next = createElectronicsAdvanceSession(doc, {
      ...request,
      state: JSON.parse(JSON.stringify(mid!.state)),
    });
    try {
      const final = next.step();
      expect(final?.executionStatus).toBe('ready');
      expect(final?.observation.quality.passed).toBe(true);
      expect(final?.state.continuation!.serializedState).toBe(
        baseline.state.continuation!.serializedState,
      );
      expect(final?.observation.components).toEqual(baseline.observation.components);
      expect(
        final?.observation.components.find((c) => c.componentId === 'bridge')?.terminalVoltages.IN1,
      ).toBeCloseTo(0, 8);
    } finally {
      next.dispose();
    }
  });
});
