import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BRUSHED_MOTOR_ASSEMBLY_PROFILES } from '../../contexts/electronics/domain/models/brushed-motor-profiles.js';
import {
  createElectronicsTtNativeDriveTestSession,
  parseElectronicsEngineDocument,
} from '../../contexts/electronics/engine.js';
import { createInitialRoboticsProject } from '../../contexts/robotics/domain/default-project.js';
import sphere from './field-core-qualification/arduino-tt-sphere-push.fixture.json';
import five from './field-core-qualification/arduino-tt-composed-terrain-seams.fixture.json';
import union from './field-core-qualification/arduino-tt-composed-terrain-union.fixture.json';
import witness from './field-core-qualification/mujoco-union-cylinder-static-witness.fixture.json';
import trace from './field-core-qualification/mujoco-cylinder-primary-trace.fixture.json';
import {
  contacts,
  fields,
  hash,
  measure,
  near,
  rad,
  replay,
  Series,
  world,
} from './studio-measurements-engine.js';

const plans = { sphere, five, union };
type Track = keyof typeof plans;
type Power = 'powered' | 'control';
const { budgets, motor } = sphere;
const { limits, terrain } = five.physical;
const xmlFor = (track: Track) => plans[track].xml.join('\n') + '\n';
const components = new Set(['uno', 'battery', 'left-motor', 'left-fet', 'left-flyback']);
function circuit(power: Power) {
  const c = createInitialRoboticsProject().circuit;
  const parsed = parseElectronicsEngineDocument({
    ...c,
    components: c.components
      .filter((p) => components.has(p.id))
      .map((p) =>
        p.id === 'uno'
          ? {
              ...p,
              stateProperties: {
                arduinoCodeMode: 'text',
                arduinoSource: sphere.programs[power].source,
              },
            }
          : p,
      ),
    connections: c.connections.filter(
      ({ from, to }) => components.has(from.componentId) && components.has(to.componentId),
    ),
  });
  assert(parsed.ok);
  assert.equal(hash(JSON.stringify(parsed.document)), sphere.circuitSha256[power]);
  return parsed.document;
}

function profile(track: Track) {
  const xml = xmlFor(track);
  assert.equal(hash(xml), plans[track].xmlSha256);
  return world(xml, (m, d) => {
    assert.deepEqual(
      [m.nq, m.nv, m.ngeom],
      [
        track === 'sphere' ? 17 : 10,
        track === 'sphere' ? 15 : 9,
        plans[track].expected.geoms.length,
      ],
    );
    assert.equal(m.opt.timestep, budgets.maxStepUs / 1e6);
    assert.equal(m.dof_armature[6], motor.reflectedInertiaKgM2);
    assert.equal(d.qpos[0], -0.25);
    return {
      track,
      xml: hash(xml),
      armature: m.dof_armature[6],
      qpos: [...d.qpos],
      masses: [...m.body_mass],
    };
  });
}

// A separate check on the normal of each loaded wheel contact. At a shared
// edge both incident faces of the union must admit the same contact normal.
const epsilon = Math.sqrt(3) * (1.5 * 2 ** -19 + 256 * five.geometry.float64UnitRoundoff * 81);
function surfaceOK(
  track: Track,
  id: number,
  x: number,
  y: number,
  z: number,
  nx: number,
  nz: number,
  fx: number,
  fz: number,
) {
  const faces =
    track === 'five'
      ? [id]
      : id === 0
        ? [0]
        : id === 2
          ? [4]
          : Math.abs(x - 0.8) <= epsilon
            ? [1, 2]
            : Math.abs(x - 1.2) <= epsilon
              ? [2, 3]
              : [x < 0.8 ? 1 : x < 1.2 ? 2 : 3];
  return faces.every((i) => {
    const face = terrain[i]!,
      n = face.normal;
    const distance = (x - face.x[0]!) * n[0]! + (z - face.top[0]!) * n[2]!;
    const along = x - n[0]! * distance;
    return (
      n[0]! * nx + n[2]! * nz >= Math.cos(rad(limits.faceNormalAllowDeg)) &&
      Math.abs(distance) <= limits.faceDistanceM &&
      along >= face.x[0]! - epsilon &&
      along <= face.x[1]! + epsilon &&
      Math.abs(y) <= 0.5 + epsilon &&
      fz > 0 &&
      fx * n[0]! + fz * n[2]! > 0
    );
  });
}

function drive(track: Track, power: Power, firstOnly = false) {
  const xml = xmlFor(track);
  const p = BRUSHED_MOTOR_ASSEMBLY_PROFILES.find((m) => m.profileId === motor.profileId);
  assert(p);
  const kt = p.torqueNewtonMeterPerAmpere.value;
  const drag = p.viscousFrictionNewtonMeterSecondPerRadian.value;
  const ratio = p.transmission.gearRatio.value;
  assert.equal(ratio, motor.gearRatio);
  return world(xml, (m, d, mj, buf) => {
    const series = new Series(
      [
        'us',
        'currentA',
        'torqueNm',
        'contacts',
        'rejected',
        'maxNormalN',
        ...fields('q', m.nq),
        ...fields('v', m.nv),
      ],
      firstOnly ? 1 : 20500,
    );
    const name = firstOnly ? 'first' : track + '-' + power;
    mj.mj_forward(m, d);
    const session = createElectronicsTtNativeDriveTestSession(circuit(power), {
      runId: 'studio-stock-' + name,
      componentId: 'left-motor',
      port: 'tt-left-output',
      generation: 1,
      requestedHorizonMicroseconds: budgets.horizonUs,
      maxEvents: budgets.maxEvents,
    });
    let complete = false,
      time = 0,
      peakX = -0.25,
      peakZ = 0,
      peakA = 0,
      badContacts = 0,
      badSteps = 0,
      steps = 0;
    let pushed = false;
    const anomalies: {
      us: number;
      ground: number;
      wheel: number;
      x: number;
      nx: number;
      nz: number;
      loadN: number;
    }[] = [];
    try {
      for (let call = 0; call < 100000; call++) {
        const q = session.step();
        assert(q);
        if (q.kind === 'working') continue;
        if (q.kind === 'complete') {
          assert.equal(q.committedHorizonMicroseconds, budgets.horizonUs);
          assert.equal(time, budgets.horizonUs);
          const events = q.events
            .filter((e) => e.terminal === 'd5')
            .map(({ sequence, atMicroseconds, terminal, kind, mode, voltage }) => ({
              sequence,
              atMicroseconds,
              terminal,
              kind,
              ...(mode === undefined ? {} : { mode }),
              ...(voltage === undefined ? {} : { voltageVolt: voltage }),
            }));
          assert.deepEqual(events, sphere.programs[power].gpio);
          complete = true;
          break;
        }
        assert(q.kind === 'shaft-start' || q.kind === 'shaft-interval', q.kind);
        assert.equal(q.fromMicroseconds, time);
        if (q.kind === 'shaft-interval') {
          assert(q.quality.passed && q.winding.state.failureMode === 'none');
          const dt = (q.toMicroseconds - time) * 1e-6;
          assert(dt > 0 && dt <= budgets.maxStepUs * 1e-6);
          const current = q.winding.intervalCurrentAmp;
          const omega = ratio * d.qvel[6]!;
          const input = kt * current - drag * omega;
          const torque =
            time >= sphere.comparison.interventionUs && input * omega < 0
              ? input * ratio
              : q.winding.outputTorqueImpulseNewtonMeterSeconds / dt;
          m.opt.timestep = dt;
          mj.mj_step1(m, d);
          d.qfrc_applied[6] = torque;
          mj.mj_step2(m, d);
          let bad = 0,
            maxForce = 0;
          contacts(d, (c, i) => {
            mj.mj_contactForce(m, d, i, buf);
            const load = buf.GetView()[0]!;
            assert(Number.isFinite(load));
            if (load <= 0) return;
            maxForce = Math.max(maxForce, load);
            const a = c.geom[0]!,
              b = c.geom[1]!;
            const ground = Math.min(a, b),
              wheel = Math.max(a, b);
            if (track === 'sphere') {
              if (ground === 2 && wheel === 7) pushed = true;
              return;
            }
            const nGround = track === 'five' ? 5 : 3;
            assert(ground < nGround && wheel >= nGround + 2, 'unexpected chassis or bumper load');
            const sign = a === wheel ? -1 : 1;
            const nx = c.frame[0]! * sign,
              nz = c.frame[2]! * sign;
            const half = track === 'union' ? c.dist / 2 : 0;
            const x = c.pos[0]! - nx * half;
            const y = c.pos[1]! - sign * c.frame[1]! * half;
            const z = c.pos[2]! - nz * half;
            const f = buf.GetView();
            const force = (j: number) =>
              sign * (c.frame[j]! * load + c.frame[j + 3]! * f[1]! + c.frame[j + 6]! * f[2]!);
            // A cylinder's local z axis is its axle. geom_xpos/mat are still PRE here.
            const ax = d.geom_xmat[9 * wheel + 2]!,
              ay = d.geom_xmat[9 * wheel + 5]!,
              az = d.geom_xmat[9 * wheel + 8]!;
            const dx = c.pos[0]! - d.geom_xpos[3 * wheel]!,
              dy = c.pos[1]! - d.geom_xpos[3 * wheel + 1]!,
              dz = c.pos[2]! - d.geom_xpos[3 * wheel + 2]!;
            const axial = ax * dx + ay * dy + az * dz;
            const radial = Math.hypot(dx - axial * ax, dy - axial * ay, dz - axial * az);
            const rim =
              Math.abs(axial) <= five.physical.wheelHalfWidth + limits.faceDistanceM &&
              Math.abs(radial - five.physical.wheelRadius) <= limits.faceDistanceM;
            if (!rim || !surfaceOK(track, ground, x, y, z, nx, nz, force(0), force(2))) {
              bad++;
              if (anomalies.length < 16)
                anomalies.push({ us: time, ground, wheel, x, nx, nz, loadN: load });
            }
          });
          if (bad) badSteps++;
          badContacts += bad;
          time = q.toMicroseconds;
          near(d.time * 1e6, time, budgets.clockToleranceUs, 'TT clock');
          series.add(time, current, torque, d.ncon, bad, maxForce, ...d.qpos, ...d.qvel);
          steps++;
          peakX = Math.max(peakX, d.qpos[0]!);
          peakZ = Math.max(peakZ, d.qpos[2]!);
          peakA = Math.max(peakA, Math.abs(current));
        }
        const accepted = session.respond({
          ...q,
          measuredAtMicroseconds: time,
          angleRadian: d.qpos[7]!,
          angularVelocityRadPerSecond: d.qvel[6]!,
        });
        assert(accepted, 'TT shaft reply');
        if (firstOnly && steps === 1) break;
      }
      assert(firstOnly ? steps === 1 : complete && time === budgets.horizonUs);
      const meta = series.save(name, xml);
      const result = {
        name,
        steps,
        surface: track === 'sphere' ? 'N/A' : badContacts ? 'FAIL' : 'PASS',
        peakX,
        peakZ,
        peakA,
        badContacts,
        badSteps,
        anomalies,
        sha256: meta.sha256,
      };
      if (firstOnly) return result;
      if (power === 'control') assert(peakX + 0.25 <= limits.controlMaxTravelM);
      else assert(peakA > 0 && peakX > 0);
      if (track === 'sphere') {
        const displacement = d.qpos[10]! - 0.8;
        const goal = sphere.physical.limits;
        assert.equal(pushed, power === 'powered');
        assert(
          power === 'powered'
            ? displacement >= goal.minimumDisplacementM
            : Math.abs(displacement) <= goal.controlDriftM,
        );
        return { ...result, pushed, displacement };
      }
      if (power === 'powered') assert(peakX > 2 && peakZ - 0.06 >= limits.minElevationM);
      return result;
    } finally {
      session.dispose();
    }
  });
}
function reread(track: Track) {
  const outcomes = (['powered', 'control'] as const).map((power) => {
    const run = replay(track + '-' + power);
    let t = 0,
      bad = 0,
      loaded = 0;
    world(xmlFor(track), (m, d, mj) => {
      mj.mj_forward(m, d);
      for (let i = 0; i < run.info.rows; i++) {
        const row = run.row(i);
        assert(row[0]! > t && row[0]! - t <= budgets.maxStepUs);
        m.opt.timestep = (row[0]! - t) * 1e-6;
        mj.mj_step1(m, d);
        d.qfrc_applied[6] = row[2]!;
        mj.mj_step2(m, d);
        assert.equal(d.ncon, row[3]);
        for (let j = 0; j < m.nq; j++) assert.equal(d.qpos[j], row[6 + j]);
        for (let j = 0; j < m.nv; j++) assert.equal(d.qvel[j], row[6 + m.nq + j]);
        t = row[0]!;
        bad += row[4]!;
        if (row[5]! > 0) loaded++;
      }
    });
    assert.equal(t, budgets.horizonUs);
    assert(loaded > 0);
    return { power, rows: run.info.rows, bad, loaded, finalX: run.row(run.info.rows - 1)[6] };
  });
  assert.equal(outcomes[0]!.rows + outcomes[1]!.rows, 40180);
  assert(outcomes[0]!.finalX! > outcomes[1]!.finalX!);
  return { track, outcomes };
}
export function ttChecks() {
  measure('terrain-profile', () => ({ five: profile('five'), union: profile('union') }));
  measure('sphere-profile', () => profile('sphere'));
  measure('union-first', () => drive('union', 'powered', true));
  for (const track of ['union', 'five', 'sphere'] as const) {
    measure(track + '-drive', () => ({
      powered: drive(track, 'powered'),
      control: drive(track, 'control'),
    }));
    measure(track + '-replay', () => {
      if (track === 'union')
        assert.deepEqual(replay('first').row(0), replay('union-powered').row(0));
      return reread(track);
    });
  }
  wheelChecks();
}

function wheelChecks() {
  const cases = witness.cases;
  measure('wheel-inputs', () => ({
    frames: cases.map((c, i) => {
      const raw = Buffer.from(c.frameHex, 'hex');
      assert.equal(raw.length, c.frame_bytes);
      assert.equal(hash(raw), c.frame_sha256);
      assert.equal(hash(xmlFor(i ? 'five' : 'union')), c.xml_sha256);
      assert.equal(raw.readDoubleLE(0), c.raw_from_us);
      const pre = Buffer.concat([raw.subarray(16, 24), raw.subarray(32, 184)]);
      assert.equal(hash(pre), raw.subarray(1984, 2016).toString('hex'));
      return { case: c.id, sha256: c.frame_sha256 };
    }),
  }));
  measure('distance-inputs', () => {
    const patch = readFileSync(
      'tests/robotics/field-core-qualification/mujoco-cylinder-primary-trace.patch',
    );
    assert.equal(patch.length, trace.patch.bytes);
    assert.equal(hash(patch), trace.patch.sha256);
    assert.equal(trace.queries.length, 4);
    for (const q of trace.queries) {
      const c = cases.find((t) => t.id === q.case);
      assert(c && c.native_pairs_in_exact_input_order.some((p) => p.join() === q.pair.join()));
      for (const packet of [q.distance, q.fromto]) {
        const raw = Buffer.from(packet.f64le, 'hex');
        assert.equal(raw.length, packet.values.length * 8);
        packet.values.forEach((v, i) => assert.equal(v, raw.readDoubleLE(8 * i)));
      }
    }
    return {
      patchSha256: hash(patch),
      queries: trace.queries.map((q) => ({ case: q.case, pair: q.pair })),
    };
  });
  measure('wheel-distance', () => ({
    cases: cases.map((c, index) => {
      const track = index ? 'five' : 'union';
      const xml = xmlFor(track);
      return world(xml, (m, d, mj, buf) => {
        const b = Buffer.from(c.frameHex, 'hex');
        d.time = b.readDoubleLE(16);
        for (let i = 0; i < 10; i++) d.qpos[i] = b.readDoubleLE(32 + 8 * i);
        for (let i = 0; i < 9; i++) d.qvel[i] = b.readDoubleLE(112 + 8 * i);
        mj.mj_fwdPosition(m, d);
        const pairs = new Series(['a', 'b', 'distance', 'x', 'y', 'z', 'nx', 'ny', 'nz'], d.ncon);
        contacts(d, (c) => pairs.add(...c.geom, c.dist, ...c.pos, ...c.frame.subarray(0, 3)));
        pairs.save(track + '-contacts', xml);
        const distance = trace.queries
          .filter((q) => q.case === c.id)
          .map((q) => {
            const x = mj.mj_geomDistance(m, d, q.pair[0]!, q.pair[1]!, 0, buf);
            assert.equal(x, q.distance.values[0]);
            assert.deepEqual([...buf.GetView()], q.fromto.values);
            return x;
          });
        assert.equal(distance.length, 2);
        return { track, count: d.ncon, distance };
      });
    }),
  }));
  measure('wheel-replay', () => ({
    frames: cases.map((c, index) => {
      const track = index ? 'five' : 'union';
      const stream = replay(track + '-contacts');
      const run = replay(track + '-powered');
      const b = Buffer.from(c.frameHex, 'hex');
      let tick = 0;
      while (run.row(tick)[0]! < c.raw_from_us) tick++;
      const state = run.row(tick);
      assert.equal(state[0], c.raw_from_us);
      const fromStart = state.subarray(6).every((v, i) => v === b.readDoubleLE(32 + 8 * i));
      const deltaX = state[6]! - b.readDoubleLE(32);
      assert.equal(stream.info.rows, b.readDoubleLE(24));
      for (const [i, n] of c.archived_target_contact_ordinals.entries()) {
        const row = stream.row(n);
        const q = trace.queries.filter((q) => q.case === c.id)[i]!;
        assert.deepEqual([...row.subarray(0, 2)], q.pair);
        assert.equal(row[2], q.distance.values[0]);
      }
      return { track, fromStart, deltaX, contacts: stream.info.rows };
    }),
  }));
}
