import { expect, it } from 'vitest';
import {
  createStudioArmPlayback,
  parseStudioArmProgram,
  parseStudioAssembly,
  parseRoboticsProject,
  createInitialRoboticsProject,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';

const keyframe = { angles: [50, 10, 30, 40], gripper: 0.8, toolActive: true, durationMs: 1000 };
const track = [
  keyframe,
  { ...keyframe, angles: [-20, 55, -30, 10], toolActive: false, durationMs: 2000 },
];

const authored: StudioAssemblyDocument = {
  version: 1,
  selected: 'arm-parallel',
  arms: {
    'arm-parallel': {
      angles: [0, 20, 20, 0],
      tool: 'suction',
      toolActive: false,
      gripper: 0.2,
      sensors: { distance: true },
    },
  },
  armProgram: {
    'arm-parallel': track,
    'arm-articulated': [{ ...keyframe, angles: [20, 40, -15, 0, -12] }],
  },
};

it('restores independent four- and five-axis tracks with the project and keeps the field stationary', () => {
  const project = { ...createInitialRoboticsProject(), studioAssembly: authored };
  const result = parseRoboticsProject(JSON.parse(JSON.stringify(project)));
  if (!result.ok) throw new Error(result.message);
  expect(result.project.studioAssembly).toEqual(authored);
  const five = createStudioArmPlayback({ ...authored, selected: 'arm-articulated' });
  expect(five(0).assembly.arms['arm-articulated']?.angles).toEqual([0, 35, 70, 0, 0]);
  expect(five(0.5).assembly.arms['arm-articulated']?.angles).toEqual([10, 37.5, 27.5, 0, -6]);
  expect(five(1).finished).toBe(true);
  expect(five(1).assembly.arms['arm-parallel']).toEqual(authored.arms['arm-parallel']);
  expect(result.project.world.initialPose).toEqual(project.world.initialPose);
});
it('samples from the authored pose by absolute time without cumulative drift or mutating saved joint angles', () => {
  const snapshot = structuredClone(authored);
  const run = createStudioArmPlayback(authored);
  const pose = (seconds: number) => run(seconds).assembly.arms['arm-parallel'];
  expect(pose(0)).toEqual(authored.arms['arm-parallel']);
  expect(pose(0.5)).toEqual({
    ...authored.arms['arm-parallel'],
    angles: [25, 15, 25, 20],
    gripper: 0.5,
  });
  expect(pose(0.999)?.toolActive).toBe(false);
  expect(pose(1)?.toolActive).toBe(true);
  expect(pose(2)?.angles).toEqual([15, 32.5, 0, 25]);
  expect(run(2.999).finished).toBe(false);
  expect(run(3).finished).toBe(true);
  expect(pose(3)?.toolActive).toBe(false);
  expect(pose(100)).toEqual(pose(3));
  expect(pose(0.5)?.angles[0]).toBe(25);
  expect(authored).toEqual(snapshot);
});
it('keeps existing projects editable and rejects wheel commands and invalid clock values', () => {
  const legacy = parseStudioAssembly({ version: 1, selected: 'arm-parallel', arms: {} });
  expect(legacy.armProgram).toBeUndefined();
  expect(() => createStudioArmPlayback(legacy)).toThrow('позу');
  expect(() => createStudioArmPlayback({ ...authored, selected: 'user' })).toThrow('манипулятор');
  for (const time of [-1, NaN, Infinity])
    expect(() => createStudioArmPlayback(authored)(time)).toThrow();
});
it('validates attachment to a given mechanism, finite joint limits and each step of a long program', () => {
  const valid = { 'arm-parallel': [keyframe] };
  expect(parseStudioArmProgram(valid)).toEqual(valid);
  expect(() => parseStudioArmProgram({ 'arm-articulated': track })).toThrow();
  expect(() => parseStudioArmProgram({ unknown: track })).toThrow();
  expect(() => parseStudioArmProgram({ 'arm-parallel': Array(41).fill(keyframe) })).toThrow();
  const long = {
    'arm-parallel': Array.from({ length: 5 }, (_, i) => ({
      ...keyframe,
      angles: [i * 10, 10, 30, 40],
      durationMs: 10000,
    })),
  };
  expect(parseStudioArmProgram(long)).toEqual(long);
  const run = createStudioArmPlayback({ ...authored, armProgram: long });
  expect(run(45).finished).toBe(false);
  expect(run(45).assembly.arms['arm-parallel']?.angles[0]).toBe(35);
  expect(run(50).assembly.arms['arm-parallel']?.angles[0]).toBe(40);
  expect(run(50).finished).toBe(true);
  for (const bad of [
    { angles: [0, 90, 0, 0] },
    { angles: [0, 0, NaN, 0] },
    { durationMs: 0 },
    { durationMs: 10001 },
    { durationMs: 125.7 },
    { toolActive: 1 },
    { gripper: 1.2 },
    { other: 0 },
  ]) {
    expect(() =>
      parseStudioAssembly({
        ...authored,
        armProgram: { 'arm-parallel': [{ ...keyframe, ...bad }] },
      }),
    ).toThrow();
  }
});
