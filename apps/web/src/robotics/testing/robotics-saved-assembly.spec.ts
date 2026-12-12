/* @vitest-environment jsdom */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { RobotField } from '../RobotField';
import { it, expect, vi } from 'vitest';
import {
  createInitialRoboticsProject,
  STUDIO_SONAR_DRIVE_EXAMPLE,
} from '@asa-lab/robotics/document';
import RoboticsProjectViewer from '../RoboticsProjectViewer';
import { startRoboticsPreview } from '../robotics-preview-playback';
import { RoboticsProjectPreview } from '../robotics-project-preview';
import { toRoboticsWebProject } from '../robotics-project';

vi.mock('../robotics-preview-playback', () => ({ startRoboticsPreview: vi.fn() }));
vi.mock('../RobotFieldSpatialView', () => ({ default: () => null }));
const capture = vi.hoisted(() => ({ revision: null as (() => number | null) | null }));
vi.mock('../../modules/project-snapshot', () => ({
  SNAPSHOT_WIDTH: 480,
  registerProjectSnapshotSource: (
    _id: string,
    _capture: unknown,
    revision: () => number | null,
  ) => {
    capture.revision = revision;
    return () => {
      capture.revision = null;
    };
  },
}));

function fixture(selected: 'round' | 'ev3' | 'arm-parallel' | 'arm-articulated' | 'user') {
  return toRoboticsWebProject({
    ...createInitialRoboticsProject(),
    studioDrive: { active: true, source: STUDIO_SONAR_DRIVE_EXAMPLE },
    studioAssembly: {
      version: 1,
      selected,
      arms: {},
      armProgram: {
        'arm-parallel': [
          { angles: [0, 40, 30, 0], durationMs: 1000, gripper: 0.4, toolActive: false },
        ],
      },
    },
  });
}

it.each(['ev3', 'round', 'arm-parallel'] as const)(
  'plays %s in the private project viewer without starting an Arduino worker',
  async (selected) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const el = document.createElement('div'),
      root = createRoot(el);
    const source = fixture(selected);
    const original = JSON.stringify(source);
    const ready = vi.fn();
    let callback: FrameRequestCallback | undefined;
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
      callback = fn;
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {
      callback = undefined;
    });
    try {
      await act(async () => {
        root.render(
          createElement(RoboticsProjectViewer, {
            document: source,
            fallback: null,
            sessionId: selected,
            onReady: ready,
          }),
        );
      });
      expect(ready).toHaveBeenCalled();
      const button = el.querySelector<HTMLButtonElement>(
        '[data-testid="classroom-robotics-start"]',
      )!;
      expect(button.disabled).toBe(false);
      await act(async () => {
        Array.from(el.querySelectorAll('button'))
          .find((b) => b.textContent === 'План')!
          .click();
      });
      expect(el.querySelector('[data-studio-plan]')?.getAttribute('data-studio-plan')).toBe(
        selected,
      );
      expect(el.querySelector('[data-robot-artwork="schematic"]')).toBeNull();
      await act(async () => {
        button.click();
      });
      await act(async () => {
        callback!(performance.now() + 80);
      });
      expect(button.textContent).toBe('Остановить');
      expect(Number(el.querySelector('output')?.dataset.microseconds)).toBeGreaterThan(0);
      const x = Number(
        el.querySelector<SVGGElement>('[data-object-kind="robot"]')?.dataset.xMeters,
      );
      if (selected === 'arm-parallel') expect(x).toBe(source.world.initialPose.xMeters);
      else expect(x).toBeGreaterThan(source.world.initialPose.xMeters);
      await act(async () => {
        window.dispatchEvent(new Event('blur'));
      });
      expect(button.textContent).toBe('Запустить');
      expect(callback).toBeUndefined();
      expect(startRoboticsPreview).not.toHaveBeenCalled();
      expect(JSON.stringify(source)).toBe(original);
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  },
);

it('invalidates a pending snapshot when the assembly changes without editing the field', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const el = document.createElement('div'),
    root = createRoot(el);
  let project = fixture('arm-parallel');
  try {
    await act(async () => {
      root.render(
        createElement(RoboticsProjectPreview, {
          project,
          projectId: 'test',
          getCurrentProject: () => project,
          getSavedRevision: () => 9,
        }),
      );
    });
    expect(capture.revision?.()).toBe(9);
    expect(el.querySelector('[data-studio-plan="arm-parallel"]')).not.toBeNull();
    project = { ...project, studioAssembly: { version: 1, selected: 'arm-articulated', arms: {} } };
    expect(capture.revision?.()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each(['user', 'round', 'ev3', 'arm-parallel', 'arm-articulated'] as const)(
  'uses the selected %s plan in SVG fallback and a single hit target under WebGL',
  (selected) => {
    const project = fixture(selected);
    for (const view of ['field', 'robot'] as const) {
      const render = (renderLayer: 'full' | 'interaction') => {
        const el = document.createElement('div');
        el.innerHTML = renderToStaticMarkup(
          createElement(RobotField, {
            world: project.world,
            studioAssembly: project.studioAssembly,
            showGrid: false,
            view,
            renderLayer,
          }),
        );
        return el;
      };
      const fallback = render('full');
      expect(fallback.querySelector('[data-studio-plan]')?.getAttribute('data-studio-plan')).toBe(
        selected,
      );
      expect(fallback.querySelector('[data-robot-artwork="schematic"]')).toBeNull();
      const overlay = render('interaction');
      expect(overlay.querySelector('[data-studio-plan]')).toBeNull();
      expect(
        overlay.querySelectorAll('[data-object-kind="robot"] rect[fill="transparent"]'),
      ).toHaveLength(1);
    }
  },
);
