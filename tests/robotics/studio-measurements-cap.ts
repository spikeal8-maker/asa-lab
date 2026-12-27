import assert from 'node:assert/strict';
import stock from './field-core-qualification/arduino-tt-native-drive.fixture.json';
import cap from './field-core-qualification/mujoco-finite-cap-admission.fixture.json';
import bias from './field-core-qualification/mujoco-finite-cap-biased-sweep.fixture.json';
import nearTilt from './field-core-qualification/mujoco-finite-cap-near-threshold.fixture.json';
import stage from './field-core-qualification/mujoco-finite-cap-stage6-diagnostic.fixture.json';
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

const { xml, baseDeg } = nearTilt.model;
const { stepUs, settleUs, targetStepDeg } = nearTilt.schedule;
const { radius, halfHeight } = cap.can;
const base = rad(baseDeg);
type Rate = 'normal' | 'slow';
const rates = ['normal', 'slow'] as const;
const span = (rate: Rate) => nearTilt.schedule[rate].transitionUs + nearTilt.schedule[rate].holdUs;
function target(us: number, rate: Rate, six: boolean) {
  if (us < settleUs) return 0;
  const diagnostic = six && us >= stage.prefix.throughUs;
  const speed = six ? 'normal' : rate;
  const tick = us - settleUs;
  const i = diagnostic ? 5 : Math.floor(tick / span(speed));
  const ramp = diagnostic ? stage.schedule[rate].rampUs : nearTilt.schedule[speed].transitionUs;
  const x = Math.min(1, (tick - i * span(speed)) / ramp);
  const smooth = 10 * x ** 3 - 15 * x ** 4 + 6 * x ** 5;
  return (i + smooth) * rad(targetStepDeg);
}

// The gravity ray intersects the lower cap at h*tan(angle to vertical).
// The deck-relative lean is a different observable while the actuator moves.
function geometry(q: Float64Array) {
  const t = base + q[0]!,
    w = q[4]!,
    a = q[5]!,
    b = q[6]!,
    c = q[7]!;
  const x = 2 * (a * c + w * b),
    y = 2 * (b * c - w * a),
    z = 1 - 2 * (a * a + b * b);
  const cos = Math.cos(t),
    sin = Math.sin(t);
  const lean = Math.atan2(Math.hypot(x * cos - z * sin, y), x * sin + z * cos);
  const height = q[1]! * sin + q[3]! * cos;
  const clearance = height - halfHeight * Math.cos(lean) - radius * Math.sin(lean);
  const margin = radius * z - halfHeight * Math.hypot(x, y);
  return { lean, clearance, margin };
}
const columns = [
  'us',
  'control',
  'torque',
  'contacts',
  'lean',
  'gap',
  'margin',
  ...fields('q', 8),
  ...fields('v', 7),
];
function record(name: string, rate: Rate, max: number, mode: 'normal' | 'six' | 'full' = 'normal') {
  return world(xml, (m, d, mj) => {
    const series = new Series(columns, max);
    let minMargin = Infinity,
      firstExitUs = 0,
      firstLeanUs = 0;
    let peakTorque = 0;
    for (let i = 0; i < max; i++) {
      const us = i * stepUs;
      const control = target(us, rate, mode === 'six');
      d.ctrl[0] = control;
      if (mode === 'full') mj.mj_step(m, d);
      else {
        mj.mj_step1(m, d);
        mj.mj_step2(m, d);
      }
      const at = us + stepUs;
      near(d.time, at / 1e6, 1e-9, 'tilt clock');
      const { lean, clearance, margin } = geometry(d.qpos);
      const torque = d.actuator_force[0]!;
      peakTorque = Math.max(peakTorque, Math.abs(torque));
      assert(peakTorque <= m.actuator_forcerange[1]!);
      minMargin = Math.min(minMargin, margin);
      if (margin < 0 && !firstExitUs) firstExitUs = at;
      if (lean >= Math.PI / 4 && !firstLeanUs) firstLeanUs = at;
      series.add(at, control, torque, d.ncon, lean, clearance, margin, ...d.qpos, ...d.qvel);
      // A new stock survey stops after the first observed 45 degree lean.
      // Preserve the entire 6/7 stage prefix needed for the separate replay.
      if (firstLeanUs && name.startsWith('tilt-') && at >= prefixUs(rate)) break;
    }
    const info = series.save(name, xml);
    return {
      name,
      steps: info.rows,
      peakTorque,
      firstExitUs,
      firstLeanUs,
      minMargin,
      endAngle: baseDeg + (d.qpos[0]! * 180) / Math.PI,
    };
  });
}
const prefixUs = (rate: Rate) => settleUs + (rate === 'normal' ? 6 : 7) * span(rate);
function samePrefix(left: string, right: string, count: number) {
  const a = replay(left),
    b = replay(right);
  const n = count * columns.length;
  assert(a.data.length >= n && b.data.length >= n);
  const bytes = (s: Float64Array) => Buffer.from(s.buffer, s.byteOffset, n * 8);
  assert(bytes(a.data).equals(bytes(b.data)), left + ' vs ' + right);
  return hash(bytes(a.data));
}

function support() {
  const src = replay('fixed-0');
  const out = new Series(
    ['tick', 'contacts', 'gap', 'margin', 'minDistance', 'maxDistance'],
    cap.can.count,
  );
  return world(xml, (m, d, mj) => {
    let minMargin = Infinity;
    for (let i = src.info.rows - cap.can.count; i < src.info.rows; i++) {
      const row = src.row(i);
      d.qpos.set(row.subarray(7, 15));
      d.qvel.set(row.subarray(15));
      mj.mj_fwdPosition(m, d);
      const { margin, clearance } = geometry(d.qpos);
      assert(d.ncon > 0 && margin > 0);
      near(clearance, 0, cap.math.surfaceToleranceM, 'rim gap');
      const distances: number[] = [];
      contacts(d, (c) => {
        assert.deepEqual([...c.geom].sort(), [0, 1]);
        distances.push(c.dist);
      });
      minMargin = Math.min(minMargin, margin);
      out.add(i + 1, d.ncon, clearance, margin, Math.min(...distances), Math.max(...distances));
    }
    out.save('support', xml);
    // Same six geometric controls as the finite cap fixture, applied in the
    // tilted world frame of the new measurement instead of a patched model.
    const primary = src.row(src.info.rows - cap.can.count).subarray(7, 15);
    const shift = (x: number, z: number) => {
      const q = primary.slice();
      const t = base + q[0]!;
      q[1] = q[1]! + x * Math.cos(t) + z * Math.sin(t);
      q[3] = q[3]! - x * Math.sin(t) + z * Math.cos(t);
      return q;
    };
    const pose = (x: number, z: number, angle = 0) => [
      0,
      x * Math.cos(base) + z * Math.sin(base),
      0,
      z * Math.cos(base) - x * Math.sin(base),
      Math.cos((base + angle) / 2),
      0,
      Math.sin((base + angle) / 2),
      0,
    ];
    const tilt = rad(80);
    const poses = [
      shift(0.48, 0),
      pose(0, halfHeight - 1e-6),
      shift(0, 0.01),
      shift(0, -0.004),
      pose(0, -2 * cap.deck.halfSize[2]! - halfHeight + 1e-6),
      pose(
        0.482 + halfHeight * Math.sin(tilt),
        radius * Math.sin(tilt) - 0.004 + halfHeight * Math.cos(tilt),
        tilt,
      ),
    ];
    const controls = cap.holdouts.map((id, i) => {
      d.qpos.set(poses[i]!);
      d.qvel.fill(0);
      mj.mj_fwdPosition(m, d);
      // The shifted rim's lowest point is beyond the edge on this stock trajectory.
      if (id === 'separated' || id === 'edge') assert.equal(d.ncon, 0);
      else assert(d.ncon > 0, id);
      return { id, contacts: d.ncon };
    });
    return { poses: cap.can.count, minMargin, controls };
  });
}

export function capChecks() {
  measure('servo-model', () => {
    const sha = hash(xml);
    assert.equal(sha, nearTilt.model.sha256);
    assert.equal(sha, bias.model.sharedXmlSha256);
    assert.equal(sha, stage.modelSha256);
    assert.equal(Buffer.byteLength(xml), bias.model.sharedXmlBytes);
    return world(xml, (m, d) => {
      assert.deepEqual([...d.qpos], nearTilt.model.initial.qpos);
      assert.deepEqual([...m.actuator_forcerange], [-32, 32]);
      return { sha, initial: [...d.qpos], force: [...m.actuator_forcerange] };
    });
  });
  measure('tilt-profile', () =>
    world(xml, (m, d) => {
      const reference = nearTilt.model.readbackExample;
      assert.equal(m.opt.timestep, stepUs / 1e6);
      assert.deepEqual([...m.body_mass], reference.body_mass);
      assert.deepEqual([...m.body_inertia], reference.body_inertia);
      assert.equal(d.ctrl.length, 1);
      assert.equal(m.opt.ccd_iterations, reference.options.ccd_iterations);
      return { mass: [...m.body_mass], inertia: [...m.body_inertia], stepUs };
    }),
  );
  measure('fixed', () => {
    const count = bias.fixedR2.intervalsPerWorld;
    const runs = [record('fixed-0', 'normal', count), record('fixed-1', 'normal', count)];
    const sha = samePrefix('fixed-0', 'fixed-1', count);
    assert(runs.every((r) => r.minMargin > 0));
    return { runs, sha };
  });
  measure('support', support);
  measure('support-replay', () => {
    const src = replay('fixed-1'),
      out = replay('support');
    assert.equal(out.info.rows, cap.can.count);
    let minimum = Infinity;
    for (let i = 0; i < out.info.rows; i++) {
      const row = out.row(i);
      const tick = src.info.rows - out.info.rows + i;
      assert.equal(row[0], tick + 1);
      const next = src.row(tick);
      assert.equal(row[2], next[5]);
      assert.equal(row[3], next[6]);
      assert(row[1]! > 0 && row[4]! <= row[5]! && row[4]! <= 0);
      minimum = Math.min(minimum, row[3]!);
    }
    return { poses: out.info.rows, minimum };
  });
  measure('sweep', () => {
    const runs = [
      record('split', 'normal', bias.schedule.stepsPerWorld),
      record('full', 'normal', bias.schedule.stepsPerWorld, 'full'),
    ];
    for (const name of ['split', 'full']) {
      const s = replay(name);
      near(s.row(s.info.rows - 1)[1]!, rad(bias.schedule.targetDeg), 1e-15, 'sweep target');
      samePrefix('fixed-0', name, bias.fixedR2.intervalsPerWorld);
    }
    return { runs };
  });
  measure('integration-parity', () => {
    assert.equal(stock.engine.wasmSha256, bias.engines.stock.files['mujoco.wasm']);
    assert.equal(stock.engine.glueSha256, bias.engines.stock.files['mujoco.js']);
    assert.notEqual(stock.engine.wasmSha256, bias.engines.candidate.files['mujoco.wasm']);
    return {
      stock: stock.engine.wasmSha256,
      comparison: 'stock full / stock split',
      intervals: bias.schedule.stepsPerWorld,
      sha: samePrefix('split', 'full', bias.schedule.stepsPerWorld),
    };
  });
  measure('sweep-replay', () => {
    let total = 0;
    for (const name of ['split', 'full']) {
      const src = replay(name);
      for (let i = 0; i < src.info.rows; i++) {
        const row = src.row(i);
        assert.equal(row[0], (i + 1) * stepUs);
        assert.equal(row[1], target(i * stepUs, 'normal', false));
        assert(row[6]! > 0);
        total++;
      }
    }
    assert.equal(total, bias.schedule.totalIntervals);
    return { total };
  });
  measure('tilt', () => {
    const runs = rates.map((rate) =>
      record('tilt-' + rate, rate, nearTilt.schedule[rate].maxIntervals),
    );
    const criticalDeg = (Math.atan(radius / halfHeight) * 180) / Math.PI;
    const observations = runs.map((r, i) => {
      const speed = rates[i]!;
      assert(r.firstExitUs > settleUs && r.firstLeanUs >= r.firstExitUs);
      const angle = baseDeg + (target(r.firstLeanUs - stepUs, speed, false) * 180) / Math.PI;
      return { speed, angle, offsetDeg: angle - criticalDeg };
    });
    return { criticalDeg, observations, runs };
  });
  measure('tilt-replay', () => {
    let total = 0;
    for (const rate of rates) {
      const src = replay('tilt-' + rate);
      const n = prefixUs(rate) / stepUs;
      assert(src.info.rows >= n);
      for (let i = 0; i < n; i++) {
        const row = src.row(i);
        assert.equal(row[0], (i + 1) * stepUs);
        assert.equal(row[1], target(i * stepUs, rate, false));
        const g = geometry(row.subarray(7, 15));
        assert.equal(g.margin, row[6]);
        assert.equal(g.lean, row[4]);
      }
      total += n;
    }
    assert.equal(total, 58000);
    return { total };
  });
  measure('stage6', () => {
    const runs = rates.map((rate) => {
      const cfg = stage.schedule[rate];
      const name = 'stage6-' + rate;
      const run = record(name, rate, cfg.maxIntervals, 'six');
      const prefix = samePrefix(name, 'tilt-normal', stage.prefix.intervals);
      const src = replay(name);
      const checkpoints = [cfg.checkpoint1Us, cfg.checkpoint2Us].map((us) => {
        const row = src.row(us / stepUs - 1);
        near(baseDeg + (row[1]! * 180) / Math.PI, stage.schedule.targetDeg, 1e-12, 'stage 6');
        return { us, lean: row[4], gap: row[5], margin: row[6] };
      });
      return { run, prefix, checkpoints };
    });
    return { runs };
  });
}
