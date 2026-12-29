import * as THREE from 'three';
import type { RoboticsFieldGeometry } from './RobotField';
import type { RobotCamera } from './RobotFieldSpatialView';
import type { roadFrame } from '@asa-lab/robotics/world-document';

// Studio v29 uses forward -Z, height Y. Lab's local forward is +X and height is Z.
// The chassis origin lies at half-height. Match the transform used by pose3d.
export function rideCamera() {
  const attitude = new THREE.Quaternion();
  const origin = new THREE.Vector3();
  const forward = new THREE.Vector3();
  let yaw = 0,
    elevation = Math.atan(0.28),
    zoom = 1;
  return {
    reset() {
      yaw = 0;
      elevation = Math.atan(0.28);
      zoom = 1;
    },
    orbit(dx: number, dy: number) {
      yaw -= dx * 0.006;
      elevation = THREE.MathUtils.clamp(elevation + dy * 0.005, 0.08, 1.43);
    },
    dolly(delta: number) {
      zoom = THREE.MathUtils.clamp(zoom * Math.exp(delta * 0.001), 0.55, 3);
    },
    place(
      camera: THREE.PerspectiveCamera,
      target: THREE.Vector3,
      mode: RobotCamera,
      robot: Pick<
        RoboticsFieldGeometry['robot'],
        'bodyLengthMeters' | 'bodyWidthMeters' | 'wheelRadiusMeters'
      >,
      pose: RoboticsFieldGeometry['initialPose'],
      frame: ReturnType<typeof roadFrame>,
      halfZ: number,
      arm: boolean,
    ) {
      attitude.set(...frame.rotation);
      const extent = arm ? 0.55 : Math.max(0.18, robot.bodyLengthMeters, robot.bodyWidthMeters);
      const eye = arm ? 0.22 : Math.max(0.08, robot.wheelRadiusMeters + 0.06);
      origin.set(pose.xMeters, pose.yMeters, frame.centerZMeters);
      forward.set(1, 0, 0).applyQuaternion(attitude);
      if (mode === 'pilot') {
        camera.up.set(0, 0, 1).applyQuaternion(attitude);
        camera.position
          .set(extent * 0.52, 0, eye - halfZ)
          .applyQuaternion(attitude)
          .add(origin);
        target.copy(camera.position).add(forward).addScaledVector(camera.up, -0.035);
      } else {
        // Keep the horizon stable over bumps. The look-ahead follows chassis pitch.
        camera.up.set(0, 0, 1);
        target
          .set(extent * 0.85, 0, eye - halfZ)
          .applyQuaternion(attitude)
          .add(origin);
        const angle = Math.atan2(forward.y, forward.x) + yaw;
        const radius =
          THREE.MathUtils.clamp(extent * 3.4, arm ? 1.2 : 0.78, 3) * Math.hypot(1, 0.28) * zoom;
        const distance = radius * Math.cos(elevation);
        camera.position
          .set(
            -Math.cos(angle) * distance,
            -Math.sin(angle) * distance,
            radius * Math.sin(elevation),
          )
          .add(target);
      }
      camera.lookAt(target);
      camera.updateProjectionMatrix();
    },
  };
}
