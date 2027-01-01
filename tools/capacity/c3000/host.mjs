import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { assertTarget, client, origin, runtime } from './client.mjs';
import { prepareCourse } from './learning.mjs';
import { prepareMemoryClass } from './games.mjs';
import { describe, shardIds } from './plan.mjs';

export function isolated(e) {
  if (
    e.NODE_ENV !== 'test' ||
    e.ASA_C3000 !== 'disposable' ||
    e.ASA_BLOCKS_RUNTIME_ORIGIN !== origin ||
    e.ASA_OBJECT_STORAGE_ENDPOINT !== 'http://127.0.0.1:19000' ||
    e.ASA_OBJECT_STORAGE_BUCKET !== 'capacity-fixture' ||
    !/^postgresql:\/\/asalab_app:[a-f0-9]{32}@127\.0\.0\.1:5432\/asa_c3000_test$/.test(
      e.APP_DATABASE_URL ?? '',
    )
  )
    throw Error('disposable-fixture-only');
}

export async function provision(p, r, sourceSha, web) {
  let teacher;
  const fixtures = [];
  const post = async (path, body) =>
    teacher('setup.create', path, { method: 'POST', body, status: 201 });
  const started = Date.now();
  for (let offset = 0; offset < p.config.users; offset += 30) {
    if (offset % 300 === 0) {
      teacher = client(r, () => 'prepare.teacher');
      const name = 'cap_' + randomUUID().replaceAll('-', '').slice(0, 12);
      await post('/api/auth/register', {
        email: name + '@example.invalid',
        username: name,
        displayName: 'Synthetic teacher',
        password: 'Test-' + randomUUID() + '-Only',
        birthDate: '1990-01-01',
        country: 'RU',
      });
      await post('/api/capabilities/educator/self-attest', {});
    }
    const classroomId = (await post('/api/classrooms', { title: 'C3000 ' + (offset / 30 + 1) }))
      .classroom.id;
    const path = '/api/classrooms/' + classroomId;
    const code = (await teacher('setup.class', path)).classroom.joinCode;
    const group = [];
    for (let id = offset; id < Math.min(p.config.users, offset + 30); id++) {
      const student = (
        await post(path + '/seats', { displayLabel: 'C3000 ' + (id + 1), safeMode: true })
      ).student;
      if (!student.id || !code || !student.studentCode) throw Error('missing-synthetic-seat');
      group.push({
        id,
        seatId: student.id,
        kind: 'seat',
        credentials: { code, studentCode: student.studentCode },
        classroomId,
        courses: {},
      });
    }
    if (web || p.phases.some((map) => group.some((f) => map[f.id] === 'games'))) {
      const game = await prepareMemoryClass(teacher, classroomId);
      for (const f of group) Object.assign(f, game);
    }
    for (const [i, map] of p.phases.entries()) {
      if (!group.some((f) => map[f.id] === 'learning')) continue;
      const { courseRunId } = await prepareCourse(teacher, classroomId);
      for (const f of group) f.courses[i] = courseRunId;
    }
    fixtures.push(...group);
    if (p.config.users > 450 && fixtures.length < p.config.users)
      await sleep(Math.max(0, started + fixtures.length * 700 - Date.now()));
  }
  return Array.from({ length: p.config.shards }, (_, shard) => ({
    shard,
    config: p.config,
    sourceSha,
    runId: r.runId,
    planHash: p.hash,
    fixtures: shardIds(p, shard).map((i) => fixtures[i]),
  }));
}

export async function host(p, sourceSha, web = false) {
  isolated(process.env);
  if (
    web &&
    (p.config.users !== 1 || p.config.mix !== 'games' || !existsSync('apps/web/dist/index.html'))
  )
    throw Error('browser-use-one-game-user-and-built-web');
  const [{ default: pg }, { createApiApp, poolSettings, analyticsPoolSettings }] =
    await Promise.all([import('pg'), import('../../../apps/api/dist/app.factory.js')]);
  const runId = randomUUID();
  const pool = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL, ...poolSettings() });
  const analyticsPool = new pg.Pool({
    connectionString: process.env.APP_DATABASE_URL,
    ...analyticsPoolSettings(),
  });
  const app = await createApiApp({
    pool,
    analyticsPool,
    webDist: web ? resolve('apps/web/dist') : null,
    allowedWebOrigin: origin,
    localApiPort: 4612,
    logRequests: false,
  });
  app.getHttpServer().prependListener('request', (_req, res) => {
    res.setHeader('x-c3000-run', runId);
    res.setHeader('x-c3000-clock', String(Date.now()));
  });
  const lag = monitorEventLoopDelay({ resolution: 20 });
  let sample;
  const stop = async () => {
    clearInterval(sample);
    lag.disable();
    await app.close();
  };
  try {
    await app.listen(4612, '127.0.0.1');
    await assertTarget(runId);
    const packets = await provision(p, runtime(runId), sourceSha, web);
    const dir = mkdtempSync(join(tmpdir(), 'c3000-'));
    const save = (file, data) =>
      writeFileSync(join(dir, file), JSON.stringify(data), { mode: 0o600, flag: 'wx' });
    const epoch = Date.now() + 1000 * (describe(p).warmupSeconds + 300);
    for (const packet of packets) packet.epoch = epoch;
    if (web) save('browser.json', { ...packets[0].fixtures[0], runId });
    else for (const packet of packets) save('worker-' + packet.shard + '.json', packet);
    lag.enable();
    let cpu = process.cpuUsage();
    sample = setInterval(() => {
      const next = process.cpuUsage();
      console.log(
        JSON.stringify({
          runId,
          time: Date.now(),
          rss: process.memoryUsage().rss,
          cpuMs: Math.round((next.user + next.system - cpu.user - cpu.system) / 1000),
          lagP99Ms: Math.ceil(lag.percentile(99) / 1e6),
          pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount },
        }),
      );
      lag.reset();
      cpu = next;
    }, 5000);
    return { dir, packets, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
