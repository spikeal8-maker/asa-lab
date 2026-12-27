import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync, gunzipSync } from 'node:zlib';
import { endianness } from 'node:os';
import { it } from 'vitest';
import tt from './field-core-qualification/arduino-tt-native-drive.fixture.json';

type Owned = { delete(): void };
type Contact = Owned & { geom: Int32Array; frame: Float64Array; pos: Float64Array; dist: number };
type BufferView = Owned & { GetView(): Float64Array };
type Model = Owned & {
  nq: number;
  nv: number;
  ngeom: number;
  body_mass: Float64Array;
  body_inertia: Float64Array;
  dof_armature: Float64Array;
  actuator_forcerange: Float64Array;
  opt: {
    timestep: number;
    gravity: Float64Array;
    integrator: number;
    solver: number;
    ccd_iterations: number;
    ccd_tolerance: number;
  };
};
export type Data = Owned & {
  geom_xpos: Float64Array;
  geom_xmat: Float64Array;
  qpos: Float64Array;
  qvel: Float64Array;
  ctrl: Float64Array;
  actuator_force: Float64Array;
  qfrc_applied: Float64Array;
  time: number;
  ncon: number;
  qacc: Float64Array;
  qacc_warmstart: Float64Array;
  contact: Owned & { size(): number; get(i: number): Contact };
  warning: { size(): number; get(i: number): Owned & { number: number } };
};
type Dispatch = (m: Model, d: Data) => void;
type Engine = {
  MjModel: { from_xml_string(xml: string): Model };
  MjData: new (m: Model) => Data;
  DoubleBuffer: new (n: number) => BufferView;
  mj_versionString(): string;
  mj_forward: Dispatch;
  mj_step: Dispatch;
  mj_step1: Dispatch;
  mj_step2: Dispatch;
  mj_fwdPosition: Dispatch;
  mj_contactForce(m: Model, d: Data, i: number, out: BufferView): void;
  mj_geomDistance(m: Model, d: Data, a: number, b: number, limit: number, out: BufferView): number;
};

export const hash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
export const rad = (degrees: number) => (degrees * Math.PI) / 180;
export function near(value: number, expected: number, tolerance: number, what: string) {
  assert(
    Math.abs(value - expected) <= tolerance,
    `${what}: ${value} vs ${expected} ± ${tolerance}`,
  );
}

const root = process.env.ASA_ROBOTICS_TT_NATIVE_ENGINE_ROOT;
assert(
  root && endianness() === 'LE',
  'Run tools/robotics/physics-qualification.py on a little-endian host',
);
const outDir = join(root, 'measurements');
let engine: Engine;
export async function initialize() {
  const bytes = (file: string, sha: string) => {
    const raw = readFileSync(join(root!, file));
    assert.equal(hash(raw), sha, file);
    return raw;
  };
  const info = JSON.parse(bytes('package.json', tt.engine.packageSha256).toString());
  assert.equal(info.name, '@mujoco/mujoco');
  assert.equal(info.version, tt.engine.version);
  assert.equal(info.license, tt.engine.declaredNpmLicense);
  bytes('mujoco.js', tt.engine.glueSha256);
  const wasmBinary = bytes('mujoco.wasm', tt.engine.wasmSha256);
  const { default: factory } = (await import(pathToFileURL(join(root!, 'mujoco.js')).href)) as {
    default: (opts: { wasmBinary: Buffer }) => Promise<Engine>;
  };
  engine = await factory({ wasmBinary });
  assert.equal(engine.mj_versionString(), tt.engine.version);
}

export function world<T>(
  xml: string,
  run: (m: Model, d: Data, mj: Engine, buf: BufferView) => T,
): T {
  const owned: Owned[] = [];
  const keep = <H extends Owned>(h: H) => {
    owned.push(h);
    return h;
  };
  try {
    const model = keep(engine.MjModel.from_xml_string(xml));
    const data = keep(new engine.MjData(model));
    const result = run(model, data, engine, keep(new engine.DoubleBuffer(6)));
    const warnings = data.warning;
    for (let i = 0; i < warnings.size(); i++) {
      const item = warnings.get(i);
      try {
        assert.equal(item.number, 0, `native warning ${i}`);
      } finally {
        item.delete();
      }
    }
    return result;
  } finally {
    for (const handle of owned.reverse()) handle.delete();
  }
}

// The vector and each contact are copies. The views expire on the next step.
export function contacts(d: Data, visit: (contact: Contact, i: number) => void) {
  const entries = d.contact;
  try {
    assert.equal(entries.size(), d.ncon);
    for (let i = 0; i < d.ncon; i++) {
      const item = entries.get(i);
      try {
        visit(item, i);
      } finally {
        item.delete();
      }
    }
  } finally {
    entries.delete();
  }
}

type Facts = Record<string, unknown>;
export function measure(key: string, run: () => Facts) {
  it(key, () => {
    const facts = run();
    const receipt = JSON.stringify({ key, facts }, (_, value: unknown) => {
      assert(typeof value !== 'number' || Number.isFinite(value), 'nonfinite observation');
      return value;
    });
    writeFileSync(join(outDir, key + '.json'), receipt + '\n', { flag: 'wx' });
  });
}

// One compressed LE float64 stream per world. Replay always reopens the bytes.
export const streams = new Map<
  string,
  { rows: number; columns: string[]; sha256: string; xmlSha256: string }
>();
export class Series {
  private values: Float64Array;
  private used = 0;
  constructor(
    private columns: string[],
    capacity: number,
  ) {
    this.values = new Float64Array(columns.length * capacity);
  }
  add(...row: number[]) {
    assert.equal(row.length, this.columns.length);
    assert(row.every(Number.isFinite), 'nonfinite sample');
    this.values.set(row, this.used);
    this.used += row.length;
  }
  save(name: string, xml: string) {
    assert(this.used > 0 && !streams.has(name), name);
    const raw = Buffer.from(this.values.buffer, 0, this.used * 8);
    const info = {
      rows: this.used / this.columns.length,
      columns: this.columns,
      sha256: hash(raw),
      xmlSha256: hash(xml),
    };
    writeFileSync(join(outDir, name + '.f64.gz'), gzipSync(raw, { level: 3 }), { flag: 'wx' });
    streams.set(name, info);
    return info;
  }
}
export function replay(name: string) {
  const info = streams.get(name);
  assert(info, name);
  const width = info.columns.length;
  const raw = gunzipSync(readFileSync(join(outDir, name + '.f64.gz')), {
    maxOutputLength: info.rows * width * 8,
  });
  assert.equal(raw.length, info.rows * width * 8);
  assert.equal(hash(raw), info.sha256);
  const data = new Float64Array(raw.buffer, raw.byteOffset, raw.length / 8);
  return {
    info,
    data,
    row(i: number) {
      assert(Number.isInteger(i) && i >= 0 && i < info.rows);
      return data.subarray(i * width, (i + 1) * width);
    },
  };
}
export function manifest() {
  writeFileSync(join(outDir, 'streams.json'), JSON.stringify(Object.fromEntries(streams)) + '\n', {
    flag: 'wx',
  });
}
export const fields = (prefix: string, n: number) =>
  Array.from({ length: n }, (_, i) => prefix + i);
