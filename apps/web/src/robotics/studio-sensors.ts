import * as THREE from 'three';
import type { StudioRangeMount } from '@asa-lab/robotics/world-document';

// Axis frame of the physics chassis. The measurement starts at the front
// faces of the transducers, not the centre of the PCB.
export function rangeHardware(mounts: readonly StudioRangeMount[]) {
  const devices = new THREE.Group();
  devices.name = 'studio-range-modules';
  for (const m of mounts) {
    const module = new THREE.Group();
    module.name = 'sonar-' + m.port;
    module.position.set(m.forward, m.left, m.height);
    module.rotation.z = m.angle;
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(0.002, 0.045, 0.02),
      new THREE.MeshStandardMaterial({
        color: !m.enabled ? 0x8290a1 : m.sensor === 'ping' ? 0x267564 : 0x2859a2,
        roughness: 0.55,
      }),
    );
    board.position.x = -0.013;
    module.add(board);
    for (const side of [-1, 1]) {
      const shell = new THREE.Mesh(
        new THREE.CylinderGeometry(0.008, 0.008, 0.0115, 24),
        new THREE.MeshStandardMaterial({ color: 0xc1cbd6, metalness: 0.4, roughness: 0.43 }),
      );
      shell.rotation.z = -Math.PI / 2;
      shell.position.set(-0.006, 0.012 * side, 0);
      const face = new THREE.Mesh(
        new THREE.CircleGeometry(0.0069, 24),
        new THREE.MeshStandardMaterial({ color: 0x283345 }),
      );
      face.rotation.y = Math.PI / 2;
      face.position.set(0, side * 0.012, 0);
      module.add(shell, face);
    }
    devices.add(module);
  }
  return devices;
}
