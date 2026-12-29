import { Fragment, memo } from 'react';
import {
  strokeBatches,
  type RoboticsFloorMark,
  type RoboticsWorldDocument,
} from '@asa-lab/robotics/world-document';

// Draw authored geometry only. The tiny preview never starts a camera or a WebGL renderer.
export const StudioFieldThumbnail = memo(function StudioFieldThumbnail({
  field,
  initialPose,
}: {
  field: RoboticsWorldDocument['field'];
  initialPose: RoboticsWorldDocument['initialPose'];
}) {
  const { widthMeters: width, heightMeters: height } = field;
  const unit = Math.max((width * 1.16) / 48, (height * 1.16) / 44);
  const ground: RoboticsFloorMark[] = [];
  const zones: RoboticsFloorMark[] = [];
  const roads = new Map<string, RoboticsFloorMark[]>();
  for (const mark of field.floorMarks) {
    if (mark.kind === 'area' && mark.zone) zones.push(mark);
    else if (!mark.surfaceId) ground.push(mark);
    else {
      const bucket = roads.get(mark.surfaceId) ?? [];
      bucket.push(mark);
      roads.set(mark.surfaceId, bucket);
    }
  }
  function layer(marks: RoboticsFloorMark[]) {
    return Array.from(strokeBatches(marks), ({ first: mark, tail }) => {
      if (mark.kind === 'area') {
        const radius = mark.zone && Math.min(mark.widthMeters, mark.heightMeters) * 0.22;
        const colors = { start: '#83cbb4', finish: '#e9c57b', checkpoint: '#a3b5ee' };
        return (
          <rect
            key={mark.id}
            x={mark.xMeters}
            y={mark.yMeters}
            transform={
              mark.zone?.headingRadians
                ? 'rotate(' +
                  (mark.zone.headingRadians * 180) / Math.PI +
                  ' ' +
                  (mark.xMeters + mark.widthMeters / 2) +
                  ' ' +
                  (mark.yMeters + mark.heightMeters / 2) +
                  ')'
                : undefined
            }
            rx={mark.zone?.role === 'checkpoint' ? mark.widthMeters / 2 : radius}
            ry={mark.zone?.role === 'checkpoint' ? mark.heightMeters / 2 : radius}
            width={mark.widthMeters}
            height={mark.heightMeters}
            fill={mark.zone ? colors[mark.zone.role] : mark.color}
          />
        );
      }
      const segment =
        mark.kind === 'curve' ? 'Q ' + mark.control.xMeters + ' ' + mark.control.yMeters : 'L';
      const path =
        'M ' +
        mark.start.xMeters +
        ' ' +
        mark.start.yMeters +
        ' ' +
        segment +
        ' ' +
        mark.end.xMeters +
        ' ' +
        mark.end.yMeters +
        tail.map((p) => ' L ' + p.xMeters + ' ' + p.yMeters).join('');
      return (
        <path
          key={mark.id}
          d={path}
          strokeLinejoin="round"
          stroke={mark.color}
          strokeWidth={Math.max(mark.widthMeters, unit * 0.6)}
          strokeLinecap="round"
          fill="none"
        />
      );
    });
  }
  const walls = [...field.obstacles].sort(
    (a, b) =>
      (a.baseHeightMeters ?? 0) +
      (a.verticalHeightMeters ?? 0.1) -
      (b.baseHeightMeters ?? 0) -
      (b.verticalHeightMeters ?? 0.1),
  );
  return (
    <span className="studio-field-thumb" aria-hidden="true">
      <svg
        width="48"
        height="44"
        viewBox={`${-width * 0.08} ${-height * 0.08} ${width * 1.16} ${height * 1.16}`}
      >
        <rect
          width={width}
          height={height}
          rx={field.table === 'circle' ? width / 2 : undefined}
          ry={field.table === 'circle' ? height / 2 : undefined}
          fill={field.floorColor ?? '#fafaf6'}
          stroke="#b8c2d5"
          strokeWidth="0.7"
          vectorEffect="non-scaling-stroke"
        />
        <g transform={'translate(0 ' + height + ') scale(1 -1)'}>
          {layer(ground)}
          {walls.map((wall) => (
            <Fragment key={wall.id}>
              <rect
                x={wall.xMeters}
                y={wall.yMeters}
                width={wall.widthMeters}
                height={wall.heightMeters}
                transform={`rotate(${((wall.headingRadians ?? 0) * 180) / Math.PI} ${wall.xMeters + wall.widthMeters / 2} ${wall.yMeters + wall.heightMeters / 2})`}
                stroke="#758595"
                strokeWidth="0.45"
                vectorEffect="non-scaling-stroke"
                fill={wall.appearance?.color ?? '#9a8775'}
              />
              {layer(roads.get(wall.id) ?? [])}
            </Fragment>
          ))}
          {field.balls.map((ball) => (
            <circle
              key={ball.id}
              cx={ball.xMeters}
              cy={ball.yMeters}
              r={Math.max(unit, ball.radiusMeters)}
              stroke="#607086"
              strokeWidth={unit * 0.45}
              fill={ball.appearance?.color ?? '#708bd9'}
            />
          ))}
          {field.bodies?.map((body) =>
            body.kind === 'can' ? (
              <circle
                key={body.id}
                cx={body.xMeters}
                cy={body.yMeters}
                r={Math.max(unit, body.radiusMeters)}
                stroke="#607086"
                strokeWidth={unit * 0.45}
                fill={body.appearance?.color ?? '#91aebf'}
              />
            ) : (
              <rect
                key={body.id}
                x={body.xMeters - body.widthMeters / 2}
                y={body.yMeters - body.depthMeters / 2}
                width={body.widthMeters}
                height={body.depthMeters}
                transform={`rotate(${(body.headingRadians * 180) / Math.PI} ${body.xMeters} ${body.yMeters})`}
                fill={body.appearance?.color ?? '#bf956f'}
              />
            ),
          )}
          {layer(zones)}
          <g
            transform={
              'translate(' +
              initialPose.xMeters +
              ' ' +
              initialPose.yMeters +
              ') rotate(' +
              (initialPose.headingRadians * 180) / Math.PI +
              ') scale(' +
              unit +
              ')'
            }
          >
            <rect x="-2.5" y="-2.2" width="5" height="4.4" rx="1" fill="#596cda" />
            <path d="M .5 -1.3 L 2 0 .5 1.3" stroke="#fff" strokeWidth=".8" fill="none" />
          </g>
        </g>
      </svg>
    </span>
  );
});
