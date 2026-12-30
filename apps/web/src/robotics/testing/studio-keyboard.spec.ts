/* @vitest-environment jsdom */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createStudioRoboticsProject,
  generateStudioBlockCpp,
  generateStudioBlockPython,
  generateStudioSimple,
  studioRobotGeometry,
  type StudioDriveProgram,
} from '@asa-lab/robotics/document';
import { SimulationPacing } from '../../electronics/simulation-pacing';
import { toRoboticsWebProject } from '../robotics-project';
import { parseStudioText } from '../studio-text';
import { createMechanicalSession, useMechanicalPlayback } from '../use-mechanical-playback';
import { createStudioEmptyField, setRoboticsPhysicsMode, type RoboticsWorldState } from '../world';

function project(program: StudioDriveProgram, selected: 'user' | 'round' | 'ev3' = 'user') {
  const studioAssembly = { version: 1, selected, arms: {} } as const;
  return {
    ...toRoboticsWebProject(createStudioRoboticsProject()),
    studioAssembly,
    world: {
      ...setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial'),
      robot: studioRobotGeometry(studioAssembly),
      initialPose: { xMeters: 0.6, yMeters: 0.3, headingRadians: Math.PI / 2 },
    },
    studioDrive: program,
  };
}
const modes = ['blocks', 'python', 'cpp'] as const;

describe('Studio drive keys', () => {
  it.each(['user', 'round', 'ev3'] as const)(
    'samples standalone key bindings after start and drives %s in all three editors',
    (selected) => {
      const workspace = parseStudioText(
        'if key("up"):\n    drive(40)\nelif key("s"):\n    drive(-40)\nelse:\n    stop()',
        false,
      );
      const original = JSON.stringify(workspace);
      const traces = modes.map((mode) => {
        const keys = new Set<string>();
        const run = createMechanicalSession(
          project(
            {
              active: true,
              mode,
              workspace,
              source: generateStudioSimple(workspace, false),
              cppSource: generateStudioSimple(workspace, true),
            },
            selected,
          ),
          { keys },
        );
        const idle = run(250_000);
        expect(idle.finished).toBe(false);
        expect(idle.state.leftRpm).toBe(0);
        keys.add('ArrowUp');
        const moving = run(1_250_000).state;
        expect(moving.pose.yMeters).toBeGreaterThan(idle.state.pose.yMeters + 0.05);
        keys.clear();
        const released = run(1_255_000).state;
        expect(released).toMatchObject({ leftRpm: 0, rightRpm: 0 });
        keys.add('KeyS');
        const reverse = run(2_455_000).state;
        expect(reverse.pose.yMeters).toBeLessThan(released.pose.yMeters - 0.04);
        return [idle.state.pose, moving.pose, released.pose, reverse.pose];
      });
      expect(traces[1]).toEqual(traces[0]);
      expect(traces[2]).toEqual(traces[0]);
      expect(JSON.stringify(workspace)).toBe(original);
    },
  );
  it('releases each wheel independently with no implicit latch on a lone if', () => {
    const keys = new Set(['KeyW', 'Digit7']);
    const run = createMechanicalSession(
      project({
        active: true,
        mode: 'cpp',
        source: '',
        cppSource:
          'if (input.keyPressed(Key::W)) { drive("left", 40); } ' +
          'if (input.keyPressed(Key::Digit7)) { drive("right", 40); }',
      }),
      { keys },
    );
    expect(run(5_000).state.leftRpm).toBeGreaterThan(0);
    keys.delete('KeyW');
    const right = run(10_000).state;
    expect(right.leftRpm).toBe(0);
    expect(right.rightRpm).toBeGreaterThan(0);
    keys.clear();
    expect(run(15_000).state).toMatchObject({ leftRpm: 0, rightRpm: 0 });
  });
  it.each(['python', 'cpp'] as const)('maps ЙЦУКЕН literals and key comparisons in %s', (mode) => {
    const keys = new Set<string>();
    const run = createMechanicalSession(
      project({
        active: true,
        mode,
        source: 'if input.key_pressed("Ц") == True and key("ы"):\n    spin(45)',
        cppSource: 'if (key("ц") == true && input.keyPressed("Ы")) { spin(45); }',
      }),
      { keys },
    );
    expect(run(0).finished).toBe(false);
    keys.add('KeyW');
    expect(run(5_000).state.leftRpm).toBe(0);
    keys.add('KeyS');
    const moving = run(10_000).state;
    expect(moving.leftRpm).toBeGreaterThan(0);
    expect(moving.rightRpm).toBe(-moving.leftRpm);
    keys.clear();
    expect(run(15_000).state).toMatchObject({ leftRpm: 0, rightRpm: 0 });
  });
  it.each(modes)('preserves one setup, repeated output and timed key sampling in %s', (mode) => {
    const workspace = parseStudioText(
      'show(42)\ndef loop():\n    show(key("up"))\n    if key("up"):\n        drive(40)\n    else:\n        stop()\n    wait(0.01)',
      false,
    );
    for (const full of [true, false]) {
      const printed: string[] = [];
      const keys = new Set<string>();
      const run = createMechanicalSession(
        project({
          active: true,
          mode,
          workspace,
          source: full
            ? generateStudioBlockPython(workspace)
            : generateStudioSimple(workspace, false),
          cppSource: full
            ? generateStudioBlockCpp(workspace)
            : generateStudioSimple(workspace, true),
        }),
        { keys },
        (s) => printed.push(s),
      );
      expect(run(0).state.leftRpm).toBe(0);
      keys.add('ArrowUp');
      expect(run(5_000).state.leftRpm).toBe(0);
      expect(run(10_000).state.leftRpm).toBeGreaterThan(0);
      keys.clear();
      expect(run(20_000).state.leftRpm).toBe(0);
      expect(printed).toEqual(['42', '0', '1', '0']);
    }
  });
  it.each([
    'def loop():\n    if key("up"):\n        drive(35)',
    'while True:\n    if key("up"):\n        drive(35)',
    'void loop() { if (key("up")) { drive(35); } }',
  ])('preserves explicit loop output without an else in %s', (code) => {
    const keys = new Set<string>();
    const run = createMechanicalSession(
      project({
        active: true,
        mode: code.startsWith('void') ? 'cpp' : 'python',
        source: code,
        cppSource: code,
      }),
      { keys },
    );
    expect(run(5_000).finished).toBe(false);
    keys.add('ArrowUp');
    expect(run(10_000).state.leftRpm).toBeGreaterThan(0);
    keys.clear();
    expect(run(15_000).state.leftRpm).toBeGreaterThan(0);
  });
  it.each([
    'def setup():\n    if key("up"):\n        drive(35)',
    'void setup() { if (key("up")) { drive(35); } }',
    'if key("up"):\n    go(10)',
    'if key("up"):\n    left(90)',
    'if key("up"):\n    go_s(1)',
    'if key("up"):\n    drive(35)\n    wait(1)',
    'if key("up"):\n    drive(read())',
    'if key("up"):\n    drive(35)\nshow(1)',
  ])('does not turn a finite program into a controller in %s', (code) => {
    const printed: string[] = [];
    const run = createMechanicalSession(
      project({
        active: true,
        mode: code.startsWith('void') ? 'cpp' : 'python',
        source: code,
        cppSource: code,
      }),
      undefined,
      (s) => printed.push(s),
    );
    expect(run(200_000).finished).toBe(true);
    expect(printed).toEqual(code.includes('show') ? ['1'] : []);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('routes desktop keys and both screen pads through the live simulation', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let step!: FrameRequestCallback;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    step = cb;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.spyOn(performance, 'now').mockReturnValue(0);
  const p = project({
    active: true,
    mode: 'python',
    source: 'if key("w") or key("space") or key("enter") or key("up"):\n    drive(40)',
  });
  const pacing = new SimulationPacing();
  let current!: RoboticsWorldState;
  let playback!: ReturnType<typeof useMechanicalPlayback>;
  const lock = vi.fn();
  const halt = vi.fn();
  function Session() {
    playback = useMechanicalPlayback(pacing, lock, (s) => (current = s), halt, p);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  const host = document.createElement('div');
  host.className = 'robotics-run-buttons';
  const button = document.createElement('button');
  button.className = 'primary';
  const editor = document.createElement('textarea');
  const handle = document.createElement('button');
  handle.dataset.padMove = 'true';
  host.append(button, editor, handle);
  document.body.append(host);
  const held: string[][] = [];
  const monitor = (e: Event) => held.push((e as CustomEvent<string[]>).detail);
  window.addEventListener('studio-held-keys', monitor);
  let now = 0;
  function frame() {
    act(() => step((now += 50)));
    return current.leftRpm;
  }
  const key = (type: string, init: KeyboardEventInit, target: HTMLElement = button) =>
    target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
  const pad = (name: string, detail: string[]) =>
    window.dispatchEvent(new CustomEvent(name, { detail }));
  try {
    act(() => root.render(createElement(Session)));
    act(() => playback.start(p, 1));
    expect(playback.controls).toEqual(['ArrowUp', 'Space', 'Enter', 'KeyW']);
    expect(frame()).toBe(0);
    button.focus();
    for (const code of ['Space', 'Enter', 'ArrowUp']) {
      expect(key('keydown', { code })).toBe(false);
      expect(frame()).toBeGreaterThan(0);
      key('keyup', { code });
      expect(frame()).toBe(0);
    }
    expect(key('keydown', { key: 'ц', code: 'KeyW' })).toBe(false);
    expect(held.at(-1)).toEqual(['KeyW']);
    const count = held.length;
    key('keydown', { code: 'KeyW', repeat: true });
    expect(frame()).toBeGreaterThan(0);
    expect(held).toHaveLength(count);
    editor.addEventListener('keyup', (e) => e.stopPropagation());
    key('keyup', { code: 'KeyW' }, editor);
    expect(frame()).toBe(0);
    expect(key('keydown', { key: 'w' }, editor)).toBe(true);
    expect(key('keydown', { code: 'KeyW', ctrlKey: true })).toBe(true);
    expect(key('keydown', { code: 'ArrowDown' })).toBe(true);
    expect(frame()).toBe(0);
    editor.readOnly = true;
    editor.focus();
    expect(key('keydown', { key: 'Ц' }, editor)).toBe(false);
    expect(frame()).toBeGreaterThan(0);
    key('keyup', { key: 'ц' }, editor);
    expect(frame()).toBe(0);
    handle.focus();
    expect(key('keydown', { code: 'ArrowUp' }, handle)).toBe(true);
    expect(key('keydown', { code: 'KeyW' }, handle)).toBe(false);
    expect(frame()).toBeGreaterThan(0);
    pad('studio-field-keys', ['Space']);
    pacing.request(0);
    expect(held.at(-1)).toEqual([]);
    pad('studio-code-keys', ['ArrowUp']);
    key('keydown', { code: 'KeyW' });
    frame();
    pacing.request(1);
    key('keydown', { code: 'KeyW', repeat: true });
    expect(frame()).toBe(0);
    key('keyup', { code: 'KeyW' });
    expect(key('keydown', { key: 'w' })).toBe(false);
    pad('studio-code-keys', ['Space']);
    pad('studio-field-keys', ['ArrowUp']);
    key('keyup', { key: 'w' });
    expect(held.at(-1)).toEqual([]);
    expect(frame()).toBeGreaterThan(0);
    pad('studio-code-keys', []);
    expect(frame()).toBeGreaterThan(0);
    window.dispatchEvent(new Event('blur'));
    expect(frame()).toBe(0);
    pad('studio-code-keys', ['Space']);
    expect(frame()).toBeGreaterThan(0);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(frame()).toBe(0);
    expect(current.pose.yMeters).toBeGreaterThan(p.world.initialPose.yMeters);
    expect(halt).not.toHaveBeenCalled();
    expect(playback.active).toBe(true);
    act(() => playback.stop());
    expect(key('keydown', { code: 'Space' })).toBe(true);
  } finally {
    window.removeEventListener('studio-held-keys', monitor);
    act(() => root.unmount());
    host.remove();
  }
});
