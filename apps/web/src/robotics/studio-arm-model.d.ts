import type { Group, Vector3, Quaternion } from 'three';
import type { StudioArmSensor, StudioArmTool } from '@asa-lab/robotics/document';

export type ArmPresetId = 'arm-articulated' | 'arm-parallel' | 'arm-articulated-long';

export interface ArmConfig {
  readonly kind: 'articulated' | 'parallel';
  readonly profile: 'standard' | 'long-reach';
  readonly angles: readonly number[];
  readonly targets: readonly number[];
  readonly gripper: number;
  readonly targetGripper: number;
  readonly tool: StudioArmTool;
  readonly toolActive: boolean;
  readonly sensors: Readonly<Record<StudioArmSensor, boolean>>;
}
export const MANIPULATOR_PRESETS: ReadonlyArray<{
  id: ArmPresetId;
  kind: ArmConfig['kind'];
  profile: ArmConfig['profile'];
  label: string;
  description: string;
}>;
export const MANIPULATOR_LIMITS: ReadonlyArray<readonly [number, number]>;
export function manipulatorJointLabels(kind: ArmConfig['kind']): readonly string[];
export function createManipulatorConfig(id: ArmPresetId): ArmConfig;
export function getManipulatorDimensionsV21(arm: ArmConfig): {
  shoulderHeight: number;
  upperLength: number;
  foreLength: number;
  wristExtension: number;
};
export function getManipulatorPose(robot: { manipulator: ArmConfig }): {
  dimensions: { parallelSeparation: number };
  base: Vector3;
  elbow: Vector3;
  wrist: Vector3;
  rotation: Quaternion;
  tcp: Vector3;
  toolRotation: Quaternion;
  toolMount: Vector3;
};
export function getAssemblyParts(
  robot: { manipulator: ArmConfig },
  pose: ReturnType<typeof getManipulatorPose>,
): Array<ArmPartSpec>;
export interface ArmPartSpec {
  id: string;
  style: string;
  center: [number, number, number];
  size: [number, number, number];
  quaternion: [number, number, number, number];
}
export function getManipulatorLinks(
  robot: { manipulator: ArmConfig },
  pose?: ReturnType<typeof getManipulatorPose>,
): Array<
  Omit<ArmPartSpec, 'size'> & {
    part: string;
    solids: readonly {
      size: [number, number, number];
      offset: [number, number, number];
      rotation?: [number, number, number, number];
      round: boolean;
    }[];
  }
>;
export function createManipulatorModel(
  robot: { manipulator: ArmConfig },
  options?: { decorative: boolean },
): {
  group: Group;
  parts: Map<string, Group>;
  update(state: { robot: { manipulator: ArmConfig } }): void;
};
