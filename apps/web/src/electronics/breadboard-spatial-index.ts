import type { SchematicComponent } from '../api';
import { catalogEntry, componentPointPosition } from './component-catalog';
import { productionBreadboard, type BreadboardHoleDefinition } from './production-manifest-adapter';
import type { Point } from './workbench-geometry';

interface LocatedHole {
  readonly hole: BreadboardHoleDefinition;
  readonly point: Point;
  readonly order: number;
}

// Most snap radii are 30 world units. Search only the cells touched by the
// pointer or pin, without assuming the power rails follow a regular pitch.
const CELL = 30;

function indexHoles(component: SchematicComponent, holes: readonly BreadboardHoleDefinition[]) {
  const cells = new Map<string, LocatedHole[]>();
  holes.forEach((hole, order) => {
    const point = componentPointPosition(
      component,
      component.position,
      hole,
      component.rotation ?? 0,
    );
    if (!point) return;
    const key = Math.floor(point.x / CELL) + ',' + Math.floor(point.y / CELL);
    const bucket = cells.get(key) ?? [];
    bucket.push({ hole, point, order });
    cells.set(key, bucket);
  });

  return (center: Point, radius: number) => {
    const hits: (LocatedHole & { distance: number })[] = [];
    const startX = Math.floor((center.x - radius) / CELL);
    const startY = Math.floor((center.y - radius) / CELL);
    const columns = Math.floor((center.x + radius) / CELL) - startX;
    const rows = Math.floor((center.y + radius) / CELL) - startY;
    for (let dx = 0; dx <= columns; dx++) {
      for (let dy = 0; dy <= rows; dy++) {
        const bucket = cells.get(startX + dx + ',' + (startY + dy));
        if (!bucket) continue;
        for (const candidate of bucket) {
          const { x, y } = candidate.point;
          const distance = Math.hypot(x - center.x, y - center.y);
          if (distance <= radius) hits.push({ ...candidate, distance });
        }
      }
    }
    // Preserve the original linear scan's tie-break across cell boundaries.
    return hits.sort((a, b) => a.order - b.order);
  };
}

const cache = new WeakMap<
  SchematicComponent,
  {
    readonly holes: readonly BreadboardHoleDefinition[];
    readonly entry: ReturnType<typeof catalogEntry>;
    readonly x: number;
    readonly y: number;
    readonly rotation: number;
    readonly mirrorX: boolean;
    readonly mirrorY: boolean;
    readonly nearby: ReturnType<typeof indexHoles>;
  }
>();

export function breadboardHoleSearch(component: SchematicComponent) {
  const board = productionBreadboard(component.componentTypeId ?? '');
  if (!board) return null;
  const entry = catalogEntry(component);
  const { x, y } = component.position;
  const rotation = component.rotation ?? 0;
  const mirrorX = component.stateProperties?.['mirrorX'] === true;
  const mirrorY = component.stateProperties?.['mirrorY'] === true;
  const previous = cache.get(component);
  if (
    previous &&
    previous.holes === board.holes &&
    previous.entry === entry &&
    previous.x === x &&
    previous.y === y &&
    previous.rotation === rotation &&
    previous.mirrorX === mirrorX &&
    previous.mirrorY === mirrorY
  )
    return previous.nearby;
  const nearby = indexHoles(component, board.holes);
  cache.set(component, { holes: board.holes, entry, x, y, rotation, mirrorX, mirrorY, nearby });
  return nearby;
}
