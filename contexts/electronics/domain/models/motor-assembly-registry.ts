import type { SchematicComponent } from '../document.js';
import * as standard from './brushed-motor-profiles.js';
import { N20_PROFILE, N20_SOURCE } from './n20-gearmotor.js';

export {
  DEFAULT_BRUSHED_MOTOR_PROFILE_IDS,
  MOTOR_ASSEMBLY_PROFILE_PROPERTY,
  type MotorComponentTypeId,
  type MotorNumericParameter,
  type MotorParameterBasis,
  type MotorProfileSelectionError,
  type MotorProfileSource,
  type MotorReferencePoint,
} from './brushed-motor-profiles.js';

// The original motor catalogue is the source of the calibrated TT fixture.
// Extend it without changing the historical catalogue or its default choices.
export type MotorTransmissionProfile = Omit<standard.MotorTransmissionProfile, 'material'> & {
  readonly material: standard.MotorTransmissionProfile['material'] | 'metal';
};
export type BrushedMotorAssemblyProfile = Omit<
  standard.BrushedMotorAssemblyProfile,
  'transmission'
> & {
  readonly transmission: MotorTransmissionProfile;
};
export type MotorProfileSelection =
  | standard.MotorProfileSelection
  | { readonly ok: true; readonly profile: BrushedMotorAssemblyProfile };

export const BRUSHED_MOTOR_PROFILE_REGISTRY_VERSION = 3;
export const BRUSHED_MOTOR_PROFILE_SOURCES: readonly standard.MotorProfileSource[] = [
  ...standard.BRUSHED_MOTOR_PROFILE_SOURCES,
  N20_SOURCE,
];
export const BRUSHED_MOTOR_ASSEMBLY_PROFILES: readonly BrushedMotorAssemblyProfile[] = [
  ...standard.BRUSHED_MOTOR_ASSEMBLY_PROFILES,
  N20_PROFILE,
];

export function resolveBrushedMotorProfileSelection(
  component: SchematicComponent,
): MotorProfileSelection {
  if (
    component.stateProperties?.[standard.MOTOR_ASSEMBLY_PROFILE_PROPERTY] !== N20_PROFILE.profileId
  )
    return standard.resolveBrushedMotorProfileSelection(component);
  if (component.componentTypeId === 'gearmotor') return { ok: true, profile: N20_PROFILE };
  if (component.componentTypeId !== 'dc-motor' && component.componentTypeId !== 'vibration-motor')
    return standard.resolveBrushedMotorProfileSelection(component);
  return {
    ok: false,
    error: {
      code: 'incompatible_motor_profile',
      message: `Профиль ${N20_PROFILE.profileId} несовместим с ${component.componentTypeId}.`,
    },
  };
}

export function validateBrushedMotorProfileRegistry(): readonly string[] {
  const issues = [...standard.validateBrushedMotorProfileRegistry()];
  if (standard.brushedMotorProfile(N20_PROFILE.profileId)) issues.push('Duplicate N20 profile ID');
  if (standard.BRUSHED_MOTOR_PROFILE_SOURCES.some((source) => source.id === N20_SOURCE.id))
    issues.push('Duplicate N20 source ID');
  const ids = new Set(BRUSHED_MOTOR_PROFILE_SOURCES.map((source) => source.id));
  const inspect = (entry: unknown): void => {
    if (!entry || typeof entry !== 'object') return;
    if ('value' in entry) {
      const metric = entry as standard.MotorNumericParameter;
      if (
        !Number.isFinite(metric.value) ||
        metric.value <= 0 ||
        !metric.sourceIds.length ||
        !metric.sourceIds.every((id) => ids.has(id))
      )
        issues.push('Invalid N20 parameter ' + metric.unit);
    } else Object.values(entry).forEach(inspect);
  };
  inspect(N20_PROFILE);
  const { transmission, referencePoints } = N20_PROFILE;
  if (
    transmission.efficiencyLowerBound.value > transmission.efficiencyUpperBound.value ||
    transmission.efficiencyUpperBound.value > 1 ||
    N20_PROFILE.warningTemperatureCelsius.value >= N20_PROFILE.failureTemperatureCelsius.value
  )
    issues.push('Invalid N20 operating limits');
  for (const point of referencePoints) {
    if (
      !ids.has(point.sourceId) ||
      Object.values(point).some(
        (value) => typeof value === 'number' && (!Number.isFinite(value) || value <= 0),
      )
    )
      issues.push('Invalid N20 reference');
  }
  return issues;
}

function ordinalCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function brushedMotorProfile(profileId: string): BrushedMotorAssemblyProfile | undefined {
  return BRUSHED_MOTOR_ASSEMBLY_PROFILES.find((profile) => profile.profileId === profileId);
}

export function brushedMotorProfilesForComponent(
  componentTypeId: standard.MotorComponentTypeId,
): readonly BrushedMotorAssemblyProfile[] {
  return BRUSHED_MOTOR_ASSEMBLY_PROFILES.filter(
    (profile) => profile.componentTypeId === componentTypeId,
  ).sort((left, right) => ordinalCompare(left.profileId, right.profileId));
}

export function canonicalBrushedMotorProfileRegistry(): string {
  return JSON.stringify({
    registryVersion: BRUSHED_MOTOR_PROFILE_REGISTRY_VERSION,
    sources: [...BRUSHED_MOTOR_PROFILE_SOURCES].sort((left, right) =>
      ordinalCompare(left.id, right.id),
    ),
    profiles: [...BRUSHED_MOTOR_ASSEMBLY_PROFILES].sort((left, right) =>
      ordinalCompare(left.profileId, right.profileId),
    ),
    defaults: standard.DEFAULT_BRUSHED_MOTOR_PROFILE_IDS,
  });
}

export function canonicalBrushedMotorReferenceFixtures(): string {
  return JSON.stringify({
    schema: 'asa-lab.electronics-brushed-motor-reference-fixtures.v1',
    registryVersion: BRUSHED_MOTOR_PROFILE_REGISTRY_VERSION,
    profiles: [...BRUSHED_MOTOR_ASSEMBLY_PROFILES]
      .sort((left, right) => ordinalCompare(left.profileId, right.profileId))
      .map((profile) => ({
        profileId: profile.profileId,
        profileVersion: profile.profileVersion,
        componentTypeId: profile.componentTypeId,
        fitReferenceVoltageVolt: profile.fitReferenceVoltageVolt,
        referencePoints: profile.referencePoints,
      })),
  });
}
