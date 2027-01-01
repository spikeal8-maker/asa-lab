import { describe, expect, it } from 'vitest';
import { createStudioRoboticsProject, type StudioDriveProgram } from '@asa-lab/robotics/document';
import {
  parseRoboticsProject,
  toRoboticsWebProject,
  type RoboticsProject,
} from '../robotics-project';
import { cargoTerminal } from '../studio-cargo-field';
import { armEditor } from '../studio-program-dock';
import { openStudioTask } from '../studio-lessons';
import { createMechanicalSession } from '../use-mechanical-playback';

const terminal = cargoTerminal();
const blank = toRoboticsWebProject(createStudioRoboticsProject());

function reopen(project: RoboticsProject) {
  const decoded = parseRoboticsProject(JSON.parse(JSON.stringify(project)));
  if (!decoded.ok) throw Error(decoded.message);
  return decoded.project;
}

describe.each(['arm-parallel', 'arm-articulated', 'arm-articulated-long'] as const)(
  'Terminal arm · %s',
  (model) => {
    function open(source: RoboticsProject = blank) {
      const proposal = openStudioTask(source, 'asa-stack-' + model, terminal.scene);
      if (!proposal.ok) throw Error(proposal.message);
      return reopen(proposal.project);
    }

    it('executes all pickups from blocks and from independent C++ and Python drafts', () => {
      const project = open();
      const editor = armEditor(project.studioAssembly, project.studioDrive)!;
      expect(editor.mode).toBe('blocks');
      expect(project.world.physicsProfile).toBe('rigid-body-3d-v1');
      expect(project.world.field.bodies!.length).toBe(terminal.scene.field.bodies!.length);
      for (const id of ['cargo', 'target']) {
        const box = project.world.field.bodies!.find((b) => b.id === id)!;
        expect(box).toMatchObject({
          kind: 'box',
          massKg: 0.06,
          widthMeters: 0.04,
          depthMeters: 0.04,
          heightMeters: 0.04,
        });
        expect('fixed' in box && box.fixed).toBeFalsy();
      }
      const play = (studioDrive: StudioDriveProgram) => {
        const run = createMechanicalSession(reopen({ ...project, studioDrive }));
        const start = run(0).state;
        const lifted = run(2500000).state;
        const turned = run(4200000).state;
        const { state: end, finished } = run(12000000);
        for (const frame of [lifted, turned]) {
          expect(frame.grasp).toMatchObject({ id: 'cargo', overload: false });
          expect(
            frame.bodies!.find((b) => b.id === 'cargo')!.spatial!.centerZMeters,
          ).toBeGreaterThan(0.09);
        }
        expect(turned.bodies!.find((b) => b.id === 'cargo')!.headingRadians).toBeCloseTo(
          Math.PI / 2,
          2,
        );
        expect(finished).toBe(true);
        expect(end.haltReason).toBeNull();
        expect(end.grasp?.id).toBeUndefined();
        const top = end.bodies!.find((b) => b.id === 'cargo')!;
        const bottom = end.bodies!.find((b) => b.id === 'target')!;
        expect(start.bodies!.find((b) => b.id === 'cargo')!.xMeters - top.xMeters).toBeGreaterThan(
          0.25,
        );
        expect(Math.hypot(top.xMeters - bottom.xMeters, top.yMeters - bottom.yMeters)).toBeLessThan(
          0.003,
        );
        expect(top.spatial!.centerZMeters).toBeCloseTo(0.06, 3);
        expect(bottom.spatial!.centerZMeters).toBeCloseTo(0.02, 3);
        expect(end.bodies!.find((b) => b.id === 'B3-3')!.spatial!.centerZMeters).toBeCloseTo(
          0.3,
          3,
        );
        return [lifted.joints, turned.joints, top, bottom, end.atMicroseconds];
      };
      const reference = play(project.studioDrive!);
      for (const mode of ['cpp', 'python'] as const) {
        const code = mode === 'cpp' ? editor.panel.cppSource! : editor.panel.source;
        expect(code).toContain('grip()');
        expect(code).toContain('release()');
        // Deliberately omit the workspace and block anchors when executing the text.
        expect(
          play({
            active: true,
            source: '',
            armModes: { [model]: mode },
            armText: { [model]: { [mode]: code } },
          }),
        ).toEqual(reference);
      }
    }, 60000);

    it('follows an edited turn and lands on the floor when there is no support', () => {
      const project = open();
      const editor = armEditor(project.studioAssembly, project.studioDrive)!;
      const drive = editor.save({
        ...editor.panel,
        mode: 'cpp',
        cppSource: editor.panel.cppSource!.replace('joint(1, 90);', 'joint(1, 45);'),
      });
      const run = createMechanicalSession(reopen({ ...project, studioDrive: drive }));
      const { state, finished } = run(12000000);
      expect(finished).toBe(true);
      expect(state.haltReason).toBeNull();
      const box = state.bodies!.find((b) => b.id === 'cargo')!;
      const start = project.world.initialPose;
      expect(box.xMeters - start.xMeters).toBeGreaterThan(0.15);
      expect(box.xMeters - start.xMeters).toBeCloseTo(box.yMeters - start.yMeters, 3);
      expect(box.spatial!.centerZMeters).toBeCloseTo(0.02, 3);
    }, 20000);

    it('keeps the existing text drafts, other models and the original EV3 scene intact', () => {
      const drafts = { python: 'wait(2)', cpp: 'wait(3);' };
      const other = model === 'arm-parallel' ? 'arm-articulated' : 'arm-parallel';
      const assembly = openStudioTask(blank, 'asa-stack-' + other, terminal.scene);
      if (!assembly.ok) throw Error(assembly.message);
      const saved = assembly.project;
      const project = open({
        ...saved,
        studioDrive: { ...saved.studioDrive!, source: 'drive(20)', armText: { [model]: drafts } },
      });
      expect(project.studioDrive?.armText?.[model]).toMatchObject(drafts);
      expect(project.studioDrive?.source).toBe('drive(20)');
      expect(project.studioDrive?.armWorkspaces?.[other]).toEqual(
        saved.studioDrive?.armWorkspaces?.[other],
      );
      expect(project.studioAssembly?.arms[other]).toEqual(saved.studioAssembly?.arms[other]);
      expect(terminal.scene.field.bodies!.find((b) => b.id === 'target')).toMatchObject({
        fixed: true,
        massKg: 3,
      });
    });
  },
);
