import { readFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import type { SchematicComponent, SchematicDocument } from '../../api';
import { breadboardHoleSearch } from '../breadboard-spatial-index';
import { componentPointPosition, terminalPosition } from '../component-catalog';
import {
  configureProductionLibrary,
  productionBreadboard,
  type OwnerCatalogManifest,
} from '../production-manifest-adapter';
import { addComponentToDocument, snapComponentToBreadboard } from '../workbench-document';

const empty: SchematicDocument = {
  schemaVersion: 4,
  components: [],
  connections: [],
  viewport: { x: 0, y: 0, zoom: 1 },
  simulation: { running: false, maxIterations: 24 },
};

beforeAll(() =>
  configureProductionLibrary(
    JSON.parse(
      readFileSync('apps/web/public/assets/electronics/component-database/catalog.json', 'utf8'),
    ) as OwnerCatalogManifest,
  ),
);

function boardDocument(type: string) {
  return addComponentToDocument(empty, type, { x: -40, y: 60 }, 'board').document;
}

for (const size of ['small', 'medium', 'large']) {
  it(size + ' matches a full scan including rails, cell boundaries and catalog order', () => {
    const type = 'breadboard-' + size;
    const source = boardDocument(type).components[0]!;
    const holes = productionBreadboard(type)!.holes;
    for (const rotation of [0, 90, 180, 270] as const) {
      const component: SchematicComponent = {
        ...source,
        rotation,
        stateProperties: { mirrorX: rotation === 90 || rotation === 180, mirrorY: rotation >= 180 },
      };
      const nearby = breadboardHoleSearch(component)!;
      expect(breadboardHoleSearch(component)).toBe(nearby);
      const points = holes.map((hole) => ({
        id: hole.id,
        ...componentPointPosition(component, component.position, hole, rotation)!,
      }));
      for (const focus of [points[0]!, points[Math.floor(points.length / 2)]!, points.at(-1)!]) {
        for (const radius of [1.25, 30, 45]) {
          const center = { x: focus.x - radius, y: focus.y };
          const expected = points
            .filter((p) => Math.hypot(p.x - center.x, p.y - center.y) <= radius)
            .map((p) => p.id);
          expect(nearby(center, radius).map((p) => p.hole.id)).toEqual(expected);
        }
      }
    }
  });
}

it('does not reuse old board coordinates or couple identical boards', () => {
  const board = boardDocument('breadboard-large').components[0]!;
  const hole = productionBreadboard('breadboard-large')!.holes[0]!;
  const center = componentPointPosition(board, board.position, hole)!;
  const nearby = breadboardHoleSearch(board)!;
  const other = {
    ...board,
    id: 'other',
    position: { x: board.position.x + 2000, y: board.position.y },
  };
  expect(breadboardHoleSearch(other)!(center, 30)).toEqual([]);
  expect(nearby(center, 0).map((p) => p.hole.id)).toEqual([hole.id]);
  const moved = { ...board, position: other.position };
  expect(breadboardHoleSearch(moved)!(center, 30)).toEqual([]);
});

it('preserves the first hole in a tie across cells and releases both flexible leads off the board', () => {
  const type = 'breadboard-large';
  const doc = addComponentToDocument(
    boardDocument(type),
    'battery-holder-aa-4',
    { x: 10, y: 15 },
    'pack',
  ).document;
  const board = doc.components[0]!;
  const pack = doc.components[1]!;
  const pin = pack.pinIds![0]!;
  const offset = terminalPosition(pack, { x: 0, y: 0 }, pin)!;
  const holes = productionBreadboard(type)!.holes;
  const anchors = holes.filter((hole) => hole.id === 'J1' || hole.id === 'J2');
  const first = componentPointPosition(board, { x: 0, y: 0 }, anchors[0]!)!;
  const aligned = { ...board, position: { x: -first.x - 6.35, y: -first.y } };
  const [left, right] = anchors.map(
    (hole) => componentPointPosition(aligned, aligned.position, hole)!.x,
  );
  const midX = (left! + right!) / 2;
  const centered = { ...pack, position: { x: midX - offset.x, y: -offset.y } };
  const snapped = snapComponentToBreadboard({ ...doc, components: [aligned, centered] }, 'pack');
  const result = snapped.components[1]!;
  expect(result.holeBindings?.[pin]?.holeId).toBe(anchors[0]!.id);
  const outside = { ...result, position: { x: -2000, y: -2000 } };
  expect(
    snapComponentToBreadboard({ ...doc, components: [aligned, outside] }, 'pack').components[1]!
      .holeBindings,
  ).toEqual({});
});
