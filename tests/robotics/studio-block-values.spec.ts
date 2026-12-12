import { describe, expect, it } from 'vitest';
import {
  createInitialRoboticsProject,
  createStudioBlockWorkspace,
  createStudioMotion,
  generateStudioBlockCpp,
  generateStudioBlockPython,
  parseRoboticsProject,
  parseStudioBlockWorkspace,
  prepareStudioDriveProject,
  type StudioBlockWorkspace,
  type StudioDriveProgram,
} from '@asa-lab/robotics/document';
import {
  advanceElectronicsToHorizon,
  resetElectronicsTimedState,
} from '@asa-lab/electronics/engine';

type Block = StudioBlockWorkspace['blocks']['blocks'][number];
const literal = (VALUE: number): Block => ({ type: 'asa_number', fields: { VALUE } });
const math = (OP: string, a: Block, b: Block): Block => ({
  type: 'studio_math',
  fields: { OP },
  inputs: { A: { block: a }, B: { block: b } },
});
const get = (NAME: string): Block => ({ type: 'studio_get', fields: { NAME } });
const set = (NAME: string, value: Block, type = 'studio_set'): Block => ({
  type,
  fields: { NAME },
  inputs: { VALUE: { block: value } },
});
const motors = (power: Block): Block => ({
  type: 'robot_motors',
  fields: { DIRECTION: 'FORWARD' },
  inputs: { SPEED: { shadow: literal(10), block: power } },
});
function workspace(start: Block[], loop: Block[] = []) {
  const result = createStudioBlockWorkspace();
  for (const [index, commands] of [start, loop].entries()) {
    if (commands.length === 0) continue;
    result.blocks.blocks[index]!.inputs = { DO: { block: commands[0]! } };
    for (let i = 1; i < commands.length; i++) commands[i - 1]!.next = { block: commands[i]! };
  }
  return result;
}
function programs(graph: StudioBlockWorkspace): StudioDriveProgram[] {
  return [
    { active: true, mode: 'blocks', workspace: graph, source: '' },
    { active: true, mode: 'python', source: generateStudioBlockPython(graph) },
    { active: true, mode: 'cpp', source: '', cppSource: generateStudioBlockCpp(graph) },
  ];
}
function distance(op: string, yes: Block, no: Block): Block {
  return {
    type: 'studio_if_distance',
    fields: { OP: op },
    inputs: {
      CM: { block: math('MUL', literal(3), literal(20)) },
      DO: { block: yes },
      ELSE: { block: no },
    },
  };
}

describe('Simple block values', () => {
  it('uses assignments in setup order, saves detached reporters and preserves authored positions', () => {
    const graph = workspace(
      [
        set('POWER', math('ADD', literal(30), literal(10))),
        motors(get('POWER')),
        set('POWER', literal(-10), 'studio_change'),
        set('SPEED', math('SUB', math('MUL', get('POWER'), literal(2)), literal(10))),
        set('COUNT', literal(2)),
        set('TIME', math('DIV', literal(1), literal(4))),
      ],
      [
        {
          type: 'asa_repeat',
          inputs: { COUNT: { block: get('COUNT') }, DO: { block: motors(get('SPEED')) } },
        },
        {
          type: 'asa_wait',
          fields: { UNIT: 'SECONDS' },
          inputs: { TIME: { block: get('TIME') } },
        },
      ],
    );
    graph.blocks.blocks[1]!.x = 360;
    graph.blocks.blocks.push({ ...get('POWER'), x: 97, y: 214 });
    graph.blocks.blocks.reverse();
    const studioDrive = { active: true, mode: 'blocks', source: '', workspace: graph };
    const reopened = parseRoboticsProject(
      JSON.parse(JSON.stringify({ ...createInitialRoboticsProject(), studioDrive })),
    );
    if (!reopened.ok) throw new Error(reopened.message);
    expect(reopened.project.studioDrive).toEqual(studioDrive);
    const restored = reopened.project.studioDrive!.workspace!;
    const python = generateStudioBlockPython(restored);
    expect(python).toContain('motors.set("all", "forward", 40)');
    expect(python).toContain('for _ in range(2):\n        motors.set("all", "forward", 50)');
    expect(python).toContain('wait(0.25)');
    for (const program of programs(restored)) {
      expect(createStudioMotion(program, 'round').step(0, 100)).toMatchObject({
        leftRpm: 70,
        rightRpm: 70,
      });
    }
  });

  it.each([
    [workspace([motors(get('SPEED'))]), /Сначала.*SPEED/],
    [workspace([set('COUNT', literal(1), 'studio_change')]), /Сначала.*COUNT/],
    [workspace([], [set('SPEED', literal(30))]), /При запуске/],
    [
      workspace([
        {
          type: 'asa_repeat',
          inputs: { COUNT: { block: literal(1) }, DO: { block: set('TIME', literal(0)) } },
        },
      ]),
      /При запуске/,
    ],
    [workspace([distance('GE', { type: 'robot_stop' }, set('TIME', literal(5)))]), /При запуске/],
    [workspace([motors(math('DIV', literal(8), literal(0)))]), /ноль/],
    [workspace([motors(math('MUL', literal(1e300), literal(1e300)))]), /пределы/],
    [workspace([motors(math('ADD', literal(100), literal(1)))]), /от 0 до 100/],
    [workspace([motors({ type: 'studio_math', fields: { OP: 'SUB' } })]), /Добавьте число/],
  ] as const)(
    'reports an invalid expression while preserving the editable graph %#',
    (graph, reason) => {
      expect(parseStudioBlockWorkspace(graph)).toEqual(graph);
      expect(() => generateStudioBlockPython(graph)).toThrow(reason);
      expect(() => generateStudioBlockCpp(graph)).toThrow(reason);
    },
  );

  it('rejects bad operators, variable keys, nonnumeric inputs and incompatible connectors', () => {
    for (const bad of [
      motors(math('EXEC', literal(1), literal(2))),
      set('constructor', literal(1)),
      motors({ type: 'studio_if_mark' }),
      { type: 'robot_motors', inputs: { SPEED: { shadow: get('COUNT') } } },
      { type: 'studio_if_mark', inputs: { ELSE: { block: get('POWER') } } },
      { type: 'studio_math', fields: { OP: 'DIV' }, next: { block: { type: 'robot_stop' } } },
      distance('!=', literal(1), literal(2)),
    ]) {
      const graph = createStudioBlockWorkspace();
      graph.blocks.blocks.push(bad);
      expect(() => parseStudioBlockWorkspace(graph)).toThrow();
    }
  });
});

describe('Conditional sensor blocks', () => {
  it.each([
    ['LT', [true, false, false]],
    ['LE', [true, true, false]],
    ['GT', [false, false, true]],
    ['GE', [false, true, true]],
    ['EQ', [false, true, false]],
  ] as const)('compares live distance using %s in all three modes', (op, moving) => {
    const graph = workspace([], [distance(op, motors(literal(50)), { type: 'robot_stop' })]);
    for (const program of programs(graph)) {
      const run = createStudioMotion(program, 'round');
      expect([59, 60, 61].map((cm) => run.step(0.02, cm).leftRpm)).toEqual(
        moving.map((yes) => (yes ? 70 : 0)),
      );
    }
  });

  const avoidance = workspace(
    [set('POWER', literal(25))],
    [
      distance('GT', motors(get('POWER')), { type: 'robot_stop' }),
      {
        type: 'asa_wait',
        fields: { UNIT: 'MILLISECONDS' },
        inputs: { TIME: { shadow: literal(60) } },
      },
    ],
  );
  it.each(
    ['sensor-ping3', 'sensor-hcsr04'].flatMap((sensor) =>
      programs(avoidance).map((studioDrive) => ({ sensor, studioDrive })),
    ),
  )(
    'stops TT when $sensor detects an approaching obstacle in $studioDrive.mode',
    ({ sensor, studioDrive }) => {
      const input = {
        ...createInitialRoboticsProject(),
        studioAssembly: {
          version: 1 as const,
          selected: 'user' as const,
          arms: {},
          rovers: { user: { parts: { sensor } } },
        },
        studioDrive,
      };
      const prepared = prepareStudioDriveProject(input);
      if (!prepared.ok) throw new Error(prepared.message);
      const { circuit } = prepared.project;
      const code = circuit.components.find((c) => c.id === 'uno')!.stateProperties!.arduinoSource;
      expect(code).toContain('pulseIn(' + (sensor === 'sensor-ping3' ? 13 : 2) + ', HIGH, 30000)');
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
        const board = step.observation!.components.find(
          (component) => component.componentId === 'uno',
        )!;
        expect(board.terminalVoltages.d4).toBeCloseTo(expected, 2);
        expect(board.terminalVoltages.d8).toBeCloseTo(expected, 2);
        state = step.state;
      }
    },
  );

  it('reads EV3 S3 in a nested branch only when its distance condition matches', () => {
    const graph = workspace(
      [set('SPEED', literal(25))],
      [
        distance(
          'GT',
          {
            type: 'studio_if_mark',
            inputs: {
              DO: { block: { type: 'robot_stop' } },
              ELSE: { block: motors(get('SPEED')) },
            },
          },
          { type: 'robot_stop' },
        ),
      ],
    );
    for (const program of programs(graph)) {
      const run = createStudioMotion(program, 'ev3');
      expect(run.step(0, 999, () => ({ kind: 'floor', color: '#ffffff' })).leftRpm).toBe(40);
      expect(run.step(0.02, 998, () => ({ kind: 'mark', color: '#000000' })).leftRpm).toBe(0);
      expect(run.step(0.02, 20).leftRpm).toBe(0);
      expect(() => createStudioMotion(program, 'round')).toThrow(/S3.*EV3/);
      expect(
        prepareStudioDriveProject({ ...createInitialRoboticsProject(), studioDrive: program }),
      ).toMatchObject({
        ok: false,
        message: expect.stringMatching(/S3.*EV3/),
      });
    }
  });
  it.each([
    'sensors.on_mark(1)',
    'sensors.distance_cm() > 1000',
    'sensors.distance_cm() == -1',
    'sensors.distance_cm() = 0',
    'sensors.on_mark() || true',
    'sensors.on_mark() + 1',
  ])('rejects unsupported C++ condition %s with a source position', (condition) => {
    const program = {
      active: true,
      mode: 'cpp' as const,
      source: '',
      cppSource: 'void loop(){\nif (' + condition + ') { motors.stop(); }\n}',
    };
    expect(() => createStudioMotion(program, 'ev3')).toThrow(/Строка 2, столбец/);
  });
});
