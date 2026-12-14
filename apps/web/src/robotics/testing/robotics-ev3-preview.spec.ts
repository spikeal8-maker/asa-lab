import { createStudioEmptyField } from '@asa-lab/robotics/world-document';
import { expect, it } from 'vitest';
import { ev3SensorPoint, sampleEv3Floor, stepEv3Preview } from '../studio-ev3-preview';

it('projects EV3 wheel travel and the right-hand optical anchor from the saved pose', () => {
  const { initialPose } = createStudioEmptyField();
  const travel = (0.028 * Math.PI) / 4;
  const first = ev3SensorPoint(initialPose);
  const second = ev3SensorPoint(initialPose, 1);
  expect(second.xMeters).toBeCloseTo(initialPose.xMeters - 0.059, 6);
  expect(second.yMeters).toBeCloseTo(first.yMeters, 6);
  expect(first.xMeters).toBeCloseTo(initialPose.xMeters + 0.059);
  expect(first.yMeters).toBeCloseTo(initialPose.yMeters + 0.04179);
  const ahead = stepEv3Preview(initialPose, 45, 45);
  expect(ahead.yMeters).toBeCloseTo(initialPose.yMeters + travel);
  expect(ev3SensorPoint(ahead).yMeters).toBeCloseTo(first.yMeters + travel);
  expect(stepEv3Preview(ahead, -45, -45).yMeters).toBeCloseTo(initialPose.yMeters);
  const left = stepEv3Preview(initialPose, -45, 45);
  expect(left.xMeters).toBeCloseTo(initialPose.xMeters);
  expect(left.yMeters).toBeCloseTo(initialPose.yMeters);
  expect(left.headingRadians).toBeCloseTo(initialPose.headingRadians + (2 * travel) / 0.1312);
});

it('samples the topmost authored mark and distinguishes the floor, curve and field edge', () => {
  const { field } = createStudioEmptyField();
  const area = {
    id: 'area',
    kind: 'area' as const,
    color: '#808080',
    xMeters: 0.1,
    yMeters: 0.1,
    widthMeters: 0.8,
    heightMeters: 0.6,
  };
  const curve = {
    id: 'curve',
    kind: 'curve' as const,
    color: '#ff0000',
    start: { xMeters: 0.2, yMeters: 0.2 },
    control: { xMeters: 0.5, yMeters: 0.8 },
    end: { xMeters: 0.8, yMeters: 0.2 },
    widthMeters: 0.02,
  };
  const line = {
    id: 'line',
    kind: 'line' as const,
    color: '#000000',
    start: { xMeters: 0.2, yMeters: 0.5 },
    end: { xMeters: 0.7, yMeters: 0.5 },
    widthMeters: 0.02,
  };
  const course = { ...field, floorMarks: [area, curve, line] };
  expect(sampleEv3Floor(course, { xMeters: 0.5, yMeters: 0.5 })).toMatchObject({ mark: line });
  expect(sampleEv3Floor(course, { xMeters: 0.35, yMeters: 0.425 })).toMatchObject({ mark: curve });
  expect(sampleEv3Floor(course, { xMeters: 0.705, yMeters: 0.5 })).toMatchObject({ mark: line });
  expect(sampleEv3Floor(course, { xMeters: 0.4, yMeters: 0.22 })).toMatchObject({ mark: area });
  expect(sampleEv3Floor(course, { xMeters: 1, yMeters: 1 })).toEqual({
    kind: 'floor',
    color: '#ffffff',
  });
  expect(sampleEv3Floor(course, { xMeters: -0.01, yMeters: 0.5 })).toEqual({ kind: 'outside' });
});
