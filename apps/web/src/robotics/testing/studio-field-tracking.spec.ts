import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { rideCamera } from '../studio-field-tracking';
import { roadFrame } from '@asa-lab/robotics/world-document';

const robot = { bodyLengthMeters: 0.22, bodyWidthMeters: 0.18, wheelRadiusMeters: 0.033 };
const pose = { xMeters: 1, yMeters: 2, headingRadians: Math.PI / 2 };
const chassis = roadFrame([], pose, 0.04);
const arm = false;
describe('Studio field tracking', () => {
  it('starts on the Studio chase vector, orbits around the moving look-ahead and resets', () => {
    const ride = rideCamera(),
      target = new THREE.Vector3(),
      camera = new THREE.PerspectiveCamera();
    const follow = () => ride.place(camera, target, 'follow', robot, pose, chassis, 0.04, arm);
    follow();
    expect(target.x).toBeCloseTo(1);
    expect(target.y).toBeCloseTo(2 + 0.85 * 0.22);
    expect(target.z).toBeCloseTo(0.093);
    expect(camera.position.y).toBeCloseTo(target.y - 0.78);
    expect(camera.position.z).toBeCloseTo(target.z + 0.78 * 0.28);
    const rest = camera.position.clone();
    ride.orbit(145, 60);
    ride.dolly(320);
    follow();
    expect(camera.position.x).not.toBeCloseTo(rest.x);
    expect(camera.position.distanceTo(target)).toBeGreaterThan(rest.distanceTo(target));
    const old = camera.position.clone();
    ride.place(camera, target, 'follow', robot, { ...pose, xMeters: 2 }, chassis, 0.04, arm);
    expect(camera.position.x - old.x).toBeCloseTo(1);
    ride.reset();
    follow();
    expect(camera.position.distanceTo(rest)).toBeCloseTo(0);
  });
  it('looks out from the nose, follows pitch and roll, and accounts for the deck height', () => {
    const ride = rideCamera(),
      target = new THREE.Vector3(),
      camera = new THREE.PerspectiveCamera();
    ride.place(camera, target, 'pilot', robot, pose, chassis, 0.04, arm);
    expect(camera.position.y).toBeCloseTo(2 + 0.52 * 0.22);
    expect(target.y - camera.position.y).toBeCloseTo(1);
    expect(target.z).toBeCloseTo(0.093 - 0.035);
    const mount = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.21, -0.35, 0.72));
    ride.place(
      camera,
      target,
      'pilot',
      robot,
      pose,
      { centerZMeters: 0.24, rotation: mount.toArray() },
      0.04,
      arm,
    );
    expect(camera.up.distanceTo(new THREE.Vector3(0, 0, 1).applyQuaternion(mount))).toBeCloseTo(0);
    const local = camera.position
      .clone()
      .sub(new THREE.Vector3(1, 2, 0.24))
      .applyQuaternion(mount.invert());
    expect(local.x).toBeCloseTo(0.52 * 0.22);
    expect(local.z).toBeCloseTo(0.093 - 0.04);
  });
  it('keeps the fixed arm in a higher, wider frame', () => {
    const target = new THREE.Vector3(),
      camera = new THREE.PerspectiveCamera();
    rideCamera().place(camera, target, 'follow', robot, pose, chassis, 0.04, true);
    expect(target.z).toBeCloseTo(0.22);
    expect(target.y - camera.position.y).toBeCloseTo(3.4 * 0.55);
  });
});
