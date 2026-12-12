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
      <svg width="48" height="44" viewBox={`0 0 ${width} ${height}`}>
        <rect
          width={width}
          height={height}
          fill="white"
          stroke="#b8c2d5"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
        />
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
                strokeWidth={mark.widthMeters}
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
