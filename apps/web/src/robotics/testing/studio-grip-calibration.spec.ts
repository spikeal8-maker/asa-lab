// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import {
  createInitialRoboticsProject,
  parseRoboticsProject,
  type StudioAssemblyDocument,
  type StudioGripCalibration as Calibration,
} from '@asa-lab/robotics/document';
import { StudioGripCalibration } from '../StudioGripCalibration';
import { armTable, cups, defaultGrip } from '../studio-arm-contact';
import { createManipulatorConfig, getManipulatorPose } from '../studio-arm-model.js';
import { toRoboticsWebProject } from '../robotics-project';
import { createRoboticsWorldState, createStudioEmptyField, setRoboticsPhysicsMode } from '../world';

const assembly: StudioAssemblyDocument = { version: 1, selected: 'arm-parallel', arms: {} };
function grip(
  tool: 'gripper' | 'suction',
  patch: Partial<Calibration>,
  {
    massKg = 0.02,
    heightMeters = 0.04,
    widthMeters = 0.04,
    headingRadians = 0,
    tiltXRadians = 0,
    gap = 0.006,
    offset = 0,
    across = 0,
  } = {},
) {
  const arm = {
    ...createManipulatorConfig('arm-parallel'),
    tool,
    toolActive: true,
    gripper: (gap - 0.006) / 0.06,
    angles: [0, tool === 'gripper' ? 60 : (Math.acos(1 / 3) * 180) / Math.PI, 0, 0],
  };
  const { tcp } = getManipulatorPose({ manipulator: arm });
  const base = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
  const body = {
    id: 'load',
    kind: 'box' as const,
    headingRadians,
    tiltXRadians,
    widthMeters,
    depthMeters: 0.04,
    heightMeters,
    massKg,
    xMeters: 0.6 - tcp.z + offset,
    yMeters: 0.5 - tcp.x + across,
    contactFrictionCoefficient: 0.6,
    slidingFrictionCoefficient: 0.3,
    restitution: 0,
  };
  const world = {
    ...base,
    initialPose: { xMeters: 0.6, yMeters: 0.5, headingRadians: 0 },
    field: { ...base.field, bodies: [body], balls: [] },
  };
  const session = armTable({
    ...toRoboticsWebProject(createInitialRoboticsProject()),
    world,
    studioAssembly: { ...assembly, gripCalibration: { ...defaultGrip, ...patch } },
  });
  let state = createRoboticsWorldState(world);
  if (tool === 'gripper') state = session(state, { ...arm, gripper: 1 }, 0);
  return session(state, arm, 0).grasp!;
}

describe('Suction at the initial pose', () => {
  it.each(['studio', 'sga16'] as const)('requires contact before the 2 mm stroke of %s', (cup) => {
    const at = (heightMeters: number) => grip('suction', { cup }, { heightMeters }).id;
    expect(at(0.039999)).toBeUndefined();
    expect(at(0.04)).toBe('load');
    expect(at(0.042)).toBe('load');
    expect(at(0.042001)).toBeUndefined();
  });
  it('requires both high and low edges of a tilted surface to reach the rim', () => {
    const tilted = (heightMeters: number) =>
      grip('suction', { cup: 'sga16' }, { heightMeters, tiltXRadians: 0.02 }).id;
    expect(tilted(0.03964)).toBeUndefined();
    expect(tilted(0.04)).toBe('load');
    expect(tilted(0.0415)).toBeUndefined();
  });
  it('distinguishes the fully compressed rim from the effective area', () => {
    expect(cups.sga16.area * 60000).toBeCloseTo(6.9, 10);
    expect(grip('suction', { cup: 'studio' }, { widthMeters: 0.017 }).id).toBe('load');
    expect(grip('suction', { cup: 'sga16' }, { widthMeters: 0.017 }).id).toBeUndefined();
    expect(grip('suction', { cup: 'sga16' }, { widthMeters: 0.0175 }).id).toBe('load');
    const weak = grip('suction', { cup: 'sga16', vacuumKPa: 8 }, { massKg: 0.1 });
    expect(weak.forceN).toBeCloseTo(0.92, 8);
    expect(weak.overload).toBe(true);
    expect(grip('suction', { cup: 'studio', vacuumKPa: 8 }, { massKg: 0.1 }).id).toBe('load');
    expect(grip('suction', { cup: 'sga16', vacuumKPa: 8 }, { offset: 0.0075 }).forceN).toBeCloseTo(
      0.46,
      8,
    );
  });
  it('requires vacuum and respects the carrier limit even at full pressure', () => {
    const active = { cup: 'sga16', vacuumKPa: 60 } as const;
    expect(grip('suction', { ...active, vacuumKPa: 0 }).id).toBeUndefined();
    expect(grip('suction', active, { massKg: 0.12 }).id).toBe('load');
    expect(grip('suction', active, { massKg: 0.121 }).overload).toBe(true);
  });
});

describe('Jaw lining force', () => {
  it('waits for the second pad on a slightly off-centre load', () => {
    const shifted = (gap: number) => grip('gripper', {}, { across: 0.00015, gap }).id;
    expect(shifted(0.0398)).toBeUndefined();
    const tangent = grip('gripper', {}, { across: 0.00015, gap: 0.0397 });
    expect(tangent.id).toBeUndefined();
    expect(tangent.forceN).toBe(0);
    expect(shifted(0.039699)).toBeUndefined();
    expect(shifted(0.0395)).toBe('load');
  });
  it.each([
    ['poron240', 3.18, 41],
    ['poron320', 3.18, 76],
    ['poron480', 1, 173],
  ] as const)('uses the 25%% secant for %s and two pads in series', (lining, mm, kPa) => {
    // At 60° the fingertips are 32.5 mm above the floor.
    const force25 = kPa * 1000 * 0.018 * 0.0075;
    const rate = force25 / ((0.25 * mm) / 1000);
    const result = grip('gripper', { lining, jawForceN: 5 }, { gap: 0.0399 });
    expect(result.clampN).toBeCloseTo(0.0001 / (2 / rate + 1 / 40000), 8);
  });
  it('limits the pressure to the actual edge and vertical overlap', () => {
    const pads = { lining: 'poron240', jawForceN: 5 } as const;
    const thin = { heightMeters: 0.0335, massKg: 0.1 };
    const edge = grip('gripper', pads, thin);
    expect(edge.clampN).toBeCloseTo(41000 * 0.018 * 0.001, 8);
    expect(edge.overload).toBe(true);
    expect(grip('gripper', pads, { ...thin, widthMeters: 0.01 }).clampN).toBeCloseTo(0.41, 8);
    expect(grip('gripper', pads, { headingRadians: Math.PI / 4 }).clampN).toBeCloseTo(
      41000 * 2 * 0.000795 * 0.0075,
      8,
    );
    expect(grip('gripper', pads, { massKg: 0.1 }).clampN).toBeCloseTo(5, 8);
  });
  it('caps each jaw independently and preserves the 180 g rating', () => {
    expect(grip('gripper', { jawForceN: 0.1 })).toMatchObject({
      overload: true,
      clampN: 0.1,
      forceN: 0.12,
    });
    expect(grip('gripper', { jawForceN: 5 }, { massKg: 0.18 }).id).toBe('load');
    expect(grip('gripper', { jawForceN: 5 }, { massKg: 0.181 }).overload).toBe(true);
  });
});

it('round trips the controls and resets only the selected tool', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  let saved = assembly;
  const render = (tool: 'gripper' | 'suction', disabled = false) =>
    act(() => {
      root.render(
        createElement(StudioGripCalibration, {
          assembly: saved,
          tool,
          disabled,
          onCommit(next) {
            saved = next;
            return true;
          },
        }),
      );
    });
  const select = (value: string) =>
    act(() => {
      const field = host.querySelector('select')!;
      field.value = value;
      field.dispatchEvent(new Event('change', { bubbles: true }));
    });
  try {
    render('gripper');
    select('poron320');
    render('suction');
    select('sga16');
    render('suction', true);
    expect(host.querySelector('input')?.disabled).toBe(true);
    expect(host.querySelector('select')?.disabled).toBe(true);
    expect(host.textContent).toContain('6,9 Н');
    const parsed = parseRoboticsProject(
      JSON.parse(JSON.stringify({ ...createInitialRoboticsProject(), studioAssembly: saved })),
    );
    if (!parsed.ok) throw Error(parsed.message);
    expect(parsed.project.studioAssembly?.gripCalibration).toEqual({
      lining: 'poron320',
      jawForceN: 3,
      cup: 'sga16',
      vacuumKPa: 60,
    });
    render('suction');
    act(() => {
      host.querySelector('button')!.click();
    });
    expect(saved.gripCalibration).toEqual({ ...defaultGrip, lining: 'poron320' });
    render('gripper');
    act(() => {
      host.querySelector('button')!.click();
    });
    expect(saved).toEqual(assembly);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
