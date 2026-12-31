import { restoreRampContact, terrainParts } from './world-terrain.js';
import { tilted, cleanTilt } from './world-tilt.js';
/** Source scene only: runtime positions and velocities never become saved construction data. */
export interface RoboticsPoint {
  readonly xMeters: number;
  readonly yMeters: number;
}

export interface RoboticsPose extends RoboticsPoint {
  readonly headingRadians: number;
}

export const ROBOTICS_OBJECT_MATERIALS = [
  'foam',
  'wood',
  'plastic',
  'pvc',
  'rubber',
  'felt',
  'aluminium',
  'paper',
  'clay',
  'ceramic',
] as const;
export type RoboticsObjectMaterial = (typeof ROBOTICS_OBJECT_MATERIALS)[number];
export interface RoboticsObjectAppearance {
  readonly variantId: string;
  readonly material: RoboticsObjectMaterial;
  /** Absent in older documents. Only the local top face can be prepared. */
  readonly suctionSurface?: 'sealed-top' | 'porous';
  readonly massMode?: 'manual' | 'auto';
  readonly infillPercent?: number;
  readonly shellMm?: number;
  readonly color: string;
}

/** Initial local X roll, Y pitch and field Z heading, in radians. */
interface ObjectRotation {
  readonly tiltXRadians?: number;
  readonly tiltYRadians?: number;
  readonly headingRadians?: number;
}

/** Lower-left origin before rotation; rotation is about the rectangle's centre. */
export interface RoboticsRectObstacle extends RoboticsPoint, ObjectRotation {
  readonly editLocked?: boolean;
  /** Actual elevation and reference mass of a fixed board, when specified. */
  readonly verticalHeightMeters?: number;
  readonly baseHeightMeters?: number;
  readonly massKg?: number;
  readonly appearance?: RoboticsObjectAppearance;
  readonly id: string;
  readonly label?: string;
  readonly widthMeters: number;
  readonly heightMeters: number;
}

/** Orientation moves the surface markings, never the sphere's support point. */
export interface RoboticsBall extends RoboticsPoint, ObjectRotation {
  readonly baseHeightMeters?: number;
  readonly editLocked?: boolean;
  readonly appearance?: RoboticsObjectAppearance;
  readonly id: string;
  readonly label?: string;
  readonly radiusMeters: number;
  readonly massKg: number;
  /** Coulomb resistance against the floor, not tangential contact friction. */
  readonly frictionCoefficient: number;
  readonly restitution: number;
  /** V3: floor rolling resistance and tangential object contact are separate. */
  readonly rollingResistanceCoefficient?: number;
  readonly slidingFrictionCoefficient?: number;
  /** Spin torque divided by normal force and radius. */
  readonly spinResistanceCoefficient?: number;
  /** I/(m r²), from a uniform sphere to a thin shell. */
  readonly inertiaFactor?: number;
  readonly contactFrictionCoefficient?: number;
}

export type RoboticsPhysicsMode = 'educational' | 'dynamic' | 'spatial';
export type RoboticsPhysicsAccuracy = 'balanced' | 'precise';
export type RoboticsFieldSurface = 'smooth' | 'wood' | 'carpet';
export type CalibratedMotor = 'user' | 'round' | 'ev3';
export interface MotorCalibration {
  readonly freeRpm: number;
  readonly stallMilliNm: number;
}
export const MOTOR_LIMITS = {
  freeRpm: { min: 20, max: 450 },
  stallMilliNm: { min: 5, max: 1500 },
} as const;
export interface SurfaceTuning {
  readonly grip?: number;
  readonly resistance?: number;
}
export interface RoboticsPhysicsParameters {
  readonly accuracy: RoboticsPhysicsAccuracy;
  /** Studio motor pair only. Independent of chassis and contact model. */
  readonly driveMode?: 'realistic' | 'ideal';
  readonly driveMismatch?: number;
  readonly stopMode?: 'brake' | 'coast';
  /** Output shaft at rated voltage, one measured profile per kit, not per field object. */
  readonly motors?: Partial<Record<CalibratedMotor, MotorCalibration>>;
  readonly robotMassKg: number;
  /** Persist an explicit choice even when the weighed value equals the default. */
  readonly massSource?: 'assembly' | 'manual';
  /** Mechanical force limit per wheel; not a second motor/electrical model. */
  readonly maxWheelForceNewton: number;
  readonly tireFrictionCoefficient: number;
}
export interface RoboticsBodyBase extends RoboticsPose {
  readonly editLocked?: boolean;
  readonly appearance?: RoboticsObjectAppearance;
  readonly id: string;
  readonly label?: string;
  readonly massKg: number;
  readonly tiltXRadians?: number;
  readonly tiltYRadians?: number;
  /** Initial distance from Z=0 to the lowest point after rotation. */
  readonly baseHeightMeters?: number;
  readonly heightMeters: number;
  /** I/(m r²) about the cylinder axis. */
  readonly inertiaFactor?: number;
  readonly slidingFrictionCoefficient: number;
  readonly rollingResistanceCoefficient?: number;
  readonly contactFrictionCoefficient: number;
  readonly restitution: number;
}
export type RoboticsBody = RoboticsBodyBase &
  (
    | { readonly kind: 'can'; readonly radiusMeters: number }
    | {
        readonly kind: 'box';
        readonly fixed?: boolean;
        readonly widthMeters: number;
        readonly depthMeters: number;
      }
  );
export interface RoboticsMarkGroup {
  /** A painted road, the ground (null), or a legacy draped stroke (absent). */
  readonly surfaceId?: string | null | undefined;
  readonly editLocked?: boolean;
  /** Tile footprint in its local frame. Old, square tiles only carry backingMeters. */
  readonly tileWidthMeters?: number;
  readonly tileDepthMeters?: number;
  readonly tileHeadingRadians?: number;
  /** Backing of the first stroke of an inverse tile, centred at groupPivot. */
  readonly backingMeters?: number;
  readonly groupId?: string;
  readonly groupPivot?: RoboticsPoint;
}

export interface RoboticsCourseZone {
  readonly role: 'start' | 'checkpoint' | 'finish';
  /** Footprint orientation about its centre, independent of the entry bearing in degrees. */
  readonly headingRadians?: number;
  readonly sequence: number;
  readonly ink: boolean;
  readonly direction?: number;
  readonly tolerance: number;
  readonly level: number;
}
export type RoboticsCourseMark = Extract<RoboticsFloorMark, { kind: 'area' }> & {
  zone: RoboticsCourseZone;
};
export function isCourseMark(mark: RoboticsFloorMark): mark is RoboticsCourseMark {
  return mark.kind === 'area' && !!mark.zone;
}

/** Project onto the rotated axes before normalising a non-square course mark. */
export function courseCoordinates(mark: RoboticsCourseMark, point: RoboticsPoint) {
  const angle = mark.zone.headingRadians ?? 0;
  const dx = point.xMeters - (mark.xMeters + mark.widthMeters / 2);
  const dy = point.yMeters - (mark.yMeters + mark.heightMeters / 2);
  const c = Math.cos(angle),
    s = Math.sin(angle);
  return [
    (2 * (c * dx + s * dy)) / mark.widthMeters,
    (2 * (c * dy - s * dx)) / mark.heightMeters,
  ] as const;
}

export function courseCorner(mark: RoboticsCourseMark, sign: -1 | 1) {
  const angle = mark.zone.headingRadians ?? 0;
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const w = mark.widthMeters / 2,
    h = mark.heightMeters / 2;
  return {
    xMeters: mark.xMeters + w + sign * (c * w - s * h),
    yMeters: mark.yMeters + h + sign * (s * w + c * h),
  };
}
export type RoboticsFloorMark = RoboticsMarkGroup &
  (
    | {
        readonly id: string;
        readonly label?: string;
        readonly kind: 'line';
        readonly start: RoboticsPoint;
        readonly end: RoboticsPoint;
        readonly widthMeters: number;
        readonly color: string;
      }
    | (RoboticsPoint & {
        readonly id: string;
        readonly label?: string;
        readonly kind: 'area';
        readonly zone?: RoboticsCourseZone;
        readonly widthMeters: number;
        readonly heightMeters: number;
        readonly color: string;
      })
    | {
        readonly id: string;
        readonly label?: string;
        readonly kind: 'curve';
        readonly start: RoboticsPoint;
        readonly control: RoboticsPoint;
        readonly end: RoboticsPoint;
        readonly widthMeters: number;
        readonly color: string;
      }
  );
function isTileStroke(mark: RoboticsFloorMark) {
  return !!mark.tileWidthMeters || !!mark.backingMeters || mark.label === 'Плитка трассы';
}

/** Keep source IDs for picking while drawing each continuous stroke as a single path. */
export function* strokeBatches(marks: readonly RoboticsFloorMark[]) {
  for (let index = 0; index < marks.length;) {
    const first = marks[index]!;
    const tail: RoboticsPoint[] = [];
    if (first.kind === 'line' && first.groupId && !isTileStroke(first)) {
      let end = first.end;
      for (let i = index + 1; i < marks.length; ++i) {
        const next = marks[i]!;
        if (
          next.kind !== 'line' ||
          next.groupId !== first.groupId ||
          next.surfaceId !== first.surfaceId ||
          next.widthMeters !== first.widthMeters ||
          next.color !== first.color ||
          isTileStroke(next) ||
          Math.hypot(next.start.xMeters - end.xMeters, next.start.yMeters - end.yMeters) > 1e-5
        )
          break;
        end = next.end;
        tail.push(end);
      }
    }
    yield { first, index, tail };
    index += 1 + tail.length;
  }
}

/** Purely visual 2-D annotations. They do not participate in physical collisions. */
export interface RoboticsFieldDecoration extends RoboticsPoint {
  readonly id: string;
  readonly label?: string;
  readonly kind: 'rectangle' | 'circle' | 'text' | 'image';
  readonly widthMeters: number;
  readonly heightMeters: number;
  readonly strokeColor: string;
  readonly fillColor: string;
  readonly fillEnabled: boolean;
  readonly rotationRadians?: number;
  readonly text?: string;
  /** Browser-resized PNG/JPEG/WebP data only; small enough for account project saves. */
  readonly imageData?: string;
  readonly imageOpacity?: number;
  /** Optional, deterministic RGB samples for line sensors. No DOM access in a physics tick. */
  readonly imageProbe?: { readonly width: number; readonly height: number; readonly rgb: string };
  readonly imageSensing?: boolean;
  readonly imageAspect?: number;
}
export type RoboticsCurveMark = Extract<RoboticsFloorMark, { readonly kind: 'curve' }>;
export type RoboticsObjectKey =
  | 'robot'
  | `wall:${string}`
  | `ball:${string}`
  | `body:${string}`
  | `mark:${string}`
  | `mark-group:${string}`
  | `decoration:${string}`;

// Independent sockets in simplified Studio. Installation is relative to
// the wheel axle, with positive X forwards, Y left and Z above the floor.
/** Slot numbers are stable in saved Studio programs even if a transducer is moved. */
export const STUDIO_RANGE_PORTS = [
  { port: 1, name: 'front', label: 'Спереди' },
  { port: 2, name: 'left', label: 'Слева' },
  { port: 3, name: 'right', label: 'Справа' },
  { port: 4, name: 'rear', label: 'Сзади' },
  { port: 5, name: 'front2', label: 'Спереди 2' },
  { port: 6, name: 'left2', label: 'Слева 2' },
  { port: 7, name: 'right2', label: 'Справа 2' },
  { port: 8, name: 'rear2', label: 'Сзади 2' },
] as const;
export interface StudioRangeMount {
  readonly owner: string;
  readonly port: Exclude<(typeof STUDIO_RANGE_PORTS)[number]['port'], 1>;
  readonly sensor: 'hc-sr04' | 'ping';
  readonly enabled: boolean;
  readonly forward: number;
  readonly left: number;
  readonly height: number;
  readonly angle: number;
}
export interface RoboticsWorldDocument {
  readonly rangeMounts?: readonly StudioRangeMount[];
  readonly rearLines?: readonly { owner: string; count: 1 | 2 }[];
  readonly physicsProfile:
    | 'kinematic-rover-discs-v1'
    | 'kinematic-rover-bodies-v2'
    | 'rigid-body-2d-v1'
    | 'rigid-body-3d-v1';
  readonly physics?: RoboticsPhysicsParameters;
  readonly field: {
    readonly widthMeters: number;
    readonly heightMeters: number;
    readonly gridMeters: number;
    readonly templateLabel?: string;
    readonly checkpointOrder?: boolean;
    /** Protect the authored start from accidental editor gestures, never the running drive. */
    readonly robotEditLocked?: boolean;
    readonly table?: 'circle';
    /** Rigid-body profiles use the same perimeter for contacts and distance readings. */
    readonly border?: boolean;
    readonly snapEnabled?: boolean;
    readonly snapDistance?: number;
    readonly floorColor?: string;
    readonly obstacles: readonly RoboticsRectObstacle[];
    readonly balls: readonly RoboticsBall[];
    readonly floorMarks: readonly RoboticsFloorMark[];
    readonly visuals?: readonly RoboticsFieldDecoration[];
    readonly bodies?: readonly RoboticsBody[];
    readonly surface?: RoboticsFieldSurface;
    /** Travels with a saved or exported field, independently of robot calibration. */
    readonly surfaceTuning?: SurfaceTuning;
    readonly tiles?: { readonly enabled: boolean; readonly sizeMeters: number };
  };
  readonly robot: {
    readonly bodyLengthMeters: number;
    readonly bodyWidthMeters: number;
    readonly wheelRadiusMeters: number;
    readonly wheelWidthMeters: number;
    readonly wheelTrackMeters: number;
    readonly sensorForwardMeters: number;
    readonly sensorLateralMeters: number;
    readonly sensorHeadingRadians: number;
  };
  readonly initialPose: RoboticsPose;
  readonly bindings: {
    readonly boardId: string;
    readonly leftMotorId: string;
    readonly rightMotorId: string;
    readonly distanceSensorId: string;
  };
}

export interface RoboticsWorldV3Document extends RoboticsWorldDocument {
  readonly physicsProfile: 'kinematic-rover-bodies-v2' | 'rigid-body-2d-v1' | 'rigid-body-3d-v1';
  readonly physics: RoboticsPhysicsParameters;
  readonly field: RoboticsWorldDocument['field'] & {
    readonly bodies: readonly RoboticsBody[];
    readonly surface: RoboticsFieldSurface;
    readonly tiles: { readonly enabled: boolean; readonly sizeMeters: number };
  };
}
export function isRoboticsWorldV3(world: RoboticsWorldDocument): world is RoboticsWorldV3Document {
  return (
    world.physicsProfile === 'kinematic-rover-bodies-v2' ||
    world.physicsProfile === 'rigid-body-2d-v1' ||
    world.physicsProfile === 'rigid-body-3d-v1'
  );
}

export const ROBOTICS_FIELD_LIMITS = {
  widthMeters: { min: 0.6, max: 12 },
  heightMeters: { min: 0.6, max: 12 },
  gridMeters: { min: 0.02, max: 0.5 },
} as const;

export const ROBOTICS_BALL_LIMITS = {
  radiusMeters: { min: 0.02, max: 0.25 },
  massKg: { min: 0.001, max: 5 },
  frictionCoefficient: { min: 0, max: 1 },
  restitution: { min: 0, max: 1 },
  rollingResistanceCoefficient: { min: 0, max: 1 },
  contactFrictionCoefficient: { min: 0, max: 1 },
} as const;

export const ROBOTICS_BODY_LIMITS = {
  radiusMeters: { min: 0.02, max: 0.25 },
  widthMeters: { min: 0.02, max: 0.6 },
  depthMeters: { min: 0.02, max: 0.6 },
  heightMeters: { min: 0.01, max: 1 },
  massKg: { min: 0.0001, max: 5 },
  slidingFrictionCoefficient: { min: 0, max: 1 },
  contactFrictionCoefficient: { min: 0, max: 1 },
  restitution: { min: 0, max: 1 },
} as const;
export const ROBOTICS_PHYSICS_PARAMETER_LIMITS = {
  robotMassKg: { min: 0.1, max: 5 },
  maxWheelForceNewton: { min: 0.01, max: 10 },
  tireFrictionCoefficient: { min: 0, max: 1 },
} as const;
export const ROBOTICS_TILE_LIMITS = {
  sizeMeters: { min: 0.1, max: 1 },
  columns: { min: 1, max: 60 },
  rows: { min: 1, max: 60 },
} as const;
export const ROBOTICS_FIELD_SURFACES = [
  { id: 'smooth', label: 'Гладкое покрытие', resistanceMultiplier: 0.6, gripMultiplier: 0.65 },
  { id: 'wood', label: 'Деревянное покрытие', resistanceMultiplier: 1, gripMultiplier: 1 },
  { id: 'carpet', label: 'Ковровое покрытие', resistanceMultiplier: 2, gripMultiplier: 1.1 },
] as const;
/** The Studio catalogue sports balls have a thin shell. End caps reduce
 * the axial inertia of an empty can relative to an open cylindrical shell.
 * A full can is approximated as a uniform cylinder without fluid slosh. */
export function objectInertiaFactor(item: RoboticsBall | RoboticsBody) {
  if (item.inertiaFactor !== undefined) return item.inertiaFactor;
  const variant = item.appearance?.variantId;
  if ('kind' in item) return variant?.endsWith('-empty') ? 0.85 : 0.5;
  return variant?.startsWith('ball-') ? 2 / 3 : 0.4;
}

export function fieldSurface(surface: RoboticsFieldSurface, tuning?: SurfaceTuning) {
  const preset = ROBOTICS_FIELD_SURFACES.find((road) => road.id === surface)!;
  return {
    gripMultiplier: tuning?.grip ?? preset.gripMultiplier,
    resistanceMultiplier: tuning?.resistance ?? preset.resistanceMultiplier,
    gripRatio: (tuning?.grip ?? preset.gripMultiplier) / preset.gripMultiplier,
  };
}
export const ROBOTICS_ACCURACY_PRESETS = [
  { id: 'balanced', label: 'Обычная', substeps: 2, velocityIterations: 10, positionIterations: 6 },
  {
    id: 'precise',
    label: 'Повышенная',
    substeps: 4,
    velocityIterations: 14,
    positionIterations: 8,
  },
] as const;

export const ROBOTICS_SCENE_LIMITS = {
  walls: 80,
  balls: 12,
  bodies: 40,
  dynamicBodies: 36,
  floorMarks: 640,
  visuals: 48,
} as const;

// Anchored platforms take up a shape slot but have no dynamic degrees of freedom.
export function movableCount(balls: readonly RoboticsBall[], bodies: readonly RoboticsBody[] = []) {
  return bodies.reduce((count, b) => count + (b.kind === 'box' && b.fixed ? 0 : 1), balls.length);
}

export const ROBOTICS_FIELD_PRESETS = [
  { id: 'arena', label: 'Основное поле · 5 × 5 м', widthMeters: 5, heightMeters: 5 },
  { id: 'compact', label: 'Компактное · 1,2 × 1,2 м', widthMeters: 1.2, heightMeters: 1.2 },
  { id: 'practice', label: 'Учебное · 1,8 × 1,8 м', widthMeters: 1.8, heightMeters: 1.8 },
  { id: 'wide', label: 'Большое · 2,4 × 2,0 м', widthMeters: 2.4, heightMeters: 2 },
] as const;

export type RoboticsFieldPresetId = (typeof ROBOTICS_FIELD_PRESETS)[number]['id'];

export {
  graspSurface,
  bodyExtents,
  bodyRotation,
  basis,
  rotationAngles,
  bodyTransform,
  supportBottom,
  tilted,
} from './world-tilt.js';
export {
  obstacleFootprints,
  terrainHeight,
  terrainEcho,
  markObstacles,
  surfaceAtPoint,
  roadSurface,
  archSideWidth,
  terrainBottom,
  terrainFrame,
  roadFrame,
  terrainHull,
  terrainParts,
  terrainPivot,
} from './world-terrain.js';

export function createRoboticsWall(id: string, position: RoboticsPoint): RoboticsRectObstacle {
  return {
    id,
    label: 'Стена',
    xMeters: position.xMeters,
    yMeters: position.yMeters,
    widthMeters: 0.3,
    heightMeters: 0.05,
    headingRadians: 0,
  };
}

export function createRoboticsBall(id: string, position: RoboticsPoint): RoboticsBall {
  return {
    id,
    label: 'Мяч',
    xMeters: position.xMeters,
    yMeters: position.yMeters,
    radiusMeters: 0.06,
    massKg: 0.05,
    frictionCoefficient: 0.08,
    restitution: 0.65,
  };
}

export function createRoboticsFloorMark(
  kind: RoboticsFloorMark['kind'],
  id: string,
  position: RoboticsPoint,
): RoboticsFloorMark {
  if (kind !== 'line' && kind !== 'area') throw new Error('Неизвестный тип напольной разметки.');
  return kind === 'line'
    ? {
        id,
        label: 'Линия',
        kind,
        start: { xMeters: position.xMeters, yMeters: position.yMeters },
        end: { xMeters: position.xMeters + 0.3, yMeters: position.yMeters },
        widthMeters: 0.02,
        color: '#1e293b',
      }
    : {
        id,
        label: 'Цветная зона',
        kind,
        xMeters: position.xMeters,
        yMeters: position.yMeters,
        widthMeters: 0.3,
        heightMeters: 0.2,
        color: '#60a5fa',
      };
}

export function nextRoboticsObjectId(world: RoboticsWorldDocument, prefix: string): string {
  identifier(prefix, 'тип предмета');
  if (prefix.length > 48) throw new Error('Слишком длинный префикс идентификатора предмета.');
  const occupied = new Set(
    [
      ...world.field.obstacles,
      ...world.field.balls,
      ...(world.field.bodies ?? []),
      ...world.field.floorMarks,
      ...(world.field.visuals ?? []),
    ].map(({ id }) => id),
  );
  for (const mark of world.field.floorMarks) if (mark.groupId) occupied.add(mark.groupId);
  for (let index = 1; index <= occupied.size + 1; index += 1) {
    const id = `${prefix}-${index}`;
    if (!occupied.has(id)) return id;
  }
  throw new Error('Не удалось выбрать идентификатор предмета.');
}

export function createRoboticsWorldDocument(
  presetId: RoboticsFieldPresetId = 'practice',
): RoboticsWorldDocument {
  const preset = ROBOTICS_FIELD_PRESETS.find((candidate) => candidate.id === presetId);
  if (!preset) throw new Error('Неизвестный вариант поля.');
  return {
    physicsProfile: 'kinematic-rover-discs-v1',
    field: {
      widthMeters: preset.widthMeters,
      heightMeters: preset.heightMeters,
      gridMeters: 0.1,
      obstacles: [
        {
          id: 'barrier',
          // Keep the robot centered and the obstacle in front of its HC-SR04.
          // Compact 1.2-m fields have less than 0.6 m of space ahead of a centered robot.
          xMeters: Math.min(preset.widthMeters - 0.14, preset.widthMeters / 2 + 0.9),
          yMeters: preset.heightMeters / 2 - 0.27,
          widthMeters: 0.08,
          heightMeters: 0.54,
          headingRadians: 0,
        },
      ],
      balls: [],
      floorMarks: [],
    },
    robot: {
      bodyLengthMeters: 0.2,
      bodyWidthMeters: 0.13,
      wheelRadiusMeters: 0.0325,
      wheelWidthMeters: 0.026,
      wheelTrackMeters: 0.15,
      sensorForwardMeters: 0.105,
      sensorLateralMeters: 0,
      sensorHeadingRadians: 0,
    },
    initialPose: {
      xMeters: preset.widthMeters / 2,
      yMeters: preset.heightMeters / 2,
      headingRadians: 0,
    },
    bindings: {
      boardId: 'uno',
      leftMotorId: 'left-motor',
      rightMotorId: 'right-motor',
      distanceSensorId: 'sonar',
    },
  };
}

/** Legacy projects store 500 g by default. Preserve custom measurements. */
export function usesAssemblyMass(physics: RoboticsPhysicsParameters) {
  return physics.massSource ? physics.massSource === 'assembly' : physics.robotMassKg === 0.5;
}

/** Studio empty course: a 0.20 m TT chassis starts 0.10 m clear of the near edge. */
export function createStudioEmptyField(): RoboticsWorldV3Document {
  const world = createRoboticsWorldV3Document('arena', 'dynamic');
  return {
    ...world,
    field: {
      ...world.field,
      widthMeters: 1.2,
      heightMeters: 2.4,
      gridMeters: 0.3,
      obstacles: [],
      floorColor: '#ffffff',
    },
    initialPose: {
      xMeters: 0.6,
      yMeters: 0.1 + world.robot.bodyLengthMeters / 2,
      headingRadians: Math.PI / 2,
    },
  };
}

export function getRoboticsPhysicsMode(world: RoboticsWorldDocument): RoboticsPhysicsMode {
  if (world.physicsProfile === 'rigid-body-3d-v1') return 'spatial';
  return world.physicsProfile === 'rigid-body-2d-v1' ? 'dynamic' : 'educational';
}

export function extendRoboticsWorld(
  world: RoboticsWorldDocument,
  mode: RoboticsPhysicsMode = 'educational',
): RoboticsWorldV3Document {
  return {
    ...world,
    physicsProfile:
      mode === 'spatial'
        ? 'rigid-body-3d-v1'
        : mode === 'dynamic'
          ? 'rigid-body-2d-v1'
          : 'kinematic-rover-bodies-v2',
    physics: world.physics ?? {
      accuracy: 'balanced',
      robotMassKg: 0.5,
      maxWheelForceNewton: 0.6,
      tireFrictionCoefficient: 0.55,
    },
    field: {
      ...world.field,
      bodies: world.field.bodies ?? [],
      surface: world.field.surface ?? 'wood',
      tiles: world.field.tiles ?? { enabled: true, sizeMeters: 0.3 },
      balls: world.field.balls.map((ball) => ({
        ...ball,
        rollingResistanceCoefficient: ball.rollingResistanceCoefficient ?? 0.02,
        contactFrictionCoefficient: ball.contactFrictionCoefficient ?? 0.3,
      })),
    },
  };
}

export function createRoboticsWorldV3Document(
  presetId: RoboticsFieldPresetId = 'practice',
  mode: RoboticsPhysicsMode = 'dynamic',
): RoboticsWorldV3Document {
  return extendRoboticsWorld(createRoboticsWorldDocument(presetId), mode);
}

export function setRoboticsPhysicsMode(
  world: RoboticsWorldDocument,
  mode: RoboticsPhysicsMode,
): RoboticsWorldV3Document {
  if (!isRoboticsWorldV3(world)) throw new Error('Сначала включите расширенное поле.');
  if (mode !== 'educational' && mode !== 'dynamic' && mode !== 'spatial')
    throw new Error('Неизвестный режим физики.');
  if (
    mode !== 'spatial' &&
    [...world.field.bodies, ...world.field.balls, ...world.field.obstacles].some(tilted)
  )
    throw new Error('Сначала уберите наклон предметов по X и Y. Для наклона нужна динамика 3D.');
  if (
    mode !== 'spatial' &&
    [...world.field.bodies, ...world.field.balls].some((o) => o.baseHeightMeters)
  )
    throw new Error(
      'Сначала поставьте поднятые предметы на поле. В плоской модели высота не сохраняется.',
    );
  return extendRoboticsWorld(world, mode);
}

export function createRoboticsBody(
  kind: RoboticsBody['kind'],
  id: string,
  position: RoboticsPoint,
): RoboticsBody {
  const common = {
    id,
    ...position,
    headingRadians: 0,
    contactFrictionCoefficient: 0.35,
    restitution: 0.1,
  };
  if (kind === 'can')
    return {
      ...common,
      kind,
      label: 'Металлическая банка',
      radiusMeters: 0.033,
      heightMeters: 0.115,
      massKg: 0.04,
      slidingFrictionCoefficient: 0.35,
    };
  if (kind === 'box')
    return {
      ...common,
      kind,
      label: 'Кубик',
      widthMeters: 0.03,
      depthMeters: 0.03,
      heightMeters: 0.03,
      massKg: 0.02,
      slidingFrictionCoefficient: 0.3,
    };
  throw new Error('Неизвестный предмет.');
}

export function createRoboticsCurve(id: string, position: RoboticsPoint): RoboticsCurveMark {
  return {
    id,
    label: 'Плавный поворот',
    kind: 'curve',
    start: { ...position },
    control: { xMeters: position.xMeters + 0.3, yMeters: position.yMeters },
    end: { xMeters: position.xMeters + 0.3, yMeters: position.yMeters + 0.3 },
    widthMeters: 0.02,
    color: '#1e293b',
  };
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error(`Некорректные данные: ${label}.`);
  return value as Record<string, unknown>;
}

function motorProfiles(value: unknown): NonNullable<RoboticsPhysicsParameters['motors']> {
  const profiles = record(value, 'калибровка привода');
  const result: NonNullable<RoboticsPhysicsParameters['motors']> = {};
  for (const [id, entry] of Object.entries(profiles)) {
    if (id !== 'user' && id !== 'round' && id !== 'ev3') throw Error('Неизвестный тип двигателя.');
    const item = record(entry, 'характеристики двигателя');
    result[id] = {
      freeRpm: limited(item.freeRpm, 'обороты холостого хода', MOTOR_LIMITS.freeRpm),
      stallMilliNm: limited(item.stallMilliNm, 'момент остановки', MOTOR_LIMITS.stallMilliNm),
    };
  }
  return result;
}

function bounded(value: unknown, label: string, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum)
    throw new Error(`Недопустимое значение: ${label}.`);
  return value;
}

function limited(
  value: unknown,
  label: string,
  limits: { readonly min: number; readonly max: number },
): number {
  return bounded(value, label, limits.min, limits.max);
}

function identifier(value: unknown, label: string): string {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value.length > 64 ||
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  )
    throw new Error(`Некорректный идентификатор: ${label}.`);
  return value;
}

function colorValue(value: unknown): string {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value))
    throw new Error('Некорректный цвет поля или предмета.');
  return value;
}

// Position protection belongs to the editor. Only a fixed box changes contact mechanics.
function objectFlag(value: unknown, name: string): boolean {
  if (value !== undefined && typeof value !== 'boolean')
    throw new Error('Ожидался логический признак «' + name + '».');
  return value === true;
}

function courseZone(value: unknown): RoboticsCourseZone {
  const zone = record(value, 'контрольная зона');
  const role = zone.role;
  if (role !== 'start' && role !== 'checkpoint' && role !== 'finish')
    throw new Error('Неизвестное назначение зоны.');
  const sequence = bounded(zone.sequence, 'номер зоны', 1, 99);
  if (!Number.isInteger(sequence)) throw new Error('Номер зоны должен быть целым.');
  return {
    role,
    sequence,
    ink: objectFlag(zone.ink, 'разметка для датчиков'),
    tolerance: bounded(zone.tolerance, 'допуск направления', 5, 180),
    level: bounded(zone.level, 'высота зоны', 0, 3),
    ...(zone.headingRadians === undefined
      ? {}
      : { headingRadians: bounded(zone.headingRadians, 'угол зоны', -Math.PI, Math.PI) }),
    ...(zone.direction === undefined
      ? {}
      : { direction: bounded(zone.direction, 'направление въезда', -360, 360) }),
  };
}
function appearance(value: unknown): { appearance?: RoboticsObjectAppearance } {
  if (value === undefined) return {};
  const item = record(value, 'оформление предмета');
  const material = ROBOTICS_OBJECT_MATERIALS.find((name) => name === item.material);
  if (!material) throw new Error('Неизвестный материал предмета.');
  const suctionSurface = item.suctionSurface;
  if (
    suctionSurface !== undefined &&
    suctionSurface !== 'sealed-top' &&
    suctionSurface !== 'porous'
  )
    throw Error('Неизвестный тип поверхности для присоски.');
  const massMode = item.massMode;
  if (massMode !== undefined && massMode !== 'auto' && massMode !== 'manual')
    throw Error('Неизвестный способ расчёта массы.');
  return {
    appearance: {
      variantId: identifier(item.variantId, 'образец предмета'),
      material,
      color: colorValue(item.color),
      ...(massMode === undefined ? {} : { massMode }),
      ...(suctionSurface === undefined ? {} : { suctionSurface }),
      ...(item.infillPercent === undefined
        ? {}
        : { infillPercent: bounded(item.infillPercent, 'заполнение', 0, 100) }),
      ...(item.shellMm === undefined
        ? {}
        : { shellMm: bounded(item.shellMm, 'толщина стенки', 0.5, 30) }),
    },
  };
}

function label(value: unknown): { readonly label?: string } {
  if (value === undefined) return {};
  if (typeof value !== 'string' || value.trim() === '' || value.length > 80)
    throw new Error('Название предмета должно содержать от 1 до 80 символов.');
  return { label: value };
}

function collection(value: unknown, maximum: number, name: string): unknown[] {
  if (!Array.isArray(value) || value.length > maximum)
    throw new Error(`Недопустимый список «${name}»: не более ${maximum} предметов.`);
  return value;
}

export function decodeRobotCalibration(value: unknown): RoboticsWorldDocument['robot'] {
  const robot = record(value, 'размеры робота');
  return {
    bodyLengthMeters: bounded(robot.bodyLengthMeters, 'длина шасси', 0.05, 0.5),
    bodyWidthMeters: bounded(robot.bodyWidthMeters, 'ширина шасси', 0.05, 0.5),
    wheelRadiusMeters: bounded(robot.wheelRadiusMeters, 'радиус колеса', 0.01, 0.1),
    wheelWidthMeters: bounded(robot.wheelWidthMeters, 'ширина колеса', 0.005, 0.1),
    wheelTrackMeters: bounded(robot.wheelTrackMeters, 'колея', 0.05, 0.5),
    sensorForwardMeters: bounded(robot.sensorForwardMeters, 'смещение датчика вперёд', -0.3, 0.3),
    sensorLateralMeters: bounded(robot.sensorLateralMeters, 'смещение датчика вбок', -0.3, 0.3),
    sensorHeadingRadians: bounded(robot.sensorHeadingRadians, 'угол датчика', -Math.PI, Math.PI),
  };
}

/** Structural decoding is separate from the geometric acceptance in the public world facade. */
function parseRearLines(value: unknown) {
  const owners = new Set<string>();
  return collection(value, 34, 'задние датчики линии').map((raw) => {
    const { owner, count } = record(raw, 'задние датчики линии');
    if (
      typeof owner !== 'string' ||
      !/^(?:user|round|custom-[a-z0-9-]{1,48})$/.test(owner) ||
      owners.has(owner) ||
      (count !== 1 && count !== 2)
    )
      throw Error('Проверьте число задних датчиков и сборку.');
    owners.add(owner);
    return { owner, count: count as 1 | 2 };
  });
}
function parseRangeMounts(value: unknown): readonly StudioRangeMount[] {
  const sockets = new Set<string>();
  return collection(value, 34 * (STUDIO_RANGE_PORTS.length - 1), 'дополнительные дальномеры').map(
    (raw) => {
      const item = record(raw, 'дальномер');
      const { owner, port, sensor, enabled } = item;
      if (
        typeof owner !== 'string' ||
        !/^(?:user|round|custom-[a-z0-9-]{1,48})$/.test(owner) ||
        (port !== 2 &&
          port !== 3 &&
          port !== 4 &&
          port !== 5 &&
          port !== 6 &&
          port !== 7 &&
          port !== 8) ||
        (sensor !== 'hc-sr04' && sensor !== 'ping') ||
        typeof enabled !== 'boolean'
      )
        throw Error('Проверьте сборку, разъём и тип дальномера.');
      const key = owner + ':' + port;
      if (sockets.has(key)) throw Error('На один разъём можно подключить только один дальномер.');
      sockets.add(key);
      return {
        owner,
        port,
        sensor,
        enabled,
        forward: bounded(item.forward, 'смещение вперёд', -0.15, 0.15),
        left: bounded(item.left, 'смещение влево', -0.12, 0.12),
        height: bounded(item.height, 'высота дальномера', 0.02, 0.2),
        angle: bounded(item.angle, 'направление дальномера', -Math.PI, Math.PI),
      };
    },
  );
}
export function decodeRoboticsWorldDocument(value: unknown): RoboticsWorldDocument {
  const source = record(value, 'поле и робот');
  if (
    source.physicsProfile !== undefined &&
    ![
      'kinematic-rover-discs-v1',
      'kinematic-rover-bodies-v2',
      'rigid-body-2d-v1',
      'rigid-body-3d-v1',
    ].includes(String(source.physicsProfile))
  )
    throw new Error('Неизвестный физический профиль поля.');
  const extended =
    source.physicsProfile === 'kinematic-rover-bodies-v2' ||
    source.physicsProfile === 'rigid-body-2d-v1' ||
    source.physicsProfile === 'rigid-body-3d-v1';
  const baseHeight = (value: unknown) => {
    if (value === undefined || value === 0) return {};
    if (source.physicsProfile !== 'rigid-body-3d-v1')
      throw new Error('Для предметов над полем нужна динамика 3D.');
    return { baseHeightMeters: bounded(value, 'высота над полем', 0, 3) };
  };
  function tilts(item: Record<string, unknown>) {
    const tilt = (value: unknown, axis: string) => {
      if (value === undefined || value === 0) return 0;
      const radians = cleanTilt(bounded(value, 'наклон по ' + axis, -Math.PI, Math.PI));
      if (!radians) return 0;
      if (source.physicsProfile !== 'rigid-body-3d-v1')
        throw new Error('Для наклона предмета нужна динамика 3D.');
      return radians;
    };
    const tiltXRadians = tilt(item.tiltXRadians, 'X'),
      tiltYRadians = tilt(item.tiltYRadians, 'Y');
    return {
      ...(tiltXRadians ? { tiltXRadians } : {}),
      ...(tiltYRadians ? { tiltYRadians } : {}),
    };
  }
  const field = record(source.field, 'поле');
  const pose = record(source.initialPose, 'стартовая позиция');
  const bindings = record(source.bindings, 'привязки компонентов');
  const sizeMin = extended
    ? field.table === 'circle'
      ? 0.5
      : ROBOTICS_FIELD_LIMITS.widthMeters.min
    : 0.8;
  const widthMeters = bounded(
    field.widthMeters,
    'ширина поля',
    sizeMin,
    extended ? ROBOTICS_FIELD_LIMITS.widthMeters.max : 2.4,
  );
  const heightMeters = limited(field.heightMeters, 'высота поля', {
    min: sizeMin,
    max: extended ? ROBOTICS_FIELD_LIMITS.heightMeters.max : 2.4,
  });
  if (field.table === 'circle' && widthMeters !== heightMeters)
    throw Error('Для круга нужен один диаметр поля.');
  const diagonal = Math.hypot(widthMeters, heightMeters);
  const ids = new Set<string>();
  const objectId = (value: unknown): string => {
    const id = identifier(value, 'предмет');
    if (ids.has(id)) throw new Error('Идентификаторы предметов поля повторяются.');
    ids.add(id);
    return id;
  };
  const point = (value: unknown, name: string): RoboticsPoint => {
    const position = record(value, name);
    return {
      xMeters: bounded(position.xMeters, `X: ${name}`, 0, widthMeters),
      yMeters: bounded(position.yMeters, `Y: ${name}`, 0, heightMeters),
    };
  };
  const obstacles = collection(field.obstacles, ROBOTICS_SCENE_LIMITS.walls, 'стены').map(
    (value): RoboticsRectObstacle => {
      const obstacle = record(value, 'стена');
      return {
        id: objectId(obstacle.id),
        ...tilts(obstacle),
        ...label(obstacle.label),
        ...appearance(obstacle.appearance),
        ...(objectFlag(obstacle.editLocked, 'защита положения') && { editLocked: true }),
        xMeters: bounded(obstacle.xMeters, 'X стены', -diagonal, widthMeters),
        yMeters: bounded(obstacle.yMeters, 'Y стены', -diagonal, heightMeters),
        widthMeters: bounded(obstacle.widthMeters, 'ширина стены', 0.01, diagonal),
        heightMeters: bounded(obstacle.heightMeters, 'толщина стены', 0.01, diagonal),
        ...(obstacle.verticalHeightMeters === undefined
          ? {}
          : {
              verticalHeightMeters: bounded(obstacle.verticalHeightMeters, 'высота стены', 0.01, 1),
            }),
        ...(obstacle.baseHeightMeters === undefined
          ? {}
          : { baseHeightMeters: bounded(obstacle.baseHeightMeters, 'высота основания', 0, 1) }),
        ...(obstacle.massKg === undefined
          ? {}
          : {
              massKg: bounded(obstacle.massKg, 'масса стены', ROBOTICS_BODY_LIMITS.massKg.min, 30),
            }),
        headingRadians: bounded(
          obstacle.headingRadians === undefined ? 0 : obstacle.headingRadians,
          'угол стены',
          -Math.PI,
          Math.PI,
        ),
      };
    },
  );
  const balls = collection(
    field.balls === undefined ? [] : field.balls,
    ROBOTICS_SCENE_LIMITS.balls,
    'мячи',
  ).map((value): RoboticsBall => {
    const ball = record(value, 'мяч');
    return {
      id: objectId(ball.id),
      ...tilts(ball),
      ...(ball.headingRadians !== undefined && {
        headingRadians: bounded(ball.headingRadians, 'угол мяча', -Math.PI, Math.PI),
      }),
      ...label(ball.label),
      ...appearance(ball.appearance),
      ...(objectFlag(ball.editLocked, 'защита положения') && { editLocked: true }),
      ...point(ball, 'мяч'),
      ...baseHeight(ball.baseHeightMeters),
      radiusMeters: limited(ball.radiusMeters, 'радиус мяча', ROBOTICS_BALL_LIMITS.radiusMeters),
      massKg: limited(ball.massKg, 'масса мяча', ROBOTICS_BALL_LIMITS.massKg),
      frictionCoefficient: limited(
        ball.frictionCoefficient,
        'трение мяча',
        ROBOTICS_BALL_LIMITS.frictionCoefficient,
      ),
      restitution: limited(ball.restitution, 'упругость мяча', ROBOTICS_BALL_LIMITS.restitution),
      ...(extended
        ? {
            ...(ball.slidingFrictionCoefficient === undefined
              ? {}
              : {
                  slidingFrictionCoefficient: bounded(
                    ball.slidingFrictionCoefficient,
                    'скольжение мяча',
                    0,
                    1,
                  ),
                }),
            ...(ball.spinResistanceCoefficient === undefined
              ? {}
              : {
                  spinResistanceCoefficient: bounded(
                    ball.spinResistanceCoefficient,
                    'сопротивление вращению',
                    0,
                    1,
                  ),
                }),
            ...(ball.inertiaFactor === undefined
              ? {}
              : {
                  inertiaFactor: bounded(
                    ball.inertiaFactor,
                    'коэффициент инерции мяча',
                    0.4,
                    2 / 3,
                  ),
                }),
            rollingResistanceCoefficient: limited(
              ball.rollingResistanceCoefficient ?? 0.02,
              'сопротивление качению',
              ROBOTICS_BALL_LIMITS.rollingResistanceCoefficient,
            ),
            contactFrictionCoefficient: limited(
              ball.contactFrictionCoefficient ?? 0.3,
              'контактное трение',
              ROBOTICS_BALL_LIMITS.contactFrictionCoefficient,
            ),
          }
        : {}),
    };
  });
  const floorMarks = collection(
    field.floorMarks === undefined ? [] : field.floorMarks,
    ROBOTICS_SCENE_LIMITS.floorMarks,
    'разметка',
  ).map((value): RoboticsFloorMark => {
    const mark = record(value, 'разметка');
    if (typeof mark.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(mark.color))
      throw new Error('Цвет разметки должен иметь формат #RRGGBB.');
    if (mark.zone !== undefined && (!extended || mark.kind !== 'area'))
      throw new Error('Для контрольной зоны требуется расширенное поле.');
    const surfaceId =
      mark.surfaceId == null ? mark.surfaceId : identifier(mark.surfaceId, 'опора разметки');
    if (
      surfaceId !== undefined &&
      (mark.kind === 'area' ||
        (surfaceId !== null &&
          !obstacles.some(
            (wall) => wall.id === surfaceId && terrainParts(wall).some((part) => part.road),
          )))
    )
      throw new Error('В разметке указана неизвестная опора.');
    let group: RoboticsMarkGroup = {};
    if (extended && (mark.groupId !== undefined || mark.groupPivot !== undefined)) {
      if (mark.kind !== 'line' && mark.kind !== 'curve')
        throw new Error('Штамп состоит из линий и кривых.');
      group = {
        ...(mark.tileWidthMeters !== undefined || mark.tileDepthMeters !== undefined
          ? {
              tileWidthMeters: limited(
                mark.tileWidthMeters,
                'ширина плитки',
                ROBOTICS_TILE_LIMITS.sizeMeters,
              ),
              tileDepthMeters: limited(
                mark.tileDepthMeters,
                'длина плитки',
                ROBOTICS_TILE_LIMITS.sizeMeters,
              ),
            }
          : {}),
        ...(mark.tileHeadingRadians !== undefined
          ? {
              tileHeadingRadians: bounded(
                mark.tileHeadingRadians,
                'угол плитки',
                -Math.PI,
                Math.PI,
              ),
            }
          : {}),
        ...(mark.backingMeters === undefined
          ? {}
          : {
              backingMeters: limited(
                mark.backingMeters,
                'размер плитки',
                ROBOTICS_TILE_LIMITS.sizeMeters,
              ),
            }),
        groupId: identifier(mark.groupId, 'штамп'),
        groupPivot: point(mark.groupPivot, 'центр штампа'),
      };
    }
    const common = {
      id: objectId(mark.id),
      ...(surfaceId !== undefined ? { surfaceId } : {}),
      ...label(mark.label),
      color: mark.color,
      ...group,
      ...(objectFlag(mark.editLocked, 'защита разметки') && { editLocked: true }),
    };
    if (mark.kind === 'line') {
      const start = point(mark.start, 'начало линии');
      const end = point(mark.end, 'конец линии');
      if (
        Math.hypot(end.xMeters - start.xMeters, end.yMeters - start.yMeters) <
        (group.groupId ? 0.001 : 0.02)
      )
        throw new Error('Длина линии должна быть не меньше 2 см.');
      return {
        ...common,
        kind: 'line',
        start,
        end,
        widthMeters: bounded(mark.widthMeters, 'толщина линии', group.groupId ? 0.003 : 0.005, 0.2),
      };
    }
    if (extended && mark.kind === 'curve') {
      const start = point(mark.start, 'начало кривой');
      const control = point(mark.control, 'точка поворота');
      const end = point(mark.end, 'конец кривой');
      if (Math.hypot(start.xMeters - end.xMeters, start.yMeters - end.yMeters) < 0.02)
        throw new Error('Концы кривой должны быть разделены минимум на 2 см.');
      return {
        ...common,
        kind: 'curve',
        start,
        control,
        end,
        widthMeters: bounded(mark.widthMeters, 'толщина кривой', 0.005, 0.2),
      };
    }
    if (mark.kind !== 'area') throw new Error('Неизвестный тип напольной разметки.');
    return {
      ...common,
      kind: 'area',
      ...point(mark, 'цветная зона'),
      ...(mark.zone === undefined ? {} : { zone: courseZone(mark.zone) }),
      widthMeters: bounded(mark.widthMeters, 'ширина зоны', 0.02, widthMeters),
      heightMeters: bounded(mark.heightMeters, 'высота зоны', 0.02, heightMeters),
    };
  });
  const visuals =
    field.visuals === undefined
      ? undefined
      : collection(field.visuals, ROBOTICS_SCENE_LIMITS.visuals, 'рисунки и изображения').map(
          (value): RoboticsFieldDecoration => {
            const visual = record(value, 'графический элемент');
            if (!['rectangle', 'circle', 'text', 'image'].includes(String(visual.kind)))
              throw new Error('Неизвестный тип графического элемента.');
            const kind = visual.kind as RoboticsFieldDecoration['kind'];
            const shape = {
              id: objectId(visual.id),
              ...label(visual.label),
              kind,
              ...point(visual, 'графический элемент'),
              widthMeters: bounded(visual.widthMeters, 'ширина элемента', 0.02, widthMeters),
              heightMeters: bounded(visual.heightMeters, 'высота элемента', 0.02, heightMeters),
              strokeColor: String(visual.strokeColor),
              fillColor: String(visual.fillColor),
              fillEnabled: visual.fillEnabled === true,
              rotationRadians: bounded(
                visual.rotationRadians ?? 0,
                'поворот элемента',
                -Math.PI,
                Math.PI,
              ),
            };
            if (
              !/^#[0-9a-fA-F]{6}$/.test(shape.strokeColor) ||
              !/^#[0-9a-fA-F]{6}$/.test(shape.fillColor) ||
              typeof visual.fillEnabled !== 'boolean'
            )
              throw new Error('Некорректные параметры цвета или заливки.');
            if (
              shape.xMeters + shape.widthMeters > widthMeters + 1e-8 ||
              shape.yMeters + shape.heightMeters > heightMeters + 1e-8
            )
              throw new Error('Графический элемент выходит за границы поля.');
            if (kind === 'circle' && Math.abs(shape.widthMeters - shape.heightMeters) > 1e-8)
              throw new Error('Для окружности ширина и высота должны совпадать.');
            if (kind === 'text') {
              if (
                typeof visual.text !== 'string' ||
                visual.text.trim().length === 0 ||
                visual.text.length > 120 ||
                Array.from(visual.text).some((character) => {
                  const code = character.charCodeAt(0);
                  return code <= 8 || code === 11 || (code >= 14 && code <= 31);
                })
              )
                throw new Error('Надпись должна содержать от 1 до 120 символов.');
              return { ...shape, text: visual.text };
            }
            if (kind === 'image') {
              if (
                typeof visual.imageData !== 'string' ||
                visual.imageData.length > 240_000 ||
                !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(
                  visual.imageData,
                )
              )
                throw new Error('Картинка должна быть PNG, JPEG или WebP до 180 КБ.');
              let imageProbe: RoboticsFieldDecoration['imageProbe'];
              if (visual.imageProbe !== undefined) {
                const probe = record(visual.imageProbe, 'разметка изображения');
                const width = bounded(probe.width, 'ширина карты', 1, 256);
                const height = bounded(probe.height, 'высота карты', 1, 256);
                if (
                  !Number.isInteger(width) ||
                  !Number.isInteger(height) ||
                  width * height > 24576 ||
                  typeof probe.rgb !== 'string' ||
                  probe.rgb.length !== 4 * width * height ||
                  !/^[A-Za-z0-9+/]+$/.test(probe.rgb)
                )
                  throw Error('Некорректная карта цветов изображения.');
                imageProbe = { width, height, rgb: probe.rgb };
              }
              if (objectFlag(visual.imageSensing, 'Датчики видят изображение') && !imageProbe)
                throw Error('Не задана карта цветов изображения.');
              return {
                ...shape,
                ...(imageProbe ? { imageProbe } : {}),
                ...(visual.imageSensing === undefined
                  ? {}
                  : { imageSensing: visual.imageSensing === true }),
                ...(visual.imageAspect === undefined
                  ? {}
                  : {
                      imageAspect: bounded(
                        visual.imageAspect,
                        'пропорции изображения',
                        0.001,
                        1000,
                      ),
                    }),
                imageData: visual.imageData,
                ...(visual.imageOpacity === undefined
                  ? {}
                  : {
                      imageOpacity: bounded(
                        visual.imageOpacity,
                        'непрозрачность изображения',
                        0,
                        1,
                      ),
                    }),
              };
            }
            return shape;
          },
        );
  const embeddedImageLength =
    visuals?.reduce(
      (sum, visual) => sum + (visual.imageData?.length ?? 0) + (visual.imageProbe?.rgb.length ?? 0),
      0,
    ) ?? 0;
  if (embeddedImageLength > 480_000)
    throw new Error('Общий размер картинок поля превышает 360 КБ. Уменьшите изображения.');
  const bodies: RoboticsBody[] = extended
    ? collection(field.bodies, ROBOTICS_SCENE_LIMITS.bodies, 'предметы').map((value) => {
        const body = record(value, 'предмет');
        const common: RoboticsBodyBase = {
          ...tilts(body),
          id: objectId(body.id),
          ...label(body.label),
          ...appearance(body.appearance),
          ...(objectFlag(body.editLocked, 'защита положения') && { editLocked: true }),
          ...point(body, 'предмет'),
          ...baseHeight(body.baseHeightMeters),
          headingRadians: bounded(body.headingRadians, 'угол предмета', -Math.PI, Math.PI),
          heightMeters: limited(
            body.heightMeters,
            'высота предмета',
            ROBOTICS_BODY_LIMITS.heightMeters,
          ),
          massKg: limited(body.massKg, 'масса предмета', ROBOTICS_BODY_LIMITS.massKg),
          slidingFrictionCoefficient: limited(
            body.slidingFrictionCoefficient,
            'трение скольжения',
            ROBOTICS_BODY_LIMITS.slidingFrictionCoefficient,
          ),
          contactFrictionCoefficient: limited(
            body.contactFrictionCoefficient,
            'контактное трение',
            ROBOTICS_BODY_LIMITS.contactFrictionCoefficient,
          ),
          restitution: limited(body.restitution, 'упругость', ROBOTICS_BODY_LIMITS.restitution),
        };
        if (body.kind !== 'box' && body.fixed !== undefined)
          throw new Error('В опыте закрепляются только бруски.');
        if (body.kind === 'can')
          return {
            ...common,
            kind: 'can',
            ...(body.inertiaFactor === undefined
              ? {}
              : {
                  inertiaFactor: bounded(body.inertiaFactor, 'коэффициент инерции банки', 0.5, 1),
                }),
            ...(body.rollingResistanceCoefficient === undefined
              ? {}
              : {
                  rollingResistanceCoefficient: bounded(
                    body.rollingResistanceCoefficient,
                    'качение банки',
                    0,
                    1,
                  ),
                }),
            radiusMeters: limited(
              body.radiusMeters,
              'радиус банки',
              ROBOTICS_BODY_LIMITS.radiusMeters,
            ),
          };
        if (body.kind === 'box')
          return {
            ...common,
            kind: 'box',
            ...(objectFlag(body.fixed, 'закрепление предмета') && { fixed: true }),
            widthMeters: limited(
              body.widthMeters,
              'ширина бруска',
              ROBOTICS_BODY_LIMITS.widthMeters,
            ),
            depthMeters: limited(
              body.depthMeters,
              'глубина бруска',
              ROBOTICS_BODY_LIMITS.depthMeters,
            ),
          };
        throw new Error('Неизвестный тип предмета.');
      })
    : [];
  if (extended && movableCount(balls, bodies) > ROBOTICS_SCENE_LIMITS.dynamicBodies)
    throw new Error(
      `На поле допускается не более ${ROBOTICS_SCENE_LIMITS.dynamicBodies} подвижных предметов.`,
    );
  const groups = new Map<string, RoboticsPoint & Pick<RoboticsMarkGroup, 'surfaceId'>>();
  for (const mark of floorMarks)
    if (mark.groupId && mark.groupPivot) {
      if (ids.has(mark.groupId)) throw new Error('Идентификатор штампа совпадает с предметом.');
      const previous = groups.get(mark.groupId);
      if (
        previous &&
        (previous.xMeters !== mark.groupPivot.xMeters ||
          previous.yMeters !== mark.groupPivot.yMeters)
      )
        throw new Error('Части штампа должны иметь общий центр.');
      if (previous && previous.surfaceId !== mark.surfaceId)
        throw new Error('Части штампа должны находиться на одной поверхности.');
      groups.set(mark.groupId, { ...mark.groupPivot, surfaceId: mark.surfaceId });
    }
  let physics: RoboticsPhysicsParameters | undefined;
  let extraField: Partial<RoboticsWorldV3Document['field']> = {};
  if (extended) {
    const parameters = record(source.physics, 'параметры физики');
    if (parameters.accuracy !== 'balanced' && parameters.accuracy !== 'precise')
      throw new Error('Неизвестная точность физики.');
    if (
      parameters.massSource !== undefined &&
      parameters.massSource !== 'assembly' &&
      parameters.massSource !== 'manual'
    )
      throw new Error('Неизвестный источник массы робота.');
    if (
      parameters.driveMode !== undefined &&
      parameters.driveMode !== 'realistic' &&
      parameters.driveMode !== 'ideal'
    )
      throw new Error('Неизвестная модель привода.');
    if (
      parameters.stopMode !== undefined &&
      parameters.stopMode !== 'brake' &&
      parameters.stopMode !== 'coast'
    )
      throw new Error('Неизвестный режим остановки.');
    physics = {
      ...(parameters.stopMode === undefined ? {} : { stopMode: parameters.stopMode }),
      ...(parameters.driveMode === undefined ? {} : { driveMode: parameters.driveMode }),
      ...(parameters.motors === undefined ? {} : { motors: motorProfiles(parameters.motors) }),
      ...(parameters.driveMismatch === undefined
        ? {}
        : { driveMismatch: bounded(parameters.driveMismatch, 'разброс пары', 0, 12) }),
      ...(parameters.massSource !== undefined ? { massSource: parameters.massSource } : {}),
      accuracy: parameters.accuracy,
      robotMassKg: limited(
        parameters.robotMassKg,
        'масса робота',
        ROBOTICS_PHYSICS_PARAMETER_LIMITS.robotMassKg,
      ),
      maxWheelForceNewton: limited(
        parameters.maxWheelForceNewton,
        'тяга колеса',
        ROBOTICS_PHYSICS_PARAMETER_LIMITS.maxWheelForceNewton,
      ),
      tireFrictionCoefficient: limited(
        parameters.tireFrictionCoefficient,
        'сцепление колёс',
        ROBOTICS_PHYSICS_PARAMETER_LIMITS.tireFrictionCoefficient,
      ),
    };
    if (!ROBOTICS_FIELD_SURFACES.some((surface) => surface.id === field.surface))
      throw new Error('Неизвестное покрытие поля.');
    const tiles = record(field.tiles, 'плитки');
    if (typeof tiles.enabled !== 'boolean') throw new Error('Некорректная видимость плиток.');
    const tuning =
      field.surfaceTuning === undefined ? undefined : record(field.surfaceTuning, 'покрытие поля');
    extraField = {
      ...(tuning
        ? {
            surfaceTuning: {
              ...(tuning.grip === undefined
                ? {}
                : { grip: bounded(tuning.grip, 'сцепление покрытия', 0, 2) }),
              ...(tuning.resistance === undefined
                ? {}
                : { resistance: bounded(tuning.resistance, 'сопротивление покрытия', 0, 4) }),
            },
          }
        : {}),
      bodies: bodies.map((body) => restoreRampContact(obstacles, body)),
      surface: field.surface as RoboticsFieldSurface,
      tiles: {
        enabled: tiles.enabled,
        sizeMeters: limited(tiles.sizeMeters, 'сторона плитки', ROBOTICS_TILE_LIMITS.sizeMeters),
      },
    };
  }
  const world: RoboticsWorldDocument = {
    physicsProfile: extended
      ? (source.physicsProfile as RoboticsWorldV3Document['physicsProfile'])
      : 'kinematic-rover-discs-v1',
    ...(physics ? { physics } : {}),
    field: {
      widthMeters,
      heightMeters,
      gridMeters: limited(
        field.gridMeters,
        'шаг сетки',
        extended ? { min: 0.02, max: 1 } : ROBOTICS_FIELD_LIMITS.gridMeters,
      ),
      ...(objectFlag(field.robotEditLocked, 'защита старта') && { robotEditLocked: true }),
      ...(field.checkpointOrder === undefined
        ? {}
        : { checkpointOrder: objectFlag(field.checkpointOrder, 'Зоны по порядку') }),
      ...(field.templateLabel === undefined
        ? {}
        : { templateLabel: identifier(field.templateLabel, 'название поля') }),
      ...(field.table === 'circle' ? { table: 'circle' as const } : {}),
      ...(field.border === undefined ? {} : { border: objectFlag(field.border, 'Бортики') }),
      ...(field.snapEnabled === undefined
        ? {}
        : { snapEnabled: objectFlag(field.snapEnabled, 'Привязка') }),
      ...(field.snapDistance === undefined
        ? {}
        : { snapDistance: bounded(field.snapDistance, 'радиус привязки', 0.001, 0.1) }),
      ...(field.floorColor === undefined ? {} : { floorColor: colorValue(field.floorColor) }),
      obstacles,
      balls: balls.map((ball) => restoreRampContact(obstacles, ball)),
      floorMarks,
      ...(visuals ? { visuals } : {}),
      ...extraField,
    },
    ...(source.rearLines === undefined ? {} : { rearLines: parseRearLines(source.rearLines) }),
    ...(source.rangeMounts === undefined
      ? {}
      : { rangeMounts: parseRangeMounts(source.rangeMounts) }),
    robot: decodeRobotCalibration(source.robot),
    initialPose: {
      ...point(pose, 'стартовая позиция'),
      headingRadians: bounded(pose.headingRadians, 'стартовый угол', -Math.PI, Math.PI),
    },
    bindings: {
      boardId: identifier(bindings.boardId, 'Arduino'),
      leftMotorId: identifier(bindings.leftMotorId, 'левый мотор'),
      rightMotorId: identifier(bindings.rightMotorId, 'правый мотор'),
      distanceSensorId: identifier(bindings.distanceSensorId, 'датчик расстояния'),
    },
  };
  if (new Set(Object.values(world.bindings)).size !== 4)
    throw new Error('Arduino, два мотора и датчик должны иметь разные идентификаторы.');
  return world;
}
