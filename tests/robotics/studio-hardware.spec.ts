import { describe, expect, it } from 'vitest';
import {
  advanceElectronicsToHorizon,
  parseElectronicsEngineDocument,
  resetElectronicsTimedState,
} from '@asa-lab/electronics/engine';
import {
  studioHardwareError,
  alignStudioAxle,
  studioRoverAssemblyError,
  createInitialRoboticsProject,
  parseRoboticsProject,
  prepareStudioDriveProject,
  STUDIO_SONAR_DRIVE_EXAMPLE,
  type RoboticsProject,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';

type Rover = NonNullable<StudioAssemblyDocument['rovers']>['user'];

function project(
  settings: Rover = {},
  selected: StudioAssemblyDocument['selected'] = 'user',
): RoboticsProject {
  const result = parseRoboticsProject({
    ...createInitialRoboticsProject(),
    studioDrive: { active: true, source: STUDIO_SONAR_DRIVE_EXAMPLE, mode: 'python' },
    studioAssembly: {
      version: 1,
      selected,
      arms: {},
      rovers: { [selected === 'round' ? 'round' : 'user']: settings },
    },
  });
  if (!result.ok) throw new Error(result.message);
  return result.project;
}
function prepare(settings: Rover = {}) {
  const result = prepareStudioDriveProject(project(settings));
  if (!result.ok) throw new Error(result.message);
  const parsed = parseElectronicsEngineDocument(result.project.circuit);
  if (!parsed.ok) throw new Error(parsed.message);
  return result.project;
}

describe('Studio assembly and native drive', () => {
  it.each([
    'motorLeft',
    'motorRight',
    'wheelLeft',
    'wheelRight',
    'driver',
    'controller',
    'sensor',
    'battery',
    'chassis',
  ])('does not reinsert removed %s', (slot) => {
    const input = project({ parts: { [slot]: null } });
    const result = prepareStudioDriveProject(input);
    expect(result.ok).toBe(false);
    const removed: Record<string, string> = {
      controller: 'uno',
      driver: 'studio-l298n',
      battery: 'battery',
      motorLeft: 'left-motor',
      motorRight: 'right-motor',
      sensor: 'sonar',
    };
    if (removed[slot]) {
      const { components, connections } = result.project.circuit;
      expect(components.some((c) => c.id === removed[slot])).toBe(false);
      expect(
        connections.some(
          (c) => c.from.componentId === removed[slot] || c.to.componentId === removed[slot],
        ),
      ).toBe(false);
    }
    expect(input.circuit.components.some((c) => c.id === 'left-motor')).toBe(true);
    expect(studioHardwareError({ ...input, studioDrive: { active: false, source: '' } })).toMatch(
      /Установите/,
    );
  });
  it.each([
    ['user', 'motorLeft', 0.01],
    ['user', 'motorRight', -0.005],
    ['round', 'motorLeft', 0.005],
    ['round', 'motorRight', -0.005],
  ] as const)('keeps %s with a displaced %s editable but refuses to drive it', (model, slot, y) => {
    const settings = { placements: { [slot]: { y } } };
    const input = project(settings, model);
    const message = studioRoverAssemblyError(input);
    expect(message).toMatch(y > 0 ? /над полем/ : /ниже поверхности/);
    expect(message).toContain(slot === 'motorLeft' ? 'Левое' : 'Правое');
    if (model === 'user') {
      const prepared = prepareStudioDriveProject(input);
      expect(prepared.ok).toBe(false);
      expect(studioHardwareError({ ...input, studioDrive: { active: false, source: '' } })).toBe(
        message,
      );
      expect(prepared.project.circuit.components.some((part) => part.id === 'left-motor')).toBe(
        true,
      );
      expect(prepareStudioDriveProject(project(alignStudioAxle(model, settings))).ok).toBe(true);
    }
    expect(studioRoverAssemblyError(project(alignStudioAxle(model, settings), model))).toBeNull();
    expect(input.studioAssembly?.rovers?.[model]?.placements?.[slot]?.y).toBe(y);
  });
  it('honours the main switch, independent of the accessory switch', () => {
    expect(studioHardwareError(project({ powerSwitchOn: false }))).toMatch(/питание/);
    expect(studioHardwareError(project({ accessoryPowerOn: false }))).toBeNull();
    expect(studioRoverAssemblyError(project({ powerSwitchOn: false }, 'round'))).toMatch(/питание/);
  });
  it.each(['ev3', 'arm-articulated', 'arm-parallel', 'arm-articulated-long'] as const)(
    'never substitutes TT electronics for %s',
    (selected) => {
      const input = project({}, selected);
      const result = prepareStudioDriveProject(input);
      expect(result.ok).toBe(false);
      expect(result.project).toBe(input);
    },
  );
  it.each([3, 4, 6, 8])('uses a matching %i-cell AA source', (cells) => {
    const { circuit } = prepare({ parts: { battery: 'battery-' + cells + 'aa' } });
    expect(circuit.components.find((c) => c.id === 'battery')).toMatchObject({
      componentTypeId: 'battery-holder-aa-' + cells,
      value: 1.5 * cells,
      stateProperties: { cells },
    });
  });
  it.each([
    { x: 1.5, removed: false, error: /PING.*2–300/ },
    { x: 0.5, removed: false, error: /PING.*2–300/ },
    { x: 0.5, removed: true, error: /левый мотор/ },
  ])(
    'keeps the stopped PING preview at x=$x with motor removal=$removed',
    ({ x, removed, error }) => {
      const saved = project({
        parts: { sensor: 'sensor-ping3', ...(removed ? { motorLeft: null } : {}) },
      });
      const world = {
        ...saved.world,
        field: { ...saved.world.field, obstacles: [] },
        initialPose: { ...saved.world.initialPose, xMeters: x },
      };
      const result = prepareStudioDriveProject({ ...saved, world });
      if (result.ok) throw new Error('Out-of-range PING should block startup.');
      expect(result.message).toMatch(error);
      const { circuit } = result.project;
      expect(parseElectronicsEngineDocument(circuit).ok).toBe(true);
      expect(circuit.components.find((c) => c.id === 'sonar')).toMatchObject({
        componentTypeId: 'ultrasonic-sensor',
        pinIds: ['gnd', 'vcc', 'signal'],
        stateProperties: { distanceMeters: 3 },
      });
      const endpoints = circuit.connections.flatMap((wire) => [wire.from, wire.to]);
      expect(endpoints.some((p) => p.componentId === 'sonar' && p.terminal === 'signal')).toBe(
        true,
      );
      expect(endpoints.some((p) => p.componentId === 'left-motor')).toBe(!removed);
      expect(circuit.components.some((c) => c.id === 'left-motor')).toBe(!removed);
      const sketch = circuit.components.find((c) => c.id === 'uno')?.stateProperties?.arduinoSource;
      expect(sketch).not.toContain('pulseIn');
      expect(sketch).toContain('void loop() { delay(20); }');
      expect(saved.circuit.components.find((c) => c.id === 'sonar')?.componentTypeId).toBe(
        'ultrasonic-hc-sr04',
      );
    },
  );
  it('stops both motor channels when the PING obstacle moves nearer', () => {
    const { circuit } = prepare({ parts: { sensor: 'sensor-ping3' } });
    let state = resetElectronicsTimedState();
    for (const [time, expected] of [
      [25000, 5],
      [140000, 0],
    ] as const) {
      const step = advanceElectronicsToHorizon(circuit, {
        state,
        requestedHorizonMicroseconds: time,
        maxEvents: 1024,
        inputEvents:
          time === 25000
            ? []
            : [
                {
                  atMicroseconds: 25001,
                  targetId: 'sonar',
                  operation: 'distanceMeters',
                  payload: 0.3,
                },
              ],
      });
      expect(step.executionStatus, JSON.stringify(step.diagnostics)).toBe('ready');
      expect(step.observation.quality?.passed).toBe(true);
      const board = step.observation.components.find((c) => c.componentId === 'uno')!;
      for (const pin of ['d4', 'd8']) expect(board.terminalVoltages[pin]).toBeCloseTo(expected, 2);
      state = step.state;
    }
  });
  it('uses the single PING signal for trigger and echo, and preserves authored wiring', () => {
    const input = project({ parts: { sensor: 'sensor-ping3' } });
    const before = JSON.stringify(input);
    const { circuit } = prepare({ parts: { sensor: 'sensor-ping3' } });
    const result = prepareStudioDriveProject(input);
    expect(result.ok).toBe(true);
    expect(JSON.stringify(input)).toBe(before);
    expect(circuit.components.find((c) => c.id === 'sonar')).toMatchObject({
      componentTypeId: 'ultrasonic-sensor',
      pinIds: ['gnd', 'vcc', 'signal'],
      modelProfileVersion: 2,
    });
    const sonarPins = circuit.connections
      .flatMap((wire) => [wire.from, wire.to])
      .filter((p) => p.componentId === 'sonar')
      .map((p) => p.terminal)
      .sort();
    expect(sonarPins).toEqual(['gnd', 'signal', 'vcc']);
    const sketch = circuit.components.find((c) => c.id === 'uno')?.stateProperties?.arduinoSource;
    expect(sketch).toContain('pinMode(13, INPUT);');
    expect(sketch).toContain('pulseIn(13, HIGH, 30000)');
    expect(sketch).not.toContain('pulseIn(2,');
    expect(studioHardwareError({ ...input, studioDrive: { active: false, source: '' } })).toMatch(
      /PING/,
    );
  });
  it.each([
    ['user', 'sensor-hcsr04'],
    ['user', 'sensor-ping3'],
    ['round', 'sensor-hcsr04'],
    ['round', 'sensor-ping3'],
  ] as const)('runs a two-cell pack for %s and %s on the native clock', (model, sensor) => {
    const result = prepareStudioDriveProject(project({ parts: { sensor } }, model));
    if (!result.ok) throw Error(result.message);
    const { circuit } = result.project;
    expect(circuit.components.find((c) => c.id === 'battery')).toMatchObject({
      componentTypeId: 'battery-holder-aa-2',
      value: 7.4,
      stateProperties: { cellFormat: '18650' },
    });
    for (const id of ['left-motor', 'right-motor']) {
      const profile = model === 'round' ? 'sparkfun-12125-n20-100to1' : 'adafruit-3777-tt-48to1';
      expect(circuit.components.find((c) => c.id === id)).toMatchObject({
        modelProfileId: profile,
        stateProperties: { motorAssemblyProfileId: profile },
      });
    }
    const request = { requestedHorizonMicroseconds: 65_000, inputEvents: [], maxEvents: 1024 };
    let step = advanceElectronicsToHorizon(circuit, {
      ...request,
      state: resetElectronicsTimedState(),
    });
    while (step.executionStatus === 'yielded')
      step = advanceElectronicsToHorizon(circuit, { ...request, state: step.state });
    expect(step.executionStatus, JSON.stringify(step.diagnostics)).toBe('ready');
    expect(step.observation.solved).toBe(true);
    expect(step.observation.quality?.passed).toBe(true);
    for (const id of ['left-motor', 'right-motor'])
      expect(
        step.observation.components.find((c) => c.componentId === id)?.outputRpm,
      ).toBeGreaterThan(0);
  });
});
