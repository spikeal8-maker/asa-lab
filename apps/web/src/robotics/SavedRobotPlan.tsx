import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RobotField } from './RobotField';
import type { RoboticsProject } from './robotics-project';
import type { RoboticsWorldState } from './world';

type Assembly = NonNullable<RoboticsProject['studioAssembly']>;

export function assemblyTitle(assembly: Assembly) {
  switch (assembly.selected) {
    case 'round':
      return 'Круглая · N20';
    case 'user':
      return 'Авторская · TT';
    case 'ev3':
      return 'LEGO Education EV3';
    case 'arm-parallel':
      return 'Плоскопараллельный манипулятор';
    case 'arm-articulated':
      return 'Угловой манипулятор';
    case 'arm-articulated-long':
      return 'Угловой манипулятор · длинные звенья';
  }
}

// A schematic in the existing SVG field frame. Only visible geometry enters the
// bitmap. In particular no saved programs, capture-time poses or garage names.
function Plan({ assembly, world }: { assembly: Assembly; world: RoboticsProject['world'] }) {
  const id = assembly.selected;
  if (id !== 'user' && id !== 'round' && id !== 'ev3') {
    const yaw = assembly.arms[id]?.angles[0] ?? 0;
    const span = id === 'arm-articulated-long' ? 183 : 138;
    return (
      <g data-studio-plan={id} aria-label={assemblyTitle(assembly)} fill="#25394e">
        <rect x={-72} y={-72} width={144} height={144} rx={16} />
        <circle r={53} fill="#b0c7ca" />
        <g transform={'rotate(' + -yaw + ')'}>
          <path d={'M0 0 H' + span} stroke="#db8e13" strokeWidth={34} strokeLinecap="round" />
          {id === 'arm-parallel' && <path d={'M0 0 H' + span} stroke="#fff" strokeWidth={7} />}
          <circle r={24} />
          <circle cx={span} r={18} />
        </g>
      </g>
    );
  }
  const parts = id === 'ev3' ? undefined : assembly.rovers?.[id]?.parts;
  const r = world.robot,
    length = r.bodyLengthMeters * 1000,
    width = r.bodyWidthMeters * 1000;
  const wheels = [
    [-r.wheelTrackMeters * 500, parts?.wheelLeft],
    [r.wheelTrackMeters * 500, parts?.wheelRight],
  ] as const;
  return (
    <g data-studio-plan={id} aria-label={assemblyTitle(assembly)}>
      {parts?.chassis !== null &&
        (id === 'round' ? (
          <ellipse rx={length / 2} ry={width / 2} fill="#bcdce9" stroke="#14638c" strokeWidth={7} />
        ) : (
          <rect
            x={-length / 2}
            y={-width / 2}
            width={length}
            height={width}
            rx={id === 'ev3' ? 9 : 22}
            fill={id === 'ev3' ? '#f8f8f8' : '#8fc5ba'}
            stroke="#274554"
            strokeWidth={7}
          />
        ))}
      {wheels.map(([y, part]) =>
        part === null ? null : (
          <rect
            key={y}
            x={-r.wheelRadiusMeters * 1000}
            y={y - r.wheelWidthMeters * 500}
            width={r.wheelRadiusMeters * 2000}
            height={r.wheelWidthMeters * 1000}
            rx={5}
            fill="#182634"
          />
        ),
      )}
      {parts?.controller !== null && (
        <rect
          x={-length * 0.3}
          y={-width * 0.23}
          width={length * 0.44}
          height={width * 0.46}
          rx={6}
          fill={id === 'ev3' ? '#adb5b8' : '#00738a'}
        />
      )}
      {id === 'ev3' && <path d="M-25 -20 H2 V20 H-25 Z" fill="#bf3027" />}
      {parts?.sensor !== null && (
        <g
          transform={
            'translate(' +
            r.sensorForwardMeters * 1000 +
            ' ' +
            -r.sensorLateralMeters * 1000 +
            ') rotate(' +
            (-r.sensorHeadingRadians * 180) / Math.PI +
            ')'
          }
        >
          <rect x={-16} y={-24} width={20} height={48} rx={5} fill="#2b3843" />
          <circle cy={-12} r={7} fill="#eee" />
          <circle cy={12} r={7} fill="#eee" />
        </g>
      )}
    </g>
  );
}

export function SavedRobotPlan({
  project,
  state,
  prefix,
  grid = true,
}: {
  project: RoboticsProject;
  state?: RoboticsWorldState | undefined;
  prefix: string;
  grid?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [host, setHost] = useState<SVGGElement | null>(null);
  const { world, studioAssembly } = project;
  useLayoutEffect(() => {
    setHost(root.current?.querySelector<SVGGElement>('g[data-object-kind="robot"]') ?? null);
  }, [world, studioAssembly]);
  return (
    <div ref={root} className="public-robotics-scene" style={{ width: '100%', height: '100%' }}>
      <RobotField
        world={world}
        showGrid={grid}
        showRobotArtwork={!studioAssembly}
        testIdPrefix={prefix}
        {...(state ? { state } : {})}
      />
      {host &&
        studioAssembly &&
        createPortal(<Plan world={world} assembly={studioAssembly} />, host)}
    </div>
  );
}
