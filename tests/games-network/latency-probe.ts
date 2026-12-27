import type { GameObservation } from '../../contexts/games/infrastructure/game-observation';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import type pg from 'pg';
import { ChessNetworkService } from '../../contexts/games/application/chess-network';
import { CheckersNetworkService } from '../../contexts/games/application/checkers-network';
import type { chessNetworkStorageContract, NetworkSql } from './storage-contract';

type Fixture = ReturnType<typeof chessNetworkStorageContract>;
type Sample = { elapsed: number; queries: number; operation: string; outcome: string };

function distribution(values: number[]) {
  values.sort((a, b) => a - b);
  return [0.5, 0.95, 0.99].map(
    (p) => Math.round(values[Math.ceil(p * values.length) - 1]! * 10) / 10,
  );
}

// Only synthetic rows in the network contract's disposable, fully migrated database.
async function history(admin: NetworkSql, ids: string[], room: string) {
  const values = [ids, room];
  const rows = `FROM unnest($1::uuid[]) player CROSS JOIN generate_series(1,100) n`;
  const bindings = `jsonb_build_array(jsonb_build_object('classroomId',$2::uuid))`;
  await admin.query(
    `INSERT INTO games.schulte_times(player_id,size,elapsed,circle,affiliations,played_at)
    SELECT player,5,n+13000,'classroom',${bindings},now()-n*interval '6 hours' ${rows}`,
    values,
  );
  await admin.query(
    `INSERT INTO games.bot_wins(player_id,game,fingerprint,opponent,points,affiliations,circles,played_at)
    SELECT player,'chess',n::text,'bot',1,${bindings},ARRAY['classroom'],now()-n*interval '12 hours' ${rows} WHERE n<=40`,
    values,
  );
  for (const game of ['chess', 'checkers']) {
    await admin.query(
      `WITH source AS MATERIALIZED (
      SELECT gen_random_uuid() id,player,n ${rows} WHERE n<=20
    ), completed AS (
      INSERT INTO games.${game}_matches(id,scope_kind,status,scope,scope_bindings,state,updated_at)
      SELECT id,'classroom','finished','classroom',${bindings},'{"document":{"result":"1-0"}}',
        floor(extract(epoch FROM now()-n*interval '1 day')*1000) FROM source RETURNING id
    ) INSERT INTO games.${game}_participants(match_id,player_id,color,source_kind,source_id)
      SELECT id,player,'white','student_seat',src.source_id FROM completed JOIN source USING(id)
      JOIN games.player_sources src ON src.player_id=player AND src.source_kind='student_seat'`,
      values,
    );
  }
  // The fixture represents previously committed rounds, including on an upgraded DB.
  await admin.query(
    'UPDATE games.schulte_times SET recorded_at=played_at WHERE player_id=ANY($1::uuid[])',
    [ids],
  );
  const plans: Record<string, string[]> = {};
  for (const [table, query] of Object.entries({
    chess_matches:
      "status='finished' AND scope='classroom' AND updated_at>=floor(extract(epoch FROM now()-interval '30 days')*1000)::bigint",
    checkers_matches:
      "status='finished' AND scope='classroom' AND updated_at>=floor(extract(epoch FROM now()-interval '30 days')*1000)::bigint",
    schulte_times: "circle='classroom' AND played_at>=now()-interval '30 days'",
    bot_wins: "played_at>=now()-interval '30 days' AND 'classroom'=ANY(circles)",
    chess_challenges: 'recipient_id=$1',
    checkers_challenges: 'recipient_id=$1',
  })) {
    await admin.query('ANALYZE games.' + table);
    const plan = await admin.query(
      `EXPLAIN (ANALYZE,FORMAT JSON) SELECT * FROM games.${table} WHERE ${query}`,
      query.includes('$1') ? [ids[0]] : [],
    );
    const node = (plan.rows[0]!['QUERY PLAN'] as { Plan: Record<string, string> }[])[0]!.Plan;
    plans[table] = [node['Node Type']!, node['Index Name'] ?? '-', String(node['Actual Rows'])];
    if (table === 'bot_wins' || table === 'schulte_times') {
      const recent =
        table === 'bot_wins'
          ? 'played_at'
          : "circle='classroom' AND coalesce(recorded_at,played_at)";
      const explain = await admin.query(
        `EXPLAIN (ANALYZE,FORMAT JSON) SELECT * FROM games.${table} WHERE ${recent}>=now()-interval '30 seconds'`,
      );
      const delta = (explain.rows[0]!['QUERY PLAN'] as { Plan: Record<string, string> }[])[0]!.Plan;
      plans[table + '-delta'] = [
        delta['Node Type']!,
        delta['Index Name'] ?? '-',
        String(delta['Actual Rows']),
      ];
    }
  }
  const stats = (
    await admin.query(
      "SELECT EXISTS(SELECT FROM pg_extension WHERE extname='pg_stat_statements') enabled",
    )
  ).rows[0];
  console.log('games-plans', JSON.stringify({ stats, plans }));
}

export function latencyProbe(fixture: Fixture, getPool: () => pg.Pool, concurrent: boolean) {
  it('measures cold and warm rankings and concurrent portal work without logging identities', async () => {
    const f = await fixture();
    const pool = getPool();
    await f.service.policy(
      f.source,
      f.classroomId,
      { enabled: true, scope: 'classroom', expectedVersion: 0 },
      randomUUID(),
    );
    const pupils: { source: Awaited<ReturnType<typeof f.seat>>['source']; id: string }[] = [];
    const playerCount = concurrent || process.env['ASA_GAME_PROBE_SEATS'] === '60' ? 60 : 6;
    for (let i = 0; i < playerCount; i++) {
      const { source } = await f.seat('Player ' + (i + 1));
      pupils.push({ source, id: (await f.service.access(source)).player.playerId });
    }
    const invite = await f.service.create(pupils[0]!.source, randomUUID(), {
      scope: 'classroom',
      initialMs: 600000,
      incrementMs: 0,
      colorPreference: 'white',
    });
    let match = (await f.service.accept(pupils[1]!.source, randomUUID(), invite.invite!.code))
      .match!;
    await history(
      f.admin,
      pupils.map((p) => p.id),
      f.classroomId,
    );
    // Mixed autovacuum statistics are enough to change a plan. The seat-only
    // case must not evaluate teacher access for unrelated principals/classes.
    const readAccess = async () => {
      const start = performance.now();
      const { rows } = await f.admin.query('SELECT games.access($1) AS snapshot', [pupils[0]!.id]);
      return { snapshot: rows[0]!['snapshot'], ms: Math.round(performance.now() - start) };
    };
    const before = await readAccess();
    for (const table of [
      'public.classroom_student_seats',
      'public.learner_identity_links',
      'public.learner_identities',
      'games.player_sources',
      'games.players',
      'public.principals',
    ])
      await f.admin.query('ANALYZE ' + table);
    const after = await readAccess();
    expect(before.snapshot).toMatchObject({ allowed: true });
    expect(after.snapshot).toEqual(before.snapshot);
    console.log(
      'games-access',
      JSON.stringify({ beforeAnalyzeMs: before.ms, mixedStatsMs: after.ms }),
    );
    for (const users of concurrent ? [30, 60] : [playerCount]) {
      const traces: GameObservation[] = [];
      const group = pupils.slice(0, users).map((p) => ({
        ...p,
        source: { ...p.source, observe: (event: GameObservation) => traces.push(event) },
      }));
      const samples: Sample[] = [];
      let peakWait = 0;
      // Use one pool identity for both games, including the production scheduler.
      let count = 0;
      const measured = {
        options: pool.options,
        connect: async () => {
          peakWait = Math.max(peakWait, pool.waitingCount ?? 0);
          const client = await pool.connect();
          return {
            query: (sql: string, args?: unknown[]) => {
              count++;
              return client.query(sql, args);
            },
            release: () => client.release(),
          };
        },
      } as unknown as pg.Pool;
      const chess = new ChessNetworkService(measured);
      const checkers = new CheckersNetworkService(measured);
      const run = async (operation: string, work: () => Promise<unknown>) => {
        const started = performance.now();
        const before = count;
        let outcome = 'ok';
        try {
          await work();
        } catch (e) {
          if (!e || typeof e !== 'object' || !('status' in e) || e.status !== 503) throw e;
          outcome = 'reason' in e ? String(e.reason) : 'unclassified';
        }
        samples.push({
          operation,
          elapsed: performance.now() - started,
          queries: count - before,
          outcome,
        });
      };
      for (const label of ['first', 'repeat']) {
        const source = group[0]!.source;
        await run('awards-' + label, () => chess.avatarHonors(source));
        await run('board-' + label, () => chess.champions(source, 'schulte', 'classroom'));
      }
      if (concurrent) {
        const before = count;
        const jobs = group.flatMap(({ source }) => [
          run('chess-inbox', () => chess.notifications(source, true)),
          run('checkers-inbox', () => checkers.notifications(source, true)),
          run('awards', () => chess.avatarHonors(source)),
        ]);
        for (const { source } of group.slice(0, users / 10))
          jobs.push(run('schulte-board', () => chess.champions(source, 'schulte', 'classroom')));
        for (const { source } of group.slice(0, users / 5)) {
          jobs.push(run('schulte-start', () => chess.schulte(source, 'classroom')));
        }
        jobs.push(
          run('move', async () => {
            const white = match.moves.length === 0;
            const moved = await chess.action(
              group[white ? 0 : 1]!.source,
              randomUUID(),
              match.id,
              match.version,
              'move',
              white ? 'e2e4' : 'e7e5',
            );
            match = moved.match!;
          }),
        );
        await Promise.all(jobs);
        console.log(
          'games-burst',
          JSON.stringify({ users, peakWait, queries: count - before, requests: jobs.length }),
        );
      }
      for (const operation of new Set(samples.map((s) => s.operation))) {
        const row = samples.filter((s) => s.operation === operation);
        const errors: Record<string, number> = {};
        for (const { outcome } of row)
          if (outcome !== 'ok') errors[outcome] = (errors[outcome] ?? 0) + 1;
        console.log(
          'games-ms',
          JSON.stringify({
            users,
            operation,
            n: row.length,
            p50p95p99: distribution(row.map((s) => s.elapsed)),
            errors,
            serialQueries:
              operation.includes('first') || operation.includes('repeat')
                ? row[0]!.queries
                : undefined,
          }),
        );
      }
      for (const operation of new Set(traces.map((t) => t.operation))) {
        const row = traces.filter((t) => t.operation === operation && !t.shared);
        console.log(
          'games-phases',
          JSON.stringify({
            users,
            operation,
            n: row.length,
            times: Object.fromEntries(
              (
                ['ranking', 'slot', 'pool', 'setup', 'auth', 'sql', 'sqlCommit', 'commit'] as const
              ).map((key) => [key, distribution(row.map((t) => t.times[key] ?? 0))]),
            ),
            queries: row.reduce((n, t) => n + t.queries, 0),
          }),
        );
      }
      expect(
        samples
          .filter((s) => s.operation === 'move' || s.operation === 'schulte-start')
          .every((s) => s.outcome === 'ok'),
      ).toBe(true);
      expect(samples.some((s) => s.outcome === 'ok')).toBe(true);
    }
    // The fixture ties every score. UUID order, not creation order, determines
    // how many live eligibility checks precede the viewer. Keep that cost visible.
    const ordered = [...pupils].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const rank of [1, Math.ceil(ordered.length / 2), ordered.length]) {
      const pupil = ordered[rank - 1]!;
      const reads: number[] = [];
      for (let i = 0; i < 6; i++) {
        const start = performance.now();
        const board = await f.service.champions(pupil.source, 'schulte', 'classroom');
        reads.push(performance.now() - start);
        expect(board.self.rank).toBe(rank);
        expect(board.leaders).toHaveLength(Math.min(10, ordered.length));
      }
      console.log(
        'games-repeat',
        JSON.stringify({
          rank,
          players: ordered.length,
          initialMs: Math.round(reads[0]!),
          warmMs: distribution(reads.slice(1)),
        }),
      );
    }
    // Time individual database paths without logging player keys or results.
    for (const [part, sql] of [
      ['seats', 'SELECT * FROM games.pupil_seats($1)'],
      ['access', 'SELECT games.access($1)'],
      ['face', "SELECT games.profile_face($1,'schulte')"],
    ] as const) {
      const reads: number[] = [];
      for (const pupil of ordered.slice(0, 20)) {
        const start = performance.now();
        await f.admin.query(sql, [pupil.id]);
        reads.push(performance.now() - start);
      }
      console.log('games-part', JSON.stringify({ part, ms: distribution(reads) }));
    }
    // A portal account must not recheck teacher rights in every unrelated
    // classroom. Exercise the real teacher path, independently of seat timing.
    const teacher = (await f.service.access(f.source)).player.playerId;
    const checkTeacher = async () => {
      const start = performance.now();
      const { rows } = await f.admin.query('SELECT games.access($1) AS snapshot', [teacher]);
      return { snapshot: rows[0]!['snapshot'], ms: Math.round(performance.now() - start) };
    };
    const prior = await checkTeacher();
    await f.admin.query(
      `INSERT INTO public.classrooms(id,tenant_id,school_id,academic_period_id,title,created_by)
       SELECT gen_random_uuid(),tenant_id,school_id,academic_period_id,'Other room '||i,created_by
       FROM public.classrooms CROSS JOIN generate_series(1,240) i WHERE id=$1`,
      [f.classroomId],
    );
    const expanded = await checkTeacher();
    expect(prior.snapshot).toMatchObject({
      allowed: true,
      affiliations: [{ classroomId: f.classroomId }],
    });
    expect(expanded.snapshot).toEqual(prior.snapshot);
    const start = performance.now();
    const roster = await f.service.avatarHonors(f.source, f.classroomId);
    expect(roster.seats).toBeDefined();
    console.log(
      'games-teacher',
      JSON.stringify({
        beforeMs: prior.ms,
        extraClasses: 240,
        afterMs: expanded.ms,
        honorsMs: Math.round(performance.now() - start),
      }),
    );
  }, 120000);
}
