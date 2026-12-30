import {
  assemblyCalibration,
  drivePoint,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import type {
  RoboticsPhysicsParameters,
  RoboticsFieldSurface,
  SurfaceTuning,
} from '@asa-lab/robotics/world-document';
import { studioMotorSupply } from './studio-dynamics';
export function assemblyPoint(
  assembly: StudioAssemblyDocument,
  physics: RoboticsPhysicsParameters | undefined,
  surface: RoboticsFieldSurface | undefined,
  tuning?: SurfaceTuning,
) {
  const id = assembly.selected;
  if (!physics || !surface || (id !== 'user' && id !== 'round' && id !== 'ev3')) return;
  return drivePoint(
    id,
    assemblyCalibration(assembly, id),
    physics,
    surface,
    studioMotorSupply(assembly) ?? 0,
    tuning,
  );
}
