/* @vitest-environment jsdom */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SchematicDocument } from '../../api';
import { configureProductionLibrary } from '../../electronics/production-manifest-adapter';
import { createDefaultRoboticsProject } from '../robotics-project';
import { layoutStudioCircuit } from '../studio-circuit-layout';
import { sweepEditorRobot } from '@asa-lab/robotics/world-authoring';
import { createRoboticsBall, createRoboticsBody } from '@asa-lab/robotics/world-document';
import { bareChassis, createCopy, discardCopy, openCopy } from '../studio-garage';
import { createRoboticsWorldV3Document, createRoboticsWorldDocument } from '../world';
import { ROBOTICS_LOCAL_PROJECT_KEY, useLocalRoboticsProject } from '../use-local-robotics-project';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
let local: ReturnType<typeof useLocalRoboticsProject>;
let fetchSpy: ReturnType<typeof vi.spyOn>;

function currentDocument(): SchematicDocument {
  const document = local.host.getCurrentDocument();
  if (!document) throw new Error('The local robotics source must be available.');
  return document;
}

function mount(beforeHistoryChange?: () => void) {
  const initial = createDefaultRoboticsProject();
  function Harness() {
    local = useLocalRoboticsProject(initial, beforeHistoryChange);
    return createElement('output', null, local.host.saveStatus);
  }
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(createElement(Harness)));
}

function editProgram(
  document: SchematicDocument,
  source: string,
  workspace?: string,
): SchematicDocument {
  return {
    ...document,
    components: document.components.map((component) =>
      component.id === 'uno'
        ? {
            ...component,
            stateProperties: {
              ...component.stateProperties,
              arduinoSource: source,
              ...(workspace ? { arduinoWorkspace: workspace } : {}),
            },
          }
        : component,
    ),
  };
}

beforeEach(() => {
  configureProductionLibrary(
    JSON.parse(
      readFileSync(
        resolve('apps/web/public/assets/electronics/component-database/catalog.json'),
        'utf8',
      ),
    ),
  );
  localStorage.clear();
  fetchSpy = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('No backend belongs to this local host.'));
});

afterEach(() => {
  if (root) act(() => root.unmount());
  container?.remove();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('robotics local project host', () => {
  it('updates only the old stock switch on open and retains the sketch and undo history', () => {
    mount();
    act(() => {
      expect(local.setStudioDrive({ active: true, source: 'motors.stop()' })).toBe(true);
      expect(local.setStudioAssembly({ version: 1, selected: 'round', arms: {} })).toBe(true);
      expect(local.setStudioDrive({ active: false, source: 'motors.stop()' })).toBe(true);
    });
    const project = local.getCurrentProject();
    const source = 'void setup(){} void loop(){ delay(27); }';
    const current = editProgram(project.circuit, source);
    const [feed, logic, input] = ['studio-wire-+12V', 'studio-wire-+5V', 'studio-wire-switch'].map(
      (id) => current.connections.find((w) => w.id === id)!,
    );
    const old = layoutStudioCircuit({
      ...current,
      components: current.components.map((p) =>
        p.id === 'studio-power-switch' ? { ...p, name: 'Питание двигателей' } : p,
      ),
      connections: current.connections.flatMap((w) => {
        if (w === input) return [];
        if (w === logic) return [{ ...logic!, from: input!.from }];
        if (w === feed)
          return [
            { ...input!, from: feed!.from },
            { ...feed!, from: logic!.from },
          ];
        return [w];
      }),
    });
    const open = (circuit: SchematicDocument) => {
      const saved = JSON.stringify({ ...project, circuit });
      localStorage.setItem(ROBOTICS_LOCAL_PROJECT_KEY, saved);
      act(() => expect(local.openSavedProject()).toBe(true));
      expect(localStorage.getItem(ROBOTICS_LOCAL_PROJECT_KEY)).toBe(saved);
    };
    open(old);
    expect(currentDocument()).toEqual(current);
    expect(local.hasUnsavedChanges()).toBe(true);
    act(() => expect(local.host.undo()).toBe(true));
    expect(currentDocument()).toEqual(old);
    act(() => expect(local.host.redo()).toBe(true));
    expect(currentDocument()).toEqual(current);
    old.connections.find((w) => w.id === 'studio-wire-switch')!.color = '#aa1122';
    open(old);
    expect(currentDocument()).toEqual(old);
    expect(local.hasUnsavedChanges()).toBe(false);
  });
  it.each(['user', 'round', 'ev3'] as const)(
    'edits and reopens the %s Studio field without a bound Arduino sensor',
    async (selected) => {
      mount();
      const { world, circuit } = local.getCurrentProject();
      const sensor = world.bindings.distanceSensorId;
      if (selected !== 'user') {
        act(() => {
          local.host.commitDocument({
            ...circuit,
            components: circuit.components.filter((part) => part.id !== sensor),
            connections: circuit.connections.filter(
              ({ from, to }) => from.componentId !== sensor && to.componentId !== sensor,
            ),
          });
          expect(local.setWorld(world)).toBe(false);
        });
      }
      const authoredCircuit = local.getCurrentProject().circuit;
      act(() => {
        expect(local.setStudioDrive({ active: true, source: 'motors.stop()' })).toBe(true);
        expect(
          local.setStudioAssembly({
            version: 1,
            selected,
            arms: {},
            ...(selected === 'user' ? { rovers: { user: bareChassis('user') } } : {}),
          }),
        ).toBe(true);
      });
      // The N20 preview is based on its mounted hardware and is independent
      // of the missing sensor in this separate, hand-edited TT circuit.
      expect(currentDocument().components.some((part) => part.id === sensor)).toBe(
        selected === 'round',
      );
      const before = local.getCurrentProject();
      const field = { ...before.world.field, gridMeters: 0.2 };
      act(() => {
        expect(local.setWorld({ ...before.world, field })).toBe(true);
      });
      expect(local.getCurrentProject().world.field).toEqual(field);
      expect(local.getCurrentProject().circuit).toBe(before.circuit);
      act(() => {
        expect(local.host.undo()).toBe(true);
        expect(local.getCurrentProject()).toEqual(before);
        expect(local.host.redo()).toBe(true);
      });
      await act(async () => local.host.saveNow());
      act(() => {
        expect(local.openSavedProject()).toBe(true);
      });
      expect(local.getCurrentProject().world.field).toEqual(field);
      expect(local.getCurrentProject().circuit).toEqual(authoredCircuit);
    },
  );

  it.each(['user', 'round', 'ev3'] as const)(
    'restores authored positions across pushes, edits, history, save and reopen for %s',
    async (selected) => {
      mount();
      act(() => {
        expect(local.setStudioDrive({ active: true, source: 'motors.stop()' })).toBe(true);
        expect(local.setStudioAssembly({ version: 1, selected, arms: {} })).toBe(true);
      });
      const project = local.getCurrentProject();
      const scene = {
        ...project.world,
        initialPose: { xMeters: 0.5, yMeters: 1, headingRadians: 0 },
        field: {
          ...project.world.field,
          widthMeters: 3,
          heightMeters: 2,
          obstacles: [],
          floorMarks: [],
          balls: [createRoboticsBall('ball', { xMeters: 1, yMeters: 1 })],
          bodies: [createRoboticsBody('box', 'cube', { xMeters: 1.55, yMeters: 1 })],
        },
      };
      act(() => {
        expect(local.setWorld(scene, 'replace')).toBe(true);
      });
      await act(async () => local.host.saveNow());
      const base = local.getCurrentProject();
      const moved = sweepEditorRobot(base.world, { ...base.world.initialPose, xMeters: 1 });
      expect(moved.field.balls[0]!.xMeters).toBeGreaterThan(1.05);
      act(() => {
        expect(local.setWorld(moved, 'robot')).toBe(true);
      });
      // The robot is on the original spot of the ball. A reset needs the
      // last valid start, and a contact alone must never dirty the project.
      expect(local.getCurrentProject()).toBe(base);
      expect(local.hasUnsavedChanges()).toBe(false);
      expect(local.fieldProject.world.initialPose.xMeters).toBe(1);
      expect(local.fieldProject.world.field.balls[0]!.xMeters).toBeGreaterThan(1);
      act(() => {
        expect(local.host.undo()).toBe(true);
      });
      expect(local.fieldProject.world).toEqual(base.world);
      act(() => {
        expect(local.host.redo()).toBe(true);
      });
      const shown = local.fieldProject.world;
      expect(shown.field.balls[0]!.xMeters).toBeGreaterThan(1);
      const edited = {
        ...shown,
        field: {
          ...shown.field,
          balls: [
            { ...shown.field.balls[0]!, label: 'Новый мяч' },
            createRoboticsBall('added', { xMeters: 2, yMeters: 0.5 }),
          ],
          bodies: shown.field.bodies!.map((body) => ({ ...body, yMeters: 1.5 })),
        },
      };
      act(() => {
        expect(local.setWorld(edited)).toBe(true);
      });
      const expected = local.getCurrentProject();
      expect(expected.world.field.balls[0]).toMatchObject({ label: 'Новый мяч', xMeters: 1 });
      expect(expected.world.field.balls[1]?.id).toBe('added');
      expect(expected.world.field.bodies![0]!.yMeters).toBe(1.5);
      expect(local.fieldProject.world.field.balls[0]!.xMeters).toBeGreaterThan(1);
      act(() => {
        expect(local.setStudioDrive({ active: true, source: 'motors.stop()\n' })).toBe(true);
      });
      await act(async () => local.host.saveNow());
      expect(local.fieldProject.world.field.balls[0]!.xMeters).toBeGreaterThan(1);
      const saved = JSON.parse(localStorage.getItem(ROBOTICS_LOCAL_PROJECT_KEY)!);
      expect(saved.world.field.balls[0].xMeters).toBe(1);
      act(() => {
        local.restoreField();
      });
      expect(local.fieldProject.world).toEqual(expected.world);
      expect(local.hasUnsavedChanges()).toBe(false);
      act(() => {
        expect(local.host.undo()).toBe(true);
      });
      expect(local.fieldProject.world).toEqual(expected.world);
      act(() => {
        expect(local.host.undo()).toBe(true);
      });
      expect(local.fieldProject.world).toEqual(base.world);
      act(() => {
        expect(local.openSavedProject()).toBe(true);
      });
      expect(local.fieldProject.world).toEqual(expected.world);
      expect(local.fieldProject).toBe(local.robotProject);
    },
  );

  it('keeps temporary sonar readings out of Arduino code edits and tolerates sensor replacement', async () => {
    mount();
    const world = local.getCurrentProject().world;
    const scene = {
      ...world,
      initialPose: { xMeters: 0.5, yMeters: 1, headingRadians: 0 },
      field: {
        ...world.field,
        widthMeters: 3,
        heightMeters: 2,
        obstacles: [],
        floorMarks: [],
        balls: [],
        bodies: [createRoboticsBody('box', 'cube', { xMeters: 1, yMeters: 1 })],
      },
    };
    act(() => {
      expect(local.setWorld(scene, 'replace')).toBe(true);
    });
    const start = local.getCurrentProject();
    const id = start.world.bindings.distanceSensorId;
    const sensor = (document: SchematicDocument) =>
      document.components.find((part) => part.id === id)?.stateProperties;
    const moved = sweepEditorRobot(start.world, { ...scene.initialPose, xMeters: 1 });
    act(() => {
      expect(local.setWorld(moved, 'robot')).toBe(true);
    });
    const temporary = sensor(currentDocument());
    expect(temporary).not.toEqual(sensor(start.circuit));
    act(() =>
      local.host.commitDocument(editProgram(currentDocument(), 'void setup() {}\nvoid loop() {}')),
    );
    expect(sensor(local.getCurrentProject().circuit)).toEqual(sensor(start.circuit));
    expect(sensor(currentDocument())).toEqual(temporary);
    const showing = currentDocument();
    act(() =>
      local.host.commitDocument({
        ...showing,
        components: showing.components.filter((c) => c.id !== id),
        connections: showing.connections.filter(
          (c) => c.from.componentId !== id && c.to.componentId !== id,
        ),
      }),
    );
    expect(sensor(currentDocument())).toBeUndefined();
    await act(async () => local.host.toggleSimulation());
    expect(local.host.simulationRunning).toBe(false);
    act(() => {
      expect(local.host.undo()).toBe(true);
      local.restoreField();
    });
    expect(sensor(currentDocument())).toEqual(sensor(start.circuit));
    expect(local.fieldProject.world).toEqual(start.world);
  });

  it('rejects invalid geometry and implicit field version changes in Studio', () => {
    mount();
    act(() => {
      expect(local.setStudioDrive({ active: true, source: 'motors.stop()' })).toBe(true);
    });
    const project = local.getCurrentProject();
    const { world } = project;
    act(() => {
      expect(local.setWorld(createRoboticsWorldDocument())).toBe(false);
      const outside = { ...world.initialPose, xMeters: -1 };
      expect(local.setWorld({ ...world, initialPose: outside })).toBe(false);
    });
    expect(local.getCurrentProject()).toBe(project);
  });

  it('keeps Arduino calibration across cosmetic edits and a saved Studio session', async () => {
    mount();
    const world = local.getCurrentProject().world;
    const manual = { ...world.robot, wheelTrackMeters: 0.18, sensorHeadingRadians: 0.2 };
    act(() => {
      expect(local.setWorld({ ...world, robot: manual })).toBe(true);
      expect(local.setStudioAssembly({ version: 1, selected: 'user', arms: {} })).toBe(true);
    });
    expect(local.getCurrentProject().world.robot).toEqual(manual);
    const program = { active: true, source: 'motors.stop()' };
    act(() => expect(local.setStudioDrive(program)).toBe(true));
    const active = local.getCurrentProject();
    expect(active.world.robot.wheelTrackMeters).toBeCloseTo(0.1252, 8);
    expect(active.arduinoRobot).toEqual(manual);
    await act(async () => local.host.saveNow());
    act(() => expect(local.openSavedProject()).toBe(true));
    expect(local.getCurrentProject()).toEqual(active);
    act(() => expect(local.setStudioDrive({ ...program, active: false })).toBe(true));
    expect(local.getCurrentProject().world.robot).toEqual(manual);
    expect(local.getCurrentProject().arduinoRobot).toBeUndefined();
  });

  it('forgets a removed Arduino build before the garage can reuse its ID', () => {
    mount();
    const program = { active: true, source: 'motors.stop()' };
    act(() => {
      expect(local.setStudioAssembly({ version: 1, selected: 'user', arms: {} })).toBe(true);
      expect(local.setStudioDrive(program)).toBe(true);
      expect(local.setStudioDrive({ ...program, active: false })).toBe(true);
      const copy = createCopy(local.getCurrentProject().studioAssembly!, 'TT', 'user', false);
      expect(local.setStudioAssembly(copy)).toBe(true);
      const { world } = local.getCurrentProject();
      expect(local.setWorld({ ...world, robot: { ...world.robot, wheelTrackMeters: 0.18 } })).toBe(
        true,
      );
      expect(local.setStudioDrive(program)).toBe(true);
      const saved = local.getCurrentProject();
      expect(saved.arduinoSelection?.custom).toBe('custom-1');
      expect(saved.arduinoCalibrations?.['custom-1']?.wheelTrackMeters).toBe(0.18);
      const selected = openCopy(saved.studioAssembly!, 'custom-1');
      expect(local.setStudioAssembly(selected)).toBe(true);
      expect(local.setStudioAssembly(discardCopy(selected))).toBe(true);
      expect(local.getCurrentProject().arduinoCalibrations?.['custom-1']).toBeUndefined();
      expect(local.getCurrentProject().arduinoSelection).toBeUndefined();
      const next = createCopy(local.getCurrentProject().studioAssembly!, 'N20', 'round', false);
      expect(next.garage?.active).toBe('custom-1');
      expect(local.setStudioAssembly(next)).toBe(true);
      expect(local.setStudioDrive({ ...program, active: false })).toBe(true);
      expect(local.getCurrentProject().world.robot.wheelTrackMeters).not.toBe(0.18);
    });
  });
  it('materialises the legacy four-cell TT and preserves it when editing and reopening', async () => {
    const project = createDefaultRoboticsProject();
    localStorage.setItem(
      ROBOTICS_LOCAL_PROJECT_KEY,
      JSON.stringify({
        ...project,
        studioDrive: { active: true, source: 'motors.stop()' },
      }),
    );
    mount();
    const initial = local.getCurrentProject();
    expect(initial.studioAssembly?.rovers?.user?.parts?.battery).toBe('battery-4aa');
    expect(initial.world.robot.wheelTrackMeters).toBeCloseTo(0.1252, 8);
    const supply = () => currentDocument().components.find((item) => item.id === 'battery');
    expect(supply()?.componentTypeId).toBe('battery-holder-aa-4');
    const before = supply();
    const assembly = initial.studioAssembly!;
    act(() =>
      expect(
        local.setStudioAssembly({
          ...assembly,
          rovers: { user: { ...assembly.rovers?.user, explode: 0.5 } },
        }),
      ).toBe(true),
    );
    await act(async () => local.host.saveNow());
    act(() => expect(local.openSavedProject()).toBe(true));
    expect(supply()).toEqual(before);
    expect(local.getCurrentProject().world.robot).toEqual(initial.world.robot);
    expect(local.getCurrentProject().arduinoRobot).toEqual(project.world.robot);
  });

  it('opens historical v2 unchanged and upgrades only explicitly without Undo restoring v2', async () => {
    const legacy = {
      ...createDefaultRoboticsProject(),
      schemaVersion: 2 as const,
      world: createRoboticsWorldDocument(),
    };
    localStorage.setItem(ROBOTICS_LOCAL_PROJECT_KEY, JSON.stringify(legacy));
    mount();
    expect(local.getCurrentProject()).toEqual(legacy);
    act(() => local.publish({ ...local.getCurrentProject(), title: 'Изменённое имя' }));
    act(() => expect(local.enableExtendedField()).toBe(true));
    expect(local.getCurrentProject()).toMatchObject({
      schemaVersion: 3,
      world: { physicsProfile: 'kinematic-rover-bodies-v2' },
    });
    act(() => expect(local.host.undo()).toBe(true));
    expect(local.getCurrentProject()).toMatchObject({
      schemaVersion: 3,
      title: legacy.title,
      world: { physicsProfile: 'kinematic-rover-bodies-v2' },
    });
    expect(local.getCurrentProject().circuit).toEqual(legacy.circuit);
    await act(async () => local.host.saveNow());
    expect(JSON.parse(localStorage.getItem(ROBOTICS_LOCAL_PROJECT_KEY)!).schemaVersion).toBe(3);
    act(() => expect(local.host.redo()).toBe(true));
    expect(local.getCurrentProject()).toMatchObject({ schemaVersion: 3, title: 'Изменённое имя' });
  });
  it('opens a local source without an account, server project or automatic write', () => {
    mount();
    expect(local.host.project).toBeNull();
    expect(local.host.serverRevision).toBeNull();
    expect(local.host.status).toBe('ready');
    expect(local.host.saveStatus).toBe('dirty');
    expect(local.host.document?.components).toHaveLength(9);
    expect(localStorage.getItem(ROBOTICS_LOCAL_PROJECT_KEY)).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('reports pending edits and saves the latest source in the same event before React rerenders', async () => {
    mount();
    await act(async () => local.host.saveNow());
    expect(local.hasUnsavedChanges()).toBe(false);
    const fromPreviousRender = local;
    await act(async () => {
      fromPreviousRender.host.commitDocument(
        editProgram(currentDocument(), 'void setup(){} void loop(){delay(37);}'),
      );
      // The render snapshot is still saved; the synchronous source is already dirty.
      expect(fromPreviousRender.host.saveStatus).toBe('saved');
      expect(fromPreviousRender.hasUnsavedChanges()).toBe(true);
      expect(
        fromPreviousRender.getCurrentProject().circuit.components[0]!.stateProperties!
          .arduinoSource,
      ).toContain('delay(37)');
      await fromPreviousRender.host.saveNow();
      expect(fromPreviousRender.hasUnsavedChanges()).toBe(false);
    });
    expect(
      JSON.parse(localStorage.getItem(ROBOTICS_LOCAL_PROJECT_KEY)!).circuit.components[0]
        .stateProperties.arduinoSource,
    ).toContain('delay(37)');
  });

  it('retains rapid successive program edits before React commits a render', () => {
    mount();
    const getCurrentDocument = local.host.getCurrentDocument;
    const confirmStarted = local.host.confirmSimulationStarted;
    const setNotice = local.host.setNotice;
    act(() => {
      local.host.commitDocument(
        editProgram(currentDocument(), 'void setup(){} void loop(){delay(75);}'),
      );
      const latest = currentDocument();
      local.host.commitDocument({
        ...latest,
        components: latest.components.map((component) =>
          component.id === 'uno'
            ? {
                ...component,
                stateProperties: { ...component.stateProperties, arduinoSerialBaud: 115200 },
              }
            : component,
        ),
      });
    });
    const uno = local.host.document?.components.find((component) => component.id === 'uno');
    expect(uno?.stateProperties?.arduinoSource).toContain('delay(75)');
    expect(uno?.stateProperties?.arduinoSerialBaud).toBe(115200);
    expect(local.host.getCurrentDocument).toBe(getCurrentDocument);
    expect(local.host.confirmSimulationStarted).toBe(confirmStarted);
    expect(local.host.setNotice).toBe(setNotice);
  });

  it('saves the latest circuit, program workspace and field then opens them after a remount', async () => {
    mount();
    const workspace = JSON.stringify({ blocks: { languageVersion: 0, blocks: [] } });
    await act(async () => {
      local.host.commitDocument(
        editProgram(currentDocument(), 'void setup(){broken syntax} void loop(){}', workspace),
      );
      local.setWorld(createRoboticsWorldV3Document('wide'));
      local.host.setProjectTitle('Мой робот на большом поле');
      await local.host.saveNow();
    });
    expect(local.host.saveStatus).toBe('saved');
    const saved = local.getCurrentProject();
    expect(JSON.parse(localStorage.getItem(ROBOTICS_LOCAL_PROJECT_KEY) ?? 'null')).toEqual(saved);
    act(() => root.unmount());
    container.remove();
    mount();
    expect(local.getCurrentProject()).toEqual(saved);
    expect(local.robotProject.world.field.widthMeters).toBe(2.4);
    const uno = local.robotProject.circuit.components.find((component) => component.id === 'uno');
    expect(uno?.stateProperties?.arduinoWorkspace).toBe(workspace);
    expect(uno?.stateProperties?.arduinoSource).toContain('broken syntax');
    expect(local.host.saveStatus).toBe('saved');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('keeps the existing saved record and reports a storage failure without a saved claim', async () => {
    mount();
    await act(async () => local.host.saveNow());
    const savedBytes = localStorage.getItem(ROBOTICS_LOCAL_PROJECT_KEY);
    act(() =>
      local.host.commitDocument(
        editProgram(currentDocument(), 'void setup(){} void loop(){delay(91);}'),
      ),
    );
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Quota exceeded');
    });
    await act(async () => local.host.saveNow());
    expect(local.host.saveStatus).toBe('error');
    expect(local.host.localCopySaved).toBe(false);
    expect(local.host.saveError).toContain('Quota exceeded');
    expect(localStorage.getItem(ROBOTICS_LOCAL_PROJECT_KEY)).toBe(savedBytes);
    expect(
      local.host.document?.components.find((component) => component.id === 'uno')?.stateProperties
        ?.arduinoSource,
    ).toContain('delay(91)');
  });

  it('leaves malformed stored bytes untouched and displays the opening problem', () => {
    localStorage.setItem(ROBOTICS_LOCAL_PROJECT_KEY, '{malformed');
    mount();
    expect(local.host.status).toBe('ready');
    expect(local.host.notice).toContain('Не удалось прочитать');
    expect(local.host.saveStatus).toBe('dirty');
    expect(localStorage.getItem(ROBOTICS_LOCAL_PROJECT_KEY)).toBe('{malformed');
  });

  it('runs and resets without turning runtime activity into a source edit or local save', async () => {
    mount();
    const source = local.getCurrentProject();
    const write = vi.spyOn(Storage.prototype, 'setItem');
    await act(async () => local.host.toggleSimulation());
    expect(local.host.simulationRunning).toBe(true);
    expect(local.host.simulationStatus).toBe('starting');
    act(() => local.host.confirmSimulationStarted());
    expect(local.host.simulationStatus).toBe('running');
    act(() => local.host.resetSimulation());
    expect(local.host.simulationRunning).toBe(false);
    expect(local.host.simulationStatus).toBe('stopped');
    expect(local.getCurrentProject()).toBe(source);
    expect(local.host.canUndo).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it('restores source edits with Undo/Redo while preventing world replacement during a run', async () => {
    mount();
    const original = local.getCurrentProject();
    act(() => local.setWorld(createRoboticsWorldV3Document('compact')));
    const changed = local.getCurrentProject();
    await act(async () => local.host.toggleSimulation());
    act(() => {
      expect(local.setWorld(createRoboticsWorldV3Document('wide'))).toBe(false);
      expect(local.host.undo(() => true)).toBe(false);
    });
    expect(local.getCurrentProject()).toEqual(changed);
    act(() => {
      local.host.resetSimulation();
      expect(local.host.undo()).toBe(true);
    });
    expect(local.getCurrentProject()).toEqual(original);
    act(() => {
      expect(local.host.redo()).toBe(true);
    });
    expect(local.getCurrentProject()).toEqual(changed);
  });

  it('invalidates restored programs synchronously for every host Undo/Redo while Save preserves Redo', async () => {
    mount();
    const original = local.getCurrentProject();
    const source = 'void setup(){} void loop(){delay(37);}';
    act(() => local.host.commitDocument(editProgram(currentDocument(), source)));
    expect(local.programRevision).toBe(0);
    const changed = local.getCurrentProject();
    const beforeUndoRender = local;
    await act(async () => {
      expect(beforeUndoRender.host.undo()).toBe(true);
      expect(beforeUndoRender.getProgramRevision()).toBe(1);
      expect(beforeUndoRender.programRevision).toBe(0);
      expect(beforeUndoRender.getCurrentProject()).toEqual(original);
      await beforeUndoRender.host.saveNow();
    });
    expect(local.programRevision).toBe(1);
    expect(local.host.canRedo).toBe(true);
    expect(JSON.parse(localStorage.getItem(ROBOTICS_LOCAL_PROJECT_KEY)!)).toEqual(original);
    const beforeRedoRender = local;
    await act(async () => {
      expect(beforeRedoRender.host.redo()).toBe(true);
      expect(beforeRedoRender.getProgramRevision()).toBe(2);
      expect(beforeRedoRender.getCurrentProject()).toEqual(changed);
      await beforeRedoRender.host.saveNow();
    });
    expect(local.programRevision).toBe(2);
    expect(JSON.parse(localStorage.getItem(ROBOTICS_LOCAL_PROJECT_KEY)!)).toEqual(changed);
    act(() => expect(local.host.redo()).toBe(false));
    expect(local.programRevision).toBe(2);
  });

  it('flushes a pending program before choosing the history target without discarding its Redo', () => {
    let pending = true;
    const flush = vi.fn(() => {
      if (!pending) return;
      pending = false;
      local.host.commitDocument(
        editProgram(currentDocument(), 'void setup(){} void loop(){delay(38);}'),
      );
    });
    mount(flush);
    const original = local.getCurrentProject();
    act(() => expect(local.host.undo()).toBe(true));
    expect(flush).toHaveBeenCalledOnce();
    expect(local.getCurrentProject()).toEqual(original);
    expect(local.programRevision).toBe(1);
    expect(local.host.canRedo).toBe(true);
    act(() => expect(local.host.redo()).toBe(true));
    expect(flush).toHaveBeenCalledTimes(2);
    expect(local.programRevision).toBe(2);
    expect(currentDocument().components[0]!.stateProperties!.arduinoSource).toContain('delay(38)');
  });

  it('shares the replacement boundary with examples and Open but keeps it unchanged for field history', async () => {
    mount();
    await act(async () => local.host.saveNow());
    act(() =>
      local.replaceProgram(() =>
        local.host.commitDocument(
          editProgram(currentDocument(), 'void setup(){} void loop(){delay(39);}'),
        ),
      ),
    );
    expect(local.programRevision).toBe(1);
    act(() => local.setWorld(createRoboticsWorldV3Document('compact')));
    act(() => expect(local.host.undo()).toBe(true));
    act(() => expect(local.host.redo()).toBe(true));
    expect(local.programRevision).toBe(1);
    act(() => expect(local.openSavedProject()).toBe(true));
    expect(local.programRevision).toBe(2);
    act(() => expect(local.openSavedProject()).toBe(true));
    expect(local.programRevision).toBe(2);
  });

  it('allows an erroneous editable project to be saved but fails closed on missing motor bindings', async () => {
    mount();
    act(() => {
      const circuit = currentDocument();
      local.host.commitDocument({
        ...circuit,
        components: circuit.components.filter((component) => component.id !== 'left-motor'),
      });
    });
    await act(async () => local.host.saveNow());
    expect(local.host.saveStatus).toBe('saved');
    await act(async () => local.host.toggleSimulation());
    expect(local.host.simulationRunning).toBe(false);
    expect(local.host.notice).toBeTruthy();
    expect(local.host.notice).not.toContain('сохранён');
  });

  it('uses the existing Arduino diagnostics to reject an unsupported sketch before starting', async () => {
    mount();
    act(() =>
      local.host.commitDocument(
        editProgram(currentDocument(), 'void setup(){}\nvoid loop(){unknownRoboticsCommand();}'),
      ),
    );
    const source = local.getCurrentProject();
    await act(async () => local.host.toggleSimulation());
    expect(local.host.simulationRunning).toBe(false);
    expect(local.host.simulationStatus).toBe('stopped');
    expect(local.host.notice).toContain('Arduino: строка 2.');
    expect(local.host.notice).toContain('unknownRoboticsCommand');
    expect(local.getCurrentProject()).toBe(source);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('reopens the saved source without leaking a project or Blockly download path', async () => {
    mount();
    await act(async () => local.host.saveNow());
    const saved = local.getCurrentProject();
    act(() => local.host.setProjectTitle('Несохранённое название'));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
    act(() => local.host.exportEmergencyCopy());
    expect(click).not.toHaveBeenCalled();
    expect(local.host.notice).toContain('Скачивание проекта недоступно');
    act(() => {
      expect(local.openSavedProject()).toBe(true);
    });
    expect(local.getCurrentProject()).toEqual(saved);
    expect(local.host.saveStatus).toBe('saved');
    expect(local.host.canUndo).toBe(false);
  });
});
