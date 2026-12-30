import { describe, expect, it } from 'vitest';
import {
  createLessonMachine,
  createStudioBlockWorkspace,
  parseStudioBlockWorkspace,
} from '@asa-lab/robotics/document';
import { parseStudioProgram, parseStudioText } from '../studio-text';

const tick = 0.005;
const sensors = {
  input: { keys: new Set<string>() },
  distance: () => 10,
  reflection: () => 500,
  mark: () => false,
  rpm: 100,
};
function lesson(source: string, cpp = false) {
  const output: string[] = [];
  const { workspace, holdOutputs } = parseStudioProgram(source, cpp);
  const machine = createLessonMachine(workspace, {
    ...sensors,
    holdOutputs,
    print: (text) => output.push(text),
  });
  return { ...machine, output };
}

describe('Studio lesson clock', () => {
  it.each([
    ['Python', 'drive(40)\nfor i in range(4):\n    wait(1)\nstop()\nshow(millis())'],
    ['C++', 'drive(40); repeat(4) { wait(1); } stop(); show(millis());'],
    ['C++', 'drive(40); for (int i=0; i<4; i++) { wait(1); } stop(); show(millis());'],
  ])('stops at exactly four seconds in %s with 5 ms model samples', (language, source) => {
    const run = lesson(source, language === 'C++');
    expect(run.step(0)).toMatchObject({ leftRpm: 40, rightRpm: 40 });
    for (let i = 1; i < 799; i++) run.step(tick);
    expect(run.step(tick)).toMatchObject({ leftRpm: 40, rightRpm: 40, finished: false });
    expect(run.output).toEqual([]);
    expect(run.step(tick)).toMatchObject({ leftRpm: 0, rightRpm: 0, finished: true });
    expect(run.output).toEqual(['4000']);
  });
  it('uses the same deadline for counted blocks with inclusive bounds', () => {
    const workspace = createStudioBlockWorkspace();
    const number = (VALUE: number) => ({ shadow: { type: 'asa_number', fields: { VALUE } } });
    workspace.blocks.blocks[0]!.inputs = {
      DO: {
        block: {
          type: 'lesson_for',
          fields: { NAME: 'i', DIRECTION: 'DOWN' },
          inputs: {
            FROM: number(4),
            TO: number(1),
            DO: {
              block: {
                type: 'asa_wait',
                fields: { UNIT: 'MILLISECONDS' },
                inputs: { TIME: number(3) },
              },
            },
          },
        },
      },
    };
    const run = createLessonMachine(parseStudioBlockWorkspace(workspace), sensors);
    expect(run.step(0).finished).toBe(false);
    expect(run.step(0.011999).finished).toBe(false);
    expect(run.step(0.000001).finished).toBe(true);
  });
  it('reports sub-tick deadlines and catches up without advancing the physical clock twice', () => {
    const run = lesson(
      'wait(0)\nshow(millis())\nus(500)\nshow(micros())\nshow(millis())\nms(2)\nshow(micros())\nms(3)\nshow(micros())',
    );
    expect(run.step(0).finished).toBe(false);
    expect(run.output).toEqual(['0']);
    expect(run.step(tick).finished).toBe(false);
    expect(run.output).toEqual(['0', '500', '0', '2500']);
    expect(run.step(tick).finished).toBe(true);
    expect(run.output).toEqual(['0', '500', '0', '2500', '5500']);
  });
  it('counts completed waits rather than frames across loops, continue and calls', () => {
    const run = lesson(
      'void pause_for(float t) { wait(t); return; show(999); }\n' +
        'int i = 0; do { i++; pause_for(0.002); } while(i < 2);\n' +
        'while(i < 5) { i++; ms(2); continue; } show(millis());',
      true,
    );
    expect(run.step(0).finished).toBe(false);
    expect(run.step(tick).finished).toBe(false);
    expect(run.step(tick).finished).toBe(true);
    expect(run.output).toEqual(['10']);
  });
  it('runs a timed loop on schedule and polls an untimed loop once per sample', () => {
    const timed = lesson('def loop():\n    ms(2)\n    show(micros())');
    timed.step(0);
    timed.step(tick);
    timed.step(tick);
    expect(timed.output).toEqual(['2000', '4000', '6000', '8000', '10000']);
    const polling = lesson('def loop():\n    show(millis())\n    wait(0)\n    return');
    polling.step(0);
    polling.step(0);
    polling.step(tick);
    polling.step(tick);
    expect(polling.output).toEqual(['0', '5', '10']);
  });
  it('resumes empty sensor polling and starts the next delay at the fresh sample', () => {
    let cm = 50;
    const run = createLessonMachine(
      parseStudioText('drive(40)\nwhile dist(1) > 10:\n    pass\nstop()\nms(10)', false),
      { ...sensors, distance: () => cm },
    );
    expect(run.step(0).leftRpm).toBe(40);
    expect(run.step(0.12).leftRpm).toBe(40);
    cm = 5;
    expect(run.step(tick)).toMatchObject({ leftRpm: 0, finished: false });
    expect(run.step(tick).finished).toBe(false);
    expect(run.step(tick).finished).toBe(true);
  });
  it('waits for the encoder and resumes time from the actual arrival', () => {
    const run = lesson('power(100)\nwheel(1, 180)\nshow(millis())\nms(8)\nshow(millis())');
    expect(run.step(0).leftRpm).toBe(100);
    expect(run.output).toEqual([]);
    expect(run.step(0.3)).toMatchObject({ leftRpm: 0, finished: false });
    expect(run.output).toEqual(['300']);
    expect(run.step(tick).finished).toBe(false);
    expect(run.step(tick).finished).toBe(true);
    expect(run.output).toEqual(['300', '308']);
  });
  it('leaves a zero-delay finite loop immediately and keeps control-flow errors', () => {
    const once = lesson('repeat(4){drive(40); wait(0);} stop(); show(micros());', true);
    expect(once.step(0)).toMatchObject({ leftRpm: 0, rightRpm: 0, finished: true });
    expect(once.output).toEqual(['0']);
    const invalid = lesson('repeat(10001){wait(0);}', true);
    expect(() => invalid.step(0)).toThrow(/повторений/);
  });
  it('keeps bounded slices of nested computation resumable, including empty loop bodies', () => {
    const run = lesson(
      'int n = 0; repeat(5) { repeat(10000) {} n++; } show(n); show(micros());',
      true,
    );
    expect(run.step(0).finished).toBe(false);
    let steps = 0;
    while (++steps < 100 && !run.step(tick).finished) continue;
    expect(steps).toBeLessThan(100);
    expect(run.output).toEqual(['5', '0']);
  });
  it('holds a motor only when requested and never repeats setup or a completed stop', () => {
    const drive = 'def setup():\n    drive(40)\n    show(1)\ndef loop():\n    pass';
    const held = lesson(drive);
    expect(held.step(0)).toMatchObject({ leftRpm: 40, rightRpm: 40, finished: false });
    expect(held.step(1)).toMatchObject({ leftRpm: 40, rightRpm: 40, finished: false });
    expect(held.output).toEqual(['1']);
    expect(lesson('drive(40)').step(0)).toMatchObject({ leftRpm: 0, finished: true });
    const once = lesson('void setup(){ drive(40); wait(1); stop(); } void loop(){}', true);
    expect(once.step(0).leftRpm).toBe(40);
    expect(once.step(1)).toMatchObject({ leftRpm: 0, rightRpm: 0, finished: true });
  });
});
