import {
  createStudioBlockWorkspace,
  createStudioRoboticsProject,
  generateStudioBlockPython,
  parseRoboticsProject,
  prepareStudioDriveProject,
} from '@asa-lab/robotics/document';
import { createStudioEmptyField, setRoboticsPhysicsMode } from '@asa-lab/robotics/world-document';
import { translateTrack } from './route';

// PostgreSQL JSONB may reorder keys. Compare normalized source documents,
// never their preview, project title, or compiled microcontroller output.
function canonical(value: unknown) {
  return JSON.stringify(value, (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}

export function prepareTrack(values: unknown[]) {
  const route = translateTrack(values);
  // Mirrors the current robotics module's createEmptyProject, including the
  // default block workspace. Fail closed on a different project template.
  const base = createStudioRoboticsProject(
    setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial'),
  );
  const workspace = createStudioBlockWorkspace();
  const empty = parseRoboticsProject({
    ...base,
    studioDrive: {
      active: true,
      mode: 'blocks',
      pythonEdited: false,
      source: generateStudioBlockPython(workspace),
      workspace,
    },
  });
  if (!empty.ok) throw new Error(empty.message);
  const proposed = parseRoboticsProject({
    ...base,
    title: 'Маршрут TT',
    studioDrive: { active: true, mode: 'python', source: route.python, pythonEdited: true },
    world: {
      ...base.world,
      initialPose: route.initialPose,
      field: { ...base.world.field, ...route.field },
    },
  });
  if (!proposed.ok) throw new Error(proposed.message);
  const compiled = prepareStudioDriveProject(proposed.project);
  if (!compiled.ok) throw new Error(compiled.message);
  const blank = canonical(empty.project);
  const target = canonical(proposed.project);
  return {
    document: proposed.project,
    classify(document: unknown): 'empty' | 'saved' | 'changed' {
      const parsed = parseRoboticsProject(document);
      if (!parsed.ok) return 'changed';
      const value = canonical(parsed.project);
      return value === target ? 'saved' : value === blank ? 'empty' : 'changed';
    },
  };
}
