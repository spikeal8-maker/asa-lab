import assert from 'node:assert/strict';
import {
  createEditableRampGeometry,
  rampRiseForAngle,
  type EditableRampGeometry,
} from './field-core-qualification/editable-ramp-geometry.js';
import rolling from './field-core-qualification/editable-ramp-rolling.fixture.json';
import statics from './field-core-qualification/editable-ramp-native-static.fixture.json';
import nativeFall from './field-core-qualification/mujoco-phy01-current-artifact.fixture.json';
import cap from './field-core-qualification/mujoco-finite-cap-near-threshold.fixture.json';
import {
  contacts,
  fields,
  hash,
  measure,
  near,
  rad,
  Series,
  world,
} from './studio-measurements-engine.js';

const fall = JSON.parse(nativeFall.historical.fixtureUtf8) as {
  massesKg: number[];
  gravity: number[];
  initialQpos: number[];
  nativeStepUs: number[];
  sphereRadiusM: number;
  repeats: number;
  sampleTimesUs: number[];
  tolerance: {
    massReadbackRelative: number;
    positionAbsoluteM: number;
    velocityAbsoluteMps: number;
    relative: number;
  };
};
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
function cross(a: ArrayLike<number>, b: ArrayLike<number>) {
  return [
    a[1]! * b[2]! - a[2]! * b[1]!,
    a[2]! * b[0]! - a[0]! * b[2]!,
    a[0]! * b[1]! - a[1]! * b[0]!,
  ];
}
function worldAngular(pos: Float64Array, vel: Float64Array) {
  const axis = pos.subarray(4),
    omega = vel.subarray(3);
  const dq = cross(axis, omega),
    ddq = cross(axis, dq);
  return Array.from(omega, (w, i) => w + 2 * (pos[3]! * dq[i]! + ddq[i]!));
}
const defaults =
  '<default><geom contype="0" conaffinity="0" condim="3" margin="0" gap="0"/></default>';
const mesh = (shape: EditableRampGeometry, name: string) =>
  `<asset><mesh name="${name}" vertex="${shape.vertices.flat().join(' ')}" face="${shape.faces.flat().join(' ')}"/></asset>`;
function staticRamp(c: (typeof statics.cases)[number]) {
  const { common } = statics;
  const shape = createEditableRampGeometry({
    lengthMeters: common.run,
    widthMeters: c.width,
    riseMeters: c.rise,
    baseThicknessMeters: common.thickness,
    originMeters: [c.x, common.y, common.z],
    headingRadians: common.heading,
  });
  const ball = (name: string, center: number[]) =>
    `<body name="${name}-body" pos="${center.join(' ')}"><freejoint/><geom name="${name}" type="sphere" size="0.05" mass="0.1"/></body>`;
  const xml = [
    `<mujoco model="asa_static_${c.id}">`,
    '<compiler inertiafromgeom="true"/>',
    '<option gravity="0 0 -9.81" cone="elliptic"/>',
    defaults,
    mesh(shape, 'incline'),
    '<worldbody><geom name="ramp" type="mesh" mesh="incline"/>',
    ball('support', c.oracle.supportCenter),
    ball('separated', c.oracle.separatedCenter),
    '</worldbody><contact><pair geom1="ramp" geom2="support" condim="3" margin="0" gap="0"/><pair geom1="ramp" geom2="separated" condim="3" margin="0" gap="0"/></contact>',
    '</mujoco>',
    '',
  ].join('\n');
  assert.equal(hash(xml), c.staticXmlSha256);
  return world(xml, (m, d, mj) => {
    mj.mj_fwdPosition(m, d);
    assert.equal(d.ncon, 1);
    let distance = 0;
    contacts(d, (p) => {
      assert.deepEqual([...p.geom].sort(), [0, 1]);
      distance = p.dist;
      near(distance, common.support.clearance, statics.tolerances.contactDistanceMeters, 'depth');
      const sign = p.geom[0] === 0 ? 1 : -1;
      c.oracle.normal.forEach((v, i) => {
        near(sign * p.frame[i]!, v, statics.tolerances.normal, 'support normal');
        near(
          p.pos[i]!,
          c.oracle.supportPoint[i]!,
          statics.tolerances.contactLocationMeters,
          'point',
        );
      });
    });
    return { degrees: c.angleDegrees, distance, contacts: d.ncon, xml: hash(xml) };
  });
}

// These profiles share the frozen solver options, including disabled auto-reset.
const solver = cap.model.xml.slice(
  cap.model.xml.indexOf('<compiler'),
  cap.model.xml.indexOf('</option>') + 9,
);
const { ramp, sphere, schedule, limits } = rolling;
function incline(c: (typeof rolling.cases)[number]) {
  const angle = rad(c.angleDegrees);
  const shape = createEditableRampGeometry({
    lengthMeters: ramp.lengthMeters,
    widthMeters: ramp.widthMeters,
    baseThicknessMeters: ramp.baseThicknessMeters,
    riseMeters: rampRiseForAngle(ramp.lengthMeters, angle),
    originMeters: [0, 0, 0],
    headingRadians: rad(c.headingDegrees),
  });
  const center = shape.upslope.map(
    (v, i) =>
      v * ramp.releaseU +
      (i === 2 ? ramp.releaseU * Math.tan(angle) : 0) +
      shape.normal[i]! * sphere.radiusMeters,
  );
  const xml = [
    '<mujoco model="asa_editable_ramp_sphere">',
    solver,
    defaults,
    mesh(shape, 'ramp-mesh'),
    '<worldbody><geom name="ramp" type="mesh" mesh="ramp-mesh"/>',
    `<body name="sphere-body" pos="${center.join(' ')}"><freejoint name="sphere-free"/>`,
    '<inertial pos="0 0 0" mass="0.1" diaginertia="0.0001 0.0001 0.0001"/>',
    '<geom name="sphere" type="sphere" size="0.05"/></body></worldbody>',
    '<contact><pair geom1="ramp" geom2="sphere" condim="3" margin="0" gap="0" friction="0.5 0.5 0 0 0" solref="0.004 1" solreffriction="0 0" solimp="0.99 0.99 0.001 0.5 2"/></contact>',
    '</mujoco>',
    '',
  ].join('\n');
  return { shape, xml, angle };
}

function roll(c: (typeof rolling.cases)[number], repeat: number) {
  const { shape, xml, angle } = incline(c);
  return world(xml, (m, d, mj, buf) => {
    const series = new Series(
      ['us', 'normalN', 'slip', ...fields('q', 7), ...fields('v', 6), ...fields('omega', 3)],
      schedule.maxIntervalsPerWorld,
    );
    const r = sphere.radiusMeters,
      n = shape.normal;
    const acceleration =
      (9.81 * Math.sin(angle)) / (1 + sphere.principalInertiaKgM2 / (sphere.massKg * r * r));
    const linear = shape.tangent.map((v) => -v * acceleration),
      angular = cross(n, linear).map((v) => v / r);
    let maxSlip = 0;
    const samples: number[][] = [];
    for (let t = schedule.stepUs; t <= schedule.durationUs; t += schedule.stepUs) {
      mj.mj_step1(m, d);
      mj.mj_step2(m, d);
      near(d.time, t / 1e6, limits.clockSeconds, 'ramp clock');
      const omega = worldAngular(d.qpos, d.qvel);
      const v = cross(omega, n).map((w, i) => d.qvel[i]! - w * r);
      const vn = dot(v, n);
      const slip = Math.hypot(...v.map((x, i) => x - vn * n[i]!));
      let force = 0;
      contacts(d, (p, i) => {
        mj.mj_contactForce(m, d, i, buf);
        force += buf.GetView()[0]!;
        if (t >= schedule.analysisStartUs) {
          const sign = p.geom[1] === 1 ? 1 : -1;
          assert(
            Math.hypot(...n.map((x, j) => sign * p.frame[j]! - x)) <= limits.normalVectorDistance,
          );
        }
      });
      series.add(t, force, slip, ...d.qpos, ...d.qvel, ...omega);
      if (t < schedule.analysisStartUs) continue;
      maxSlip = Math.max(maxSlip, slip);
      near(dot(d.qpos, n), r, limits.clearanceMeters, 'clearance');
      assert(
        force > 0 && Math.abs(vn) <= limits.normalVelocityMps && slip <= limits.tangentSlipMps,
      );
      const u = dot(d.qpos, shape.upslope);
      assert(
        u > 0 &&
          u < ramp.lengthMeters &&
          Math.abs(dot(d.qpos, shape.transverse)) < ramp.widthMeters / 2,
      );
      if (schedule.samplesUs.includes(t)) samples.push([...d.qvel.subarray(0, 3), ...omega]);
    }
    assert.equal(samples.length, schedule.samplesUs.length);
    const measured = samples.slice(1).map((sample, k) => {
      const dt = (schedule.samplesUs[k + 1]! - schedule.samplesUs[k]!) / 1e6;
      const a = sample.map((v, i) => (v - samples[k]![i]!) / dt);
      for (const [j, target] of [linear, angular].entries()) {
        const error = Math.hypot(...target.map((v, i) => v - a[3 * j + i]!));
        assert(error <= limits.relativeAcceleration * Math.hypot(...target));
      }
      return Math.hypot(...a.slice(0, 3));
    });
    const meta = series.save('roll-' + c.angleDegrees + '-' + repeat, xml);
    return { angle: c.angleDegrees, acceleration, measured, maxSlip, sha256: meta.sha256 };
  });
}

function fallModel(mass: number, step: number) {
  const I = (2 * mass * fall.sphereRadiusM ** 2) / 5;
  return [
    '<mujoco model="studio_free_fall">',
    solver.replace('timestep="0.0005"', `timestep="${step / 1e6}"`),
    '<default><joint damping="0" armature="0" frictionloss="0" stiffness="0" limited="false"/><geom friction="0 0 0" margin="0" gap="0"/></default>',
    '<worldbody><geom name="floor" type="box" size="5 5 0.01" pos="0 0 -0.01"/>',
    '<body name="falling_sphere" pos="0 0 2" quat="1 0 0 0"><joint name="free" type="free"/>',
    `<inertial pos="0 0 0" quat="1 0 0 0" mass="${mass}" diaginertia="${[I, I, I].join(' ')}"/>`,
    '<geom name="sphere" type="sphere" size="0.02"/></body></worldbody></mujoco>',
  ].join('\n');
}
function drops() {
  const samples: number[][] = [];
  const { tolerance: t } = fall;
  for (const mass of fall.massesKg) {
    const coarse: number[][] = [];
    for (const [i, step] of fall.nativeStepUs.entries()) {
      const xml = fallModel(mass, step);
      let first: string | undefined;
      for (let j = 0; j < fall.repeats + (mass === 0.5 ? 1 : 0); j++) {
        const full = j === fall.repeats;
        const series = new Series(
          ['us', ...fields('q', 7), ...fields('v', 6), ...fields('a', 6), ...fields('warm', 6)],
          fall.sampleTimesUs.at(-1)! / step,
        );
        world(xml, (m, d, mj) => {
          assert.equal(m.opt.timestep, step / 1e6);
          near(m.body_mass[1]!, mass, mass * t.massReadbackRelative, 'mass');
          for (let us = step; us <= fall.sampleTimesUs.at(-1)!; us += step) {
            if (full) mj.mj_step(m, d);
            else {
              const before = [d.time, ...d.qpos, ...d.qvel];
              mj.mj_step1(m, d);
              assert.deepEqual([d.time, ...d.qpos, ...d.qvel], before);
              mj.mj_step2(m, d);
            }
            assert.equal(d.ncon, 0);
            near(d.time, us / 1e6, 1e-12, 'fall clock');
            series.add(us, ...d.qpos, ...d.qvel, ...d.qacc, ...d.qacc_warmstart);
            if (!fall.sampleTimesUs.includes(us)) continue;
            const velocity = fall.gravity[2]! * (us / 1e6);
            const dz = (velocity * (us / 1e6)) / 2;
            const error = Math.hypot(
              d.qpos[0]!,
              d.qpos[1]!,
              d.qpos[2]! - fall.initialQpos[2]! - dz,
            );
            const bound = Math.max(t.positionAbsoluteM, -dz * t.relative);
            assert(error <= bound);
            assert(
              Math.hypot(d.qvel[0]!, d.qvel[1]!, d.qvel[2]! - velocity) <=
                Math.max(t.velocityAbsoluteMps, -velocity * t.relative),
            );
            if (j === 0) {
              if (!i) coarse.push([d.qpos[2]!, error]);
              else {
                const base = coarse[fall.sampleTimesUs.indexOf(us)]!;
                assert(error <= base[1]! && Math.abs(base[0]! - d.qpos[2]!) <= bound);
              }
            }
            samples.push([mass, step, j, us, error]);
          }
        });
        const info = series.save(`fall-${mass}-${step}-${j}`, xml);
        first ??= info.sha256;
        assert.equal(info.sha256, first, 'full vs split / repeatability');
      }
    }
  }
  assert.equal(samples.length, 80);
  return { worlds: 20, samples };
}

export function rampChecks() {
  measure('ramp-profile', () => ({
    cases: rolling.cases.map((c) => {
      const { xml } = incline(c);
      return world(xml, (m) => {
        assert.equal(m.body_mass[1], sphere.massKg);
        assert.deepEqual(
          [...m.body_inertia.subarray(3)],
          Array(3).fill(sphere.principalInertiaKgM2),
        );
        assert.equal(m.opt.timestep, schedule.stepUs / 1e6);
        assert.equal(m.opt.integrator, rolling.profile.integrator);
        return { id: c.id, xml: hash(xml), mass: m.body_mass[1], inertia: m.body_inertia[3] };
      });
    }),
  }));
  measure('ramp-static', () => ({ cases: statics.cases.map(staticRamp) }));
  measure('ramp-roll', () => ({
    worlds: rolling.cases.flatMap((c) => {
      const pair = Array.from({ length: schedule.repeats }, (_, j) => roll(c, j));
      assert.equal(pair[0]!.sha256, pair[1]!.sha256);
      return pair;
    }),
  }));
  measure('fall-profile', () =>
    world(fallModel(0.5, fall.nativeStepUs[0]!), (m) => {
      const p = nativeFall.profile;
      assert.deepEqual([...m.opt.gravity], p.gravity);
      assert.equal(m.opt.solver, p.solver);
      assert.equal(m.opt.integrator, p.integrator);
      assert.equal(m.opt.ccd_tolerance, p.ccd_tolerance);
      return { gravity: [...m.opt.gravity], integrator: m.opt.integrator, solver: m.opt.solver };
    }),
  );
  measure('fall', drops);
}
