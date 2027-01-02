// VM101 operator overlay for #477. Builds a new copy only. Never starts a trial.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const pinned = '1f57bfcd5a9fcdea26624f3aa719b2f089b3f8ad';
const names = [
  'client',
  'games',
  'host',
  'index',
  'learning',
  'plan',
  'projects',
  'stats',
  'worker',
];
const modes = ['original', 'outside'];
const read = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const digest = (data) => createHash('sha256').update(data).digest('hex');

export function startEpoch(packet, requested, mode) {
  const { config, preparedAt, setupStartedAt } = packet;
  if (
    !modes.includes(mode) ||
    mode !== packet.preparation ||
    !Number.isSafeInteger(setupStartedAt) ||
    setupStartedAt > preparedAt ||
    !Number.isSafeInteger(preparedAt) ||
    !Number.isSafeInteger(requested) ||
    requested < preparedAt ||
    config.mix !== 'learning' ||
    config.shards !== 1 ||
    config.admission !== 'fresh' ||
    config.arrival !== 'burst' ||
    config.pace !== 'sync' ||
    config.seconds !== 60 ||
    config.scale !== 1 ||
    config.seed !== 20261016 ||
    ![30, 60, 100, 150, 175, 200].includes(config.users)
  )
    throw Error('wrong-learning-control');
  // The host and worker may differ by 150ms. Keep the original explicit UTC start
  // intact in the reference arm. "auto" is unsuitable for that arm (+300s).
  if (mode === 'outside') return Math.max(requested, preparedAt + 301_000);
  // Keep the entire lesson (including the finish guard) inside the setup window.
  if (requested + 86_000 >= setupStartedAt + 300_000) throw Error('original-needs-early-start');
  return requested;
}

export function phase(op, seq, label) {
  if (label === 'audit') return 'audit';
  if (op.startsWith('setup.')) return 'setup';
  if (op === 'write.course-study') return 'study-' + seq;
  if (op === 'write.course-progress') return 'progress';
  if (op === 'login.seat') return 'login';
  return 'read';
}

export function observe(app, admission) {
  const rows = new Map();
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onResponse', async (request, reply) => {
      const route = request.routeOptions.url;
      if (!route?.startsWith('/api/')) return;
      const label = request.headers['x-c3000-phase'];
      const step = /^(audit|setup|study-[0-3]|progress|login|read)$/.test(label) ? label : 'other';
      const blockedBudget = admission.get(request)?.blockedBudget ?? null;
      // Only server route templates and bounded labels. No raw URL, cookies or actors.
      const row = {
        phase: step,
        route: request.method + ' ' + route,
        status: reply.statusCode,
        blockedBudget,
      };
      const key = JSON.stringify(row);
      if (!rows.has(key)) rows.set(key, { ...row, count: 0 });
      rows.get(key).count++;
    });
  return () => Array.from(rows.values());
}

// Reuse each student's jar, never credentials. GETs only, separate runtime/book
// and error circuit. Do not retry failed writes or change worker completion.
export async function auditApi(packet, measured, states, api) {
  const { fixtures, runId } = packet;
  const report = {
    expected: fixtures.length,
    unread: fixtures.length,
    missing: 0,
    completed: 0,
    unstable: 0,
    receiptMatches: 0,
    receiptMismatches: 0,
    noReceipt: 0,
  };
  if (new Set(fixtures.map((f) => f.seatId)).size !== fixtures.length)
    throw Error('duplicate-seat');
  if (measured.markerLost) return { ...report, issue: 'marker-lost' };
  try {
    await api.assertTarget(runId);
  } catch {
    return { ...report, issue: 'unverified-target' };
  }
  const audit = api.runtime(runId);
  for (const { id, seatId, courses } of fixtures) {
    if (audit.stop) break;
    const state = states[id];
    if (!state?.jar || !seatId) continue;
    try {
      const request = api.client(audit, () => 'audit', state);
      await api.identity(request, 'seat:' + seatId);
      const list = async () =>
        api.findMaterial(
          await request('read.course-list', '/api/class-join/me/course-runs'),
          courses[0],
        );
      const first = await list();
      const last = await list();
      const stamp = last.completedAt;
      const stable =
        first.id === last.id &&
        (!state.lessonId || state.lessonId === last.id) &&
        first.completedAt === stamp &&
        (stamp === null || (typeof stamp === 'string' && Number.isFinite(Date.parse(stamp))));
      if (!stable) report.unstable++;
      else if (stamp === null) report.missing++;
      else report.completed++;
      if (state.receipt === undefined) report.noReceipt++;
      else if (stable && stamp !== null && stamp === state.receipt) report.receiptMatches++;
      else report.receiptMismatches++;
      report.unread--;
    } catch {
      /* Leave unread. Do not leak data from the exception. */
    }
  }
  if (audit.stop) report.issue = audit.markerLost ? 'marker-lost' : 'audit-stopped';
  return report;
}

// Called by the queue before teardown with its existing read-only connection.
// The application role has no direct SELECT. Never acquire or escalate a role.
export async function auditDatabase(connection, packet) {
  const { fixtures, config } = packet;
  if (
    config.mix !== 'learning' ||
    config.shards !== 1 ||
    fixtures.length !== config.users ||
    new Set(fixtures.map((f) => f.seatId)).size !== config.users ||
    fixtures.some((f) => f.kind !== 'seat' || !f.seatId || !f.classroomId || !f.courses?.[0])
  )
    throw Error('invalid-synthetic-roster');
  const db = await connection.query('SELECT current_database() AS name');
  if (db.rows[0]?.name !== 'asa_c3000_test') throw Error('disposable-fixture-only');
  const roster = fixtures.map((f) => ({
    seat: f.seatId,
    classroom: f.classroomId,
    run: f.courses[0],
  }));
  const {
    rows: [result],
  } = await connection.query(
    'WITH roster AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(seat uuid, classroom uuid, run uuid)), ' +
      'target AS (SELECT r.seat, r.run, l.id AS lesson FROM roster r ' +
      'JOIN public.classroom_student_seats s ON s.id=r.seat AND s.classroom_id=r.classroom ' +
      'JOIN public.classroom_course_runs c ON c.id=r.run AND c.classroom_id=r.classroom AND c.tenant_id=s.tenant_id ' +
      "JOIN public.classroom_course_run_lessons l ON l.run_id=c.id AND l.tenant_id=c.tenant_id AND l.kind='material') " +
      'SELECT count(DISTINCT seat)::int AS seats, count(*)::int AS targets, count(p.completed_at)::int AS marks, ' +
      'count(DISTINCT (run,lesson,seat)) FILTER (WHERE p.completed_at IS NOT NULL)::int AS completed ' +
      'FROM target LEFT JOIN public.classroom_course_lesson_progress p ' +
      'ON p.run_id=run AND p.lesson_id=lesson AND p.seat_id=seat',
    [JSON.stringify(roster)],
  );
  if (result?.seats !== config.users || result.targets !== config.users)
    throw Error('wrong-database-targets');
  return result;
}

// Fail closed on any change to the pinned runtime, including shared contracts
// and the workload profile. The queue retains its usual source / plan checks.
export function instrument(source, destination, mode) {
  if (!modes.includes(mode)) throw Error('choose-original-or-outside');
  const files = Object.fromEntries(names.map((name) => [name, read(join(source, name + '.mjs'))]));
  const inputs = [
    ...Object.values(files),
    read(join(destination, '../contracts.mjs')),
    read(join(destination, '../profile-v1.json')),
  ];
  if (
    digest(JSON.stringify(inputs)) !==
    'a2c1a0f0738432bcdbbbffad84ef8535893114cc980d759a231ff9608d731803'
  )
    throw Error('wrong-pinned-tools');
  const diagnostics = read(fileURLToPath(import.meta.url));
  const meta = JSON.stringify({ pinned, preparation: mode, overlay: digest(diagnostics) });
  files.host =
    "import { observe } from './diagnostics.mjs';\n" +
    files.host
      .replace(
        '  const lag =',
        "  const snapshot = observe(app, (await import('../../../apps/api/dist/mutation-session-proof.js')).requestMutationAdmission);\n  const lag =",
      )
      .replace(
        '    await app.close();',
        '    await app.close();\n    console.log(JSON.stringify({ kind: "course-admission", ...' +
          meta +
          ', runId, sourceSha, planHash:p.hash, rows:snapshot() }));',
      )
      .replace(
        '    const packets = await provision(',
        '    const setupStartedAt = Date.now();\n    const packets = await provision(',
      )
      .replace(
        '    const epoch =',
        '    const preparedAt = Date.now();\n    for (const packet of packets) Object.assign(packet, { setupStartedAt, preparedAt, ...' +
          meta +
          ' });\n    const epoch =',
      );
  files.client =
    "import { phase } from './diagnostics.mjs';\n" +
    files.client
      .replace('client(runtime, label)', 'client(runtime, label, state = {})')
      .replace(
        'const jar = new FixtureCookieJar();',
        'const jar = state.jar ??= new FixtureCookieJar();',
      )
      .replace(
        '      ...headers,',
        "      ...headers, 'x-c3000-phase': phase(op, body?.seq, label()),",
      )
      .replace('runtime.stop = true;', 'runtime.markerLost = runtime.stop = true;')
      .replace(
        '      ok = true;',
        "      if (op === 'write.course-progress') { state.receipt = result?.completedAt; state.lessonId = path.split('/').at(-2); }\n      ok = true;",
      );
  files.learning = files.learning.replace(
    'function findMaterial(',
    'export function findMaterial(',
  );
  files.worker =
    "import { auditApi, startEpoch } from './diagnostics.mjs';\n" +
    files.worker
      .replace('import { learning }', 'import { learning, findMaterial }')
      .replace(
        '  const warm =',
        '  epoch = startEpoch(packet, epoch, "' +
          mode +
          '");\n  const states = fixtures.map(() => ({}));\n  const warm =',
      )
      .replace('client(r, () => tag)', 'client(r, () => tag, states[id])')
      .replace(
        '    actors,',
        '    actors,\n    courseDiagnostics: { ...' +
          meta +
          ', setupMs:packet.preparedAt-packet.setupStartedAt, gapMs:epoch-packet.preparedAt, stopped:r.stop, api:await auditApi(packet,r,states,{assertTarget,runtime,client,identity,findMaterial}) },',
      );
  return { ...files, diagnostics };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [source, destination, mode] = process.argv.slice(2);
  if (process.argv.length !== 5) throw Error('expected-pinned-c3000-new-directory-and-mode');
  const files = instrument(source, destination, mode);
  mkdirSync(destination, { mode: 0o700 });
  for (const [name, text] of Object.entries(files))
    writeFileSync(join(destination, name + '.mjs'), text, { flag: 'wx', mode: 0o600 });
}
