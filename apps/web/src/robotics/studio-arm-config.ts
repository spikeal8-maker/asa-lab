import type { StudioAssemblyDocument } from '@asa-lab/robotics/document';
import { createManipulatorConfig, type ArmPresetId } from './studio-arm-model.js';

export function studioArmConfig(
  id: ArmPresetId,
  saved: StudioAssemblyDocument['arms'][ArmPresetId],
) {
  const initial = createManipulatorConfig(id);
  return saved
    ? {
        ...initial,
        ...saved,
        targets: saved.angles,
        targetGripper: saved.gripper,
        sensors: { ...initial.sensors, ...saved.sensors },
      }
    : initial;
}
