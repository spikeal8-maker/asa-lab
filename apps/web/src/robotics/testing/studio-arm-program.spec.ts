// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import {
  createStudioArmPlayback,
  parseStudioArmProgram,
  parseStudioAssembly,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import { StudioArmProgramPanel } from '../StudioArmProgram';

const model = 'arm-parallel';
const pose = { angles: [0, 35, 20, 0], gripper: 0.25, toolActive: false, durationMs: 10000 };
const end = { ...pose, angles: [60, 35, 20, 0], gripper: 0.75, toolActive: true };
const program: StudioAssemblyDocument = {
  version: 1,
  selected: model,
  arms: {},
  armProgram: { [model]: [pose, pose, pose, pose, end] },
};

describe('Studio arm poses beyond 40 seconds', () => {
  it('reopens a long program and interpolates its final transition on the simulation clock', () => {
    const saved = parseStudioAssembly(JSON.parse(JSON.stringify(program)));
    const play = createStudioArmPlayback(saved);
    expect(play(40).finished).toBe(false);
    const halfway = play(45);
    expect(halfway.finished).toBe(false);
    expect(halfway.assembly.arms[model]).toMatchObject({
      angles: [30, 35, 20, 0],
      gripper: 0.5,
      toolActive: false,
    });
    const final = play(50);
    expect(final.finished).toBe(true);
    expect(final.assembly.arms[model]).toMatchObject({
      angles: end.angles,
      gripper: end.gripper,
      toolActive: true,
    });
    expect(play(51)).toEqual(final);
    expect(saved).toEqual(program);
  });

  it('limits each step and the number of poses, independently of total time', () => {
    const poses = Array.from({ length: 40 }, () => pose);
    const play = createStudioArmPlayback({ ...program, armProgram: { [model]: poses } });
    expect(play(399.9).finished).toBe(false);
    expect(play(400).finished).toBe(true);
    expect(() => parseStudioArmProgram({ [model]: [...poses, pose] })).toThrow();
    for (const durationMs of [99, 10001, 100.5, NaN])
      expect(() => parseStudioArmProgram({ [model]: [{ ...pose, durationMs }] })).toThrow();
  });

  it('adds and duplicates full-length poses after 40 s and shows the current step', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    const root = createRoot(host);
    let assembly = program;
    function render(elapsedSeconds?: number) {
      act(() => {
        root.render(
          createElement(StudioArmProgramPanel, {
            assembly,
            error: null,
            running: elapsedSeconds !== undefined,
            ...(elapsedSeconds !== undefined ? { elapsedSeconds } : {}),
            onCommit(next) {
              assembly = parseStudioAssembly(next);
              return true;
            },
          }),
        );
      });
    }
    function click(label: string) {
      const button = Array.from(host.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === label,
      );
      expect(button?.disabled).toBe(false);
      act(() => button!.click());
      render();
    }
    try {
      render();
      click('Дублировать');
      expect(assembly.armProgram?.[model]?.[1]?.durationMs).toBe(10000);
      click('+ Добавить позу');
      expect(assembly.armProgram?.[model]?.at(-1)?.durationMs).toBe(1000);
      render(55);
      expect(host.querySelector('progress')).toMatchObject({ value: 55000, max: 61000 });
      expect(host.querySelector('[aria-current="step"]')?.textContent).toContain('Шаг 6');
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});
