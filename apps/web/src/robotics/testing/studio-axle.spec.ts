import { describe, expect, it } from 'vitest';
import { alignStudioAxle, studioAxleError, studioRobotGeometry } from '@asa-lab/robotics/document';
import {
  getRobotStability,
  normalizeRobot,
  resolvedPlacement,
  robotPresetConfig,
} from '../assets/studio-constructor/native.js';
import type { StudioRoverSettings } from '../studio-rover';

describe.each(['user', 'round'] as const)('Studio %s drive axle', (selected) => {
  function geometry(settings: StudioRoverSettings) {
    return studioRobotGeometry({
      version: 1,
      arms: {},
      selected,
      rovers: { [selected]: settings },
    });
  }

  function expectGrounded(settings: StudioRoverSettings) {
    expect(studioAxleError(selected, settings)).toBeNull();
    expect(alignStudioAxle(selected, settings)).toBe(settings);
    const base = robotPresetConfig(selected);
    const config = normalizeRobot({
      ...base,
      ...settings,
      parts: { ...base.parts, ...settings.parts },
      placements: { ...settings.placements },
    });
    const field = geometry(settings);
    // Studio wheels follow the shafts. The field measures track between tyre contacts.
    const [left, right] = getRobotStability(config).contacts;
    if (!left || !right) throw new Error('Missing Studio wheel contacts');
    expect(left).toMatchObject({ slot: 'wheelLeft', y: 0 });
    expect(right).toMatchObject({ slot: 'wheelRight', y: 0 });
    expect(left.z).toBeCloseTo(right.z, 10);
    expect(field.wheelTrackMeters).toBeCloseTo(right.x - left.x, 10);
    for (const motor of ['motorLeft', 'motorRight']) {
      const shaft = resolvedPlacement(config, motor)!;
      expect(shaft.y).toBeCloseTo(field.wheelRadiusMeters, 10);
      expect(shaft.z).toBeCloseTo(left.z, 10);
      expect(Math.cos(shaft.rotation)).toBeCloseTo(1, 10);
    }
    const sensor = resolvedPlacement(config, 'sensor')!;
    const axleX = (left.x + right.x) / 2;
    // The transducer face sits 12.5 mm ahead of its mounting point.
    expect(field.sensorForwardMeters).toBeCloseTo(
      left.z - sensor.z + 0.0125 * Math.cos(sensor.rotation),
      10,
    );
    expect(field.sensorLateralMeters).toBeCloseTo(
      axleX - sensor.x + 0.0125 * Math.sin(sensor.rotation),
      10,
    );
    expect(field.sensorHeadingRadians).toBeCloseTo(sensor.rotation, 10);
  }

  it('matches the factory TT or N20 wheel contacts and accepts a full turn', () => {
    expectGrounded({});
    expectGrounded({ placements: { motorLeft: { rotation: 2 * Math.PI } } });
  });

  it.each([
    [{ motorLeft: { y: 0.004 } }, /Левое колесо над полем/],
    [{ motorRight: { y: -0.003 } }, /Правое колесо ниже/],
    [{ motorLeft: { z: -0.016 } }, /одинаковую координату Z/],
    [{ motorRight: { rotation: Math.PI } }, /Развёрнут ведущий мотор/],
  ] as const)(
    'repairs a single edited motor %o using the other default mount',
    (placements, message) => {
      const settings = { placements };
      const before = geometry(settings);
      expect(studioAxleError(selected, settings)).toMatch(message);
      const fixed = alignStudioAxle(selected, settings);
      expectGrounded(fixed);
      expect(geometry(fixed)).toEqual(before);
    },
  );

  it('preserves the edited track, sonar and other hardware at the original axle midpoint', () => {
    const settings = {
      parts: { sensor: 'sensor-ping3', breadboard: null },
      fittings: [{ id: 'm3-1', type: 'washer', x: 8, y: 0, z: 10 }],
      powerSwitchOn: false,
      placements: {
        sensor: { x: 0.006, z: -0.061, rotation: Math.PI / 3 },
        controller: { x: 0.003, deck: 'upper' },
        motorLeft: { x: -0.041, z: -0.015, y: 0.003, rotation: 0.4, deck: 'mount' },
        motorRight: { x: 0.047, z: -0.005, y: -0.002, rotation: -0.5, deck: 'mount' },
      },
    } as const;
    const original = structuredClone(settings);
    const fixed = alignStudioAxle(selected, settings);
    expect(settings).toEqual(original);
    expect(fixed).toEqual({
      ...original,
      placements: {
        ...original.placements,
        motorLeft: { x: -0.041, z: -0.01, y: 0, rotation: 0, deck: 'mount' },
        motorRight: { x: 0.047, z: -0.01, y: 0, rotation: 0, deck: 'mount' },
      },
    });
    expectGrounded(fixed);
    expect(geometry(fixed)).toEqual(geometry(original));
  });
});
