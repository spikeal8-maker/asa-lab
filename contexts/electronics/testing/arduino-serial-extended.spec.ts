import { describe, expect, it } from 'vitest';
import {
  advanceClockedArduinoRuntime,
  arduinoRuntimeStateMatchesProgram,
  type ArduinoRuntimeState,
} from '../domain/arduino-program-runtime.js';
import { enqueueArduinoSerialRx } from '../domain/arduino-serial-runtime.js';

const sketch = (body: string) =>
  'void setup(){ Serial.begin(9600); ' + body + ' } void loop(){ delay(500); }';
const output = (state: ArduinoRuntimeState) => state.serial!.tx.map((entry) => entry.text).join('');
function step(source: string, timeMs: number, previous?: ArduinoRuntimeState) {
  const snapshot = previous && JSON.parse(JSON.stringify(previous));
  if (snapshot) expect(arduinoRuntimeStateMatchesProgram(source, snapshot)).toBe(true);
  const result = advanceClockedArduinoRuntime(source, {}, timeMs, snapshot);
  expect(result.diagnostics).toEqual([]);
  expect(result.executionStatus).toBe('ready');
  expect(arduinoRuntimeStateMatchesProgram(source, result.state)).toBe(true);
  return result.state;
}
function receive(state: ArduinoRuntimeState, at: number, text: string) {
  return { ...state, serial: enqueueArduinoSerialRx(state.serial!, at, text) };
}

it('does not expose scheduled RX bytes to non-blocking calls before arrival', () => {
  const source = sketch(
    'delayMicroseconds(30);Serial.print(Serial.available());Serial.print(Serial.peek());Serial.print(Serial.read());delay(1);Serial.print(Serial.read());',
  );
  const first = step(source, 0.01);
  const queued = { ...first, serial: enqueueArduinoSerialRx(first.serial!, 500, '3') };
  const early = step(source, 0.1, queued);
  expect(output(early)).toBe('0-1-1');
  expect(output(step(source, 2, early))).toBe('0-1-151');
});
describe('Arduino Serial stream in virtual time', () => {
  it('prints numeric formats, byte values and the actual UTF-8 byte count', () => {
    const source = sketch(
      'Serial.print(255,HEX); Serial.print(-1,HEX); Serial.println(22,DEC);' +
        'Serial.println(10,OCT); Serial.println(9,BIN); Serial.println(3.125,2);' +
        'Serial.write(65); int n=Serial.write("Я"); Serial.println(n);',
    );
    expect(output(step(source, 1))).toBe('FFFFFFFFFF22\n12\n1001\n3.13\nAЯ2\n');
  });

  it('wakes on the terminator, preserves following bytes and peeks without consuming', () => {
    const source = sketch(
      "Serial.setTimeout(20); String s=Serial.readStringUntil('\\n'); Serial.println(s);" +
        'Serial.println(Serial.peek()); Serial.println(Serial.available()); Serial.println(Serial.read());',
    );
    const wait = step(source, 1);
    expect(wait.serial?.wait?.method).toBe('readStringUntil');
    const partial = step(source, 4, receive(wait, 3000, 'Я'));
    expect(partial.resumeAtMs).toBe(23);
    expect(output(partial)).toBe('');
    const complete = step(source, 9, receive(partial, 8000, '!\nZ'));
    expect(output(complete)).toBe('Я!\n90\n1\n90\n');
    expect(complete.serial?.tx[0]?.atMicroseconds).toBe(8001);
    expect(complete.serial?.rx).toEqual([]);
    expect(complete.serial?.wait).toBeUndefined();
  });

  it('renews the timeout for every byte and does not replay preceding reads', () => {
    const source = sketch(
      'Serial.setTimeout(10); delayMicroseconds(20);' +
        'Serial.println(String(char(Serial.read()))+Serial.readString());',
    );
    const start = step(source, 0.01);
    const first = step(source, 1, receive(start, 15, 'AB'));
    const second = step(source, 11, receive(first, 9000, 'C'));
    expect(second.resumeAtMs).toBe(19);
    expect(output(step(source, 18.999, second))).toBe('');
    const end = step(source, 19, second);
    expect(output(end)).toBe('ABC\n');
    expect(end.serial?.tx[0]?.atMicroseconds).toBe(19_000);
    expect(end.pendingEvaluation).toBeUndefined();
  });

  it('parses split numbers and retains the trailing separator across checkpoints', () => {
    const source = sketch(
      'Serial.setTimeout(5); Serial.println(Serial.parseInt());' +
        'Serial.println(Serial.parseFloat(),3); Serial.write(Serial.read());',
    );
    const waiting = step(source, 1);
    const first = step(source, 3, receive(waiting, 2000, 'text -12'));
    const second = step(source, 7, receive(first, 6000, '3;-.2'));
    expect(output(second)).toBe('-123\n');
    expect(output(step(source, 10, receive(second, 9000, '5#')))).toBe('-123\n-0.250\n#');
  });

  it('handles timeout zero, closes RX without erasing TX and permits reopening', () => {
    const source = sketch(
      'Serial.setTimeout(0); Serial.println(Serial.readString()); Serial.println(Serial.peek());' +
        'Serial.end(); Serial.print("lost"); Serial.begin(19200); Serial.println(Serial.parseInt());',
    );
    const end = step(source, 1);
    expect(output(end)).toBe('\n-1\n0\n');
    expect(end.serial?.baudRate).toBe(19200);
    expect(end.serial?.wait).toBeUndefined();
  });

  it('rejects malformed or oversized stream state and cannot grow past the String limit', () => {
    const source = sketch('Serial.println(Serial.readString());');
    let waiting = step(source, 1);
    for (const patch of [
      { deadlineMicroseconds: -1 },
      { bytes: 'a'.repeat(1025) },
      { method: 'unsupported' },
    ]) {
      const bad = JSON.parse(JSON.stringify(waiting));
      Object.assign(bad.serial.wait, patch);
      expect(arduinoRuntimeStateMatchesProgram(source, bad)).toBe(false);
    }
    for (let i = 2; i <= 5; i++)
      waiting = step(source, i, receive(waiting, i * 1000, 'a'.repeat(256)));
    expect(waiting.serial?.wait?.bytes).toHaveLength(1024);
    const result = advanceClockedArduinoRuntime(source, {}, 7, receive(waiting, 6000, 'x'));
    expect(result.executionStatus).toBe('fault');
    expect(result.diagnostics[0]?.code).toBe('arithmetic_error');
  });

  it.each([
    'Serial.peek(1)',
    'Serial.readStringUntil()',
    'Serial.print(3,1)',
    'Serial.print("text",HEX)',
    'Serial.print(3.125,10)',
    'Serial.setTimeout(-1)',
    'Serial.write()',
    'Serial.end(5)',
  ])('rejects invalid arguments in %s', (body) => {
    expect(advanceClockedArduinoRuntime(sketch(body + ';'), {}, 2).executionStatus).toBe('fault');
  });
});
