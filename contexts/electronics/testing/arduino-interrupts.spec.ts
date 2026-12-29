import { describe, it, expect } from 'vitest';
import { enqueueArduinoSerialRx } from '../domain/arduino-serial-runtime.js';
import {
  advanceClockedArduinoRuntime,
  analyseArduinoProgramSyntax,
  arduinoRuntimeStateMatchesProgram,
  type ArduinoRuntimeState,
  type ArduinoTerminalVoltages,
} from '../domain/arduino-program-runtime.js';

function step(
  source: string,
  at: number,
  pins: ArduinoTerminalVoltages = {},
  last?: ArduinoRuntimeState,
  post = false,
) {
  const restored = last && JSON.parse(JSON.stringify(last));
  const result = advanceClockedArduinoRuntime(
    source,
    pins,
    at / 1000,
    restored,
    undefined,
    post ? { instructionBudget: 1, pulseInputSample: true } : {},
  );
  expect(result.diagnostics, source).toEqual([]);
  expect(result.executionStatus).toBe('ready');
  expect(arduinoRuntimeStateMatchesProgram(source, result.state)).toBe(true);
  return result.state;
}
const wrap = (body: string) =>
  'volatile unsigned long count=0;void tick(){ count++; } void setup(){' +
  body +
  '}void loop(){delay(100);}';

describe('Uno interrupt dispatch on the instruction clock', () => {
  it.each([
    ['RISING', 1, 1],
    ['FALLING', 0, 1],
    ['CHANGE', 1, 2],
  ] as const)(
    'detects %s once per matching transition while delay is still asleep',
    (mode, up, down) => {
      const source = wrap(
        'attachInterrupt(digitalPinToInterrupt(2),tick,' + mode + ');delay(10);count+=100;',
      );
      const start = step(source, 20, { d2: 0 });
      const edge = step(source, 40, { d2: 5 }, start);
      const high = step(source, 100, { d2: 5 }, edge);
      expect(high.variables.count).toBe(up);
      expect(high.resumeAtMs).toBe(start.resumeAtMs);
      const low = step(source, 200, { d2: 0 }, high);
      const done = step(source, 800, { d2: 0 }, low);
      expect(done.variables.count).toBe(down);
      expect(step(source, 10_010, { d2: 0 }, done).variables.count).toBe(100 + down);
      expect(start.interrupts!.external[0]!.high).toBe(false);
    },
  );

  it('coalesces multiple masked INT1 edges, then detaches the line', () => {
    const source = wrap(
      'noInterrupts();attachInterrupt(digitalPinToInterrupt(3),tick,CHANGE);delayMicroseconds(30);interrupts();delayMicroseconds(30);detachInterrupt(1);',
    );
    let state = step(source, 5);
    for (const [at, d3] of [
      [10, 5],
      [15, 0],
      [20, 5],
      [25, 0],
    ] as const) {
      state = step(source, at, { d3 }, state);
      expect(state.variables.count).toBe(0);
    }
    state = step(source, 80, {}, state);
    expect(state.interrupts!.external).toEqual([]);
    expect(step(source, 100, { d3: 5 }, state).variables.count).toBe(1);
  });

  it('repeats a held LOW and allows the foreground to detach it', () => {
    const source = wrap('attachInterrupt(0,tick,LOW);delayMicroseconds(50);detachInterrupt(0);');
    const first = step(source, 30, { d2: 0 });
    expect(first.variables.count).toBeGreaterThan(1);
    const released = step(source, 100, { d2: 0 }, first);
    expect(released.interrupts!.external).toEqual([]);
    expect(step(source, 1000, { d2: 0 }, released).variables).toEqual(released.variables);
  });

  it('records an edge after a GPIO commit without issuing a second instruction on the same tick', () => {
    const source = wrap('attachInterrupt(0,tick,RISING);delay(10);');
    const asleep = step(source, 10);
    const edge = step(source, 10, { d2: 5 }, asleep, true);
    expect(edge.activeFunction).toBeUndefined();
    expect(edge.resumeAtMs).toBe(0.011);
    expect(step(source, 20, { d2: 5 }, edge).variables.count).toBe(1);
  });

  it('restores a suspended helper and its locals through nested calls in the ISR', () => {
    const source = `volatile int count=0; int x=0;
      void nested(){count++;}
      void tick(){int z=6; nested(); count+=z;}
      void waitForPin(int a){int count=22; delay(2); x=a+count;}
      void setup(){attachInterrupt(digitalPinToInterrupt(2),tick,CHANGE);waitForPin(8);}
      void loop(){delay(100);}`;
    const initial = step(source, 9);
    const active = step(source, 20, { d2: 5 }, initial);
    expect(active.activeFunction).toBe('tick');
    const nested = step(source, 22, { d2: 5 }, active);
    expect(nested.activeFunction).toBe('nested');
    const asleep = step(source, 30, { d2: 5 }, nested);
    expect(asleep.activeFunction).toBe('waitForPin');
    expect(asleep.resumeAtMs).toBe(initial.resumeAtMs);
    expect(step(source, 2010, { d2: 5 }, asleep).variables).toEqual({ count: 7, x: 30 });
  });

  it('uses the original Timer1 period across a JSON checkpoint, stop, restart and detach', () => {
    const source =
      '#include <TimerOne.h>\n' +
      wrap(
        'Timer1.initialize(10);Timer1.attachInterrupt(tick);delayMicroseconds(35);Timer1.stop();delayMicroseconds(35);Timer1.start();delayMicroseconds(22);Timer1.detachInterrupt();delay(100);',
      );
    const pending = step(source, 5);
    expect(pending.resumeAtMs).toBe(0.01);
    const inside = step(source, 10, {}, pending);
    expect(inside.activeFunction).toBe('tick');
    const stopped = step(source, 45, {}, inside);
    expect(stopped.variables.count).toBe(3);
    expect(stopped.interrupts!.timer!.next).toBeNull();
    const restarted = step(source, 95, {}, stopped);
    expect(restarted.variables.count).toBe(4);
    const end = step(source, 400, {}, restarted);
    expect(end.variables.count).toBe(5);
    expect(end).toEqual(step(source, 400));
  });

  const waitingSerial =
    'int x=0;void tick(){x++;} void setup(){Serial.begin(9600);Serial.setTimeout(2);Timer1.attachInterrupt(tick,10); Serial.println(Serial.parseInt());}void loop(){delay(100);}';

  it('continues servicing Timer1 while Serial waits, including an ISR spanning the timeout', () => {
    const reading = step(waitingSerial, 1000);
    expect(reading.variables.x).toBe(99);
    expect(reading.serial!.wait!.deadlineMicroseconds).toBe(2003);
    const inside = step(waitingSerial, 2003, {}, reading);
    expect(inside.activeFunction).toBe('tick');
    const returning = step(waitingSerial, 2004, {}, inside);
    expect(returning.serial!.tx).toEqual([]);
    const done = step(waitingSerial, 2010, {}, returning);
    expect(done.variables.x).toBe(200);
    expect(done.serial!.tx.map((entry) => entry.text)).toEqual(['0\n']);
    expect(done.serial!.wait).toBeUndefined();
    expect(done).toEqual(step(waitingSerial, 2010));
  });

  it.each([
    [8, '42'],
    [13, '42'],
    [2003, '42'],
    [2004, '0'],
  ] as const)(
    'handles serial RX at %i us before, during and after an interrupt',
    (at, expected) => {
      const state = step(waitingSerial, at - 1);
      const serial = enqueueArduinoSerialRx(state.serial!, at, '42!');
      const arrived = step(waitingSerial, at, {}, { ...state, serial });
      const done = step(waitingSerial, at + 10, {}, arrived);
      expect(done.serial!.tx.map((entry) => entry.text)).toEqual([expected + '\n']);
      expect(done.serial!.wait).toBeUndefined();
      expect(done.serial!.rx?.length).toBe(expected === '42' ? 1 : 3);
    },
  );

  it('keeps Timer1 running during pulseIn and consumes a timed-out measurement once', () => {
    const source =
      'int x=0;int y=-1;void tick(){x++;}void setup(){Timer1.attachInterrupt(tick,10);y=pulseIn(4,HIGH,2000);}void loop(){delay(100);}';
    const inside = step(source, 1000);
    expect(inside.activeFunction).toBe('tick');
    expect(inside.variables).toEqual({ x: 99, y: -1 });
    const done = step(source, 2010, {}, inside);
    expect(done.variables).toEqual({ x: 200, y: 0 });
    expect(done.pulseWait).toBeUndefined();
    expect(done).toEqual(step(source, 2010));
  });

  it('captures both edges inside a nested ISR and resumes the local expression without repeating a++', () => {
    const source =
      'int x=0; int a=1; int y=0; void nested(){x++;} void tick(){nested();} void waitForPin(int pin){int local=5; y=local + a++ + pulseIn(pin,HIGH,2000);} void setup(){Timer1.attachInterrupt(tick,10);waitForPin(4);} void loop(){delay(100);}';
    const interrupt = step(source, 10);
    const rising = step(source, 11, { d4: 5 }, interrupt, true);
    const falling = step(source, 12, { d4: 0 }, rising, true);
    expect(falling.activeFunction).toBe('nested');
    expect(falling.pulseWait!.completedAtUs).toBe(12);
    expect(rising.pulseWait!.completedAtUs).toBeUndefined();
    const forged = JSON.parse(JSON.stringify(falling));
    forged.pulseWait.completedAtUs = 13;
    expect(arduinoRuntimeStateMatchesProgram(source, forged)).toBe(false);
    const done = step(source, 18, {}, falling);
    expect(done.variables).toEqual({ a: 2, x: 1, y: 7 });
    expect(done.pendingEvaluation).toBeUndefined();
  });

  it('keeps masked timer ticks bounded, resumes on phase, and rejects fabricated callbacks', () => {
    const source = wrap(
      'noInterrupts(); Timer1.attachInterrupt(tick,10);delayMicroseconds(1000);interrupts();delay(100);',
    );
    const masked = step(source, 990);
    expect(masked.variables.count).toBe(0);
    const active = step(source, 1008, {}, masked);
    expect(active.variables.count).toBe(1);
    expect(active.resumeAtMs).toBe(1.011);
    const forged = JSON.parse(JSON.stringify(active));
    forged.interrupts.timer.handler = 'missing';
    expect(arduinoRuntimeStateMatchesProgram(source, forged)).toBe(false);
    forged.interrupts.timer.handler = 'tick';
    forged.interrupts.timer.period = 0;
    expect(arduinoRuntimeStateMatchesProgram(source, forged)).toBe(false);
  });

  it.each([
    'void setup(){attachInterrupt(0,missing,RISING);}',
    'void tick(int a){} void setup(){Timer1.attachInterrupt(tick);}',
    'void inner(){delay(1);}void tick(){inner();}void setup(){attachInterrupt(1,tick,LOW);}',
    'void tick(){int t=pulseIn(4,HIGH);} void setup(){Timer1.attachInterrupt(tick);}',
    'void setup(){Timer1.stop(5);}',
  ])('rejects invalid interrupt syntax and blocking handlers: %s', (source) => {
    expect(analyseArduinoProgramSyntax(source)).not.toHaveLength(0);
  });

  it.each([
    'attachInterrupt(digitalPinToInterrupt(4),tick,CHANGE);',
    'Timer1.initialize(0);',
    'attachInterrupt(1,tick,4);',
  ])('faults invalid arguments: %s', (body) => {
    expect(advanceClockedArduinoRuntime(wrap(body), {}, 0.01).executionStatus).toBe('fault');
  });
});
