/* @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  createInitialRoboticsProject,
  prepareStudioDriveProject,
  STUDIO_SONAR_DRIVE_EXAMPLE,
} from '@asa-lab/robotics/document';
import {
  configureProductionLibrary,
  type OwnerCatalogManifest,
} from '../../apps/web/src/electronics/production-manifest-adapter';
import {
  toRoboticsWebProject,
  validateRoboticsBindings,
  withRoboticsWorld,
  parseRoboticsProject,
} from '../../apps/web/src/robotics/robotics-project';

it('round trips a PING field edit through the browser adapter and validates the real catalog', () => {
  configureProductionLibrary(
    JSON.parse(
      readFileSync('apps/web/public/assets/electronics/component-database/catalog.json', 'utf8'),
    ) as OwnerCatalogManifest,
  );
  const prepared = prepareStudioDriveProject({
    ...createInitialRoboticsProject(),
    studioDrive: { active: true, source: STUDIO_SONAR_DRIVE_EXAMPLE },
    studioAssembly: {
      version: 1,
      arms: {},
      selected: 'user',
      rovers: { user: { parts: { sensor: 'sensor-ping3' } } },
    },
  });
  if (!prepared.ok) throw new Error(prepared.message);
  const project = toRoboticsWebProject(prepared.project);
  expect(validateRoboticsBindings(project)).toBeNull();
  const { world } = project;
  const next = withRoboticsWorld(project, {
    ...world,
    initialPose: { ...world.initialPose, xMeters: world.initialPose.xMeters + 0.12 },
  });
  const sonar = (p: typeof project) =>
    p.circuit.components.find((c) => c.id === world.bindings.distanceSensorId);
  expect(sonar(next)?.stateProperties?.distanceMeters).not.toEqual(
    sonar(project)?.stateProperties?.distanceMeters,
  );
  expect(sonar(next)?.stateProperties?.echoAvailable).toBeUndefined();
  expect(validateRoboticsBindings(next)).toBeNull();
  const parsed = parseRoboticsProject(JSON.parse(JSON.stringify(next)));
  if (!parsed.ok) throw new Error(parsed.message);
  expect(sonar(parsed.project)?.componentTypeId).toBe('ultrasonic-sensor');
  expect(validateRoboticsBindings(parsed.project)).toBeNull();
});
