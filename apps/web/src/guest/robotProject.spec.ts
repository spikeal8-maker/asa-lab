import { test } from 'vitest';
import assert from 'node:assert/strict';
import {
  createStudioBlockWorkspace,
  createStudioRoboticsProject,
  generateStudioBlockPython,
  parseRoboticsProject,
  prepareStudioDriveProject,
} from '@asa-lab/robotics/document';
import { createStudioEmptyField, setRoboticsPhysicsMode } from '@asa-lab/robotics/world-document';
import { prepareTrack } from './robotProject';

const route = ['drive(188)\nleft(55.4)\ndrive(109.3)', 188, 0, 1, 1, 0, '', 65, 25];

test('the Studio parser and compiler accept the default route after a JSON roundtrip', () => {
  const transfer = prepareTrack(route);
  const result = parseRoboticsProject(JSON.parse(JSON.stringify(transfer.document)));
  assert.ok(result.ok);
  assert.equal(result.project.schemaVersion, 3);
  assert.equal(result.project.studioAssembly?.selected, 'user');
  assert.equal(result.project.world.field.obstacles.length, 1);
  assert.equal(result.project.world.field.floorMarks.length, 3);
  assert.equal(result.project.studioDrive?.mode, 'python');
  assert.ok(prepareStudioDriveProject(result.project).ok);
  assert.equal(transfer.classify(result.project), 'saved');
});

test('a blank TT document is distinguished from a changed personal project', () => {
  const workspace = createStudioBlockWorkspace();
  const blank = {
    ...createStudioRoboticsProject(setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial')),
    studioDrive: {
      active: true,
      mode: 'blocks',
      pythonEdited: false,
      source: generateStudioBlockPython(workspace),
      workspace,
    },
  };
  const transfer = prepareTrack(route);
  assert.equal(transfer.classify(blank), 'empty');
  const parsed = parseRoboticsProject(blank);
  assert.ok(parsed.ok);
  assert.equal(transfer.classify(parsed.project), 'empty');
  assert.equal(transfer.classify({ ...blank, title: 'Моя правка' }), 'changed');
  assert.equal(transfer.classify({}), 'changed');
});

test('Studio accepts a manual route with the sensor disabled and the longest guest program', () => {
  const manual = prepareTrack(['right(20)\ndrive(50)', 20, 0, 0, 0, 1, '', 90, 70]);
  assert.equal(manual.document.world.field.obstacles.length, 0);
  assert.doesNotMatch(manual.document.studioDrive!.source, /distance_cm/);
  const many = prepareTrack(['drive(4)\n'.repeat(30), 20, 0, 1, 1, 1, '', 45, 5]);
  assert.ok(prepareStudioDriveProject(many.document).ok);
});
