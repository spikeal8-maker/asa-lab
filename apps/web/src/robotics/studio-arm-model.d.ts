import type { Group, Vector3 } from 'three';

export type ArmPresetId = 'arm-articulated' | 'arm-parallel' | 'arm-articulated-long';
export type ArmTool = 'gripper' | 'suction' | 'pen';

export interface ArmConfig {
  readonly kind: 'articulated' | 'parallel';
  readonly profile: 'standard' | 'long-reach';
  readonly angles: readonly number[];
  readonly targets: readonly number[];
  readonly gripper: number;
  readonly targetGripper: number;
  readonly tool: ArmTool;
  readonly toolActive: boolean;
  readonly sensors: Readonly<Record<'distance' | 'color' | 'keyboard' | 'pointer', boolean>>;
}
export const MANIPULATOR_PRESETS: ReadonlyArray<{
  id: ArmPresetId;
  kind: ArmConfig['kind'];
  profile: ArmConfig['profile'];
  label: string;
  description: string;
}>;
export const MANIPULATOR_TOOLS: ReadonlyArray<{ id: ArmTool; label: string }>;
export const MANIPULATOR_LIMITS: ReadonlyArray<readonly [number, number]>;
export function manipulatorJointLabels(kind: ArmConfig['kind']): readonly string[];
export function createManipulatorConfig(id: ArmPresetId): ArmConfig;
export function getManipulatorPose(robot: { manipulator: ArmConfig }): { tcp: Vector3 };
export function createManipulatorModel(
  robot: { manipulator: ArmConfig },
  options?: { decorative: boolean },
): {
  group: Group;
  update(state: { robot: { manipulator: ArmConfig } }): void;
};
