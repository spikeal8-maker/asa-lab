import { bodyExtents, tilted, intersectsBody } from './world-tilt.js';
import { obstacleFootprints } from './world-terrain.js';
import type {
  RoboticsBall,
  RoboticsBody,
  RoboticsPoint,
  RoboticsWorldV3Document,
} from './world-document.js';
import {
  circleRectangle,
  spatialBottom,
  rectangleBoundaryGap,
  rectangleGap,
  robotRectangle,
  wallRectangle,
  validateRoboticsWorldGeometry,
  type Rectangle,
} from './world-physics.js';

type Shape =
  | { readonly kind: 'circle'; readonly point: RoboticsPoint; readonly radius: number }
  | { readonly kind: 'rect'; readonly rectangle: Rectangle };
export function roboticsBodyRectangle(body: Extract<RoboticsBody, { kind: 'box' }>): Rectangle {
  return wallRectangle({
    id: body.id,
    xMeters: body.xMeters - body.widthMeters / 2,
    yMeters: body.yMeters - body.depthMeters / 2,
    widthMeters: body.widthMeters,
    heightMeters: body.depthMeters,
    headingRadians: body.headingRadians,
  });
}
function bodyShape(body: RoboticsBody): Shape {
  return body.kind === 'can'
    ? { kind: 'circle', point: body, radius: body.radiusMeters }
    : { kind: 'rect', rectangle: roboticsBodyRectangle(body) };
}
function gap(first: Shape, second: Shape): number {
  if (first.kind === 'rect' && second.kind === 'rect')
    return rectangleGap(first.rectangle, second.rectangle);
  if (first.kind === 'circle' && second.kind === 'rect')
    return circleRectangle(first.point, first.radius, second.rectangle).gap;
  if (first.kind === 'rect' && second.kind === 'circle')
    return circleRectangle(second.point, second.radius, first.rectangle).gap;
  if (first.kind === 'circle' && second.kind === 'circle')
    return (
      Math.hypot(
        first.point.xMeters - second.point.xMeters,
        first.point.yMeters - second.point.yMeters,
      ) -
      first.radius -
      second.radius
    );
  return Infinity;
}
/** The new renderer clips paint strokes to the field. Control points stay inside its convex bounds. */
export function validateRoboticsWorldV3Geometry(
  world: RoboticsWorldV3Document,
  placement: 'active' | 'library' = 'active',
): string | null {
  const legacyGeometry = validateRoboticsWorldGeometry(
    {
      ...world,
      field: { ...world.field, floorMarks: [] },
    },
    placement,
  );
  if (legacyGeometry) return legacyGeometry;
  for (const mark of world.field.floorMarks)
    if (
      mark.kind === 'area' &&
      (mark.xMeters + mark.widthMeters > world.field.widthMeters + 1e-8 ||
        mark.yMeters + mark.heightMeters > world.field.heightMeters + 1e-8)
    )
      return 'Цветная зона выходит за границы поля.';
  const spatial = world.physicsProfile === 'rigid-body-3d-v1';
  const occupied: (Shape & {
    bottom?: number;
    top?: number;
    item?: RoboticsBody | RoboticsBall;
  })[] = [
    ...(placement === 'active'
      ? [{ kind: 'rect' as const, rectangle: robotRectangle(world, world.initialPose) }]
      : []),
    ...obstacleFootprints(world.field.obstacles).map((wall) => ({
      kind: 'rect' as const,
      rectangle: wallRectangle(wall),
    })),
    ...world.field.balls.map((ball) => ({
      kind: 'circle' as const,
      point: ball,
      item: ball,
      radius: ball.radiusMeters,
      bottom: spatialBottom(world, ball),
      top: spatialBottom(world, ball) + 2 * ball.radiusMeters,
    })),
  ];
  for (const body of world.field.bodies) {
    const half = bodyExtents(body);
    const shape: Shape = tilted(body)
      ? {
          kind: 'rect',
          rectangle: { x: body.xMeters, y: body.yMeters, halfX: half.x, halfY: half.y, angle: 0 },
        }
      : bodyShape(body);
    const boundary =
      shape.kind === 'rect'
        ? rectangleBoundaryGap(world, shape.rectangle)
        : Math.min(
            body.xMeters - shape.radius,
            body.yMeters - shape.radius,
            world.field.widthMeters - body.xMeters - shape.radius,
            world.field.heightMeters - body.yMeters - shape.radius,
          );
    if (boundary < -1e-8) return `Предмет «${body.label ?? body.id}» выходит за границы поля.`;
    const bottom = spatialBottom(world, body),
      top = bottom + 2 * half.z;
    if (
      occupied.some((other) => {
        if (spatial && other.item && (tilted(body) || ('kind' in other.item && tilted(other.item))))
          return intersectsBody(body, other.item, bottom, other.bottom ?? 0);
        return (
          (!spatial ||
            other.top === undefined ||
            (bottom < other.top - 1e-8 && top > (other.bottom ?? 0) + 1e-8)) &&
          gap(shape, other) < -1e-8
        );
      })
    )
      return `Предмет «${body.label ?? body.id}» пересекает другое тело.`;
    occupied.push({ ...shape, bottom, top, item: body });
  }
  return null;
}
