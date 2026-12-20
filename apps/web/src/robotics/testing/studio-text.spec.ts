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
      'print(sensors.distance_cm(9))',
      'print(sensors.distance_cm("missing"))',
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

describe('Studio command composition', () => {
  const sensors = {
    distance: () => 50,
    reflection: () => 100,
    mark: () => true,
    rpm: 100,
    input: { keys: new Set<string>() },
  };
  it('rounds only displayed ranges, keeping precision for decisions', () => {
    const values: string[] = [];
    const session = createLessonMachine(
      parseStudioText(
        'print(sensors.distance_cm("rear2"))\nif sensors.distance_cm(8) > 240.8:\n    motors.wheels(15, 20)\nwait(1)',
        false,
      ),
      { ...sensors, distance: () => 240.80000001, print: (value) => values.push(value) },
    );
    expect(session.step(0).leftRpm).toBe(15);
    expect(values).toEqual(['240.8']);
  });
  for (const cpp of [false, true]) {
    it('routes Studio named channels, key codes and motor readings ' + cpp, () => {
      const values: number[] = [];
      const names = ['front', 'left', 'right', 'rear', 'front2', 'left2', 'right2', 'rear2'];
      const src = cpp
        ? 'void setup(){ Serial.begin(9600); motors.begin(); sensors.begin(); if (input.keyPressed(Key::W) && input.keyPressed(Key::Digit7)) { wheels(40, 20); } ' +
          names
            .map(
              (name) =>
                'Serial.println(sensors.distanceCm(RangeSensor::' +
                name[0]!.toUpperCase() +
                name.slice(1) +
                '));',
            )
            .join(' ') +
          'Serial.println(sensors.motorAngle(Motor::Left)); Serial.println(sensors.motorTurns(Motor::Right)); wait(1); }'
        : 'if input.key_pressed("w") and input.key_pressed("7"):\n    wheels(40, 20)\n' +
          names.map((name) => 'print(sensors.distance_cm("' + name + '"))').join('\n') +
          '\nprint(sensors.motor_angle("left"))\nprint(sensors.motor_turns("right"))\nwait(1)';
      expect(
        extendedStudioText(
          cpp ? 'motors.begin(); sensors.begin();' : 'if sensors.distance_cm("rear") > 20:',
        ),
      ).toBe(true);
      expect(
        extendedStudioText(
          cpp ? 'sensors.motorPower(Motor::Right)' : 'sensors.motor_power("right")',
        ),
      ).toBe(true);
      const session = createLessonMachine(parseStudioText(src, cpp), {
        ...sensors,
        distance: (n = 1) => n * 5,
        input: { keys: new Set(['KeyW', 'Digit7']) },
        print: (val) => values.push(Number(val)),
      });
      expect(session.step(0)).toMatchObject({ leftRpm: 40, rightRpm: 20 });
      expect(values).toEqual([5, 10, 15, 20, 25, 30, 35, 40, 0, 0]);
    });
    it('restores caller variables after nested pauses, including return ' + cpp, () => {
      const code = cpp
        ? 'void inner(float seconds) { wait(seconds); return; } void outer(float seconds) { inner(0.1); wait(seconds); } void setup() { float seconds=1; outer(0.2); wait(seconds); }'
        : 'def inner(seconds):\n    wait(seconds)\n    return\ndef outer(seconds):\n    inner(0.1)\n    wait(seconds)\nseconds = 1\nouter(0.2)\nwait(seconds)';
      const run = createLessonMachine(parseStudioText(code, cpp), sensors);
      for (const delta of [0, 0.1, 0.19, 0.01, 0.99]) expect(run.step(delta).finished).toBe(false);
      expect(run.step(0.01).finished).toBe(true);
    });
    it('combines EV3 S3 hex comparisons with variables and the simulation clock ' + cpp, () => {
      const code = cpp
        ? 'int speed = 40; if (sensors.color() == "#ff0000" && millis() < 1000) { motors.wheels(speed, 0); } if (sensors.color() != "#ff0000") { motors.stop(); } wait(1);'
        : 'speed = 40\nif sensors.color() == "#ff0000" and millis() < 1000:\n    motors.wheels(speed, 0)\nif sensors.color() != "#ff0000":\n    motors.stop()\nwait(1)';
      for (const color of ['#FF0000', '#00ff00']) {
        const run = createLessonMachine(parseStudioText(code, cpp), {
          ...sensors,
          ev3Color: () => color,
        });
        expect(run.step(0).leftRpm).toBe(color === '#FF0000' ? 40 : 0);
      }
      expect(() => createLessonMachine(parseStudioText(code, cpp), sensors).step(0)).toThrow(/EV3/);
    });
  }
});
