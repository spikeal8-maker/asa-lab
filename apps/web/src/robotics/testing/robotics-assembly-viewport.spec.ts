// @vitest-environment jsdom
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInitialRoboticsProject, parseRoboticsProject } from '@asa-lab/robotics/document';
import { Box3, CustomBlending, Group, type Scene } from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import fabrication from '../assets/studio-fabrication/manifest.json';
import { createManipulatorConfig } from '../studio-arm-model.js';
import { StudioAssemblyViewport } from '../studio-assembly-model';

const render = vi.hoisted(() => vi.fn<(scene: Scene) => void>());
const setViewport = vi.hoisted(() => vi.fn());
vi.mock('three', async (importOriginal) => ({
  ...(await importOriginal<typeof import('three')>()),
  WebGLRenderer: class {
    shadowMap = {};
    getContext = () => ({ isContextLost: () => false });
    render = render;
    getPixelRatio = () => 1;
    setPixelRatio() {}
    setSize() {}
    setViewport = setViewport;
    dispose() {}
    forceContextLoss() {}
  },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  render.mockReset();
  setViewport.mockReset();
});

it('reopens the selected platform and keeps the TT and N20 builds independent', () => {
  const project = {
    ...createInitialRoboticsProject(),
    studioAssembly: {
      version: 1,
      selected: 'user',
      arms: {},
      rovers: {
        user: {
          parts: {
            chassis: 'chassis-user-platform-wide',
            motorLeft: 'motor-tt',
            sensor: 'sensor-hcsr04',
          },
          placements: { sensor: { x: 0.02, deck: 'upper' } },
        },
        round: {
          parts: {
            chassis: 'chassis-round-160',
            motorLeft: 'motor-n20',
            sensor: 'sensor-hcsr04',
          },
          placements: { sensor: { x: -0.02, deck: 'underUpper' } },
        },
      },
    },
  };
  expect(parseRoboticsProject(project)).toMatchObject({
    ok: true,
    project: { studioAssembly: project.studioAssembly },
  });
  const edited = {
    ...project.studioAssembly,
    selected: 'round',
    rovers: {
      ...project.studioAssembly.rovers,
      user: {
        ...project.studioAssembly.rovers.user,
        parts: { ...project.studioAssembly.rovers.user.parts, sensor: 'sensor-ping3' },
      },
    },
  };
  const save = parseRoboticsProject({ ...project, studioAssembly: edited });
  expect(save.ok).toBe(true);
  if (!save.ok) throw new Error('Expected the edited Studio assembly to be valid');

  const reloaded = parseRoboticsProject(JSON.parse(JSON.stringify(save.project)));
  expect(reloaded).toMatchObject({
    ok: true,
    project: {
      studioAssembly: edited,
      world: {
        robot: {
          bodyLengthMeters: 0.16,
          bodyWidthMeters: 0.16,
          wheelRadiusMeters: 0.021,
          wheelTrackMeters: 0.114,
        },
      },
    },
  });
  const customRobot = { ...save.project.world.robot, wheelTrackMeters: 0.12 };
  expect(
    parseRoboticsProject({
      ...save.project,
      world: { ...save.project.world, robot: customRobot },
    }),
  ).toMatchObject({ ok: true, project: { world: { robot: customRobot } } });
});

it.each([
  [
    'wheel-tt65',
    'TT65-whole-wheel.stl',
    '57bc1221fe9003b6f49c6bc4e0b57597c64e24c2f779e82c207a962c22e23d82',
  ],
  [
    'chassis-user-platform-wide',
    'user-platform-200x148x4-v21.stl',
    'd9dfa103b3c932e402cddd9277375ca6f3aa81e4fd721663e2d93403bc643adc',
  ],
] as const)('lists the original fabrication download for %s', (part, filename, sha256) => {
  expect(fabrication[part]).toContainEqual(
    expect.objectContaining({ filename, kind: 'fabrication' }),
  );
  const directory = dirname(fileURLToPath(import.meta.url));
  const file = readFileSync(resolve(directory, '../assets/studio-fabrication', filename));
  expect(createHash('sha256').update(file).digest('hex')).toBe(sha256);
});

it('keeps the workspace at the arm base after lowering the tool and reopening that pose', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('devicePixelRatio', 1.5);
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  const canvas = document.createElement('canvas');
  canvas.width = 1050;
  canvas.height = 751;
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 700, 501));
  const start = createManipulatorConfig('arm-articulated');
  const lowered = { ...start, angles: [0, 85, 85, 90, 0] };
  const viewport = new StudioAssemblyViewport(canvas);

  function workspace() {
    vi.advanceTimersToNextFrame();
    const scene = render.mock.lastCall![0];
    const arm = scene.children.find((object) => object.userData.manipulator)!;
    const backdrop = scene.children.find(
      (object): object is Group => object instanceof Group && object !== arm,
    )!;
    return { arm, backdrop };
  }

  await viewport.display('arm-articulated', start);
  expect(setViewport).toHaveBeenLastCalledWith(0, 0, 700, 751 / 1.5);
  const baseHeight = workspace().backdrop.position.y;
  await viewport.display('arm-articulated', lowered);
  const edited = workspace();
  expect(new Box3().setFromObject(edited.arm).min.y).toBeLessThan(baseHeight - 0.1);
  expect(edited.backdrop.position.y).toBe(baseHeight);
  for (const layer of edited.backdrop.children) {
    expect(layer).toHaveProperty('material.depthWrite', false);
    expect(layer).toHaveProperty('material.transparent', false);
    expect(layer).toHaveProperty('material.blending', CustomBlending);
    expect(layer.renderOrder).toBeLessThan(edited.arm.renderOrder);
  }
  viewport.dispose();

  const reopened = new StudioAssemblyViewport(canvas);
  await reopened.display('arm-articulated', lowered);
  expect(workspace().backdrop.position.y).toBe(baseHeight);
  reopened.dispose();
});
