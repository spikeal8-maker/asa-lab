import { describe, expect, it } from 'vitest';
import { createEmptyThreeDDocument, createThreeDNode, type ThreeDNode } from '@asa-lab/three-d';
import { convertLegacyModel, UnsupportedLegacyModel } from './cad-legacy-converter.js';
import { copyOptions } from './cad-legacy-cli.js';
import { splitLegacyGlyph } from './cad-legacy-outlines.js';

const box = createThreeDNode('box', 'box');
const scene = (...nodes: ThreeDNode[]) => ({ ...createEmptyThreeDDocument(), nodes });
const objects = (...nodes: ThreeDNode[]) =>
  convertLegacyModel(scene(...nodes), 'Деталь', 'test').document.features[0].parameters.objects;

describe('three-d v1 to ASA-CAD v4', () => {
  it('makes an editable native scene and keeps the input intact', () => {
    const input = scene({ ...box, color: '#e31c2b' });
    const before = structuredClone(input);
    const result = convertLegacyModel(input, 'Деталь', 'dest');
    expect(result.document).toMatchObject({
      kind: 'part',
      schemaVersion: 4,
      units: 'mm',
      documentId: 'doc_dest',
      metadata: { cadEditor: 'vassalite' },
      features: [
        {
          type: 'objects',
          parameters: {
            objects: [
              {
                id: 'box',
                name: box.name,
                color: '#e31c2b',
                z: 0,
                shape: { kind: 'box', width: 20, length: 20, height: 20, cut: false },
              },
            ],
          },
        },
      ],
      bodies: [{ visible: true }],
    });
    expect(convertLegacyModel(input, 'Деталь', 'dest')).toEqual(result);
    expect(input).toEqual(before);
    expect(convertLegacyModel(scene(), 'Пустая', 'other').document).toMatchObject({
      features: [],
      bodies: [],
    });
  });

  it('transforms all eight corners under independent XYZ rotations, translation and a mirrored scale', () => {
    const transform = {
      position: { x: 17, y: -11, z: 3 },
      scale: { x: -1.3, y: 2, z: 0.75 },
      rotation: { x: 32, y: 67, z: -14 },
    };
    const [item] = objects({ ...box, transform, dimensions: { width: 7, height: 9, depth: 4 } });
    if (!('shape' in item)) throw new Error('expected a solid');
    const { basis, width, length, height } = item.shape;
    const [rx, ry, rz] = [32, 67, -14].map((a) => (a * Math.PI) / 180);
    const { cos, sin } = Math;
    const expected: number[][] = [],
      actual: number[][] = [];
    for (const i of [-1, 1])
      for (const j of [-1, 1])
        for (const k of [-1, 1]) {
          // Independent reference: apply the three elementary rotations to the
          // centred legacy vertices before changing axes.
          let x = (-i * 7 * 1.3) / 2,
            y = j * 9,
            z = k * 1.5;
          [x, y] = [x * cos(rz) - y * sin(rz), x * sin(rz) + y * cos(rz)];
          [x, z] = [x * cos(ry) + z * sin(ry), -x * sin(ry) + z * cos(ry)];
          [y, z] = [y * cos(rx) - z * sin(rx), y * sin(rx) + z * cos(rx)];
          expected.push([x + 17, -z - 3, y - 11]);
          actual.push(
            [item.shape.x, item.shape.y, item.z].map(
              (offset, axis) =>
                offset +
                ((i * width) / 2) * basis[0][axis] +
                ((k * length) / 2) * basis[1][axis] +
                (((j + 1) * height) / 2) * basis[2][axis],
            ),
          );
        }
    for (const point of expected)
      expect(actual.some((p) => point.every((v, i) => Math.abs(v - p[i]) < 1e-9))).toBe(true);
  });

  it('preserves boolean operations, colours, a separate bundle and its visibility flags', () => {
    const tool = {
      ...createThreeDNode('cylinder', 'tool'),
      groupId: 'cut',
      groupOperation: 'difference' as const,
      operation: 'hole' as const,
      dimensions: { width: 7, height: 20, depth: 7 },
    };
    const body = { ...box, groupId: 'cut', groupOperation: 'difference' as const };
    const member = {
      ...box,
      id: 'kid',
      bundleId: 'bundle',
      visible: false,
      locked: true,
      color: '#113355',
    };
    expect(objects(tool, member, body, { ...member, id: 'kid2', opacity: 0.45 })).toMatchObject([
      {
        id: 'cut',
        mode: 'union',
        color: body.color,
        children: [
          { id: 'tool', shape: { cut: true, kind: 'imported', source: { format: 'obj' } } },
          { id: 'box', shape: { cut: false } },
        ],
      },
      {
        id: 'bundle',
        mode: 'group',
        children: [
          { id: 'kid', color: '#113355', hidden: true, locked: true },
          { id: 'kid2', transparent: true, opacity: 0.45 },
        ],
      },
    ]);
    const common = { ...box, groupId: 'intersection', groupOperation: 'intersection' as const };
    expect(objects(common, { ...common, id: 'b' })).toMatchObject([{ mode: 'common' }]);
  });

  it('replays pre-facet checkpoints without changing their original version or wall thickness', () => {
    const wedge = {
      ...createThreeDNode('wedge', 'ramp'),
      dimensions: { width: 30, height: 9, depth: 14 },
    };
    expect(
      JSON.parse(
        JSON.stringify(
          convertLegacyModel(
            scene(wedge, createThreeDNode('tube', 'tube'), createThreeDNode('torus', 'ring')),
            'Деталь',
            'test',
            1,
          ).document.features[0].parameters.objects,
        ),
      ),
    ).toMatchObject([
      {
        shape: {
          kind: 'wedge',
          width: 14,
          length: 30,
          basis: [
            [0, 1, 0],
            [-1, 0, 0],
            [0, 0, 1],
          ],
        },
      },
      { shape: { kind: 'tube', wall: 2.5 } },
      { shape: { kind: 'torus', wall: 5 } },
    ]);
  });

  it('preserves indexed facets, a custom roof, a loose tool and the bevel budget', () => {
    const cylinder = {
      ...createThreeDNode('cylinder', 'cyl'),
      sides: 93,
      operation: 'hole' as const,
    };
    const items = objects(cylinder, createThreeDNode('round-roof', 'roof'), { ...box, bevel: 1.5 });
    expect(items).toMatchObject([
      {
        shape: {
          kind: 'imported',
          cut: true,
          source: { format: 'obj', indices: expect.any(Array) },
        },
      },
      { shape: { kind: 'roundRoof', segments: 24 } },
      { shape: { kind: 'imported', source: { format: 'obj' } } },
    ]);
    const shapes = JSON.parse(JSON.stringify(items));
    expect(shapes[0].shape.source.indices.length / 3).toBe(93 * 4);
    expect(shapes[2].shape.source.indices.length / 3).toBe(7500);
    expect(
      convertLegacyModel(
        scene(createThreeDNode('paraboloid', 'open')),
        'Деталь',
        'test',
      ).notes.join(' '),
    ).toContain('плоской гранью');
  });

  it('keeps editable Noto outlines with counters and splits crossed edges without decimation', () => {
    const text = createThreeDNode('text', 'demo');
    const node = { ...text, parameters: { ...text.parameters, text: 'О8' } };
    expect(objects(node)).toMatchObject([
      {
        shape: {
          kind: 'text',
          text: 'О8',
          lettering: { family: 'noto', font: 'sans' },
          outlines: expect.arrayContaining([
            expect.objectContaining({ holes: expect.arrayContaining([expect.any(Array)]) }),
          ]),
        },
      },
    ]);
    const parts = splitLegacyGlyph({
      outline: [
        [0, 0],
        [2, 2],
        [0, 2],
        [2, 0],
      ],
      holes: [],
    });
    expect(parts).toHaveLength(2);
    for (const part of parts) {
      expect(part.outline).toHaveLength(3);
      expect(part.outline).toContainEqual([1, 1]);
    }
  });

  it.each([
    { schemaVersion: 2 },
    scene(box, box),
    scene(box, { ...createThreeDNode('text', 't'), bevel: 1 }),
    scene({ ...box, bevel: 1 }, { ...box, id: 'other', bevel: 1 }),
    scene({ ...box, opacity: 0.05 }),
    scene({ ...box, bundleId: 'box' }),
    scene({ ...box, groupId: 'g', visible: false }),
    scene({ ...box, operation: 'hole', groupId: 'g', groupOperation: 'difference' }),
    scene({ ...box, transform: { ...box.transform, scale: { x: 0, y: 1, z: 1 } } }),
    scene({ ...box, transform: { ...box.transform, position: { x: 0, y: 1, z: Infinity } } }),
    scene({ ...createThreeDNode('polygon', 'five'), sides: 2 }),
    scene(...Array.from({ length: 601 }, (_, n) => ({ ...box, id: String(n) }))),
  ])('refuses an unsupported or inconsistent model as a whole (#%#)', (input) => {
    expect(() => convertLegacyModel(input, 'Ввод', 'dest')).toThrow(UnsupportedLegacyModel);
  });
});

describe('legacy conversion command', () => {
  const env = {
    MIGRATION_DATABASE_URL: 'postgresql://example@postgres:5432/asalab_test',
    ASA_APP_DB_PASSWORD: 'unit-test',
    MIGRATION_EXPECT_DATABASE: 'asalab_test',
    MIGRATION_CONFIRM: 'APPLY:asalab_test',
  };
  it('defaults to a plan and splits read-only discovery from the application writer', () => {
    const config = copyOptions([], env);
    expect(config.mode).toBe('plan');
    expect(new URL(config.runtimeUrl).username).toBe('asalab_app');
    expect(copyOptions(['--apply'], env).mode).toBe('apply');
    expect(copyOptions(['--verify'], env).mode).toBe('verify');
  });
  it('refuses other targets, extra arguments and connection overrides', () => {
    for (const suffix of ['asalab', 'asalab_test?host=example.org']) {
      expect(() =>
        copyOptions(['--apply'], {
          ...env,
          MIGRATION_DATABASE_URL: 'postgresql://a@postgres:5432/' + suffix,
        }),
      ).toThrow();
    }
    expect(() => copyOptions(['--apply', '--force'], env)).toThrow();
    expect(() => copyOptions(['--apply'], { ...env, MIGRATION_CONFIRM: '' })).toThrow();
  });
});
