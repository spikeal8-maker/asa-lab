import { studioRobotGeometry, type StudioAssemblyDocument } from '@asa-lab/robotics/document';
import { parseRoboticsProject, type RoboticsProject } from './robotics-project';
import {
  createManipulatorConfig,
  getManipulatorPose,
  type ArmPresetId,
} from './studio-arm-model.js';
import { standardAssembly } from './studio-garage';
import type { FieldSnapshot } from './studio-lessons';
import { parseStudioText } from './studio-text';
import { worldForSavedField } from './world';

export function openArmStack(project: RoboticsProject, model: ArmPresetId, scene: FieldSnapshot) {
  const arm = createManipulatorConfig(model);
  const parallel = arm.kind === 'parallel';
  const [pickup, carry, place] =
    arm.profile === 'long-reach' ? ([80, 50, 64] as const) : ([68, 20, 44] as const);
  const turn = 90;
  // The parallel linkage keeps the jaws vertical. On a serial arm the elbow
  // must compensate the shoulder in the same control tick.
  function angles(shoulder: number, yaw = 0) {
    return parallel ? [yaw, shoulder, 0, 0] : [yaw, shoulder, 90 - shoulder, 0, 0];
  }
  function reach(shoulder: number) {
    const pose = angles(shoulder);
    return parallel ? `joint(2, ${shoulder});` : `joint(2, ${shoulder});\njoint(3, ${pose[2]});`;
  }
  // Compute only the initial layout from the same joint frames as the renderer.
  // The movement, contact and final resting poses belong to the simulation.
  function station(shoulder: number, yaw: number) {
    const { tcp } = getManipulatorPose({
      manipulator: { ...arm, tool: 'gripper', angles: angles(shoulder, yaw) },
    });
    const { headingRadians: a, xMeters, yMeters } = scene.initialPose;
    return {
      xMeters: xMeters - tcp.z * Math.cos(a) + tcp.x * Math.sin(a),
      yMeters: yMeters - tcp.z * Math.sin(a) - tcp.x * Math.cos(a),
      headingRadians: a,
    };
  }
  const field = {
    ...scene.field,
    bodies: (scene.field.bodies ?? []).map((body) => {
      if (body.kind !== 'box' || (body.id !== 'cargo' && body.id !== 'target')) return body;
      const cargo = body.id === 'cargo';
      return {
        ...body,
        ...(cargo ? station(pickup, 0) : station(place, turn)),
        label: cargo ? 'Жёлтый ящик 60 г' : 'Синий ящик 60 г',
        widthMeters: 0.04,
        depthMeters: 0.04,
        heightMeters: 0.04,
        massKg: 0.06,
        fixed: false,
      };
    }),
  };
  const current = project.studioAssembly ? standardAssembly(project.studioAssembly) : undefined;
  const studioAssembly: StudioAssemblyDocument = {
    version: 1,
    ...current,
    selected: model,
    arms: {
      ...current?.arms,
      [model]: { angles: angles(place), tool: 'gripper', toolActive: false, gripper: 1 },
    },
  };
  const workspace = parseStudioText(
    `${reach(pickup)}
wait(1);
grip();
wait(0.3);
${reach(carry)}
wait(1);
joint(1, ${turn});
wait(1.6);
${reach(place)}
wait(1);
release();
wait(0.25);
${reach(carry)}
wait(1);`,
    true,
  );
  const drive = project.studioDrive ?? { active: true, source: '' };
  return parseRoboticsProject({
    ...project,
    studioAssembly,
    studioDrive: {
      ...drive,
      active: true,
      armModes: { ...drive.armModes, [model]: 'blocks' },
      armWorkspaces: { ...drive.armWorkspaces, [model]: workspace },
    },
    world: {
      ...worldForSavedField(project.world, field),
      field,
      initialPose: scene.initialPose,
      robot: studioRobotGeometry(studioAssembly, project.world.robot),
    },
  });
}
