import { RobotField } from './RobotField';
import type { RoboticsProject } from './robotics-project';
import type { RoboticsWorldState } from './world';

export { assemblyTitle } from './StudioRobotPlan';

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
  return (
    <div className="public-robotics-scene" style={{ width: '100%', height: '100%' }}>
      <RobotField
        world={project.world}
        showGrid={grid}
        studioAssembly={project.studioAssembly}
        testIdPrefix={prefix}
        {...(state ? { state } : {})}
      />
    </div>
  );
}
