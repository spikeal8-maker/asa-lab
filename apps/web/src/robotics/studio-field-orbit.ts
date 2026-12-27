import { Vector3 } from 'three';
import type { RoboticsObjectKey } from '@asa-lab/robotics/world-document';

/** Move the pivot and eye together. Never interpolate from an old eye position:
 * OrbitControls may have rotated or zoomed the camera between two frames. */
export function fieldOrbit(
  key: RoboticsObjectKey,
  destination: Vector3,
  anchor: Vector3 | undefined,
  reduced: boolean,
) {
  const offset = anchor ? destination.clone().sub(anchor) : destination;
  const delta = new Vector3();
  let elapsed = 0;
  let previous: number | undefined;
  let weight = 0;
  return {
    key,
    step(now: number, eye: Vector3, pivot: Vector3) {
      // Cap long frames so the first frame after a busy model load cannot jump.
      elapsed += previous === undefined ? 0 : Math.max(0, Math.min(42, now - previous));
      previous = now;
      const t = reduced ? 1 : Math.min(1, elapsed / 300);
      const next = t * t * (3 - 2 * t);
      delta.copy(offset);
      if (anchor) delta.add(anchor);
      delta.sub(pivot).multiplyScalar(next === 1 ? 1 : (next - weight) / (1 - weight));
      pivot.add(delta);
      eye.add(delta);
      weight = next;
      // Once settled, follow a moving target on simulation frames only.
      return t < 1;
    },
  };
}
