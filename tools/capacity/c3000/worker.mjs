import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { digest } from '../contracts.mjs';
import { describe, plan, shardIds, timing } from './plan.mjs';
import { assertTarget, client, identity, login, runtime } from './client.mjs';
import { record } from './stats.mjs';
import { createProject, projects } from './projects.mjs';
import { games } from './games.mjs';
import { learning } from './learning.mjs';

export const safeError = (e) =>
  /^[a-z][a-z0-9.-]{1,82}$/i.test(e?.message) ? e.message : 'unexpected-failure';
const editor = (m) => m !== 'learning' && m !== 'games';
export function checkPacket(packet, source) {
  const { config, shard, fixtures, planHash, sourceSha } = packet;
  const p = plan(config);
  if (p.hash !== planHash || source !== sourceSha || !/^[a-f0-9]{40}$/.test(source))
    throw Error('wrong-source-or-plan');
  const ids = shardIds(p, shard);
  if (
    !Array.isArray(fixtures) ||
    fixtures.length !== ids.length ||
    fixtures.some(
      (f, i) =>
        f.id !== ids[i] || f.kind !== 'seat' || !f.credentials?.code || !f.credentials?.studentCode,
    )
  )
    throw Error('invalid-roster');
  if (new Set(fixtures.map((f) => digest(f.credentials))).size !== ids.length)
    throw Error('repeated-seat');
  return p;
}

export async function worker(packet, epoch, source) {
  const p = checkPacket(packet, source);
  const { config, shard, fixtures, runId, sourceSha, planHash } = packet;
  const { users, admission, scale } = config;
  const warm = admission === 'warm';
  const lead = describe(p).warmupSeconds * 1000;
  if (!Number.isSafeInteger(epoch) || epoch < Date.now() + lead || epoch > Date.now() + 86400000)
    throw Error('choose-a-later-start-with-warmup');
  const clock = await assertTarget(runId);
  const r = runtime(runId);
  const lag = monitorEventLoopDelay({ resolution: 20 });
  lag.enable();
  let rssMaxBytes = process.memoryUsage().rss;
  const sample = setInterval(() => {
    rssMaxBytes = Math.max(rssMaxBytes, process.memoryUsage().rss);
  }, 500);
  const waitUntil = async (time) => {
    while (Date.now() < time && !r.stop) await sleep(Math.min(1000, time - Date.now()));
    if (r.stop) throw Error('generator-stopped');
  };
  async function run(fixture) {
    const { id } = fixture;
    const result = { id, completed: 0, ticks: 0 };
    let tag = 'prepare.shared';
    const request = client(r, () => tag);
    let key;
    async function admit() {
      key = await login(request, fixture);
      result.identity = digest([runId, key]);
    }
    const projectsByModule = {};
    try {
      if (warm) {
        await waitUntil(epoch - lead + id * 700);
        await admit();
        for (const module of new Set(p.phases.map((map) => map[id]))) {
          if (editor(module))
            projectsByModule[module] = await createProject({ module, id, request });
        }
        if (Date.now() > epoch) throw Error('late-warmup');
      }
      for (let i = 0; i < p.phases.length; i++) {
        const { module, open, steady, intervalMs, rounds, stagger, finish } = timing(p, i, id);
        tag = 'p' + i + '.' + module;
        async function due(ms) {
          await waitUntil(epoch + ms);
          const late = Math.max(0, Date.now() - epoch - ms);
          record(r.book, tag + '.drift', late, 0, late <= 1000);
          if (late > 1000) throw Error('missed-launch');
        }
        await due(open);
        const started = performance.now();
        if (!key) await admit();
        const adapter = module === 'learning' ? learning : module === 'games' ? games : projects;
        const task = await adapter({
          id,
          module,
          users,
          runId,
          request,
          sleep,
          intervalMs,
          rounds,
          startAt: epoch + steady,
          gamesOnly: p.phases.length === 1 && p.counts[0].games === users,
          fixture: {
            ...fixture,
            editorScale: scale,
            projectId: projectsByModule[module],
            courseRunId: fixture.courses?.[i],
          },
        });
        if (Date.now() > epoch + steady) throw Error('late-open');
        record(r.book, tag + '.opened', performance.now() - started, 0, true);
        for (let j = 0; j < rounds; j++) {
          await due(steady + j * intervalMs + stagger);
          await task.tick(j);
          result.ticks++;
        }
        await due(finish);
        await task.finish?.();
        await identity(request, key);
        record(r.book, tag + '.verified', Date.now() - epoch - finish, 0, true);
        result.completed++;
      }
    } catch (e) {
      result.error = safeError(e);
    }
    return result;
  }
  const actors = await Promise.all(fixtures.map(run));
  clearInterval(sample);
  lag.disable();
  return {
    config,
    runId,
    sourceSha,
    epoch,
    planHash,
    shard,
    actors,
    clock,
    book: r.book,
    peakInFlight: r.peakInFlight,
    rssMaxBytes,
    lagP99Ms: Math.round(lag.percentile(99) / 1e4) / 100,
  };
}
