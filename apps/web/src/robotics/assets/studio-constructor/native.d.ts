import type { Camera, Group } from 'three';
import type {
  StudioRoverPreset,
  StudioRoverSettings,
  StudioRoverPlacement,
} from '../../studio-rover';
export interface Part {
  id: string;
  label: string;
  slots: string[];
  category: string;
  spec?: string;
  hidden?: boolean;
  retired?: boolean;
  legacyOnly?: boolean;
  visible?: boolean;
  description?: string;
  manufacturer?: string;
  sourceUrl?: string | null;
  productUrl?: string | null;
  mass?: number;
  width?: number;
  depth?: number;
  height?: number;
}
export interface RoverConfig extends StudioRoverSettings {
  parts: Record<string, string | null>;
  builderMode: 'standard';
  placements: Record<string, StudioRoverPlacement>;
}
type Point = { x: number; y: number; z: number };
type Pose = Point & { rotation: number; deck: string };
export type Options = {
  default: Pose;
  presets: (Pose & { id: string; label: string })[];
  decks: { id: string; label: string; y: number }[];
  bounds: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number };
};
export type Issue = { severity: string; slot: string; text: string };
export const studioRobotColors: Readonly<{
  black: string;
  rubber: string;
  outline: string;
  metal: string;
}>;
export const PART_CATALOG: Record<string, Part>;
export const SLOT_LABELS: Record<string, string>;
export function robotPresetConfig(id: StudioRoverPreset): RoverConfig;
export function wheelPlateMounts(id: string): {
  center: [number, number, number];
  diameter: number;
  axis: string;
  through: boolean;
  role?: string;
  purpose?: string;
}[];
export function normalizeRobot(config: RoverConfig): RoverConfig;
export function getInstallationCompatibility(
  config: RoverConfig,
  part: Part,
  slot: string,
): { allowed: boolean; reason: string };
export function getAssemblyIssues(config: RoverConfig): Issue[];
export function getStandardCompatibilityIssues(config: RoverConfig): Issue[];
export function getRobotStability(config: RoverConfig): {
  totalMass: number;
  center: Point;
  contacts: ReadonlyArray<{ x: number; z: number }>;
  inside: boolean;
  minimumMargin: number;
  criticalSlope: { front: number; rear: number; left: number; right: number };
};
export function getRobotPusherPose(
  config: RoverConfig,
  angle?: number,
): {
  active: boolean;
  pivot: Point;
  arm: { center: Point };
};
export function getRobotPlacementOptions(config: RoverConfig, slot: string): Options | null;
export function resolvedPlacement(
  config: RoverConfig,
  slot: string,
): (Pose & { offsetY: number }) | null;
export function setGeometryBuffer(buffer: ArrayBuffer): void;
export function createRobotModel(
  config: RoverConfig,
  onField?: boolean,
): {
  group: Group;
  parts: Map<string, Group>;
  shadow: Group;
  update(
    state: {
      robot: RoverConfig;
      selected?: { kind: 'part'; id: string } | null;
      view?: { centerMass: boolean };
    },
    assembly: boolean,
  ): void;
};
export function addModelEdges(
  group: Group,
  options?: { opacity?: number; threshold?: number },
): void;
export function updateModelEdges(group: Group, camera: Camera): void;

export function buildComponentModel(part: Part): Group;
