import { digest, profile, validateProfile } from '../contracts.mjs';

export const baseline = validateProfile(profile());
export const modules = ['blocks', 'electronics', 'three-d', 'robotics', 'learning', 'games'];
const named = { scratch: 'blocks', '3d': 'three-d', courses: 'learning', memory: 'games' };
export const scenarios = {
  ...Object.fromEntries(modules.map((m) => [m, { [m]: 100 }])),
  mixed: baseline.modulePercent,
  festival: { blocks: 20, electronics: 20, 'three-d': 15, robotics: 15, learning: 15, games: 15 },
  smoke: { blocks: 17, electronics: 17, 'three-d': 17, robotics: 17, learning: 16, games: 16 },
};

function integer(n, lo, hi) {
  if (!Number.isSafeInteger(n) || n < lo || n > hi) throw Error('invalid-plan-range');
  return n;
}
export function parsePhase(text) {
  const name = named[text] ?? text;
  if (Object.hasOwn(scenarios, name)) return { ...scenarios[name] };
  const mix = {};
  for (const item of text.split(',')) {
    const parts = item.split('=');
    const m = named[parts[0]] ?? parts[0];
    if (
      parts.length !== 2 ||
      !modules.includes(m) ||
      Object.hasOwn(mix, m) ||
      !/^\d+$/.test(parts[1])
    )
      throw Error('invalid-mix');
    mix[m] = integer(Number(parts[1]), 1, 100);
  }
  if (Object.values(mix).reduce((a, b) => a + b, 0) !== 100) throw Error('mix-must-sum-to-100');
  return mix;
}

// Hamilton allocation ensures exact totals even for N=30 with 5% games.
export function assign(mix, n, seed) {
  const parts = Object.entries(mix)
    .map(([m, w]) => ({ m, count: Math.floor((n * w) / 100), rest: (n * w) % 100 }))
    .sort((a, b) => b.rest - a.rest);
  const spare = n - parts.reduce((a, b) => a + b.count, 0);
  const list = parts.flatMap(({ m, count }, i) => Array(count + Number(i < spare)).fill(m));
  let state = seed;
  for (let i = n - 1; i > 0; i--) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    const j = Math.floor((state / 4294967296) * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}
export function plan(options = {}) {
  const { mix = 'mixed', arrival = 'ramp', admission = 'warm', pace = 'spread' } = options;
  const users = integer(Number(options.users ?? 30), 1, 3000);
  const shards = integer(Number(options.shards ?? 1), 1, Math.min(32, users));
  const seed = integer(Number(options.seed ?? baseline.seed), 0, 4294967295);
  const scale = integer(Number(options.scale ?? 1), 1, 60);
  const seconds = integer(Number(options.seconds ?? baseline.steadySeconds), 20, 7200);
  if (seconds !== 20 && seconds % 60 !== 0) throw Error('use-20s-smoke-or-whole-minutes');
  const waves = mix.split('>').map(parsePhase);
  integer(waves.length, 1, 6);
  if (
    !['ramp', 'burst'].includes(arrival) ||
    !['warm', 'fresh'].includes(admission) ||
    !['sync', 'spread'].includes(pace)
  )
    throw Error('invalid-start-mode');
  const config = { mix, users, shards, seed, arrival, admission, seconds, pace, scale };
  const phases = waves.map((wave, p) => assign(wave, users, seed + p));
  const counts = phases.map((map) =>
    Object.fromEntries(modules.map((m) => [m, map.filter((x) => x === m).length])),
  );
  const rampMs = arrival === 'burst' ? 1000 : baseline.arrivalRampSeconds * 1000;
  // Opening and verification guards prevent slow requests shifting the next wave silently.
  const openMs = 10000;
  const slotMs = rampMs + openMs + seconds * 1000 + 15000;
  return {
    config,
    phases,
    counts,
    rampMs,
    openMs,
    slotMs,
    hash: digest({ config, phases, baseline }),
  };
}
export function shardIds(p, shard) {
  integer(shard, 0, p.config.shards - 1);
  return p.phases[0].map((_, id) => id).filter((id) => id % p.config.shards === shard);
}
export function timing(p, phase, id) {
  const { users, pace, seconds } = p.config;
  const module = p.phases[phase][id];
  const intervalMs = module === 'learning' || seconds === 20 ? 20000 : 60000;
  const rounds = (seconds * 1000) / intervalMs;
  const offset = phase * p.slotMs;
  const open = offset + Math.floor((p.rampMs * id) / users);
  const steady = offset + p.rampMs + p.openMs;
  const stagger =
    pace === 'sync'
      ? 0
      : Math.floor(
          ((id + 0.5) * (module === 'games' ? intervalMs / 10 : intervalMs - 12000)) / users,
        );
  return { module, open, steady, intervalMs, rounds, stagger, finish: steady + seconds * 1000 };
}
export function describe(p) {
  return {
    config: p.config,
    counts: p.counts,
    planHash: p.hash,
    shardSizes: Array.from({ length: p.config.shards }, (_, i) => shardIds(p, i).length),
    warmupSeconds: p.config.admission === 'warm' ? Math.ceil(0.7 * p.config.users) + 30 : 0,
    measurementSeconds: (p.phases.length * p.slotMs) / 1000,
    capacity: 'NOT_MEASURED',
  };
}
