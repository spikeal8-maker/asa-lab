import { describe, it, expect } from 'vitest';
import { createLessonMachine } from '@asa-lab/robotics/document';
import { studioTemplates, insertStudioCommand } from '../studio-command-library';
import { parseStudioText, extendedStudioText } from '../studio-text';
import { parseArmText } from '../studio-arm-text';

describe('Studio v29 command cards', () => {
  for (const cpp of [false, true]) {
    const wrap = (s: string) =>
      cpp
        ? 'void setup() {\n' + s + '\n}\nvoid loop() {}'
        : 'def setup():\n    ' + s.replaceAll('\n', '\n    ');
    it('compiles every ' + (cpp ? 'C++' : 'Python') + ' snippet in its destination', () => {
      for (const model of ['user', 'ev3', 'arm', 'round']) {
        for (const [code] of studioTemplates(cpp, model, 2, model === 'arm')) {
          const base = wrap(cpp ? 'wait(0.01);' : 'wait(0.01)');
          const source = insertStudioCommand(base, cpp, code, 0, 0).text;
          expect(
            () => (model === 'arm' ? parseArmText(source, cpp) : parseStudioText(source, cpp)),
            code,
          ).not.toThrow();
        }
      }
    });
    it('evaluates user-defined commands without permitting recursion ' + cpp, () => {
      const s = cpp
        ? 'void pause_for(float seconds) { wait(seconds); }\nvoid setup(){pause_for(0.2);}'
        : 'def pause_for(seconds):\n    wait(seconds)\npause_for(0.2)';
      const machine = createLessonMachine(parseStudioText(s, cpp), {
        distance: () => 1,
        reflection: () => 0,
        mark: () => false,
        rpm: 100,
        input: { keys: new Set() },
      });
      expect(machine.step(0).finished).toBe(false);
      expect(machine.step(0.1).finished).toBe(false);
      expect(machine.step(0.1).finished).toBe(true);
    });
    it('reads D2 and D3 independently and executes loops on the simulation clock ' + cpp, () => {
      const values: number[] = [];
      const ws = parseStudioText(
        wrap(
          cpp
            ? 'for (int i = 0; i < 5; i++) { if (i == 1) { continue; } if (i >= 3) { break; } Serial.println(sensors.distanceCm(2)); } motors.wheels(min(sensors.distanceCm(3),60), 20); wait(1);'
            : 'for i in range(5):\n    if i == 1:\n        continue\n    if i >= 3:\n        break\n    print(sensors.distance_cm(2))\nmotors.wheels(min(sensors.distance_cm(3), 60), 20)\nwait(1)',
        ),
        cpp,
      );
      const machine = createLessonMachine(ws, {
        distance: (n = 1) => n * 15,
        reflection: () => 0,
        mark: () => false,
        rpm: 100,
        input: { keys: new Set() },
        print: (t) => values.push(Number(t)),
      });
      machine.step(0);
      machine.step(0.01);
      machine.step(0.01);
      expect(machine.step(0.01)).toMatchObject({ leftRpm: 45, rightRpm: 20, finished: false });
      expect(values).toEqual([30, 30]);
    });
  }
  it('rejects missing braces, unbounded recursion, invalid sockets and unknown calls', () => {
    for (const invalid of [
      'def f():\n    f()\nf()',
      'print(sensors.distance_cm(4))',
      'print(unknown())',
      'break',
      'while True:\nwait(0.1)',
    ])
      expect(() => parseStudioText(invalid, false)).toThrow();
    expect(() => parseStudioText('void loop() { wait(0.2);', true)).toThrow();
    expect(extendedStudioText('if sensors.distance_cm() > 60:\n    motors.stop() # print(1)')).toBe(
      false,
    );
  });
});
