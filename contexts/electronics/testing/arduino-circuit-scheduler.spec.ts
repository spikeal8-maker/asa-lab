import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as solver from '../domain/solver.js';
import { strictOwnedDocument } from '../domain/arduino-clock-admission.js';
import { createHash } from 'node:crypto';
import {
  advanceArduinoCircuitClock,
  createArduinoCircuitClockExecutor,
  type ArduinoCircuitClockAdvance,
  type ArduinoCircuitClockState,
  type ArduinoCircuitInputEvent,
} from '../domain/arduino-circuit-scheduler.js';
import {
  parseElectronicsDocument,
  type ElectronicsDocument,
  type SchematicComponent,
} from '../domain/document.js';
import { arduinoRuntimeStateMatchesProgram } from '../domain/arduino-program-runtime.js';
import {
  arduinoWaveformEdgeMicroseconds,
  isArduinoTimedWaveformState,
} from '../domain/arduino-waveform-runtime.js';
import { analyseCircuit } from '../domain/simulation.js';

function board(id: string, source: string): SchematicComponent {
  return {
    id,
    kind: 'visual',
    value: 5,
    position: { x: 0, y: 0 },
    componentTypeId: 'arduino-uno',
    pinIds: ['d2', 'd3', 'd8', 'd9', 'd13', 'a0', 'power-5v', 'power-3v3', 'power-gnd-1'],
    stateProperties: { arduinoSource: source },
  };
}
function part(id: string, kind: SchematicComponent['kind'], value = 1000): SchematicComponent {
  return { id, kind, value, position: { x: 0, y: 0 } };
}
function pirSensor(id: string, motionDetected = false): SchematicComponent {
  return {
    id,
    kind: 'visual',
    value: 0,
    position: { x: 0, y: 0 },
    componentTypeId: 'pir-sensor',
    variantId: 'pir-sensor',
    pinIds: ['vcc', 'signal', 'gnd'],
    stateProperties: { motionDetected },
  };
}
function servoMotor(id: string): SchematicComponent {
  return {
    id,
    kind: 'visual',
    value: 0,
    position: { x: 0, y: 0 },
    componentTypeId: 'servo-motor',
    variantId: 'servo-motor',
    pinIds: ['gnd', 'vcc', 'signal'],
    stateProperties: { angleDegrees: 90 },
  };
}
function hcSr04(id: string, distanceMeters = 1): SchematicComponent {
  return {
    id,
    kind: 'visual',
    value: 0,
    position: { x: 0, y: 0 },
    componentTypeId: 'ultrasonic-hc-sr04',
    variantId: 'ultrasonic-hc-sr04',
    pinIds: ['vcc', 'trigger', 'echo', 'gnd'],
    stateProperties: { distanceMeters },
  };
}
function pingUltrasonic(id: string, distanceMeters = 1): SchematicComponent {
  return {
    id,
    kind: 'visual',
    value: 0,
    position: { x: 0, y: 0 },
    componentTypeId: 'ultrasonic-sensor',
    variantId: 'ultrasonic-sensor',
    pinIds: ['gnd', 'vcc', 'signal'],
    stateProperties: { distanceMeters },
  };
}
function circuit(
  components: SchematicComponent[],
  wires: [string, string, string, string][] = [],
): ElectronicsDocument {
  const parsed = parseElectronicsDocument({
    schemaVersion: 2,
    components,
    connections: wires.map(([from, a, to, b], index) => ({
      id: `w${index}`,
      from: { componentId: from, terminal: a },
      to: { componentId: to, terminal: b },
    })),
  });
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.document;
}
function through(
  document: ElectronicsDocument,
  time: number,
  previous?: ArduinoCircuitClockState,
  inputs?: readonly ArduinoCircuitInputEvent[],
  budget = 256,
): ArduinoCircuitClockAdvance {
  const events: ArduinoCircuitClockAdvance['events'][number][] = [];
  for (let iteration = 0; iteration < 10000; iteration++) {
    const result = advanceArduinoCircuitClock(document, time, previous, {
      ...(inputs === undefined ? {} : { inputs }),
      maxClockEvents: budget,
    });
    events.push(...result.events);
    if (result.executionStatus !== 'yielded') return { ...result, events };
    expect(result.result).toBeNull();
    expect(result.state!.reachedMicroseconds).toBeLessThan(time);
    previous = JSON.parse(JSON.stringify(result.state));
  }
  throw new Error('Scheduler did not reach target');
}
describe('Arduino operating-point reuse mathematical timing', () => {
  it('allows explicit high-impedance pins only for private passive scan preparation', () => {
    const uno = board('uno', 'void setup(){} void loop(){}');
    const scan = (pins: string[]) => ({
      ...circuit([uno]),
      components: [{ ...uno, stateProperties: { ...uno.stateProperties, arduinoInputPins: pins } }],
    });
    const value = scan(['0', '1', 'A1', 'A2', 'A3', 'A4', 'A5']);
    expect(strictOwnedDocument(value, true, true)).toBe(true);
    expect(strictOwnedDocument(value)).toBe(false);
    expect(strictOwnedDocument(value, true)).toBe(false);
    expect(strictOwnedDocument(scan(['A6']), true, true)).toBe(false);
    expect(strictOwnedDocument(scan(['20']), true, true)).toBe(false);
    expect(strictOwnedDocument(scan(Array(21).fill('0')), true, true)).toBe(false);
  });
  it('keeps the public factory borrowed and invokes its external observer', () => {
    const doc = circuit([
      board('uno', 'void setup(){pinMode(13,OUTPUT);digitalWrite(13,HIGH);}void loop(){delay(1);}'),
    ]);
    const observations: number[] = [];
    const execute = createArduinoCircuitClockExecutor(doc, (time) => observations.push(time));
    (doc.components[0]!.stateProperties as Record<string, unknown>).arduinoSource =
      'void setup(){pinMode(13,OUTPUT);digitalWrite(13,LOW);}void loop(){delay(1);}';
    const actual = execute(50);
    const expected = advanceArduinoCircuitClock(doc, 50);
    expect(actual).toStrictEqual(expected);
    expect(actual.state!.boards[0]!.runtime.outputVoltages.d13).toBe(0);
    expect(observations.length).toBeGreaterThan(0);
  });

  const ownerCircuit = (delay: number | null) => {
    const pins = [13, 12, 11];
    const source = `void setup(){${pins.map((pin) => `pinMode(${pin},OUTPUT);`).join('')}}
      void loop(){${pins.map((pin) => `digitalWrite(${pin},HIGH);`).join('')}
      ${delay === null ? '' : `delay(${delay});${pins.map((pin) => `digitalWrite(${pin},LOW);`).join('')}delay(${delay});`}}`;
    const uno = board('uno', source);
    const components: SchematicComponent[] = [{ ...uno, pinIds: [...uno.pinIds!, 'd12', 'd11'] }];
    const wires: [string, string, string, string][] = [];
    for (const pin of pins) {
      components.push(
        {
          ...part(`r${pin}`, 'resistor', 330),
          componentTypeId: 'resistor-axial',
          pinIds: ['lead-1', 'lead-2'],
        },
        {
          ...part(`led${pin}`, 'led', 2),
          componentTypeId: 'led-5mm',
          pinIds: ['anode', 'cathode'],
        },
      );
      wires.push(
        ['uno', `d${pin}`, `r${pin}`, 'lead-1'],
        [`r${pin}`, 'lead-2', `led${pin}`, 'anode'],
        [`led${pin}`, 'cathode', 'uno', 'power-gnd-1'],
      );
    }
    return circuit(components, wires);
  };

  describe.each([1, 50, 100, 2000])('three-pin delay(%i)', (delay) => {
    const d = delay * 1000;
    const period = 2 * d + 9;
    const end = 2 * period + 8;
    let document: ElectronicsDocument;
    let done: ArduinoCircuitClockAdvance;

    // The borrowed solver must re-read mutable model callbacks at every checkpoint.
    // Generate the complete reference once, with the same five-second limit as the replay.
    beforeAll(() => {
      document = ownerCircuit(delay);
      done = through(document, end);
    }, 5000);

    it(`keeps exact three-pin fronts for delay(${delay})`, () => {
      expect(done.executionStatus).toBe('ready');
      expect(done.result?.quality.passed).toBe(true);
      for (const [index, pin] of [13, 12, 11].entries()) {
        const edges = done.events.filter(
          (event) => event.kind === 'output-change' && event.terminal === `d${pin}`,
        );
        const high = edges.filter((event) => event.voltage === 5);
        expect(high.map((event) => event.atMicroseconds)).toEqual([
          4 + index,
          4 + index + period,
          4 + index + 2 * period,
        ]);
        expect(
          edges
            .filter(
              (event) => event.voltage === 0 && event.atMicroseconds > high[0]!.atMicroseconds,
            )
            .map((event) => event.atMicroseconds),
        ).toEqual([d + 8 + index, d + 8 + index + period]);
      }
    });

    it('matches the uninterrupted run after a serialized continuation at the first period', () => {
      const first = through(document, period);
      expect(first.executionStatus).toBe('ready');
      expect(first.state?.reachedMicroseconds).toBe(period);
      expect(first.result?.quality.passed).toBe(true);
      const resumed = through(document, end, JSON.parse(JSON.stringify(first.state)));
      expect(resumed.executionStatus).toBe('ready');
      expect(resumed.state?.reachedMicroseconds).toBe(end);
      expect(resumed.state).toEqual(done.state);
      expect(resumed.result).toEqual(done.result);
      expect([...first.events, ...resumed.events]).toEqual(done.events);
    });
  });

  it('keeps a no-delay three-output sketch bounded, exact and complete after JSON yields', () => {
    const document = ownerCircuit(null);
    const whole = through(document, 2048);
    const partitioned = through(document, 2048, undefined, undefined, 7);
    expect(partitioned.state).toEqual(whole.state);
    expect(partitioned.result).toEqual(whole.result);
    expect(partitioned.events).toEqual(whole.events);
    expect(whole.state?.reachedMicroseconds).toBe(2048);
    expect(whole.result?.quality.passed).toBe(true);
    for (const pin of [13, 12, 11])
      expect(
        whole.result?.components.find((entry) => entry.componentId === `led${pin}`)?.brightness,
      ).toBeGreaterThan(0);
  });

  it('preserves the instruction cost of 2000 delay calls rather than replacing them by one delay', () => {
    const make = (calls: string) => {
      const document = ownerCircuit(null);
      return {
        ...document,
        components: document.components.map((entry) =>
          entry.id === 'uno'
            ? {
                ...entry,
                stateProperties: {
                  arduinoSource: `void setup(){pinMode(13,OUTPUT);}void loop(){digitalWrite(13,HIGH);${calls}digitalWrite(13,LOW);delay(100);}`,
                },
              }
            : entry,
        ),
      };
    };
    const single = through(make('delay(2000);'), 2_003_000);
    const repeated = through(make('delay(1);'.repeat(2000)), 2_003_000);
    const low = (result: ArduinoCircuitClockAdvance) =>
      result.events.find(
        (event) =>
          event.kind === 'output-change' &&
          event.terminal === 'd13' &&
          event.voltage === 0 &&
          event.atMicroseconds > 2,
      )!.atMicroseconds;
    expect(low(single)).toBe(2_000_004);
    expect(low(repeated)).toBe(2_002_003);
    expect(low(repeated) - low(single)).toBe(1999);
    expect(single.result?.quality.passed).toBe(true);
    expect(repeated.result?.quality.passed).toBe(true);
  });
});

const idle = 'void loop(){delay(100);}';
const runtime = (result: ArduinoCircuitClockAdvance, id = 'uno') =>
  result.state!.boards.find((entry) => entry.componentId === id)!.runtime;
const hcRuntime = (result: ArduinoCircuitClockAdvance, id = 'sonar') =>
  result.state!.hcSr04!.find((entry) => entry.componentId === id)!.runtime;
const pingRuntime = (result: ArduinoCircuitClockAdvance, id = 'ping') =>
  result.state!.pingUltrasonic!.find((entry) => entry.componentId === id)!.runtime;
const servoRuntime = (result: ArduinoCircuitClockAdvance, id = 'servo') =>
  result.state!.servoMotors!.find((entry) => entry.componentId === id)!.runtime;

function pirCircuit(
  motionDetected = false,
  supply: 'power-5v' | 'power-3v3' | 'none' | 'reversed' = 'power-5v',
) {
  const source =
    'int motion=0;void setup(){pinMode(2,INPUT);}void loop(){motion=digitalRead(2);delay(10);}';
  const wires: [string, string, string, string][] = [['pir', 'signal', 'uno', 'd2']];
  if (supply === 'reversed') {
    wires.push(['uno', 'power-gnd-1', 'pir', 'vcc'], ['uno', 'power-5v', 'pir', 'gnd']);
  } else {
    wires.push(['uno', 'power-gnd-1', 'pir', 'gnd']);
    if (supply !== 'none') wires.push(['uno', supply, 'pir', 'vcc']);
  }
  return circuit([board('uno', source), pirSensor('pir', motionDetected)], wires);
}

function servoCircuit(angleDegrees: number, powered = true, reversed = false) {
  const source = `#include <Servo.h>\nServo motor;int readback=-1;
    void setup(){motor.attach(9);}void loop(){motor.write(${angleDegrees});readback=motor.read();delay(100);}`;
  const wires: [string, string, string, string][] = [
    ['uno', 'power-gnd-1', 'servo', 'gnd'],
    ['uno', 'd9', 'servo', 'signal'],
  ];
  if (powered) wires.unshift(['uno', 'power-5v', 'servo', 'vcc']);
  const components = reversed
    ? [servoMotor('servo'), board('uno', source)]
    : [board('uno', source), servoMotor('servo')];
  return circuit(components, reversed ? [...wires].reverse() : wires);
}

function hcSr04Circuit(distanceMeters: number, triggerDelayUs = 10, powered = true) {
  const source = `unsigned long duration=0;void setup(){pinMode(13,OUTPUT);pinMode(2,INPUT);
    digitalWrite(13,LOW);delayMicroseconds(2);digitalWrite(13,HIGH);
    delayMicroseconds(${triggerDelayUs});digitalWrite(13,LOW);duration=pulseIn(2,HIGH,30000);}
    void loop(){delay(100);}`;
  const wires: [string, string, string, string][] = [
    ['uno', 'power-gnd-1', 'sonar', 'gnd'],
    ['uno', 'd13', 'sonar', 'trigger'],
    ['sonar', 'echo', 'uno', 'd2'],
  ];
  if (powered) wires.unshift(['uno', 'power-5v', 'sonar', 'vcc']);
  return circuit([board('uno', source), hcSr04('sonar', distanceMeters)], wires);
}

function pingUltrasonicCircuit(distanceMeters = 1, powered = true) {
  const source = `unsigned long duration=0;void setup(){pinMode(13,OUTPUT);
    digitalWrite(13,LOW);delayMicroseconds(2);digitalWrite(13,HIGH);
    delayMicroseconds(2);digitalWrite(13,LOW);pinMode(13,INPUT);
    duration=pulseIn(13,HIGH,30000);}void loop(){delay(100);}`;
  const wires: [string, string, string, string][] = [
    ['uno', 'power-gnd-1', 'ping', 'gnd'],
    ['uno', 'd13', 'ping', 'signal'],
  ];
  if (powered) wires.unshift(['uno', 'power-5v', 'ping', 'vcc']);
  return circuit([board('uno', source), pingUltrasonic('ping', distanceMeters)], wires);
}

function coupledPhysicalCircuit() {
  return circuit(
    [
      board(
        'uno',
        'int analog=0;int digital=0;void setup(){pinMode(2,INPUT_PULLUP);pinMode(13,OUTPUT);}void loop(){analog=analogRead(A0);digital=digitalRead(2);digitalWrite(13,digital);delayMicroseconds(400);}',
      ),
      part('source', 'source', 5),
      part('rc', 'resistor'),
      {
        ...part('cap', 'visual', 10),
        componentTypeId: 'electrolytic-capacitor',
        pinIds: ['positive', 'negative'],
        stateProperties: { initialVoltageVolt: 0, voltageRatingVolt: 25 },
      },
      {
        ...part('motor', 'visual', 5),
        componentTypeId: 'dc-motor',
        pinIds: ['negative', 'positive'],
      },
      part('rled', 'resistor', 330),
      part('led', 'led', 2),
      part('key', 'button'),
    ],
    [
      ['source', 'a', 'rc', 'a'],
      ['rc', 'b', 'cap', 'positive'],
      ['cap', 'negative', 'source', 'b'],
      ['cap', 'positive', 'uno', 'a0'],
      ['source', 'b', 'uno', 'power-gnd-1'],
      ['source', 'a', 'motor', 'positive'],
      ['motor', 'negative', 'source', 'b'],
      ['uno', 'd13', 'rled', 'a'],
      ['rled', 'b', 'led', 'a'],
      ['led', 'b', 'source', 'b'],
      ['uno', 'd2', 'key', 'a'],
      ['key', 'b', 'source', 'b'],
    ],
  );
}
const physicalInputs: readonly ArduinoCircuitInputEvent[] = [
  { atMicroseconds: 1000, componentId: 'key', property: 'state', value: true },
  { atMicroseconds: 2000, componentId: 'key', property: 'state', value: false },
];

describe('Arduino shared dc-inputs-v1 circuit clock', () => {
  it('invalidates normalized sensor preparation before the next ADC read after a timed input', () => {
    const source =
      'int before=0;int after=0;void setup(){before=analogRead(A0);delayMicroseconds(500);after=analogRead(A0);}void loop(){delay(1000);}';
    const sensor: SchematicComponent = {
      ...part('temperature', 'visual', 25),
      componentTypeId: 'temperature-sensor',
      pinIds: ['pin-1', 'pin-2', 'pin-3'],
      stateProperties: { temperatureCelsius: 25 },
    };
    const document = circuit(
      [board('uno', source), sensor],
      [
        ['temperature', 'pin-1', 'uno', 'power-5v'],
        ['temperature', 'pin-2', 'uno', 'a0'],
        ['temperature', 'pin-3', 'uno', 'power-gnd-1'],
      ],
    );
    const inputs: readonly ArduinoCircuitInputEvent[] = [
      {
        atMicroseconds: 250,
        componentId: 'temperature',
        property: 'temperatureCelsius',
        value: 75,
      },
    ];
    const whole = through(document, 1000, undefined, inputs, 256);
    expect(whole.executionStatus, JSON.stringify(whole.diagnostics)).toBe('ready');
    expect(whole.result!.quality.passed).toBe(true);
    const readings = runtime(whole).variables;
    expect(readings['after']).toBeGreaterThan(Number(readings['before']) + 80);
    const first = through(document, 200, undefined, inputs, 1);
    const partitioned = through(document, 1000, JSON.parse(JSON.stringify(first.state)), inputs, 7);
    expect(partitioned.state).toEqual(whole.state);
    expect(partitioned.result).toEqual(whole.result);
    expect(
      document.components.find((entry) => entry.id === 'temperature')!.stateProperties![
        'temperatureCelsius'
      ],
    ).toBe(25);
  });
  it('keeps nested canonical documents immutable while applying inputs and continuing JSON state', () => {
    const freeze = (value: unknown): void => {
      if (!value || typeof value !== 'object') return;
      for (const child of Object.values(value)) freeze(child);
      Object.freeze(value);
    };
    const document = coupledPhysicalCircuit();
    const original = JSON.stringify(document);
    freeze(document);
    freeze(physicalInputs);
    const first = through(document, 1500, undefined, physicalInputs, 7);
    const done = through(
      document,
      5000,
      JSON.parse(JSON.stringify(first.state)),
      physicalInputs,
      1,
    );
    expect(done.executionStatus).toBe('ready');
    expect(done.result!.quality.passed).toBe(true);
    expect(JSON.stringify(document)).toBe(original);
    // Compare every canonical field, including physical history, against an uninterrupted run.
    const whole = through(document, 5000, undefined, physicalInputs, 256);
    expect(done.state).toEqual(whole.state);
    expect(done.result).toEqual(whole.result);
    expect(done.diagnostics).toEqual(whole.diagnostics);
  });
  it.each([1, 7, 256, 1024])(
    'preserves the pre-optimization full RC/heat/motor/ADC/GPIO trace with budget %i',
    (budget) => {
      const done = through(coupledPhysicalCircuit(), 5000, undefined, physicalInputs, budget);
      expect(done.executionStatus).toBe('ready');
      expect(done.result!.quality.passed).toBe(true);
      expect(runtime(done).variables).toMatchObject({ analog: 393, digital: 1 });
      expect(done.state!.physicalState!.capacitors[0]!.voltageVolt).toBeGreaterThan(1);
      expect(done.state!.physicalState!.motors![0]!.currentAmp).toBeGreaterThan(0);
      expect(
        done.state!.physicalState!.thermal.some((entry) => entry.temperatureCelsius > 25),
      ).toBe(true);
      // Whole, unrounded output from the retained pre-optimization scheduler: state,
      // ordered events, all electrical observations, diagnostics and independent quality.
      expect(createHash('sha256').update(JSON.stringify(done)).digest('hex')).toBe(
        'add3bf882d26e126dd468ab7fdbd52d844eb2eac1b7db3297479c3564c680137',
      );
    },
  );

  it('preserves physical checkpoints across speculative horizons and same-time input barriers', () => {
    const doc = coupledPhysicalCircuit();
    const whole = through(doc, 5000, undefined, physicalInputs);
    let previous: ArduinoCircuitClockState | undefined;
    const events: ArduinoCircuitClockAdvance['events'][number][] = [];
    let last: ArduinoCircuitClockAdvance | undefined;
    for (const horizon of [999, 1000, 1001, 1999, 2000, 2001, 5000]) {
      last = through(doc, horizon, previous, physicalInputs, 3);
      expect(last.executionStatus).toBe('ready');
      events.push(...last.events);
      previous = JSON.parse(JSON.stringify(last.state));
    }
    expect(JSON.stringify({ ...last, events })).toBe(JSON.stringify(whole));
    const repeated = through(doc, 5000, previous, physicalInputs);
    expect(repeated.events).toEqual([]);
    expect(repeated.state).toEqual(whole.state);
    expect(repeated.result).toEqual(whole.result);
  });

  it('verifies the existing DC path from committed GPIO, without replaying input-dependent code', () => {
    const doc = circuit(
      [
        board(
          'uno',
          `void setup(){pinMode(2,INPUT_PULLUP);pinMode(13,OUTPUT);digitalWrite(13,digitalRead(2));}${idle}`,
        ),
        part('r', 'resistor'),
      ],
      [
        ['uno', 'd13', 'r', 'a'],
        ['r', 'b', 'uno', 'power-gnd-1'],
      ],
    );
    const done = analyseCircuit(doc);
    expect(done.solved).toBe(true);
    expect(done.quality.passed).toBe(true);
    expect(done.components.find((entry) => entry.componentId === 'r')!.current).toBeCloseTo(
      5 / 1010,
      8,
    );
  });

  it('applies a same-time input before a digital read and supports independent digital roles on A0', () => {
    const doc = circuit(
      [
        board(
          'uno',
          `int digital;int analogPin;void setup(){pinMode(2,INPUT_PULLUP);pinMode(A0,INPUT_PULLUP);digital=digitalRead(2);analogPin=digitalRead(A0);}${idle}`,
        ),
        part('one', 'button'),
        part('two', 'button'),
      ],
      [
        ['uno', 'd2', 'one', 'a'],
        ['one', 'b', 'uno', 'power-gnd-1'],
        ['uno', 'a0', 'two', 'a'],
        ['two', 'b', 'uno', 'power-gnd-1'],
      ],
    );
    const inputs: ArduinoCircuitInputEvent[] = [
      { atMicroseconds: 2, componentId: 'one', property: 'state', value: true },
    ];
    const done = through(doc, 10, undefined, inputs, 1);
    expect(done.diagnostics).toEqual([]);
    expect(runtime(done).variables).toMatchObject({ digital: 0, analogPin: 1 });
    const both = through(doc, 10, undefined, [
      ...inputs,
      { atMicroseconds: 3, componentId: 'two', property: 'state', value: true },
    ]);
    expect(runtime(both).variables).toMatchObject({ digital: 0, analogPin: 0 });
  });

  it('solves GPIO through a resistive divider into ADC rather than copying its latch voltage', () => {
    const doc = circuit(
      [
        board(
          'uno',
          `int reading;void setup(){pinMode(13,OUTPUT);digitalWrite(13,HIGH);reading=analogRead(A0);}${idle}`,
        ),
        part('top', 'resistor', 1000),
        part('bottom', 'resistor', 1000),
      ],
      [
        ['uno', 'd13', 'top', 'a'],
        ['top', 'b', 'bottom', 'a'],
        ['bottom', 'b', 'uno', 'power-gnd-1'],
        ['bottom', 'a', 'uno', 'a0'],
      ],
    );
    const result = through(doc, 10);
    expect(result.diagnostics).toEqual([]);
    const voltage = result.result!.components.find((entry) => entry.componentId === 'uno')!
      .terminalVoltages.a0!;
    expect(voltage).toBeCloseTo((5 * 1000) / 2010, 7);
    expect(runtime(result).variables.reading).toBeGreaterThanOrEqual(508);
    expect(runtime(result).variables.reading).toBeLessThanOrEqual(510);
  });

  it('couples a millis busy-wait to a real resistor load without a fake final result on yield', () => {
    const doc = circuit(
      [
        board(
          'uno',
          `void setup(){pinMode(13,OUTPUT);while(millis()<10){}digitalWrite(13,HIGH);}${idle}`,
        ),
        part('r', 'resistor'),
      ],
      [
        ['uno', 'd13', 'r', 'a'],
        ['r', 'b', 'uno', 'power-gnd-1'],
      ],
    );
    const pending = advanceArduinoCircuitClock(doc, 20000, undefined, { maxClockEvents: 16 });
    expect(pending.executionStatus).toBe('yielded');
    expect(pending.result).toBeNull();
    expect(pending.state!.reachedMicroseconds).toBeLessThan(20000);
    const done = through(doc, 20000, pending.state!);
    expect(done.diagnostics).toEqual([]);
    expect(done.executionStatus).toBe('ready');
    expect(done.result!.solved).toBe(true);
    expect(runtime(done).outputVoltages.d13).toBe(5);
    const resistor = done.result!.components.find((entry) => entry.componentId === 'r')!;
    expect(Math.abs(resistor.voltageDrop)).toBeCloseTo((5 * 1000) / 1010, 6);
    expect(Math.abs(resistor.current)).toBeCloseTo(5 / 1010, 8);
    expect(done.result!.numericalResidual).toBeLessThanOrEqual(done.result!.numericalTolerance);
    expect(done.result!.quality.passed).toBe(true);
    expect(done.result!.quality.maxKclResidualAmp).toBeLessThanOrEqual(
      done.result!.quality.kclToleranceAmp,
    );
  });

  it.each([
    ['a', 'z'],
    ['z', 'a'],
  ])('samples simultaneous peers before committing either board (%s, %s)', (sender, receiver) => {
    const doc = circuit(
      [
        board(sender, `void setup(){pinMode(13,OUTPUT);digitalWrite(13,HIGH);}${idle}`),
        board(
          receiver,
          `int first;int second;void setup(){pinMode(2,INPUT);first=digitalRead(2);second=digitalRead(2);}${idle}`,
        ),
      ],
      [
        [sender, 'd13', receiver, 'd2'],
        [sender, 'power-gnd-1', receiver, 'power-gnd-1'],
      ],
    );
    const done = through(doc, 10);
    expect(done.diagnostics).toEqual([]);
    expect(runtime(done, receiver).variables).toMatchObject({ first: 0, second: 1 });
    expect(
      through(
        {
          ...doc,
          components: [...doc.components].reverse(),
          connections: [...doc.connections].reverse(),
        },
        10,
      ),
    ).toEqual(done);
  });

  it('wakes a pending peer pulseIn from committed Arduino GPIO edges without order dependence', () => {
    const senderId = 'a-sender';
    const receiverId = 'b-receiver';
    const sender = board(
      senderId,
      `void setup(){pinMode(13,OUTPUT);delayMicroseconds(5);digitalWrite(13,HIGH);delayMicroseconds(20);digitalWrite(13,LOW);}void loop(){delay(100);}`,
    );
    const receiver = board(
      receiverId,
      `unsigned long duration=0;void setup(){pinMode(2,INPUT);duration=pulseIn(2,HIGH,200);}void loop(){delay(100);}`,
    );
    const run = (components: SchematicComponent[]) =>
      through(
        circuit(components, [
          [senderId, 'd13', receiverId, 'd2'],
          [senderId, 'power-gnd-1', receiverId, 'power-gnd-1'],
        ]),
        100,
        undefined,
        undefined,
        1,
      );

    const pulseWidthFromSenderEvents = (result: ArduinoCircuitClockAdvance) => {
      const senderEdges = result.events.filter(
        (event) =>
          event.componentId === senderId &&
          event.kind === 'output-change' &&
          event.terminal === 'd13',
      );
      const high = senderEdges.find((event) => event.voltage === 5);
      const low = senderEdges.find(
        (event) => event.voltage === 0 && high && event.atMicroseconds > high.atMicroseconds,
      );
      expect(high).toBeDefined();
      expect(low).toBeDefined();
      return low!.atMicroseconds - high!.atMicroseconds;
    };

    const forward = run([sender, receiver]);
    expect(forward.diagnostics).toEqual([]);
    const forwardWidth = pulseWidthFromSenderEvents(forward);
    expect(runtime(forward, receiverId).variables.duration).toBe(forwardWidth);

    const reversed = run([receiver, sender]);
    const reversedWidth = pulseWidthFromSenderEvents(reversed);
    expect(reversedWidth).toBe(forwardWidth);
    expect(runtime(reversed, receiverId).variables.duration).toBe(reversedWidth);
    expect(reversed.state).toEqual(forward.state);
    expect(reversed.result).toEqual(forward.result);
  });

  it('drives PING trigger and echo through the same Arduino pin after OUTPUT -> INPUT', () => {
    const done = through(pingUltrasonicCircuit(1), 10_000);
    expect(done.diagnostics).toEqual([]);
    const modeEvents = done.events.filter(
      (event) =>
        event.componentId === 'uno' && event.kind === 'pin-mode-change' && event.terminal === 'd13',
    );
    expect(modeEvents.map((event) => event.mode)).toEqual(['OUTPUT', 'INPUT']);
    expect(runtime(done).pinModes.d13).toBe('INPUT');
    expect(pingRuntime(done).lastEchoStartMicroseconds).toBeDefined();
  });

  it('measures the canonical 1 m PING echo with pulseIn on the same D13 pin', () => {
    const done = through(pingUltrasonicCircuit(1), 10_000);
    expect(done.diagnostics).toEqual([]);
    const sensor = pingRuntime(done);
    expect(sensor.lastEchoStartMicroseconds).toBeDefined();
    expect(sensor.lastEchoEndMicroseconds).toBeDefined();
    const generatedWidth = sensor.lastEchoEndMicroseconds! - sensor.lastEchoStartMicroseconds!;
    expect(generatedWidth).toBe(5800);
    expect(runtime(done).variables.duration).toBe(5800);
  });

  it('does not generate a PING echo while unpowered', () => {
    const done = through(pingUltrasonicCircuit(1, false), 31_000);
    expect(done.diagnostics).toEqual([]);
    expect(pingRuntime(done).powered).toBe(false);
    expect(pingRuntime(done).lastEchoStartMicroseconds).toBeUndefined();
    expect(runtime(done).variables.duration).toBe(0);
  });

  it('keeps PING same-pin electrical integration invariant under component and wire order', () => {
    const doc = pingUltrasonicCircuit(1);
    const reference = through(doc, 10_000);
    const reversed = through(
      {
        ...doc,
        components: [...doc.components].reverse(),
        connections: [...doc.connections].reverse(),
      },
      10_000,
    );
    expect(reversed).toEqual(reference);
  });

  it.each([
    [0.02, 116],
    [1, 5800],
    [4, 23200],
  ])('drives HC-SR04 at %s m through Arduino trigger -> echo -> pulseIn', (distance, width) => {
    const done = through(hcSr04Circuit(distance), 25000);
    expect(done.diagnostics).toEqual([]);
    const sensor = hcRuntime(done);
    expect(sensor.lastEchoStartMicroseconds).toBeDefined();
    expect(sensor.lastEchoEndMicroseconds).toBeDefined();
    const generatedWidth = sensor.lastEchoEndMicroseconds! - sensor.lastEchoStartMicroseconds!;
    expect(generatedWidth).toBe(width);
    expect(runtime(done).variables.duration).toBe(generatedWidth);
  });

  it('ignores a sub-10us Arduino trigger and pulseIn times out cleanly', () => {
    const done = through(hcSr04Circuit(1, 5), 31000);
    const triggerEdges = done.events.filter(
      (event) =>
        event.componentId === 'uno' && event.kind === 'output-change' && event.terminal === 'd13',
    );
    const high = triggerEdges.find((event) => event.voltage === 5)!;
    const low = triggerEdges.find(
      (event) => event.voltage === 0 && event.atMicroseconds > high.atMicroseconds,
    )!;
    expect(low.atMicroseconds - high.atMicroseconds).toBeLessThan(10);
    expect(hcRuntime(done).lastEchoStartMicroseconds).toBeUndefined();
    expect(runtime(done).variables.duration).toBe(0);
  });

  it('does not generate echo when HC-SR04 is unpowered', () => {
    const done = through(hcSr04Circuit(1, 10, false), 31000);
    expect(done.diagnostics).toEqual([]);
    expect(hcRuntime(done).powered).toBe(false);
    expect(hcRuntime(done).lastEchoStartMicroseconds).toBeUndefined();
    expect(runtime(done).variables.duration).toBe(0);
  });

  it('keeps HC-SR04 result invariant across scheduler work quanta', () => {
    const doc = hcSr04Circuit(1);
    expect(through(doc, 7000, undefined, undefined, 1)).toEqual(
      through(doc, 7000, undefined, undefined, 256),
    );
  });

  it('resumes a JSON-serialized HC-SR04 pending echo identically', () => {
    const doc = hcSr04Circuit(1);
    const early = through(doc, 100, undefined, undefined, 3);
    expect(hcRuntime(early).phase).toBe('echo-delay');
    const resumed = through(doc, 7000, JSON.parse(JSON.stringify(early.state)), undefined, 3);
    const direct = through(doc, 7000);
    expect(resumed.state).toEqual(direct.state);
    expect(resumed.result).toEqual(direct.result);
    expect([...early.events, ...resumed.events]).toEqual(direct.events);
  });

  it('keeps HC-SR04 canonical result invariant under component and wire order', () => {
    const doc = hcSr04Circuit(1);
    const reference = through(doc, 7000);
    const reversed = through(
      {
        ...doc,
        components: [...doc.components].reverse(),
        connections: [...doc.connections].reverse(),
      },
      7000,
    );
    expect(reversed).toEqual(reference);
  });

  it('preserves the complete trace, final state and numerical result across quanta and time partitions', () => {
    const doc = circuit(
      [
        board(
          'uno',
          `void setup(){pinMode(13,OUTPUT);}void loop(){digitalWrite(13,HIGH);digitalWrite(13,LOW);}`,
        ),
        part('r', 'resistor'),
      ],
      [
        ['uno', 'd13', 'r', 'a'],
        ['r', 'b', 'uno', 'power-gnd-1'],
      ],
    );
    const direct = through(doc, 1200, undefined, undefined, 1024);
    expect(direct.diagnostics).toEqual([]);
    expect(direct.events.length).toBeGreaterThan(256);
    expect(through(doc, 1200, undefined, undefined, 7)).toEqual(direct);
    const start = through(doc, 701, undefined, undefined, 3);
    const end = through(doc, 1200, JSON.parse(JSON.stringify(start.state)), undefined, 5);
    expect(end.state).toEqual(direct.state);
    expect(end.result).toEqual(direct.result);
    expect([...start.events, ...end.events]).toEqual(direct.events);
    const repeated = through(doc, 1200, end.state!);
    expect(repeated.events).toEqual([]);
    expect(repeated.state).toEqual(end.state);
  });

  function buttonCircuit() {
    return circuit(
      [
        board(
          'uno',
          `int level;void setup(){pinMode(2,INPUT_PULLUP);}void loop(){level=digitalRead(2);delayMicroseconds(5);}`,
        ),
        part('key', 'button'),
      ],
      [
        ['uno', 'd2', 'key', 'a'],
        ['key', 'b', 'uno', 'power-gnd-1'],
      ],
    );
  }
  it('applies button changes by timestamp, not retrospectively over a catch-up interval', () => {
    const doc = buttonCircuit();
    const inputs: ArduinoCircuitInputEvent[] = [
      { atMicroseconds: 50, componentId: 'key', property: 'state', value: true },
    ];
    const early = through(doc, 40, undefined, inputs);
    expect(early.diagnostics).toEqual([]);
    expect(runtime(early).variables.level).toBe(1);
    const late = through(doc, 70, early.state!);
    expect(runtime(late).variables.level).toBe(0);
    expect(through(doc, 70, undefined, inputs).state).toEqual(late.state);
    expect(through(doc, 70, early.state!, inputs).state).toEqual(late.state);
  });

  it('measures pulseIn from timestamped canonical circuit input events', () => {
    const doc = circuit(
      [
        board(
          'uno',
          `unsigned long duration=0;void setup(){pinMode(2,INPUT_PULLUP);duration=pulseIn(2,LOW,100);}void loop(){delay(100);}`,
        ),
        part('key', 'button'),
      ],
      [
        ['uno', 'd2', 'key', 'a'],
        ['key', 'b', 'uno', 'power-gnd-1'],
      ],
    );
    const inputs: ArduinoCircuitInputEvent[] = [
      { atMicroseconds: 10, componentId: 'key', property: 'state', value: true },
      { atMicroseconds: 35, componentId: 'key', property: 'state', value: false },
    ];

    const done = through(doc, 50, undefined, inputs, 1);
    expect(done.diagnostics).toEqual([]);
    expect(runtime(done).variables.duration).toBe(25);
    expect(runtime(done).pulseWait).toBeUndefined();
    expect(through(doc, 50, undefined, inputs, 7).state).toEqual(done.state);
  });

  it('accepts events at startup and append-only retries; rejects late edits and changed electrical documents', () => {
    const doc = buttonCircuit();
    const input: ArduinoCircuitInputEvent = {
      atMicroseconds: 0,
      componentId: 'key',
      property: 'state',
      value: true,
    };
    const first = through(doc, 10, undefined, [input]);
    expect(runtime(first).variables.level).toBe(0);
    const future = { ...input, atMicroseconds: 20, value: false };
    expect(through(doc, 30, first.state!, [input, future]).diagnostics).toEqual([]);
    for (const inputs of [
      [],
      [{ ...input, value: false }],
      [input, { ...future, atMicroseconds: 10 }],
    ]) {
      const rejected = through(doc, 30, first.state!, inputs);
      expect(rejected.executionStatus).toBe('fault');
      expect(rejected.result).toBeNull();
      expect(rejected.events).toEqual([]);
    }
    const changed = {
      ...doc,
      components: doc.components.map((component) =>
        component.id === 'key' ? { ...component, state: true } : component,
      ),
    };
    expect(through(changed, 30, first.state!).diagnostics[0]!.code).toBe(
      'invalid_clock_continuation',
    );
    const moved = {
      ...doc,
      components: doc.components.map((component) => ({ ...component, position: { x: 900, y: 5 } })),
    };
    expect(through(moved, 30, first.state!).diagnostics).toEqual([]);
  });

  it('reads the actual potentiometer divider through ADC and applies its next position at the recorded time', () => {
    const doc = circuit(
      [
        board(
          'uno',
          'int reading;void setup(){}void loop(){reading=analogRead(A0);delayMicroseconds(5);}',
        ),
        { ...part('pot', 'potentiometer', 10000), wiperPosition: 0.5 },
      ],
      [
        ['uno', 'power-5v', 'pot', 'a'],
        ['uno', 'power-gnd-1', 'pot', 'b'],
        ['uno', 'a0', 'pot', 'wiper'],
      ],
    );
    const early = through(doc, 10, undefined, [
      { atMicroseconds: 20, componentId: 'pot', property: 'wiperPosition', value: 0.75 },
    ]);
    expect(early.diagnostics).toEqual([]);
    expect(runtime(early).variables.reading).toBeGreaterThanOrEqual(510);
    expect(runtime(early).variables.reading).toBeLessThanOrEqual(512);
    const late = through(doc, 30, early.state!);
    expect(runtime(late).variables.reading).toBeGreaterThanOrEqual(254);
    expect(runtime(late).variables.reading).toBeLessThanOrEqual(256);
  });

  it('publishes PWM electrical output after a timed potentiometer input', () => {
    const doc = circuit(
      [
        board(
          'uno',
          'void setup(){pinMode(9,OUTPUT);}void loop(){analogWrite(9,map(analogRead(A0),0,1023,0,255));delay(10);}',
        ),
        { ...part('pot', 'potentiometer', 10_000), wiperPosition: 0 },
        part('load', 'resistor', 330),
      ],
      [
        ['uno', 'power-5v', 'pot', 'a'],
        ['uno', 'power-gnd-1', 'pot', 'b'],
        ['pot', 'wiper', 'uno', 'a0'],
        ['uno', 'd9', 'load', 'a'],
        ['load', 'b', 'uno', 'power-gnd-1'],
      ],
    );
    const initial = through(doc, 100_000);
    expect(initial.executionStatus).toBe('ready');
    const initialOutput = initial.result!.components.find((entry) => entry.componentId === 'uno')!
      .terminalVoltages.d9!;
    const event: ArduinoCircuitInputEvent = {
      atMicroseconds: 100_001,
      componentId: 'pot',
      property: 'wiperPosition',
      value: 1,
    };
    const changed = through(doc, 200_000, initial.state!, [event]);
    expect(changed.executionStatus).toBe('ready');
    const changedOutput = changed.result!.components.find((entry) => entry.componentId === 'uno')!
      .terminalVoltages.d9!;
    expect(initialOutput).toBeGreaterThan(4.8);
    expect(changedOutput).toBeLessThan(0.1);
  });

  it('keeps a passive no-source circuit observable for runtime mode changes', () => {
    const doc = circuit(
      [
        part('load', 'resistor', 1_000),
        {
          id: 'meter',
          kind: 'visual',
          value: 0,
          position: { x: 0, y: 0 },
          componentTypeId: 'multimeter',
          pinIds: ['com', 'v-ohm-ma'],
          stateProperties: { measurementMode: 'dc-voltage', meterRange: 'auto' },
        },
      ],
      [
        ['meter', 'v-ohm-ma', 'load', 'a'],
        ['meter', 'com', 'load', 'b'],
      ],
    );
    const observed = through(doc, 0);
    expect(observed.executionStatus).toBe('ready');
    expect(observed.state?.profile).toBe('dc-inputs-v1');
    expect(observed.result?.solved).toBe(false);
    expect(observed.result?.diagnostics.map((entry) => entry.code)).toContain('no_source');
    const resistance = through(doc, 1_000, observed.state!, [
      { atMicroseconds: 1, componentId: 'meter', property: 'measurementMode', value: 'resistance' },
    ]);
    expect(resistance.executionStatus).toBe('ready');
    expect(resistance.state?.profile).toBe('dc-inputs-v1');
    expect(
      resistance.result?.components.find((entry) => entry.componentId === 'meter')?.measuredValue,
    ).toBeCloseTo(1_000, 3);
  });

  it('keeps unpowered resistance measurement on the algebraic meter source', () => {
    const doc = circuit(
      [
        {
          id: 'load',
          kind: 'resistor',
          value: 1_000,
          position: { x: 0, y: 0 },
          componentTypeId: 'resistor-axial',
          pinIds: ['lead-1', 'lead-2'],
          stateProperties: { powerRatingWatt: 0.25 },
        },
        {
          id: 'meter',
          kind: 'visual',
          value: 0,
          position: { x: 0, y: 0 },
          componentTypeId: 'multimeter',
          pinIds: ['com', 'v-ohm-ma'],
          stateProperties: { measurementMode: 'resistance', meterRange: 'auto' },
        },
      ],
      [
        ['meter', 'v-ohm-ma', 'load', 'lead-1'],
        ['meter', 'com', 'load', 'lead-2'],
      ],
    );
    const measured = through(doc, 0);
    expect(measured.executionStatus, JSON.stringify(measured.diagnostics)).toBe('ready');
    expect(measured.state?.profile).toBe('dc-inputs-v1');
    const meter = measured.result!.components.find((entry) => entry.componentId === 'meter');
    expect(meter).toMatchObject({
      measurementMode: 'resistance',
      meterOpenCircuit: false,
      meterExternalPowerPresent: false,
    });
    expect(meter?.measuredValue).toBeCloseTo(1_000, 3);
  });

  it.each([0, 5])(
    'keeps passive RC meter mode changes at one physical horizon (initial %i V)',
    (initialVoltageVolt) => {
      const doc = circuit(
        [
          part('load', 'resistor', 1_000),
          {
            id: 'cap',
            kind: 'visual',
            value: 100,
            position: { x: 0, y: 0 },
            componentTypeId: 'electrolytic-capacitor',
            pinIds: ['positive', 'negative'],
            stateProperties: { initialVoltageVolt, voltageRatingVolt: 25 },
          },
          {
            id: 'meter',
            kind: 'visual',
            value: 0,
            position: { x: 0, y: 0 },
            componentTypeId: 'multimeter',
            pinIds: ['com', 'v-ohm-ma'],
            stateProperties: { measurementMode: 'dc-voltage' },
          },
        ],
        [
          ['cap', 'positive', 'load', 'a'],
          ['load', 'b', 'cap', 'negative'],
          ['meter', 'v-ohm-ma', 'cap', 'positive'],
          ['meter', 'com', 'cap', 'negative'],
        ],
      );
      const initial = through(doc, 2_000);
      expect(initial.executionStatus).toBe('ready');
      expect(initial.state?.profile).toBe('electrothermal-v1');
      const currentEvent: ArduinoCircuitInputEvent = {
        atMicroseconds: 2_001,
        componentId: 'meter',
        property: 'measurementMode',
        value: 'dc-current',
      };
      const current = through(doc, 4_000, initial.state!, [currentEvent]);
      expect(current.executionStatus).toBe('ready');
      expect(current.state?.reachedMicroseconds).toBe(4_000);
      const resistanceEvent: ArduinoCircuitInputEvent = {
        atMicroseconds: 4_001,
        componentId: 'meter',
        property: 'measurementMode',
        value: 'resistance',
      };
      const resistance = through(doc, 6_000, current.state!, [currentEvent, resistanceEvent]);
      expect(resistance.executionStatus).toBe('ready');
      expect(resistance.state?.reachedMicroseconds).toBe(6_000);
      expect(resistance.result?.quality.passed).toBe(true);
      const invalid = advanceArduinoCircuitClock(doc, 6_001, resistance.state!, {
        inputs: [
          currentEvent,
          resistanceEvent,
          {
            atMicroseconds: 6_001,
            componentId: 'meter',
            property: 'measurementMode',
            value: 'continuity',
          },
        ],
      });
      expect(invalid.executionStatus).toBe('fault');
      expect(invalid.diagnostics[0]?.code).toBe('invalid_input_history');
    },
  );

  it('keeps a shorted AA pack conducting and carries its temperature across steps', () => {
    const doc = circuit(
      [
        {
          ...part('source', 'source', 3),
          componentTypeId: 'battery-holder-aa-2',
          pinIds: ['BAT-', 'BAT+'],
        },
      ],
      [['source', 'BAT+', 'source', 'BAT-']],
    );
    const early = through(doc, 100_000);
    expect(early.executionStatus).toBe('ready');
    expect(
      early.result!.components.find((entry) => entry.componentId === 'source')?.presentationState,
    ).not.toBe('failed');
    const later = through(doc, 2_500_000, early.state!);
    expect(later.executionStatus).toBe('ready');
    const pack = later.result!.components.find((entry) => entry.componentId === 'source')!;
    expect(pack.current).toBeGreaterThan(1);
    expect(pack.voltageDrop).toBeCloseTo(0);
    expect(pack.temperatureCelsius).toBeGreaterThan(25);
    expect(later.result!.diagnostics.map((entry) => entry.code)).toContain('source_overload');
    expect(later.result!.diagnostics.map((entry) => entry.code)).not.toContain('component_failed');
  });

  it('carries protected source thermal damage to a persistent failed state', () => {
    const doc = circuit(
      [{ ...part('source', 'source', 3), stateProperties: { internalResistanceOhm: 0.45 } }],
      [['source', 'a', 'source', 'b']],
    );
    const early = through(doc, 100_000);
    expect(early.executionStatus).toBe('ready');
    const failed = through(doc, 2_500_000, early.state!);
    expect(failed.executionStatus).toBe('ready');
    expect(failed.result!.components.find((entry) => entry.componentId === 'source')).toMatchObject(
      {
        deviceHealth: 'failed_open',
        damageState: 'failed',
        presentationState: 'failed',
      },
    );
    expect(failed.result!.diagnostics.map((entry) => entry.code)).toContain('component_failed');
  });

  it('runs an Uno-powered photoresistor on the thermal clock and carries burnout forward', () => {
    const ldr = { ...part('ldr', 'photoresistor', 0), stateProperties: { illumination: 1 } };
    const doc = circuit(
      [board('uno', 'void setup(){}void loop(){delay(100);}'), ldr],
      [
        ['uno', 'power-5v', 'ldr', 'a'],
        ['ldr', 'b', 'uno', 'power-gnd-1'],
      ],
    );
    const early = through(doc, 5_000);
    expect(early.executionStatus).toBe('ready');
    expect(early.state?.profile).toBe('electrothermal-v1');
    const observation = early.result!.components.find((entry) => entry.componentId === 'ldr')!;
    expect(observation.powerUtilizationPercent).toBeGreaterThan(100);
    expect(observation.accumulatedDamagePercent).toBeLessThan(1);
    const physical = early.state!.physicalState!;
    // Resume near the end of sustained overload so this test need not replay
    // tens of thousands of 1 ms barriers for a mildly overloaded sensor.
    const nearFailure: ArduinoCircuitClockState = {
      ...early.state!,
      physicalState: {
        ...physical,
        thermal: physical.thermal.map((entry) =>
          entry.componentId === 'ldr' ? { ...entry, accumulatedDamage: 0.99999 } : entry,
        ),
      },
    };
    const failed = through(doc, 15_000, nearFailure);
    expect(failed.executionStatus).toBe('ready');
    expect(failed.result!.components.find((entry) => entry.componentId === 'ldr')).toMatchObject({
      current: 0,
      deviceHealth: 'failed_open',
    });
    const dimmed = through(doc, 20_000, failed.state!, [
      { atMicroseconds: 16_000, componentId: 'ldr', property: 'illumination', value: 0 },
    ]);
    expect(dimmed.state?.reachedMicroseconds).toBe(20_000);
    expect(dimmed.result!.components.find((entry) => entry.componentId === 'ldr')).toMatchObject({
      current: 0,
      deviceHealth: 'failed_open',
    });
  });

  it('keeps a passive photoresistor observable across a light change without a source', () => {
    const doc = circuit([
      { ...part('ldr', 'photoresistor', 0), stateProperties: { illumination: 0 } },
    ]);
    const dark = through(doc, 0);
    expect(dark.executionStatus).toBe('ready');
    expect(dark.state?.profile).toBe('dc-inputs-v1');
    expect(dark.result?.diagnostics.map((entry) => entry.code)).toContain('no_source');
    const lit = through(doc, 2_000, dark.state!, [
      { atMicroseconds: 1_000, componentId: 'ldr', property: 'illumination', value: 1 },
    ]);
    expect(lit.executionStatus).toBe('ready');
    expect(lit.state).toMatchObject({ profile: 'dc-inputs-v1', reachedMicroseconds: 2_000 });
    expect(lit.result?.diagnostics.map((entry) => entry.code)).toContain('no_source');
  });

  it('samples live photoresistor light through a safe Uno divider on the same clock', () => {
    const doc = circuit(
      [
        board('uno', 'int reading;void setup(){}void loop(){reading=analogRead(A0);delay(1);}'),
        { ...part('ldr', 'photoresistor', 0), stateProperties: { illumination: 0 } },
        part('sense', 'resistor', 10_000),
      ],
      [
        ['uno', 'power-5v', 'ldr', 'a'],
        ['ldr', 'b', 'sense', 'a'],
        ['ldr', 'b', 'uno', 'a0'],
        ['sense', 'b', 'uno', 'power-gnd-1'],
      ],
    );
    const dark = through(doc, 5_000);
    expect(dark.state?.profile).toBe('electrothermal-v1');
    const inputs: readonly ArduinoCircuitInputEvent[] = [
      { atMicroseconds: 6_000, componentId: 'ldr', property: 'illumination', value: 1 },
      { atMicroseconds: 12_000, componentId: 'ldr', property: 'illumination', value: 0 },
    ];
    const bright = through(doc, 10_000, dark.state!, inputs.slice(0, 1));
    const darkAgain = through(doc, 16_000, bright.state!, inputs);
    const whole = through(doc, 16_000, undefined, inputs);
    expect(darkAgain.state?.reachedMicroseconds).toBe(16_000);
    expect(darkAgain.result).toStrictEqual(whole.result);
    expect(darkAgain.state).toStrictEqual(whole.state);
    expect(runtime(bright).variables.reading).toBeGreaterThan(900);
    expect(runtime(dark).variables.reading).toBeLessThan(20);
    expect(runtime(darkAgain).variables.reading).toBe(runtime(dark).variables.reading);
    for (const sample of [dark, bright, darkAgain]) {
      expect(sample.result?.quality.passed).toBe(true);
      expect(sample.result!.components.find((entry) => entry.componentId === 'ldr')).toMatchObject({
        deviceHealth: 'normal',
        accumulatedDamagePercent: 0,
      });
    }
  });

  it('reads lamp light on A0 as the filament warms and cools without electrical coupling', () => {
    const doc = circuit(
      [
        board('uno', 'int reading;void setup(){}void loop(){reading=analogRead(A0);delay(10);}'),
        {
          ...part('ldr', 'photoresistor', 0),
          stateProperties: {
            illumination: 0,
            lightSourceComponentId: 'lamp',
            lightSourceDistanceCm: 10,
          },
        },
        part('sense', 'resistor', 10_000),
        part('lamp-power', 'source', 6),
        { ...part('switch', 'button', 0), state: false },
        {
          ...part('lamp', 'lamp', 6),
          componentTypeId: 'incandescent-lamp',
          pinIds: ['L1', 'L2'],
        },
      ],
      [
        ['uno', 'power-5v', 'ldr', 'a'],
        ['ldr', 'b', 'sense', 'a'],
        ['ldr', 'b', 'uno', 'a0'],
        ['sense', 'b', 'uno', 'power-gnd-1'],
        ['lamp-power', 'a', 'switch', 'a'],
        ['switch', 'b', 'lamp', 'L1'],
        ['lamp', 'L2', 'lamp-power', 'b'],
      ],
    );
    const dark = through(doc, 20_000);
    const inputs: readonly ArduinoCircuitInputEvent[] = [
      { atMicroseconds: 21_000, componentId: 'switch', property: 'state', value: true },
      { atMicroseconds: 601_000, componentId: 'switch', property: 'state', value: false },
    ];
    const warm = through(doc, 600_000, dark.state!, inputs.slice(0, 1));
    const cold = through(doc, 1_100_000, warm.state!, inputs);
    const sensor = (frame: ArduinoCircuitClockAdvance) =>
      frame.result!.components.find((entry) => entry.componentId === 'ldr')!;
    expect(sensor(dark)).toMatchObject({ illuminanceLux: 0, effectiveResistanceOhm: 1_000_000 });
    expect(sensor(warm).illuminanceLux).toBeGreaterThan(60);
    expect(sensor(warm).effectiveResistanceOhm).toBeLessThan(5_000);
    expect(sensor(warm).current).toBeCloseTo(
      sensor(warm).voltageDrop / sensor(warm).effectiveResistanceOhm!,
      8,
    );
    expect(runtime(dark).variables.reading).toBeLessThan(20);
    expect(runtime(warm).variables.reading).toBeGreaterThan(600);
    expect(runtime(cold).variables.reading).toBe(runtime(dark).variables.reading);
    expect(cold.state?.reachedMicroseconds).toBe(1_100_000);
    for (const frame of [dark, warm, cold]) expect(frame.result?.quality.passed).toBe(true);
  });

  it('rejects malformed continuation before any carried GPIO is used as a source', () => {
    const doc = buttonCircuit();
    const valid = through(doc, 10).state!;
    for (const corrupt of [
      { ...valid, nextInputIndex: 99 },
      { ...valid, boards: [] },
      {
        ...valid,
        boards: [
          {
            componentId: 'uno',
            runtime: { ...valid.boards[0]!.runtime, outputVoltages: { d13: NaN } },
          },
        ],
      },
      {
        ...valid,
        boards: [
          { componentId: 'uno', runtime: { ...valid.boards[0]!.runtime, programCounter: 999 } },
        ],
      },
    ]) {
      const result = through(doc, 30, corrupt);
      expect(result.executionStatus).toBe('fault');
      expect(result.state).toBeNull();
      expect(result.result).toBeNull();
      expect(result.events).toEqual([]);
    }
  });

  it('keeps a single-board syntax compile failure local and observable', () => {
    const doc = circuit([board('broken', 'void setup(){digitalWrite(13,);}void loop(){}')]);
    const done = through(doc, 10);
    const brokenState = done.state!.boards.find((entry) => entry.componentId === 'broken')!;

    expect(done.executionStatus, JSON.stringify(done.diagnostics)).toBe('ready');
    expect(done.result).not.toBeNull();
    expect(done.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'compile_error', componentId: 'broken' }),
    );
    expect(done.events.filter((event) => event.componentId === 'broken')).toEqual([]);
    expect(brokenState.loadedSource).toBeNull();
    expect(runtime(done, 'broken').faults).toEqual([]);
    expect(runtime(done, 'broken').eventQueue).toEqual([]);
    expect(runtime(done, 'broken').pinModes).toEqual({});
    expect(runtime(done, 'broken').outputVoltages).toEqual({});
  });

  it('keeps the last-good program running after the editor source becomes malformed', () => {
    const sourceA =
      'int count=0;void setup(){pinMode(13,OUTPUT);}void loop(){count++;digitalWrite(13,count%2);}';
    const malformedB = 'void setup(){digitalWrite(13,);}void loop(){}';
    const documentA = circuit([board('uno', sourceA)]);
    const loadedA = through(documentA, 10);
    const countAtA = runtime(loadedA).variables.count ?? 0;

    const documentB = circuit([board('uno', malformedB)]);
    const continued = through(documentB, 20, JSON.parse(JSON.stringify(loadedA.state)));
    const boardState = continued.state!.boards.find((entry) => entry.componentId === 'uno')!;

    expect(continued.executionStatus, JSON.stringify(continued.diagnostics)).toBe('ready');
    expect(continued.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'compile_error', componentId: 'uno' }),
    );
    expect(boardState.loadedSource).toBe(sourceA);
    expect(runtime(continued).variables.count).toBeGreaterThan(countAtA);
    expect(continued.events.some((event) => event.componentId === 'uno')).toBe(true);
  });

  it('rejects explicit loaded-source mismatches instead of applying legacy inference', () => {
    const sourceA = 'int marker=1;void setup(){pinMode(13,OUTPUT);}void loop(){marker=1;}';
    const sourceC = 'int marker=2;void setup(){pinMode(13,OUTPUT);}void loop(){marker=2;}';

    const loadedC = through(circuit([board('uno', sourceC)]), 10);
    const runtimeC = loadedC.state!.boards.find((entry) => entry.componentId === 'uno')!.runtime;

    for (const loadedSource of [sourceA, null] as const) {
      const forged = {
        ...loadedC.state!,
        boards: [{ componentId: 'uno', loadedSource, runtime: runtimeC }],
      };
      const rejected = through(
        circuit([board('uno', sourceC)]),
        20,
        JSON.parse(JSON.stringify(forged)),
      );

      expect(rejected.executionStatus).toBe('fault');
      expect(rejected.diagnostics[0]?.code).toBe('invalid_clock_continuation');
      expect(rejected.state).toBeNull();
      expect(rejected.result).toBeNull();
      expect(rejected.events).toEqual([]);
    }
  });

  it('replaces A with valid C and keeps C as last-good after malformed B', () => {
    const sourceA =
      'int marker=1;void setup(){pinMode(13,OUTPUT);digitalWrite(13,HIGH);}void loop(){marker=1;}';
    const sourceC =
      'int marker=2;void setup(){pinMode(13,OUTPUT);digitalWrite(13,LOW);}void loop(){marker=2;}';
    const malformedB = 'void setup(){digitalWrite(13,);}void loop(){}';

    const loadedA = through(circuit([board('uno', sourceA)]), 10);
    const loadedC = through(
      circuit([board('uno', sourceC)]),
      20,
      JSON.parse(JSON.stringify(loadedA.state)),
    );
    const loopsAtC = runtime(loadedC).loopIterations;
    const cState = loadedC.state!.boards.find((entry) => entry.componentId === 'uno')!;

    expect(cState.loadedSource).toBe(sourceC);
    expect(runtime(loadedC).variables.marker).toBe(2);
    expect(runtime(loadedC).outputVoltages.d13).toBe(0);

    const continuedC = through(
      circuit([board('uno', malformedB)]),
      30,
      JSON.parse(JSON.stringify(loadedC.state)),
    );
    const continuedState = continuedC.state!.boards.find((entry) => entry.componentId === 'uno')!;

    expect(continuedC.executionStatus, JSON.stringify(continuedC.diagnostics)).toBe('ready');
    expect(continuedC.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'compile_error', componentId: 'uno' }),
    );
    expect(continuedState.loadedSource).toBe(sourceC);
    expect(runtime(continuedC).variables.marker).toBe(2);
    expect(runtime(continuedC).loopIterations).toBeGreaterThan(loopsAtC);
    expect(runtime(continuedC).outputVoltages.d13).toBe(0);
  });

  it('keeps a valid peer board running when another board has a syntax compile failure', () => {
    const doc = circuit([
      board(
        'a-valid',
        'void setup(){pinMode(13,OUTPUT);digitalWrite(13,HIGH);}void loop(){delay(100);}',
      ),
      board('b-broken', 'void setup(){digitalWrite(13,);}void loop(){}'),
    ]);
    const done = through(doc, 10);

    expect(done.executionStatus, JSON.stringify(done.diagnostics)).toBe('ready');
    expect(done.result).not.toBeNull();
    expect(done.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'compile_error', componentId: 'b-broken' }),
    );
    expect(runtime(done, 'a-valid').outputVoltages.d13).toBe(5);
    expect(runtime(done, 'b-broken').outputVoltages).toEqual({});
    expect(done.events.some((event) => event.componentId === 'a-valid')).toBe(true);
    expect(done.events.some((event) => event.componentId === 'b-broken')).toBe(false);
  });

  it('continues the same invalid source across horizons without invalid_clock_continuation', () => {
    const doc = circuit([board('broken', 'void setup(){digitalWrite(13,);}void loop(){}')]);
    const first = through(doc, 10);
    const reset = runtime(first, 'broken');
    expect(arduinoRuntimeStateMatchesProgram('', reset)).toBe(true);
    expect(reset.faults).toEqual([]);
    expect(reset.eventQueue).toEqual([]);
    expect(reset.pinModes).toEqual({});
    expect(reset.outputVoltages).toEqual({});
    expect(reset.resumeAtMs).toBeGreaterThan(first.state!.reachedMicroseconds / 1000);

    const next = through(doc, 20, JSON.parse(JSON.stringify(first.state)));

    expect(next.executionStatus, JSON.stringify(next.diagnostics)).toBe('ready');
    expect(next.result).not.toBeNull();
    expect(next.state?.reachedMicroseconds).toBe(20);
    expect(next.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'compile_error', componentId: 'broken' }),
    );
    expect(next.diagnostics.map((entry) => entry.code)).not.toContain('invalid_clock_continuation');
    expect(next.events.filter((event) => event.componentId === 'broken')).toEqual([]);
  });

  it('delivers canonical Serial RX bytes to Serial.available/read in accepted order', () => {
    const source = `int count=0;int first=-2;int second=-2;
      void setup(){Serial.begin(9600);}void loop(){count=Serial.available();if(count>=2){first=Serial.read();second=Serial.read();delay(100);}}`;
    const inputs: ArduinoCircuitInputEvent[] = [
      { atMicroseconds: 5, componentId: 'uno', property: 'serialRx', value: 'AB' },
    ];
    const done = through(circuit([board('uno', source)]), 30, undefined, inputs, 1);

    expect(done.diagnostics).toEqual([]);
    expect(runtime(done).variables).toMatchObject({ count: 2, first: 65, second: 66 });
    expect(runtime(done).serial?.rx).toEqual([]);
  });

  it('preserves same-timestamp Serial RX array order', () => {
    const source = `int first=-2;int second=-2;
      void setup(){Serial.begin(9600);}void loop(){if(Serial.available()>=2){first=Serial.read();second=Serial.read();delay(100);}}`;
    const inputs: ArduinoCircuitInputEvent[] = [
      { atMicroseconds: 5, componentId: 'uno', property: 'serialRx', value: 'A' },
      { atMicroseconds: 5, componentId: 'uno', property: 'serialRx', value: 'B' },
    ];
    const done = through(circuit([board('uno', source)]), 30, undefined, inputs, 2);

    expect(runtime(done).variables).toMatchObject({ first: 65, second: 66 });
    expect(runtime(done).serial?.nextRxSequence).toBe(2);
  });

  it('ignores Serial RX before begin and returns -1 from an empty begun queue', () => {
    const source = `int value=-2;void setup(){Serial.begin(9600);}void loop(){value=Serial.read();delay(100);}`;
    const inputs: ArduinoCircuitInputEvent[] = [
      { atMicroseconds: 0, componentId: 'uno', property: 'serialRx', value: 'AB' },
    ];
    const done = through(circuit([board('uno', source)]), 20, undefined, inputs);

    expect(done.diagnostics).toEqual([]);
    expect(runtime(done).variables.value).toBe(-1);
    expect(runtime(done).serial?.rx).toEqual([]);
    expect(runtime(done).serial?.nextRxSequence).toBe(0);
  });

  it('keeps Serial RX isolated to the addressed Arduino', () => {
    const source = (baud: number) => `int value=-2;void setup(){Serial.begin(${baud});}
      void loop(){if(Serial.available()){value=Serial.read();delay(100);}}`;
    const inputs: ArduinoCircuitInputEvent[] = [
      { atMicroseconds: 5, componentId: 'b', property: 'serialRx', value: 'Z' },
    ];
    const done = through(
      circuit([board('a', source(9600)), board('b', source(115200))]),
      20,
      undefined,
      inputs,
      1,
    );

    expect(runtime(done, 'a').variables.value).toBe(-2);
    expect(runtime(done, 'a').serial?.rx).toEqual([]);
    expect(runtime(done, 'b').variables.value).toBe(90);
    expect(runtime(done, 'b').serial?.rx).toEqual([]);
  });

  it('preserves pending Serial RX through JSON continuation and work partitioning', () => {
    const source = `int first=-2;int remaining=-2;void setup(){Serial.begin(9600);}
      void loop(){delayMicroseconds(20);first=Serial.read();remaining=Serial.available();delay(100);}`;
    const inputs: ArduinoCircuitInputEvent[] = [
      { atMicroseconds: 5, componentId: 'uno', property: 'serialRx', value: 'AB' },
    ];
    const doc = circuit([board('uno', source)]);
    const pending = through(doc, 10, undefined, inputs, 1);
    expect(runtime(pending).serial?.rx?.map((entry) => entry.byte)).toEqual([65, 66]);

    const resumed = through(doc, 40, JSON.parse(JSON.stringify(pending.state)), inputs, 1);
    const whole = through(doc, 40, undefined, inputs, 256);
    expect(resumed.state).toEqual(whole.state);
    expect(resumed.result).toEqual(whole.result);
    expect(runtime(resumed).variables).toMatchObject({ first: 65, remaining: 1 });
    expect(runtime(resumed).serial).toEqual(runtime(whole).serial);
  });

  it('keeps Serial TX state isolated per Arduino board', () => {
    const done = through(
      circuit([
        board('a', 'void setup(){Serial.begin(9600);Serial.println(11);}void loop(){delay(100);}'),
        board(
          'b',
          'void setup(){Serial.begin(115200);Serial.println(22);}void loop(){delay(100);}',
        ),
      ]),
      10,
    );

    expect(done.executionStatus, JSON.stringify(done.diagnostics)).toBe('ready');
    expect(runtime(done, 'a').serial).toMatchObject({ baudRate: 9600, nextTxSequence: 1 });
    expect(runtime(done, 'a').serial?.tx.map((entry) => entry.text)).toEqual(['11\n']);
    expect(runtime(done, 'b').serial).toMatchObject({ baudRate: 115200, nextTxSequence: 1 });
    expect(runtime(done, 'b').serial?.tx.map((entry) => entry.text)).toEqual(['22\n']);
  });

  it('keeps unsupported member calls board-local with no previous loaded program', () => {
    const result = through(
      circuit([board('uno', 'void setup(){servo.write(90);}void loop(){}')]),
      10,
    );
    const boardState = result.state!.boards.find((entry) => entry.componentId === 'uno')!;

    expect(result.executionStatus, JSON.stringify(result.diagnostics)).toBe('ready');
    expect(result.result).not.toBeNull();
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'member-call', componentId: 'uno' }),
    );
    expect(boardState.loadedSource).toBeNull();
    expect(runtime(result).faults).toEqual([]);
    expect(runtime(result).eventQueue).toEqual([]);
    expect(runtime(result).pinModes).toEqual({});
    expect(runtime(result).outputVoltages).toEqual({});
    expect(result.events.filter((event) => event.componentId === 'uno')).toEqual([]);
  });

  it('keeps last-good runtime running when editor source becomes unsupported', () => {
    const sourceA =
      'int count=0;void setup(){pinMode(13,OUTPUT);}void loop(){count++;digitalWrite(13,count%2);}';
    const unsupportedU = 'void setup(){servo.write(90);}void loop(){}';
    const loadedA = through(circuit([board('uno', sourceA)]), 10);
    const countAtA = runtime(loadedA).variables.count ?? 0;

    const continued = through(
      circuit([board('uno', unsupportedU)]),
      20,
      JSON.parse(JSON.stringify(loadedA.state)),
    );
    const boardState = continued.state!.boards.find((entry) => entry.componentId === 'uno')!;

    expect(continued.executionStatus, JSON.stringify(continued.diagnostics)).toBe('ready');
    expect(continued.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'member-call', componentId: 'uno' }),
    );
    expect(boardState.loadedSource).toBe(sourceA);
    expect(runtime(continued).variables.count).toBeGreaterThan(countAtA);
    expect(continued.events.some((event) => event.componentId === 'uno')).toBe(true);
  });

  it('keeps a valid peer running when another board uses an unsupported member call', () => {
    const doc = circuit([
      board(
        'a-valid',
        'void setup(){pinMode(13,OUTPUT);digitalWrite(13,HIGH);}void loop(){delay(100);}',
      ),
      board('b-unsupported', 'void setup(){servo.write(90);}void loop(){}'),
    ]);
    const done = through(doc, 10);

    expect(done.executionStatus, JSON.stringify(done.diagnostics)).toBe('ready');
    expect(done.result).not.toBeNull();
    expect(done.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'member-call', componentId: 'b-unsupported' }),
    );
    expect(runtime(done, 'a-valid').outputVoltages.d13).toBe(5);
    expect(
      done.state!.boards.find((entry) => entry.componentId === 'b-unsupported')!.loadedSource,
    ).toBeNull();
    expect(done.events.some((event) => event.componentId === 'a-valid')).toBe(true);
    expect(done.events.some((event) => event.componentId === 'b-unsupported')).toBe(false);
  });

  it('loads a switch programme and keeps an independent board executing', () => {
    const source =
      'void setup(){pinMode(13,OUTPUT);}void loop(){switch(2){case 2:digitalWrite(13,HIGH);break;default:digitalWrite(13,LOW);}delay(1);}';
    const done = through(
      circuit([
        board('switch-board', source),
        board(
          'peer',
          'void setup(){pinMode(13,OUTPUT);digitalWrite(13,LOW);}void loop(){delay(100);}',
        ),
      ]),
      10,
    );
    expect(done.executionStatus).toBe('ready');
    expect(
      done.state!.boards.find((entry) => entry.componentId === 'switch-board')!.loadedSource,
    ).toBe(source);
    expect(runtime(done, 'switch-board').outputVoltages.d13).toBe(5);
    expect(runtime(done, 'peer').outputVoltages.d13).toBe(0);
    expect(done.diagnostics.filter((entry) => entry.code === 'unsupported-syntax')).toEqual([]);
  });

  it.each([
    ['unsupported-call', 'void setup(){shiftIn(2,3,4);}void loop(){}'],
    ['unsupported-syntax', 'void setup(){goto done;done:;}void loop(){}'],
    ['preprocessor', '#include <Unknown.h>\nvoid setup(){}\nvoid loop(){}'],
  ])('keeps known unsupported %s board-local without last-good', (code, source) => {
    const result = through(circuit([board('uno', source)]), 10);
    const boardState = result.state!.boards.find((entry) => entry.componentId === 'uno')!;

    expect(result.executionStatus, JSON.stringify(result.diagnostics)).toBe('ready');
    expect(result.result).not.toBeNull();
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code, componentId: 'uno' }),
    );
    expect(boardState.loadedSource).toBeNull();
    expect(runtime(result).faults).toEqual([]);
    expect(runtime(result).eventQueue).toEqual([]);
    expect(runtime(result).pinModes).toEqual({});
    expect(runtime(result).outputVoltages).toEqual({});
    expect(result.events.filter((event) => event.componentId === 'uno')).toEqual([]);
  });

  it.each([
    ['unsupported-call', 'void setup(){shiftIn(2,3,4);}void loop(){}'],
    ['unsupported-syntax', 'void setup(){goto done;done:;}void loop(){}'],
    ['preprocessor', '#include <Unknown.h>\nvoid setup(){}\nvoid loop(){}'],
  ])('keeps last-good runtime through known unsupported %s editor source', (code, source) => {
    const sourceA =
      'int count=0;void setup(){pinMode(13,OUTPUT);}void loop(){count++;digitalWrite(13,count%2);}';
    const loadedA = through(circuit([board('uno', sourceA)]), 10);
    const countAtA = runtime(loadedA).variables.count ?? 0;

    const continued = through(
      circuit([board('uno', source)]),
      20,
      JSON.parse(JSON.stringify(loadedA.state)),
    );
    const boardState = continued.state!.boards.find((entry) => entry.componentId === 'uno')!;

    expect(continued.executionStatus, JSON.stringify(continued.diagnostics)).toBe('ready');
    expect(continued.diagnostics).toContainEqual(
      expect.objectContaining({ code, componentId: 'uno' }),
    );
    expect(boardState.loadedSource).toBe(sourceA);
    expect(runtime(continued).variables.count).toBeGreaterThan(countAtA);
    expect(continued.events.some((event) => event.componentId === 'uno')).toBe(true);
  });

  it('keeps a valid peer running beside a known unsupported-call board', () => {
    const done = through(
      circuit([
        board(
          'a-valid',
          'void setup(){pinMode(13,OUTPUT);digitalWrite(13,HIGH);}void loop(){delay(100);}',
        ),
        board('b-unsupported', 'void setup(){shiftIn(2,3,4);}void loop(){}'),
      ]),
      10,
    );

    expect(done.executionStatus, JSON.stringify(done.diagnostics)).toBe('ready');
    expect(done.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'unsupported-call', componentId: 'b-unsupported' }),
    );
    expect(runtime(done, 'a-valid').outputVoltages.d13).toBe(5);
    expect(done.events.some((event) => event.componentId === 'a-valid')).toBe(true);
    expect(done.events.some((event) => event.componentId === 'b-unsupported')).toBe(false);
  });

  it('drives peer pulseIn from canonical 1000 Hz tone independent of component order', () => {
    const sender = board('sender', 'void setup(){tone(13,1000);}void loop(){delay(100);}');
    const receiver = board(
      'receiver',
      'unsigned long duration=0;void setup(){pinMode(2,INPUT);duration=pulseIn(2,HIGH,5000);}void loop(){delay(100);}',
    );
    const wires: [string, string, string, string][] = [
      ['sender', 'd13', 'receiver', 'd2'],
      ['sender', 'power-gnd-1', 'receiver', 'power-gnd-1'],
    ];
    const forward = through(circuit([sender, receiver], wires), 4000, undefined, undefined, 1);
    const reversed = through(
      circuit([receiver, sender], [...wires].reverse()),
      4000,
      undefined,
      undefined,
      256,
    );

    const tone = runtime(forward, 'sender').tones.d13;
    expect(tone && isArduinoTimedWaveformState(tone)).toBe(true);
    if (!tone || !isArduinoTimedWaveformState(tone)) return;
    const highWidth =
      arduinoWaveformEdgeMicroseconds(tone, 1) - arduinoWaveformEdgeMicroseconds(tone, 0);
    expect(highWidth).toBe(500);
    expect(runtime(forward, 'receiver').variables.duration).toBe(highWidth);
    expect(runtime(reversed, 'receiver').variables.duration).toBe(highWidth);
    expect(runtime(reversed, 'sender')).toEqual(runtime(forward, 'sender'));
    expect(runtime(reversed, 'receiver')).toEqual(runtime(forward, 'receiver'));
    expect(reversed.result).toEqual(forward.result);
  });

  it('stops a duration-limited tone at its exact canonical end timestamp', () => {
    const done = through(
      circuit([board('uno', 'void setup(){tone(13,1000,2);delay(10);}void loop(){delay(100);}')]),
      5000,
      undefined,
      undefined,
      1,
    );
    const start = done.events.find((event) => event.kind === 'tone-start')!;
    const stop = done.events.find((event) => event.kind === 'tone-stop')!;
    expect(stop.atMicroseconds - start.atMicroseconds).toBe(2000);
    expect(runtime(done).tones.d13).toBeUndefined();
    expect(
      done.result?.components.find((entry) => entry.componentId === 'uno')?.terminalVoltages.d13,
    ).toBeCloseTo(0, 8);
  });

  it('noTone stops immediately instead of waiting for a natural waveform edge', () => {
    const done = through(
      circuit([
        board(
          'uno',
          'void setup(){tone(13,1000);delayMicroseconds(750);noTone(13);delay(10);}void loop(){delay(100);}',
        ),
      ]),
      3000,
    );
    const start = done.events.find((event) => event.kind === 'tone-start')!;
    const stop = done.events.find((event) => event.kind === 'tone-stop')!;
    const delta = stop.atMicroseconds - start.atMicroseconds;
    expect(delta).toBeGreaterThan(500);
    expect(delta).toBeLessThan(1000);
    expect(delta).not.toBe(500);
    expect(runtime(done).tones.d13).toBeUndefined();
    expect(
      done.result?.components.find((entry) => entry.componentId === 'uno')?.terminalVoltages.d13,
    ).toBeCloseTo(0, 8);
  });

  it('keeps active tones deterministic across JSON continuation, work quantum and boards', () => {
    const doc = circuit([
      board('a', 'void setup(){tone(13,1000);}void loop(){delay(100);}'),
      board('b', 'void setup(){tone(13,440);}void loop(){delay(100);}'),
    ]);
    const small = through(doc, 5000, undefined, undefined, 1);
    const large = through(doc, 5000, undefined, undefined, 256);
    expect(small.state).toEqual(large.state);
    expect(small.result).toEqual(large.result);
    expect(runtime(small, 'a').tones.d13?.frequencyHz).toBe(1000);
    expect(runtime(small, 'b').tones.d13?.frequencyHz).toBe(440);

    const mid = through(doc, 2500, undefined, undefined, 3);
    const resumed = through(doc, 5000, JSON.parse(JSON.stringify(mid.state)), undefined, 3);
    expect(resumed.state).toEqual(large.state);
    expect(resumed.result).toEqual(large.result);
  });

  it('drives Arduino digitalRead from the real powered PIR electrical output', () => {
    const low = through(pirCircuit(false), 12_000, undefined, undefined, 1);
    const high = through(pirCircuit(true), 12_000, undefined, undefined, 1);
    expect(low.executionStatus, JSON.stringify(low.diagnostics)).toBe('ready');
    expect(high.executionStatus, JSON.stringify(high.diagnostics)).toBe('ready');
    expect(runtime(low).variables.motion).toBe(0);
    expect(runtime(high).variables.motion).toBe(1);

    const lowPir = low.result!.components.find((entry) => entry.componentId === 'pir')!;
    const highPir = high.result!.components.find((entry) => entry.componentId === 'pir')!;
    expect(lowPir).toMatchObject({
      sensorMotionDetected: false,
      sensorPowerState: 'powered',
      sensorOutputRegion: 'digital-low',
    });
    expect(lowPir.sensorOutputVoltageVolt).toBeCloseTo(0, 6);
    expect(highPir).toMatchObject({
      sensorMotionDetected: true,
      sensorPowerState: 'powered',
      sensorOutputRegion: 'digital-high',
    });
    expect(highPir.sensorOutputVoltageVolt).toBeCloseTo(3.3, 3);
  });

  it('keeps PIR HIGH Arduino-readable from the 3.3 V rail', () => {
    const done = through(pirCircuit(true, 'power-3v3'), 12_000, undefined, undefined, 1);
    expect(runtime(done).variables.motion).toBe(1);
    const result = done.result!.components.find((entry) => entry.componentId === 'pir')!;
    expect(result.sensorPowerState).toBe('powered');
    expect(result.sensorSupplyVoltageVolt).toBeCloseTo(3.3, 6);
    expect(result.sensorOutputVoltageVolt).toBeCloseTo(3.3, 3);
  });

  it.each([
    ['none', 'unpowered'],
    ['reversed', 'reversed'],
  ] as const)('does not fabricate PIR HIGH with %s power', (supply, powerState) => {
    const done = through(pirCircuit(true, supply), 12_000, undefined, undefined, 1);
    expect(done.executionStatus, JSON.stringify(done.diagnostics)).toBe('ready');
    expect(runtime(done).variables.motion).toBe(0);
    const result = done.result!.components.find((entry) => entry.componentId === 'pir')!;
    expect(result.sensorPowerState).toBe(powerState);
    expect(result.sensorOutputRegion).toBe('high-impedance');
    expect(result.terminalVoltages.signal ?? 0).toBeLessThan(1);
  });

  it('applies canonical PIR motion inputs through the electrical circuit at recorded timestamps', () => {
    const doc = pirCircuit(false);
    const inputs: ArduinoCircuitInputEvent[] = [
      { atMicroseconds: 1_000, componentId: 'pir', property: 'motionDetected', value: false },
      { atMicroseconds: 5_000, componentId: 'pir', property: 'motionDetected', value: true },
      { atMicroseconds: 15_000, componentId: 'pir', property: 'motionDetected', value: false },
    ];
    const before = through(doc, 4_000, undefined, inputs, 1);
    const detected = through(doc, 12_000, before.state!, inputs, 1);
    const cleared = through(doc, 25_000, detected.state!, inputs, 1);

    expect(runtime(before).variables.motion).toBe(0);
    expect(runtime(detected).variables.motion).toBe(1);
    expect(runtime(cleared).variables.motion).toBe(0);
    expect(cleared.result!.components.find((entry) => entry.componentId === 'pir')).toMatchObject({
      sensorMotionDetected: false,
      sensorOutputRegion: 'digital-low',
    });
  });

  it('preserves accepted same-timestamp PIR event array order', () => {
    const doc = pirCircuit(false);
    const trueThenFalse: ArduinoCircuitInputEvent[] = [
      { atMicroseconds: 5_000, componentId: 'pir', property: 'motionDetected', value: true },
      { atMicroseconds: 5_000, componentId: 'pir', property: 'motionDetected', value: false },
    ];
    const falseThenTrue: ArduinoCircuitInputEvent[] = [...trueThenFalse].reverse();
    const low = through(doc, 12_000, undefined, trueThenFalse, 1);
    const high = through(doc, 12_000, undefined, falseThenTrue, 256);

    expect(runtime(low).variables.motion).toBe(0);
    expect(runtime(high).variables.motion).toBe(1);
    expect(
      low.result!.components.find((entry) => entry.componentId === 'pir')?.sensorMotionDetected,
    ).toBe(false);
    expect(
      high.result!.components.find((entry) => entry.componentId === 'pir')?.sensorMotionDetected,
    ).toBe(true);
  });

  it('keeps PIR timed state identical through JSON continuation and work partitioning', () => {
    const doc = pirCircuit(false);
    const inputs: ArduinoCircuitInputEvent[] = [
      { atMicroseconds: 5_000, componentId: 'pir', property: 'motionDetected', value: true },
    ];
    const mid = through(doc, 7_000, undefined, inputs, 1);
    const resumed = through(doc, 15_000, JSON.parse(JSON.stringify(mid.state)), inputs, 1);
    const whole = through(doc, 15_000, undefined, inputs, 256);
    expect(resumed.state).toEqual(whole.state);
    expect(resumed.result).toEqual(whole.result);
    expect(runtime(resumed).variables.motion).toBe(1);
  });

  it.each([
    [0, 544],
    [90, 1472],
    [180, 2400],
  ])('drives servo-motor through real 50 Hz electrical pulses for %i degrees', (angle, pulse) => {
    const done = through(servoCircuit(angle), 5000, undefined, undefined, 1);
    expect(done.executionStatus, JSON.stringify(done.diagnostics)).toBe('ready');
    expect(runtime(done).variables.readback).toBe(angle);
    expect(runtime(done).servo?.objects.motor).toMatchObject({
      attached: true,
      pin: 'd9',
      commandedAngle: angle,
      pulseWidthMicroseconds: pulse,
    });
    expect(runtime(done).servo?.objects.motor?.waveform).toMatchObject({
      frequencyHz: 50,
      dutyNumerator: pulse,
      dutyDenominator: 20_000,
    });
    expect(servoRuntime(done)).toMatchObject({
      powered: true,
      lastValidPulseWidthMicroseconds: pulse,
    });
    expect(servoRuntime(done).angleDegrees).toBeCloseTo(angle, 8);
    expect(
      done.result?.components.find((entry) => entry.componentId === 'servo')?.servoAngleDegrees,
    ).toBeCloseTo(angle, 8);
  });

  it('uses 1500 us immediately after attach before the first write', () => {
    const source =
      '#include <Servo.h>\nServo motor;void setup(){motor.attach(9);}void loop(){delay(100);}';
    const doc = circuit(
      [board('uno', source), servoMotor('servo')],
      [
        ['uno', 'power-5v', 'servo', 'vcc'],
        ['uno', 'power-gnd-1', 'servo', 'gnd'],
        ['uno', 'd9', 'servo', 'signal'],
      ],
    );
    const done = through(doc, 2500, undefined, undefined, 1);
    expect(runtime(done).servo?.objects.motor?.pulseWidthMicroseconds).toBe(1500);
    expect(servoRuntime(done).lastValidPulseWidthMicroseconds).toBe(1500);
  });

  it('ignores signal pulses while servo-motor is unpowered without faulting the lab', () => {
    const done = through(servoCircuit(180, false), 5000, undefined, undefined, 1);
    expect(done.executionStatus, JSON.stringify(done.diagnostics)).toBe('ready');
    expect(servoRuntime(done).powered).toBe(false);
    expect(servoRuntime(done).lastValidPulseWidthMicroseconds).toBeUndefined();
    expect(servoRuntime(done).angleDegrees).toBe(90);
  });

  it('preserves Servo state through JSON continuation and scheduler yield partitioning', () => {
    const doc = servoCircuit(180);
    const mid = through(doc, 1000, undefined, undefined, 1);
    expect(servoRuntime(mid).signalHigh).toBe(true);
    const resumed = through(doc, 5000, JSON.parse(JSON.stringify(mid.state)), undefined, 1);
    const whole = through(doc, 5000, undefined, undefined, 256);
    expect(runtime(resumed)).toEqual(runtime(whole));
    expect(servoRuntime(resumed)).toEqual(servoRuntime(whole));
    expect(
      resumed.result?.components.find((entry) => entry.componentId === 'servo')?.servoAngleDegrees,
    ).toEqual(
      whole.result?.components.find((entry) => entry.componentId === 'servo')?.servoAngleDegrees,
    );
  });

  it('keeps Servo result invariant under component and wire order reversal', () => {
    const forward = through(servoCircuit(30, true, false), 5000, undefined, undefined, 1);
    const reversed = through(servoCircuit(30, true, true), 5000, undefined, undefined, 256);
    expect(runtime(reversed)).toEqual(runtime(forward));
    expect(servoRuntime(reversed)).toEqual(servoRuntime(forward));
    expect(
      reversed.result?.components.find((entry) => entry.componentId === 'servo')?.servoAngleDegrees,
    ).toEqual(
      forward.result?.components.find((entry) => entry.componentId === 'servo')?.servoAngleDegrees,
    );
  });

  it('continues the last-good Servo program when editor source becomes unsupported', () => {
    const validDocument = servoCircuit(90);
    const loaded = through(validDocument, 5000, undefined, undefined, 1);
    const validSource = String(
      validDocument.components.find((component) => component.id === 'uno')!.stateProperties
        ?.arduinoSource,
    );
    const invalidDocument: ElectronicsDocument = {
      ...validDocument,
      components: validDocument.components.map((component) =>
        component.id === 'uno'
          ? {
              ...component,
              stateProperties: {
                ...component.stateProperties,
                arduinoSource: '#include <Unknown.h>\nvoid setup(){}\nvoid loop(){}',
              },
            }
          : component,
      ),
    };
    const continued = through(
      invalidDocument,
      25_000,
      JSON.parse(JSON.stringify(loaded.state)),
      undefined,
      1,
    );
    expect(continued.executionStatus, JSON.stringify(continued.diagnostics)).toBe('ready');
    expect(continued.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'preprocessor', componentId: 'uno' }),
    );
    expect(continued.state?.boards.find((entry) => entry.componentId === 'uno')?.loadedSource).toBe(
      validSource,
    );
    expect(runtime(continued).servo?.objects.motor?.commandedAngle).toBe(90);
    expect(servoRuntime(continued).angleDegrees).toBeCloseTo(90, 8);
  });

  it('keeps ambiguous unknown calls global in B1D', () => {
    const result = through(circuit([board('uno', 'void setup(){unknown();}void loop(){}')]), 10);

    expect(result.executionStatus).toBe('fault');
    expect(result.diagnostics[0]?.code).toBe('unknown-call');
    expect(result.result).toBeNull();
    expect(result.state).toBeNull();
    expect(result.events).toEqual([]);
  });

  it('fails closed on arithmetic errors', () => {
    const result = through(
      circuit([board('uno', 'void setup(){pinMode(13,OUTPUT);int x=1/0;}void loop(){}')]),
      10,
    );
    expect(result.executionStatus).toBe('fault');
    expect(result.result).toBeNull();
    expect(result.state).toBeNull();
    expect(result.events).toEqual([]);
  });

  it('does not silently freeze an unsupported protocol or unknown visual component', () => {
    for (const type of ['signal-generator', 'capacitor', 'piezo-disc', 'unknown-component']) {
      const doc = circuit([
        board('uno', `void setup(){}${idle}`),
        { ...part('physical', 'visual'), componentTypeId: type },
      ]);
      expect(through(doc, 10).diagnostics[0]!.code).toBe('clocked_profile_unsupported');
    }
  });

  it('bounds infinite loops, invalid time, input history capacity and work quanta explicitly', () => {
    const doc = buttonCircuit();
    for (const time of [-1, 0.1, Infinity, NaN, 2 ** 50])
      expect(through(doc, time).executionStatus).toBe('fault');
    for (const maxClockEvents of [0, 1025, Infinity, NaN])
      expect(
        advanceArduinoCircuitClock(doc, 10, undefined, { maxClockEvents }).executionStatus,
      ).toBe('fault');
    const inputs: ArduinoCircuitInputEvent[] = Array.from(
      { length: 1025 },
      (_, atMicroseconds) => ({
        atMicroseconds,
        componentId: 'key',
        property: 'state',
        value: true,
      }),
    );
    expect(through(doc, 10, undefined, inputs).diagnostics[0]!.code).toBe('invalid_input_history');
    const busy = circuit([board('uno', 'void setup(){while(true){}}void loop(){}')]);
    const first = advanceArduinoCircuitClock(busy, 100000, undefined, { maxClockEvents: 8 });
    expect(first.executionStatus).toBe('yielded');
    expect(first.state!.reachedMicroseconds).toBe(7);
    expect(first.result).toBeNull();
    expect(
      advanceArduinoCircuitClock(busy, 100000, first.state!, { maxClockEvents: 8 }).state!
        .reachedMicroseconds,
    ).toBe(15);
  });
});

describe('legacy interactive LED sleeping physics observation', () => {
  const source =
    'void setup(){pinMode(13,OUTPUT);pinMode(2,INPUT_PULLUP);Serial.begin(9600);}void loop(){digitalWrite(13,digitalRead(2)==LOW);if(Serial.available()>0){int received=Serial.read();Serial.println(received);}delay(30);}';
  const document = () =>
    circuit(
      [
        board('uno', source),
        {
          ...part('r', 'resistor', 330),
          componentTypeId: 'resistor-axial',
          pinIds: ['lead-1', 'lead-2'],
        },
        { ...part('led', 'led', 2), componentTypeId: 'led-5mm', pinIds: ['anode', 'cathode'] },
        {
          ...part('key', 'button'),
          componentTypeId: 'button-tactile-6mm',
          pinIds: ['SW-A1', 'SW-A2', 'SW-B1', 'SW-B2'],
        },
      ],
      [
        ['uno', 'd13', 'r', 'lead-1'],
        ['r', 'lead-2', 'led', 'anode'],
        ['led', 'cathode', 'uno', 'power-gnd-1'],
        ['uno', 'd2', 'key', 'SW-A1'],
        ['key', 'SW-B1', 'uno', 'power-gnd-1'],
      ],
    );
  const inputs: ArduinoCircuitInputEvent[] = [
    { atMicroseconds: 225001, componentId: 'key', property: 'state', value: true },
    { atMicroseconds: 325001, componentId: 'key', property: 'state', value: false },
    { atMicroseconds: 675001, componentId: 'uno', property: 'serialRx', value: 'A' },
  ];
  it('preserves every byte of 59 complete legacy frames, inputs, thermal history and Serial', () => {
    let state: ArduinoCircuitClockState | undefined;
    const frames: ArduinoCircuitClockAdvance[] = [];
    for (let horizon = 0; horizon <= 1450000; horizon += 25000) {
      const done = through(document(), horizon, state, inputs, 1024);
      expect(done.executionStatus).toBe('ready');
      expect(done.result?.quality.passed).toBe(true);
      expect(done.state?.profile).toBe('electrothermal-v1');
      frames.push(done);
      state = JSON.parse(JSON.stringify(done.state));
    }
    expect(createHash('sha256').update(JSON.stringify(frames)).digest('hex')).toBe(
      'e458e5d8f505221d9c9b0d5d2614d1fcb89a01b89ac9c2cf056c272446198164',
    );
  });
  it.each([225000, 225001, 225002, 325000, 325001, 325002, 675000, 675001, 675002])(
    'retains exact input and MCU wake barriers at %i us',
    (horizon) => {
      const doc = document();
      const whole = through(doc, horizon, undefined, inputs, 1024);
      const split = through(doc, horizon - 1, undefined, inputs, 7);
      const done = through(doc, horizon, JSON.parse(JSON.stringify(split.state)), inputs, 1);
      expect(done.state).toEqual(whole.state);
      expect(done.result).toEqual(whole.result);
      expect(done.diagnostics).toEqual(whole.diagnostics);
    },
  );
  it('does not repeatedly observe an unchanged sleeping circuit at all 25 physics barriers', () => {
    const spy = vi.spyOn(solver, 'solveRcCircuitWithHeldArduino');
    try {
      const first = through(document(), 1000, undefined, inputs, 1024);
      spy.mockClear();
      const done = through(document(), 25000, first.state!, inputs, 1024);
      expect(done.executionStatus).toBe('ready');
      expect(done.result?.quality.passed).toBe(true);
      expect(spy.mock.calls.length).toBeGreaterThanOrEqual(24);
      expect(spy.mock.calls.length).toBeLessThan(40);
    } finally {
      spy.mockRestore();
    }
  });
  it('never skips a failed physical solve while the MCU sleeps', () => {
    const doc = document();
    const first = through(doc, 1000, undefined, inputs, 1024);
    const original = solver.solveRcCircuitWithHeldArduino;
    const spy = vi.spyOn(solver, 'solveRcCircuitWithHeldArduino').mockImplementation((...args) => {
      const result = original(...args);
      return { ...result, solved: false };
    });
    try {
      const done = advanceArduinoCircuitClock(doc, 25000, first.state!, {
        inputs,
        maxClockEvents: 1024,
      });
      expect(done.executionStatus).toBe('fault');
      expect(done.result).toBeNull();
      expect(done.state).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
  it('loads changed source immediately instead of skipping its pending setup as sleeping', () => {
    const doc = document();
    const first = through(doc, 1000, undefined, inputs, 1024);
    const replacement =
      'void setup(){pinMode(13,OUTPUT);digitalWrite(13,HIGH);}void loop(){delay(30);}';
    const changed = {
      ...doc,
      components: doc.components.map((component) =>
        component.id === 'uno'
          ? {
              ...component,
              stateProperties: { ...component.stateProperties, arduinoSource: replacement },
            }
          : component,
      ),
    };
    const done = through(changed, 2000, first.state!, inputs, 1024);
    expect(done.executionStatus).toBe('ready');
    expect(done.state!.boards[0]!.loadedSource).toBe(replacement);
    expect(runtime(done).outputVoltages.d13).toBe(5);
    expect(done.events.some((event) => event.kind === 'output-change')).toBe(true);
  });
  it('keeps an unsupported extra model fail-closed outside the narrow sleeping eligibility', () => {
    const doc = document();
    const done = through(
      {
        ...doc,
        components: [
          ...doc.components,
          { ...part('unknown', 'visual'), componentTypeId: 'unknown-component' },
        ],
      },
      25000,
      undefined,
      inputs,
    );
    expect(done.executionStatus).toBe('fault');
    expect(done.result).toBeNull();
    expect(done.state).toBeNull();
    expect(done.diagnostics[0]?.code).toBe('clocked_profile_unsupported');
  });
  it('Reset reproduces the complete initial canonical frame after button and Serial activity', () => {
    const doc = document();
    const initial = through(doc, 0, undefined, inputs);
    through(doc, 800000, undefined, inputs);
    expect(through(doc, 0, undefined, inputs)).toEqual(initial);
  });
});
