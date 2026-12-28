import { ChessNetworkService } from '../../contexts/games/application/chess-network';
import { CheckersNetworkService } from '../../contexts/games/application/checkers-network';
import { latencyProbe } from './latency-probe';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { planMigrations } from '../../tools/migrate.mjs';
import { applyIsolatedTestPlan } from '../migration/isolated-postgres-plan';
import { chessNetworkStorageContract } from './storage-contract';

const enabled =
  process.env['CI'] === 'true' &&
  !!process.env['TEST_DATABASE_URL'] &&
  !!process.env['APP_TEST_DATABASE_URL'];
describe.skipIf(!enabled)(
  'Chess network isolated real PostgreSQL, asalab_app and concurrent commands',
  () => {
    const name = `asa_chess_network_${randomUUID().replaceAll('-', '')}_test`;
    let owner: pg.Pool;
    let admin: pg.Pool;
    let pool: pg.Pool;
    let created = false;
    beforeAll(async () => {
      const source = new URL(process.env['TEST_DATABASE_URL']!);
      const runtime = new URL(process.env['APP_TEST_DATABASE_URL']!);
      if (
        !source.pathname.endsWith('_test') ||
        source.host !== runtime.host ||
        source.pathname !== runtime.pathname ||
        !/^asa_chess_network_[a-f0-9]{32}_test$/.test(name)
      )
        throw new Error('Isolated matching *_test URLs required');
      owner = new pg.Pool({ connectionString: source.toString(), max: 1 });
      await owner.query(`CREATE DATABASE "${name}"`);
      created = true;
      source.pathname = runtime.pathname = '/' + name;
      admin = new pg.Pool({ connectionString: source.toString(), max: 3 });
      const client = await admin.connect();
      try {
        await applyIsolatedTestPlan(client, planMigrations());
      } finally {
        client.release();
      }
      pool = new pg.Pool({ connectionString: runtime.toString(), max: 6 });
      expect((await pool.query('SELECT current_user role')).rows[0]?.role).toBe('asalab_app');
    }, 120000);
    afterAll(async () => {
      await Promise.all([admin?.end(), pool?.end()]);
      try {
        if (created) await owner.query(`DROP DATABASE "${name}"`);
      } finally {
        await owner?.end();
      }
    });
    const fixture = chessNetworkStorageContract(() => ({ admin, pool }));
    latencyProbe(fixture, () => pool, true);
    it('replays a memory answer once across two independent checkouts', async () => {
      const f = await fixture();
      const pupil = await f.seat('Memory race');
      await f.service.policy(
        f.source,
        f.classroomId,
        { enabled: true, scope: 'classroom', expectedVersion: 0 },
        randomUUID(),
      );
      // Separate capacity objects model two API workers. Do not rely on the
      // in-process same-session queue to serialize the receipt or the score.
      const other = new ChessNetworkService({
        connect: pool.connect.bind(pool),
      } as unknown as pg.Pool);
      const start = (await f.service.memory(pupil.source, 'classroom')) as {
        token: string;
        number: string;
      };
      const answer = (service: ChessNetworkService) =>
        service.memory(pupil.source, 'classroom', start.token, start.number);
      const [first, replay] = await Promise.all([answer(f.service), answer(other)]);
      expect(first).toMatchObject({
        correct: true,
        score: 3,
        best: 3,
        next: { token: expect.any(String) },
      });
      expect(replay).toEqual(first);
      const player = (await f.service.access(pupil.source)).player.playerId;
      expect(
        (await admin.query('SELECT points FROM games.memory_scores WHERE player_id=$1', [player]))
          .rows,
      ).toEqual([{ points: 3 }]);
    }, 30_000);

    it('authenticates each pupil afresh across queued paired inboxes on a shared checkout', async () => {
      const f = await fixture();
      await f.service.policy(
        f.source,
        f.classroomId,
        { enabled: true, scope: 'classroom', expectedVersion: 0 },
        randomUUID(),
      );
      const pupils = [];
      // Two background slots. Cross both the regular four-transaction
      // rotation and the extended handoff limit, keeping every actor distinct.
      for (let index = 0; index < 26; index++) {
        const { source } = await f.seat('Pupil ' + index);
        pupils.push({ source, id: (await f.service.access(source)).player.playerId });
      }
      const seen = new Set(pupils.map(({ id }) => id));
      expect(seen.size).toBe(pupils.length);
      const chess = new ChessNetworkService(pool);
      const checkers = new CheckersNetworkService(pool);
      const observe = vi.fn();
      await Promise.all(
        pupils.map(async ({ source, id }, index) => {
          const actor = { ...source, observe };
          const results = await Promise.all([
            chess.notifications(actor, index % 2 === 0),
            checkers.notifications(actor, index % 2 !== 0),
          ]);
          for (const result of results)
            expect(result).toMatchObject({ playerId: id, incoming: [] });
        }),
      );
      expect(observe).toHaveBeenCalledTimes(pupils.length * 2);
      expect(observe.mock.calls.filter(([event]) => event.shared)).toHaveLength(pupils.length);
      expect(
        observe.mock.calls.every(
          ([event]) =>
            event.reason === 'ok' &&
            event.queries === 3 &&
            typeof event.times.sqlCommit === 'number' &&
            event.times.commit === undefined,
        ),
      ).toBe(true);
      const transactions = observe.mock.calls.filter(([event]) => !event.shared);
      const checkouts = transactions.filter(([event]) => !event.reusedCheckout).length;
      expect(checkouts).toBeGreaterThanOrEqual(Math.ceil(pupils.length / 12));
      expect(checkouts).toBeLessThan(pupils.length);
      expect(pool.waitingCount).toBe(0);
    }, 60000);
    it('shares a cold award snapshot only within one authorized classroom', async () => {
      const f = await fixture();
      const rooms = [f.classroomId, await f.classroom('Another room')];
      const players: Array<{
        id: string;
        room: string;
        source: Awaited<ReturnType<typeof f.seat>>['source'];
      }> = [];
      for (const room of rooms) {
        await f.service.policy(
          f.source,
          room,
          { enabled: true, scope: 'classroom', expectedVersion: 0 },
          randomUUID(),
        );
        for (const label of ['First', 'Second']) {
          const pupil = await f.seat(label, room);
          const id = (await f.service.access(pupil.source)).player.playerId;
          await admin.query(
            `INSERT INTO games.schulte_times(player_id,size,elapsed,circle,affiliations)
             VALUES($1,5,17000,'classroom',jsonb_build_array(jsonb_build_object('classroomId',$2::uuid)))`,
            [id, room],
          );
          players.push({ id, room, source: pupil.source });
        }
      }
      const snapshots = () =>
        admin.query<{ circle_key: string; ids: string[]; version: string }>(
          `SELECT circle_key,ARRAY(SELECT jsonb_object_keys(medals) ORDER BY 1) ids,xmin::text AS version
         FROM games.award_snapshots WHERE circle_key=ANY($1) ORDER BY circle_key`,
          [rooms.map((r) => 'classroom:' + r)],
        );
      const read = () => Promise.all(players.map((p) => f.service.avatarHonors(p.source)));
      for (const result of await read()) expect(result.self).toContain('schulte');
      const first = await snapshots();
      expect(first.rows).toHaveLength(2);
      for (const row of first.rows)
        expect(row.ids).toEqual(
          players
            .filter((p) => 'classroom:' + p.room === row.circle_key)
            .map((p) => p.id)
            .sort(),
        );
      await read();
      expect((await snapshots()).rows).toEqual(first.rows);
    }, 60000);
    it('identifies an actual source lock timeout during authentication and recovers after rollback', async () => {
      const f = await fixture();
      const lock = await admin.connect();
      const observe = vi.fn();
      try {
        await lock.query('BEGIN');
        await lock.query('SELECT games.authenticate($1,$2)', [f.source.kind, f.source.sessionHash]);
        const timeout = expect(
          f.service.notifications({ ...f.source, observe }),
        ).rejects.toMatchObject({
          status: 503,
          reason: 'lock_timeout',
        });
        // Only in the isolated database. Observe the actual lock wait separately
        // from the duration of the entire authentication query. Never log PIDs.
        await new Promise((resolve) => setTimeout(resolve, 750));
        const { rows } = await lock.query(`
          SELECT max(extract(epoch FROM (clock_timestamp()-l.waitstart))*1000)::int AS ms
          FROM pg_locks l
          WHERE NOT l.granted AND pg_backend_pid()=ANY(pg_blocking_pids(l.pid))
        `);
        await timeout;
        console.log(
          'games-lock',
          JSON.stringify({
            observedWaitMs: rows[0]?.ms,
            authMs: observe.mock.calls[0]?.[0].times.auth,
          }),
        );
        expect(observe).toHaveBeenCalledWith(
          expect.objectContaining({ reason: 'lock_timeout', phase: 'auth' }),
        );
      } finally {
        await lock.query('ROLLBACK');
        lock.release();
      }
      expect(await f.service.notifications(f.source)).toHaveProperty('incoming');
    }, 15000);
    it('concurrent directed accepts admit only one live duel for the recipient', async () => {
      const f = await fixture();
      const a = await f.seat('Direct A');
      const b = await f.seat('Direct B');
      const c = await f.seat('Direct C');
      await f.service.policy(
        f.source,
        f.classroomId,
        { enabled: true, scope: 'classroom', expectedVersion: 0 },
        randomUUID(),
      );
      for (const seat of [a, b, c]) await f.service.lobby(seat.source, 'classroom');
      const bid = (await f.service.access(b.source)).player.playerId;
      const input = {
        scope: 'classroom' as const,
        initialMs: 600000,
        incrementMs: 0,
        colorPreference: 'white' as const,
      };
      const first = await f.service.challenge(a.source, randomUUID(), bid, input);
      const second = await f.service.challenge(c.source, randomUUID(), bid, input);
      const results = await Promise.allSettled([
        f.service.accept(b.source, randomUUID(), first.invite!.code),
        f.service.accept(b.source, randomUUID(), second.invite!.code),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
      expect(
        (await f.service.history(b.source)).matches.filter((m) => m.status === 'active'),
      ).toHaveLength(1);
    }, 30000);
    it('concurrent invite redemption creates one match; competing moves do not overwrite', async () => {
      const f = await fixture();
      const a = await f.seat('A');
      const b = await f.seat('B');
      const c = await f.seat('C');
      await f.service.policy(
        f.source,
        f.classroomId,
        {
          enabled: true,
          scope: 'classroom',
          expectedVersion: 0,
        },
        randomUUID(),
      );
      const invite = await f.service.create(a.source, randomUUID(), {
        scope: 'classroom',
        initialMs: 600000,
        incrementMs: 0,
        colorPreference: 'white',
      });
      const accepted = await Promise.allSettled([
        f.service.accept(b.source, randomUUID(), invite.invite!.code),
        f.service.accept(c.source, randomUUID(), invite.invite!.pin!),
      ]);
      expect(accepted.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const game = accepted.find(
        (result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof f.service.accept>>> =>
          result.status === 'fulfilled',
      )!.value.match!;
      const moves = await Promise.allSettled([
        f.service.action(a.source, randomUUID(), game.id, game.version, 'move', 'e2e4'),
        f.service.action(a.source, randomUUID(), game.id, game.version, 'move', 'd2d4'),
      ]);
      expect(moves.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect((await f.service.getMatch(a.source, game.id)).match.moves).toHaveLength(1);
      expect(
        (
          await admin.query(
            'SELECT count(*)::int n FROM games.chess_participants WHERE match_id=$1',
            [game.id],
          )
        ).rows[0]?.n,
      ).toBe(2);
    }, 60000);
    it('FORCE RLS and narrow grants deny raw private tables and absent Games context', async () => {
      await expect(pool.query('SELECT * FROM games.player_sources')).rejects.toThrow(
        /permission denied/,
      );
      expect((await pool.query("SELECT games.chess_read('history') data")).rows[0]?.data).toEqual({
        error: 'UNAUTHORIZED',
      });
      const protectedTables = await admin.query(
        "SELECT count(*)::int n FROM pg_class t JOIN pg_namespace s ON s.oid=t.relnamespace WHERE s.nspname='games' AND t.relkind='r' AND NOT(t.relrowsecurity AND t.relforcerowsecurity)",
      );
      expect(protectedTables.rows[0]?.n).toBe(0);
    });
  },
);
