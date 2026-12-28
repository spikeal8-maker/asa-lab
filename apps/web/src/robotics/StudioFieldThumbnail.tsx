import { memo } from 'react';
import type { RoboticsWorldDocument } from '@asa-lab/robotics/world-document';

// Draw authored geometry only. The tiny preview never starts a camera or a WebGL renderer.
export const StudioFieldThumbnail = memo(function StudioFieldThumbnail({
  field,
  initialPose,
}: {
  field: RoboticsWorldDocument['field'];
  initialPose: RoboticsWorldDocument['initialPose'];
}) {
  const { widthMeters: width, heightMeters: height } = field;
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
          fill={field.floorColor ?? '#fafaf6'}
          stroke="#b8c2d5"
          strokeWidth="0.7"
          vectorEffect="non-scaling-stroke"
        />
        {Array.from(
          { length: Math.min(96, Math.ceil(Math.max(width, height) / field.gridMeters)) },
          (_, i) => {
            const n = (i + 1) * field.gridMeters;
            return (
              <path
                key={i}
                d={
                  (n < width ? 'M ' + n + ' 0 V ' + height : '') +
                  (n < height ? ' M 0 ' + n + ' H ' + width : '')
                }
                stroke="#e0e4e6"
                strokeWidth="0.3"
                vectorEffect="non-scaling-stroke"
              />
            );
          },
        )}
        <g transform={`translate(0 ${height}) scale(1 -1)`}>
          <circle
            cx={initialPose.xMeters}
            cy={initialPose.yMeters}
            r={Math.max(width, height) / 34}
            fill="#6078ec"
          />
          {field.floorMarks.map((mark) => {
            if (mark.kind === 'area')
              return (
                <rect
                  key={mark.id}
                  x={mark.xMeters}
                  y={mark.yMeters}
                  transform={
                    mark.zone?.headingRadians
                      ? `rotate(${(mark.zone.headingRadians * 180) / Math.PI} ${mark.xMeters + mark.widthMeters / 2} ${mark.yMeters + mark.heightMeters / 2})`
                      : undefined
                  }
                  rx={mark.zone?.role === 'checkpoint' ? mark.widthMeters / 2 : undefined}
                  ry={mark.zone?.role === 'checkpoint' ? mark.heightMeters / 2 : undefined}
                  width={mark.widthMeters}
                  height={mark.heightMeters}
                  fill={mark.color}
                />
              );
            const segment =
              mark.kind === 'curve' ? `Q ${mark.control.xMeters} ${mark.control.yMeters}` : 'L';
            return (
              <path
                key={mark.id}
                d={`M ${mark.start.xMeters} ${mark.start.yMeters} ${segment} ${mark.end.xMeters} ${mark.end.yMeters}`}
                stroke={mark.color}
                strokeWidth={Math.max(mark.widthMeters, Math.max(width, height) / 235)}
                fill="none"
              />
            );
          })}
          {field.obstacles.map((wall) => (
            <rect
              key={wall.id}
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
          ))}
          {field.balls.map((ball) => (
            <circle
              key={ball.id}
              cx={ball.xMeters}
              cy={ball.yMeters}
              r={ball.radiusMeters}
              fill={ball.appearance?.color ?? '#708bd9'}
            />
          ))}
          {field.bodies?.map((body) =>
            body.kind === 'can' ? (
              <circle
                key={body.id}
                cx={body.xMeters}
                cy={body.yMeters}
                r={body.radiusMeters}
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
        </g>
      </svg>
    </span>
  );
});
