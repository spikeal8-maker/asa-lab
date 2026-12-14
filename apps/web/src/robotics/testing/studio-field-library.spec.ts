import { describe, it, expect } from 'vitest';
import {
  createStudioEmptyField,
  parseRoboticsWorldDocument,
  measureRoboticsDistance,
  terrainHeight,
} from '../world';
import { studioFields, studioScene, trainingCourses } from '../studio-field-library';
import {
  createRoboticsTileStamp,
  type RoboticsTileStampKind,
} from '@asa-lab/robotics/world-authoring';
import { sampleEv3Floor } from '../studio-ev3-preview';
import { exportRoboticsField } from '../field-files';
import atlas from '../assets/studio-field-catalog.json';

describe('Studio v29 fields in the Lab document', () => {
  it('retains the full field library and course palette', () => {
    expect(new Set(studioFields.map((field) => field.id)).size).toBe(37);
    expect(atlas.ids.filter((id) => id.startsWith('stamp-'))).toHaveLength(15);
  });
  it.each([...trainingCourses, ...studioFields])('opens, validates and reopens $id', (template) => {
    const project = createStudioEmptyField();
    const proposal = { ...project, ...studioScene(template) };
    const parsed = parseRoboticsWorldDocument(proposal);
    if (!parsed.ok) throw new Error(template.id + ' ' + parsed.message);
    const world = parsed.world;
    expect(world.field.widthMeters).toBe(template.width);
    expect(world.field.heightMeters).toBe(template.depth);
    expect(world.initialPose).toEqual(proposal.initialPose);
    expect(
      world.field.balls.length + world.field.obstacles.length + (world.field.bodies?.length ?? 0),
    ).toBe(template.objects.filter((item) => !item.variant.startsWith('zone-')).length);
    expect(new TextEncoder().encode(exportRoboticsField(world)).length).toBeLessThan(512000);
    expect(parseRoboticsWorldDocument(JSON.parse(JSON.stringify(world)))).toEqual(parsed);
  });
  it('admits a rover between the posts, and samples the actual slope', () => {
    const scene = (id: string) => ({
      ...createStudioEmptyField(),
      ...studioScene(studioFields.find((field) => field.id === id)!),
    });
    const garage = scene('garage');
    const range = measureRoboticsDistance(garage, garage.initialPose);
    expect(range.distanceMeters).toBeGreaterThan(0.65);
    const ramp = scene('ramp');
    expect(terrainHeight(ramp.field.obstacles, 0.9, 0.6)).toBeCloseTo(0.015);
    expect(terrainHeight(ramp.field.obstacles, 0.9, 0.9)).toBeCloseTo(0.03);
  });
  it.each(atlas.ids.filter((id) => id.startsWith('stamp-')))(
    'places %s in four orientations',
    (id) => {
      const kind = id.slice(6) as RoboticsTileStampKind;
      for (const turns of [0, 1, 2, 3]) {
        const { world } = createRoboticsTileStamp(
          kind,
          createStudioEmptyField(),
          { xMeters: 0, yMeters: 0 },
          turns,
        );
        expect(world.field.floorMarks.length).toBeGreaterThan(0);
        if (kind === 'straight-inverse') {
          expect(sampleEv3Floor(world.field, { xMeters: 0.15, yMeters: 0.15 }).kind).toBe('mark');
          expect(sampleEv3Floor(world.field, { xMeters: 0.05, yMeters: 0.05 })).toEqual({
            kind: 'floor',
            color: '#27323d',
          });
        }
      }
    },
  );
});
