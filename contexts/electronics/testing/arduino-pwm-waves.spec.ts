import { describe, expect, it } from 'vitest';
import { analyseCircuit } from '../domain/simulation.js';
import {
  advanceArduinoCircuitClock,
  type ArduinoCircuitClockAdvance,
  type ArduinoCircuitClockState,
  type ArduinoCircuitInputEvent,
} from '../domain/arduino-circuit-scheduler.js';
import {
  parseElectronicsDocument,
  type ElectronicsDocument,
  type SchematicComponent,
} from '../domain/document.js';

function board(id: string, source: string): SchematicComponent {
  return {
    id,
    kind: 'visual',
    value: 5,
    position: { x: 0, y: 0 },
    componentTypeId: 'arduino-uno',
    pinIds: [
      ...Array.from({ length: 14 }, (_, i) => 'd' + i),
      'a0',
      'power-5v',
      'power-3v3',
      'power-gnd-1',
    ],
    stateProperties: { arduinoSource: source },
  };
}
function part(id: string, kind: SchematicComponent['kind'], value = 1000): SchematicComponent {
  return { id, kind, value, position: { x: 0, y: 0 } };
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

const feedback = (source: string, pin = 9) =>
  circuit(
    [board('uno', source), part('r', 'resistor', 10000)],
    [
      ['uno', 'd' + pin, 'uno', 'd2'],
      ['uno', 'd2', 'r', 'a'],
      ['r', 'b', 'uno', 'power-gnd-1'],
    ],
  );
function checked(result: ArduinoCircuitClockAdvance) {
  expect(result.diagnostics).toEqual([]);
  expect(result.executionStatus).toBe('ready');
  expect(result.result!.quality.passed).toBe(true);
  return result.state!.boards[0]!.runtime;
}
function level(result: ArduinoCircuitClockAdvance, pin: string) {
  checked(result);
  return result.result!.components.find((c) => c.componentId === 'uno')!.terminalVoltages[pin]!;
}
function filteredPwm(duty: number, before = '') {
  const uno = board(
    'uno',
    `void setup(){${before}analogWrite(5,${duty});}void loop(){delay(100);}`,
  );
  const cap: SchematicComponent = {
    ...part('cap', 'visual', 100),
    componentTypeId: 'electrolytic-capacitor',
    pinIds: ['positive', 'negative'],
    stateProperties: { initialVoltageVolt: 0, voltageRatingVolt: 25 },
  };
  return circuit(
    [uno, part('r', 'resistor', 1000), cap],
    [
      ['uno', 'd5', 'r', 'a'],
      ['r', 'b', 'cap', 'positive'],
      ['cap', 'negative', 'uno', 'power-gnd-1'],
      ['cap', 'positive', 'uno', 'a0'],
    ],
  );
}
describe('direct PWM transient analysis', () => {
  it.each([
    ['CHANGE', 5],
    ['FALLING', 3],
    ['RISING', 2],
  ] as const)(
    'delivers %s while the foreground sleeps, independently of display frames',
    (mode, count) => {
      const doc =
        feedback(`volatile int count=0;void tick(){count++;if(count>=3)digitalWrite(13,HIGH);}
      void setup(){pinMode(13,OUTPUT);analogWrite(9,128);attachInterrupt(0,tick,${mode});delay(50);}
      void loop(){delay(100);}`);
      const live = checked(through(doc, 5400));
      expect(live.variables.count).toBe(count);
      const full = analyseCircuit(doc, { simulationTimeMs: 5.4 });
      let resumed: ReturnType<typeof analyseCircuit> | undefined;
      for (const simulationTimeMs of [0.2, 1.2, 2.4, 3.8, 4.8, 5.4]) {
        resumed = analyseCircuit(doc, {
          simulationTimeMs,
          ...(resumed
            ? JSON.parse(
                JSON.stringify({
                  controllerState: resumed.controllerState,
                  transientState: resumed.transientState,
                }),
              )
            : {}),
        });
      }
      for (const result of [full, resumed!]) {
        expect(result.solved).toBe(true);
        expect(result.quality.passed).toBe(true);
        expect(result.controllerState!.boards[0]!.runtime.variables.count).toBe(count);
        expect(
          result.components.find((c) => c.componentId === 'uno')!.terminalVoltages.d13,
        ).toBeCloseTo(count >= 3 ? 5 : 0, 6);
      }
    },
  );
  it.each([5, 9])(
    'keeps bounded carrier steps separate from ordinary steps on D%i',
    (pin) => {
      const doc =
        pin === 5
          ? filteredPwm(128)
          : feedback('void setup(){analogWrite(9,128);}void loop(){delay(100);}');
      const simulationTimeMs = pin === 5 ? 1500 : 2500;
      const full = analyseCircuit(doc, { simulationTimeMs });
      expect(full.solved).toBe(true);
      expect(full.quality.passed).toBe(true);
      expect(full.transientState?.simulationTimeMs).toBe(simulationTimeMs);
      expect(full.transientAnalysis!.acceptedSteps).toBeLessThanOrEqual(8192);
      if (pin === 5) expect(full.transientState!.capacitors[0]!.voltageVolt).toBeCloseTo(2.5, 1);
      else
        expect(
          full.components.find((c) => c.componentId === 'uno')!.terminalVoltages.d2,
        ).toBeGreaterThan(4.9);
    },
    20000,
  );
  it.each([1, 10, 128, 254])(
    'brackets every D5 pulse with duty %i/255, including partial windows',
    (duty) => {
      const doc = filteredPwm(duty);
      const live = through(doc, 50000);
      checked(live);
      const full = analyseCircuit(doc, { simulationTimeMs: 50 });
      expect(full.quality.passed).toBe(true);
      const at25 = analyseCircuit(doc, { simulationTimeMs: 25 });
      const restored = analyseCircuit(doc, {
        simulationTimeMs: 50,
        ...JSON.parse(
          JSON.stringify({
            transientState: at25.transientState,
            controllerState: at25.controllerState,
          }),
        ),
      });
      expect(restored.quality.passed).toBe(true);
      const voltage = full.transientState!.capacitors[0]!.voltageVolt;
      expect(voltage).toBeCloseTo(live.result!.transientState!.capacitors[0]!.voltageVolt, 4);
      expect(restored.transientState!.capacitors[0]!.voltageVolt).toBeCloseTo(voltage, 8);
      if (duty === 10) expect(voltage).toBeCloseTo(0.076214, 5);
      // Exactly 49 periods have elapsed. Charge persists, while the pin is HIGH again.
      expect(
        full.components.find((c) => c.componentId === 'uno')!.terminalVoltages.d5,
      ).toBeGreaterThan(4.9);
    },
  );
  it('does not charge retroactively when setup enables PWM after delay', () => {
    const doc = filteredPwm(10, 'delay(25);');
    const start = analyseCircuit(doc, { simulationTimeMs: 25 });
    expect(start.quality.passed).toBe(true);
    expect(start.transientState!.capacitors[0]!.voltageVolt).toBeCloseTo(0, 8);
    const final = analyseCircuit(doc, { simulationTimeMs: 50 });
    expect(final.quality.passed).toBe(true);
    const live = through(doc, 50000);
    checked(live);
    expect(final.transientState!.capacitors[0]!.voltageVolt).toBeCloseTo(
      live.result!.transientState!.capacitors[0]!.voltageVolt,
      4,
    );
  });
  it('keeps the previous level up to the exact 40 µs falling edge', () => {
    const doc = filteredPwm(10);
    for (const [t, high] of [
      [0.0399, true],
      [0.04, false],
    ] as const) {
      const frame = analyseCircuit(doc, { simulationTimeMs: t });
      expect(frame.quality.passed).toBe(true);
      expect(
        frame.components.find((c) => c.componentId === 'uno')!.terminalVoltages.d5! > 2.5,
      ).toBe(high);
    }
  });
});

describe('Uno pins on the common electrical clock', () => {
  it('resolves both phases of the 10 ms PWM benchmark rather than its duty mean', () => {
    const doc = circuit(
      [
        board('uno', 'void setup(){pinMode(3,OUTPUT);analogWrite(3,128);}void loop(){delay(10);}'),
        part('load', 'resistor', 1000),
      ],
      [
        ['uno', 'd3', 'load', 'a'],
        ['load', 'b', 'uno', 'power-gnd-1'],
      ],
    );
    // 490 Hz: phases 0.165 and 0.9. The 10 Ω pin drives a 1 kΩ load.
    for (const [simulationTimeMs, current] of [
      [8.5, 5 / 1010],
      [10, 0],
    ] as const) {
      const frame = analyseCircuit(doc, { simulationTimeMs });
      expect(frame.quality.passed).toBe(true);
      expect(frame.components.find((c) => c.componentId === 'load')!.current).toBeCloseTo(
        current,
        10,
      );
      expect(
        frame.components.find((c) => c.componentId === 'uno')!.terminalVoltages.d3,
      ).toBeCloseTo(current * 1000, 7);
    }
  });
  it.each([3, 5, 6, 9, 10, 11])(
    'drives a loaded D%i HIGH then LOW on its actual duty boundary',
    (pin) => {
      const doc = feedback(`void setup(){analogWrite(${pin},128);} void loop(){delay(100);}`, pin);
      const frequency = pin === 5 || pin === 6 ? 980 : 490;
      const edge = Math.round((1e6 * 128) / (255 * frequency));
      const before = through(doc, edge - 1);
      expect(level(before, 'd2')).toBeGreaterThan(4.9);
      const after = through(doc, edge, JSON.parse(JSON.stringify(before.state)));
      expect(level(after, 'd2')).toBeLessThan(0.01);
      expect(level(through(doc, Math.round(1e6 / frequency), after.state!), 'd2')).toBeGreaterThan(
        4.9,
      );
    },
  );
  it.each([
    [9, 0, 0],
    [9, 255, 1],
    [8, 127, 0],
    [8, 128, 1],
  ])('keeps D%i at a static level for %i', (pin, duty, high) => {
    const doc = feedback(
      `void setup(){analogWrite(${pin},${duty});} void loop(){delay(100);}`,
      pin,
    );
    for (const time of [80, 1400, 3000, 3500])
      expect(Number(level(through(doc, time), 'd2') > 2.5)).toBe(high);
  });
  it.each([100, 2400, 2500])(
    'does not sample an unrelated IRQ pin as a pulse edge at UI horizon %i',
    (t) => {
      const doc = feedback(`unsigned long width=0; volatile int count=0; void tick(){count++;}
      void setup(){pinMode(3,INPUT_PULLUP);attachInterrupt(1,tick,CHANGE);analogWrite(9,128);
      width=pulseIn(2,HIGH,5000);delay(50);}void loop(){delay(100);}`);
      const continuous = checked(through(doc, 5400));
      const first = through(doc, t);
      checked(first);
      const resumed = checked(through(doc, 5400, JSON.parse(JSON.stringify(first.state))));
      expect(resumed.variables).toEqual(continuous.variables);
      expect(resumed.variables.width).toBe(1024);
    },
  );
  it('lets pulseIn measure the loaded output even with a comment before the argument list', () => {
    const doc = feedback(
      `unsigned long width=0;void setup(){analogWrite/*Uno*/(9,128);width=pulseIn(2,HIGH,5000);}void loop(){delay(100);}`,
    );
    expect(checked(through(doc, 5200, undefined, [], 1)).variables.width).toBe(1024);
  });
  it.each([
    ['HIGH', 1024],
    ['LOW', 1017],
  ] as const)(
    'measures a %s pulse through D9 to D2 without a separate interrupt handler',
    (level, expected) => {
      const doc = feedback(
        `unsigned long width=0;void setup(){analogWrite(9,128);width=pulseIn(2,${level},5000);}void loop(){delay(100);}`,
      );
      const full = analyseCircuit(doc, { simulationTimeMs: 5.2 });
      const mid = analyseCircuit(doc, { simulationTimeMs: 1.2 });
      const restored = analyseCircuit(doc, {
        simulationTimeMs: 5.2,
        ...JSON.parse(
          JSON.stringify({
            controllerState: mid.controllerState,
            transientState: mid.transientState,
          }),
        ),
      });
      expect(checked(through(doc, 5200)).variables.width).toBe(expected);
      for (const result of [full, restored]) {
        expect(result.solved).toBe(true);
        expect(result.quality.passed).toBe(true);
        expect(result.controllerState!.boards[0]!.runtime.variables.width).toBe(expected);
      }
    },
  );
  it('integrates LED on and off intervals at the same boundaries across JSON pauses', () => {
    const doc = circuit(
      [
        board('uno', 'void setup(){analogWrite(9,128);}void loop(){delay(100);}'),
        part('r', 'resistor', 330),
        part('led', 'led', 2),
      ],
      [
        ['uno', 'd9', 'r', 'a'],
        ['r', 'b', 'led', 'a'],
        ['led', 'b', 'uno', 'power-gnd-1'],
      ],
    );
    const high = through(doc, 200);
    checked(high);
    expect(high.result!.components.find((c) => c.componentId === 'led')!.current).toBeGreaterThan(
      0.005,
    );
    const low = through(doc, 1500, JSON.parse(JSON.stringify(high.state)));
    checked(low);
    expect(
      Math.abs(low.result!.components.find((c) => c.componentId === 'led')!.current),
    ).toBeLessThan(0.00001);
    const paused = through(doc, 4200, JSON.parse(JSON.stringify(low.state)));
    checked(paused);
    expect(paused.state!.physicalState).toEqual(through(doc, 4200).state!.physicalState);
  });
  it.each([
    ['digitalWrite(9,HIGH)', 1],
    ['analogWrite(9,128)', 4],
  ])('does not inject edges between UI frames with %s', (write, count) => {
    const doc = feedback(
      `volatile int count=0; void tick(){count++;} void setup(){pinMode(9,OUTPUT);attachInterrupt(0,tick,CHANGE);${write};delay(50);}void loop(){delay(100);}`,
    );
    const continuous = checked(through(doc, 3600));
    expect(continuous.variables.count).toBe(count);
    let snap: ArduinoCircuitClockState | undefined;
    for (const time of [5, 10, 20, 800, 1500, 2600, 3600]) {
      const current = through(doc, time, snap);
      checked(current);
      snap = JSON.parse(JSON.stringify(current.state));
    }
    expect(snap!.boards[0]!.runtime.variables).toEqual(continuous.variables);
  });
  it.each([
    ['RISING', 5],
    ['CHANGE', 10],
  ])('wakes on square generator %s edges during delay', (mode, count) => {
    const doc = circuit(
      [
        board(
          'uno',
          `volatile int count=0;void tick(){count++;} void setup(){attachInterrupt(0,tick,${mode});delay(50);}void loop(){delay(100);}`,
        ),
        {
          ...part('gen', 'source', 1000),
          componentTypeId: 'signal-generator',
          pinIds: ['signal', 'ground'],
          stateProperties: {
            waveform: 'square',
            frequencyHz: 1000,
            amplitudeVpp: 5,
            dcOffsetVolt: 2.5,
            outputEnabled: true,
          },
        },
      ],
      [
        ['gen', 'signal', 'uno', 'd2'],
        ['gen', 'ground', 'uno', 'power-gnd-1'],
      ],
    );
    expect(checked(through(doc, 5200, undefined, [], 2)).variables.count).toBe(count);
  });
  it('wakes Serial on two RX boundaries and applies received PWM duty without waiting for the timeout', () => {
    const doc = feedback(
      `int duty=0;void setup(){Serial.begin(9600);Serial.setTimeout(100);duty=Serial.parseInt();analogWrite(9,duty);Serial.println(duty);}void loop(){delay(100);}`,
    );
    const inputs: ArduinoCircuitInputEvent[] = [
      { atMicroseconds: 300, componentId: 'uno', property: 'serialRx', value: '12' },
      { atMicroseconds: 400, componentId: 'uno', property: 'serialRx', value: '8\n' },
    ];
    const high = through(doc, 600, undefined, inputs, 1);
    expect(checked(high).variables.duty).toBe(128);
    expect(level(high, 'd2')).toBeGreaterThan(4.9);
    expect(level(through(doc, 1500, high.state!, inputs), 'd2')).toBeLessThan(0.01);
  });
});
