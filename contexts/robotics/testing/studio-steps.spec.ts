import { expect, it } from 'vitest';
import { travel } from '../domain/studio-steps.js';
const chassis = { wheelRadiusMeters: 0.03, wheelTrackMeters: 0.14 };
const sample = () => ({ left: { turns: 9, rpm: 0 }, right: { turns: -8, rpm: 0 } });
it('does not teleport a stalled robot or drive indefinitely', () => {
  let time = 0;
  const stalled = travel('lesson_go', 10, 60, chassis, sample, () => time);
  expect(stalled.next().value).toEqual([4.8, 4.8]);
  time = 2.1;
  expect(() => stalled.next()).toThrow(/колёса/);
  expect(() => travel('lesson_go', 5, 60, undefined, sample, () => time).next()).toThrow(/размеры/);
  expect(() => travel('lesson_go', -1, 60, chassis, sample, () => time).next()).toThrow(/Назад/);
});
it.each([
  ['lesson_back_s', -1, -1],
  ['lesson_go_s', 1, 1],
  ['lesson_left_s', -1, 1],
  ['lesson_right_s', 1, -1],
] as const)('uses simulation seconds and both motor signs for %s', (type, l, r) => {
  let time = 3;
  const motion = travel(type, 1, 55, chassis, sample, () => time);
  expect(motion.next().value).toEqual([55 * l, 55 * r]);
  time = 3.99;
  expect(motion.next().done).toBe(false);
  time = 4;
  expect(motion.next().done).toBe(true);
});
