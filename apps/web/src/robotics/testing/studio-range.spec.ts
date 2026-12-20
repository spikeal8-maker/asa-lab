import { describe, expect, it } from 'vitest';
import {
  createInitialRoboticsProject,
  parseRoboticsProject,
  prepareStudioDriveProject,
  studioRoverAssemblyError,
  rangeSockets,
  socketReading,
  pingRangeError,
  studioRangeReading,
  usesStudioPing,
} from '@asa-lab/robotics/document';
import { projectDrive } from '../studio-dynamics';
import { toRoboticsWebProject } from '../robotics-project';
import { createMechanicalSession, mechanicalError } from '../use-mechanical-playback';
import { measureRoboticsDistance } from '../world';

const forward = `def loop():
    if sensors.distance_cm() == 999:
        motors.wheels(50, 50)
    else:
        motors.wheels(25, 25)
    wait(0.01)
`;
const rangeError = /PING.*2–300 см/;
function round(sensor: 'sensor-ping3' | 'sensor-hcsr04', xMeters: number, source = forward) {
  const base = createInitialRoboticsProject();
  const saved = {
    ...base,
    world: {
      ...base.world,
      field: { ...base.world.field, obstacles: [] },
      initialPose: { ...base.world.initialPose, xMeters },
    },
    studioAssembly: {
      version: 1,
      selected: 'round',
      arms: {},
      rovers: { round: { parts: { sensor } } },
    },
    studioDrive: { active: true, mode: 'python', source },
  };
  const parsed = parseRoboticsProject(JSON.parse(JSON.stringify(saved)));
  if (!parsed.ok) throw new Error(parsed.message);
  return toRoboticsWebProject(parsed.project);
}

describe('Studio ultrasonic range', () => {
  it('uses the installed sensor on the selected rover only', () => {
    const ping = { parts: { sensor: 'sensor-ping3' } };
    for (const selected of ['user', 'round'] as const) {
      const base = { version: 1, selected, arms: {} } as const;
      const installed = { ...base, rovers: { [selected]: ping } };
      expect(usesStudioPing({ studioAssembly: installed })).toBe(true);
      expect(usesStudioPing({ studioAssembly: base })).toBe(false);
      expect(usesStudioPing({ studioAssembly: { ...installed, selected: 'ev3' } })).toBe(false);
      const other = selected === 'user' ? 'round' : 'user';
      expect(usesStudioPing({ studioAssembly: { ...installed, selected: other } })).toBe(false);
    }
  });

  it('uses the same visible range on a saved or dragged field and hides a removed sensor', () => {
    const ping = round('sensor-ping3', 1.5);
    const raw = measureRoboticsDistance(ping.world, ping.world.initialPose);
    expect(raw.status).toBe('ok');
    const range = studioRangeReading(ping.studioAssembly, raw);
    expect(range).toMatchObject({ status: 'out-of-range', hit: null });
    expect(range.distanceMeters).toBeUndefined();
    expect(studioRangeReading(undefined, raw, true)).toEqual(range);
    expect(studioRangeReading(round('sensor-hcsr04', 1.5).studioAssembly, raw)).toBe(raw);
    const missing = {
      version: 1,
      selected: 'round',
      arms: {},
      rovers: { round: { parts: { sensor: null } } },
    } as const;
    expect(studioRangeReading(missing, raw)).toMatchObject({
      status: 'invalid',
      origin: null,
      hit: null,
    });
  });

  it('includes the two PING limits and rejects measurements beyond them', () => {
    const origin = { xMeters: 0, yMeters: 0 };
    const check = (distanceMeters: number) =>
      pingRangeError({
        status: 'ok',
        distanceMeters,
        origin,
        hit: { ...origin, xMeters: distanceMeters },
      });
    expect(check(0.019)).toMatch(rangeError);
    expect(check(0.02)).toBeNull();
    expect(check(3)).toBeNull();
    expect(check(3.001)).toMatch(rangeError);
  });

  it.each([
    [1.5, 'ok', 35],
    [0.5, 'no-echo', 70],
  ] as const)(
    'rejects restored N20 PING at x=%s but retains HC-SR04 readings',
    (x, status, rpm) => {
      const ping = round('sensor-ping3', x);
      const hit = measureRoboticsDistance(ping.world, ping.world.initialPose);
      expect(hit.status).toBe(status);
      expect(hit.distanceMeters).toBeGreaterThan(3);
      const filtered = studioRangeReading(ping.studioAssembly, hit);
      expect(filtered).toMatchObject({
        status: 'out-of-range',
        hit: null,
        message: expect.stringMatching(rangeError),
      });
      expect(filtered.distanceMeters).toBeUndefined();
      // Dragging and committed Arduino fields use the binding, even when a
      // different Studio build is still available in the project.
      expect(studioRangeReading(undefined, hit, true)).toEqual(filtered);
      expect(studioRangeReading(ping.studioAssembly, hit, false)).toBe(hit);
      expect(studioRangeReading(round('sensor-hcsr04', x).studioAssembly, hit, true)).toEqual(
        filtered,
      );
      expect(mechanicalError(ping)).toMatch(rangeError);
      expect(() => createMechanicalSession(ping)).toThrow(rangeError);
      const hc = round('sensor-hcsr04', x);
      expect(mechanicalError(hc)).toBeNull();
      const state = createMechanicalSession(hc)(500_000).state;
      expect(state.leftRpm).toBe(rpm);
      expect(state.pose.xMeters).toBeGreaterThan(x);
    },
  );

  it('starts in range and stops as soon as reversing takes the N20 beyond 3 m', () => {
    const source = 'motors.wheels(-75, -75)\nwait(1)\nmotors.stop()';
    const ping = round('sensor-ping3', 1.95, source);
    expect(mechanicalError(ping)).toBeNull();
    const run = createMechanicalSession(ping);
    const early = run(50_000).state;
    expect(early.pose.xMeters).toBeLessThan(1.95);
    const final = run(500_000);
    expect(final.finished).toBe(true);
    expect(final.state.haltReason).toMatch(rangeError);
    expect(final.state.atMicroseconds).toBeGreaterThan(early.atMicroseconds);
    expect(final.state.atMicroseconds).toBeLessThan(500_000);
    expect(final.state.pose.xMeters).toBeLessThan(early.pose.xMeters);
    const last = measureRoboticsDistance(ping.world, final.state.pose);
    expect(last.distanceMeters).toBeGreaterThan(3);
    expect(studioRangeReading(ping.studioAssembly, last).status).toBe('out-of-range');
    expect(run(600_000)).toEqual(final);
    const replay = createMechanicalSession(ping);
    expect(replay(final.state.atMicroseconds - 5000).finished).toBe(false);
    expect(replay(final.state.atMicroseconds)).toEqual(final);
    const hc = round('sensor-hcsr04', 1.95, source);
    const later = createMechanicalSession(hc)(500_000).state;
    expect(measureRoboticsDistance(hc.world, later.pose).distanceMeters).toBeGreaterThan(3);
  });
});

describe('Independent rover transducers', () => {
  const base = round('sensor-hcsr04', 1.2, 'print(sensors.distance_cm(2))\nwait(1)');
  const left = {
    owner: 'round',
    port: 2 as const,
    sensor: 'hc-sr04' as const,
    forward: 0,
    left: 0.07,
    height: 0.08,
    angle: Math.PI / 2,
    enabled: true,
  };
  const right = { ...left, port: 3 as const, left: -0.07, angle: -Math.PI / 2 };
  const world = {
    ...base.world,
    initialPose: { ...base.world.initialPose, headingRadians: 0, yMeters: 1.8 },
    rangeMounts: [left, right, { ...left, owner: 'user' }],
  };
  it('keeps sockets isolated through project storage and reports independent echoes', () => {
    const parsed = parseRoboticsProject(JSON.parse(JSON.stringify({ ...base, world })));
    if (!parsed.ok) throw Error(parsed.message);
    const loaded = parsed.project.world;
    expect(rangeSockets(loaded, base.studioAssembly)).toEqual([left, right]);
    const a = socketReading(loaded, left),
      b = socketReading(loaded, right);
    if (a.status !== 'ok' || b.status !== 'ok') throw Error(JSON.stringify([a, b]));
    expect(a.distanceMeters).toBeCloseTo(loaded.field.heightMeters - 1.87, 3);
    expect(b.distanceMeters).toBeCloseTo(1.73, 3);
    expect(socketReading(loaded, { ...right, enabled: false }).status).toBe('invalid');
  });
  it.each(['sensor-hcsr04', 'sensor-ping3'] as const)(
    'uses the same off-axis echo for the %s TT sketch and its displayed reading',
    (sensor) => {
      const project = {
        ...base,
        studioAssembly: {
          version: 1,
          selected: 'user',
          arms: {},
          rovers: { user: { parts: { sensor } } },
        },
        studioDrive: { active: true, mode: 'python', source: forward },
        world: {
          ...world,
          physicsProfile: 'rigid-body-3d-v1',
          field: {
            ...world.field,
            obstacles: [
              {
                id: 'side',
                xMeters: 1.7,
                yMeters: 1.83,
                widthMeters: 0.03,
                heightMeters: 0.04,
                verticalHeightMeters: 0.2,
              },
            ],
          },
        },
      } as const;
      const height = projectDrive(project)?.rangeHeight;
      const { initialPose, bindings } = project.world;
      const plain = measureRoboticsDistance(
        project.world,
        initialPose,
        undefined,
        undefined,
        height,
      );
      const shown = measureRoboticsDistance(
        project.world,
        initialPose,
        undefined,
        undefined,
        height,
        undefined,
        true,
      );
      if (shown.status !== 'ok') throw Error(shown.message);
      expect(shown.distanceMeters).toBeLessThan(0.6);
      expect(plain.distanceMeters).toBeGreaterThan(3);
      const prepared = prepareStudioDriveProject(project, height);
      if (!prepared.ok) throw Error(prepared.message);
      const device = prepared.project.circuit.components.find(
        (c) => c.id === bindings.distanceSensorId,
      );
      expect(device?.stateProperties?.distanceMeters).toBeCloseTo(shown.distanceMeters, 8);
    },
  );

  it('reports a side echo at the real impact point, ignoring targets outside the aperture', () => {
    const read = (offset: number, elevation = 0.06) =>
      socketReading(
        {
          ...world,
          field: {
            ...world.field,
            obstacles: [
              {
                id: 'edge',
                xMeters: world.initialPose.xMeters + offset,
                yMeters: 2.25,
                widthMeters: 0.03,
                heightMeters: 0.02,
                verticalHeightMeters: 0.04,
                baseHeightMeters: elevation,
              },
            ],
          },
        },
        left,
      );
    const echo = read(0.028);
    if (echo.status !== 'ok') throw Error(echo.message);
    expect(echo.distanceMeters).toBeCloseTo(0.38, 2);
    expect(echo.axis?.[1]).toBeCloseTo(1, 8);
    expect(echo.hit.xMeters).toBeGreaterThan(echo.origin.xMeters + 0.027);
    expect(read(0.06).distanceMeters).toBeCloseTo(world.field.heightMeters - 1.87, 3);
    expect(read(0, 0.14).distanceMeters).toBeCloseTo(world.field.heightMeters - 1.87, 3);
  });
  it('keeps separate rear line sensors attached to a saved chassis in both languages', () => {
    const rearLines = [{ owner: 'round', count: 2 as const }];
    const stripe = {
      id: 'left-stripe',
      kind: 'line',
      start: { xMeters: 1.12, yMeters: 1.824 },
      end: { xMeters: 1.15, yMeters: 1.824 },
      widthMeters: 0.015,
      color: '#000000',
    };
    const scene = {
      ...world,
      physicsProfile: 'rigid-body-3d-v1',
      rearLines,
      field: { ...world.field, floorMarks: [stripe] },
    };
    const parsed = parseRoboticsProject({ ...base, world: scene });
    if (!parsed.ok) throw Error(parsed.message);
    const opened = toRoboticsWebProject(parsed.project);
    expect(opened.world.rearLines).toEqual(rearLines);
    for (const code of [
      {
        mode: 'python' as const,
        source: 'print(sensors.line("rear_left"))\nprint(sensors.line("line-rear-2"))',
      },
      {
        mode: 'cpp' as const,
        source: '',
        cppSource:
          'void setup(){Serial.println(sensors.line(LineSensor::RearLeft)); Serial.println(sensors.line(LineSensor::RearRight));}',
      },
    ]) {
      const output: string[] = [];
      createMechanicalSession(
        { ...opened, studioDrive: { ...opened.studioDrive!, ...code, active: true } },
        undefined,
        (v) => output.push(v),
      )(10000);
      expect(output).toEqual(['1', '0']);
    }
    for (const list of [
      [...rearLines, ...rearLines],
      [{ owner: 'round', count: 3 }],
      [{ owner: 'other', count: 1 }],
    ])
      expect(parseRoboticsProject({ ...base, world: { ...scene, rearLines: list } }).ok).toBe(
        false,
      );
  });
  it('uses the PING three metre limit for the primary in a typed program', () => {
    const readings: string[] = [];
    const p = round(
      'sensor-ping3',
      1.5,
      'print(sensors.distance_cm(1))\nprint(pulseIn(9, HIGH, 30000))',
    );
    createMechanicalSession(p, undefined, (v) => readings.push(v))(10000);
    expect(readings).toEqual(['999', '0']);
  });
  it('runs a typed D2 request against the mounted transducer', () => {
    const values: string[] = [];
    createMechanicalSession({ ...base, world }, undefined, (message) => values.push(message))(
      10000,
    );
    expect(Number(values[0])).toBeCloseTo((world.field.heightMeters - 1.87) * 100, 1);
  });
  it('keeps D2 independent of a removed primary without permitting a broken wiring harness', () => {
    const auxOnly = {
      ...base,
      world,
      studioAssembly: {
        version: 1,
        selected: 'round',
        arms: {},
        rovers: { round: { parts: { sensor: null } } },
      },
    } as const;
    const values: string[] = [];
    expect(studioRoverAssemblyError(auxOnly)).toMatch(/дальномер/);
    expect(studioRoverAssemblyError(auxOnly, 'mechanical')).toBeNull();
    createMechanicalSession(auxOnly, undefined, (message) => values.push(message))(10_000);
    expect(Number(values[0])).toBeCloseTo((world.field.heightMeters - 1.87) * 100, 1);
    const primary = {
      ...auxOnly,
      studioDrive: { active: true, mode: 'python', source: 'print(sensors.distance_cm(1))' },
    } as const;
    expect(() => createMechanicalSession(primary)(10000)).toThrow(/Д1/);
    expect(
      studioRoverAssemblyError(
        { ...auxOnly, world: { ...world, rangeMounts: [{ ...left, enabled: false }] } },
        'mechanical',
      ),
    ).toMatch(/дальномер/);
  });
  it('restores all seven auxiliary mounts and reads rear2 after reopening', () => {
    const mounts = Array.from({ length: 7 }, (_, i) => ({
      ...left,
      port: i + 2,
      angle: Math.PI,
      forward: -0.09,
      left: (i - 3) * 0.03,
    }));
    const parsed = parseRoboticsProject(
      JSON.parse(
        JSON.stringify({
          ...base,
          studioDrive: {
            active: true,
            mode: 'python',
            source: 'print(sensors.distance_cm("rear2"))\nwait(1)',
          },
          world: { ...world, rangeMounts: mounts },
        }),
      ),
    );
    if (!parsed.ok) throw Error(parsed.message);
    const reopened = toRoboticsWebProject(parsed.project);
    expect(rangeSockets(reopened.world, reopened.studioAssembly)).toEqual(mounts);
    const values: string[] = [];
    createMechanicalSession(reopened, undefined, (message) => values.push(message))(10000);
    expect(values[0]).toBe('111');
  });
  it('rejects duplicate sockets and nonfinite offsets', () => {
    for (const mounts of [
      [left, left],
      [{ ...left, height: NaN }],
      [{ ...left, angle: 9 }],
      [{ ...left, port: 1 }],
      [{ ...left, port: 9 }],
    ]) {
      expect(parseRoboticsProject({ ...base, world: { ...world, rangeMounts: mounts } }).ok).toBe(
        false,
      );
    }
  });
});
