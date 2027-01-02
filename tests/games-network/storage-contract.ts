import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { expect, it } from 'vitest';
import { hashSessionToken } from '../../contexts/identity/dist/index.js';
import { ChessNetworkService } from '../../contexts/games/application/chess-network';
import { platformStandingsContract } from './standings-contract';
import { PgChessNetworkRepository } from '../../contexts/games/infrastructure/pg-chess-network';
import { seedTeacher } from '../portal/helpers';
export interface NetworkSql {
  query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}
export function chessNetworkStorageContract(clients: () => { admin: NetworkSql; pool: pg.Pool }) {
  async function fixture() {
    const { admin, pool } = clients();
    const teacher = await seedTeacher(admin as pg.Pool, `network-${randomUUID().slice(0, 8)}`);
    const identity = (
      await admin.query(
        'SELECT account_id,principal_id FROM legacy_user_account_links WHERE user_id=$1',
        [teacher.teacherId],
      )
    ).rows[0]!;
    async function classroom(title = 'Network class') {
      const classroomId = randomUUID();
      await admin.query(
        'INSERT INTO classrooms(id,tenant_id,school_id,academic_period_id,title,created_by) VALUES($1,$2,$3,$4,$5,$6)',
        [
          classroomId,
          teacher.tenantId,
          teacher.schoolId,
          teacher.periodId,
          title,
          teacher.teacherId,
        ],
      );
      await admin.query(
        "INSERT INTO classroom_memberships(tenant_id,classroom_id,user_id,account_id,member_role) VALUES($1,$2,$3,$4,'owner')",
        [teacher.tenantId, classroomId, teacher.teacherId, identity['account_id']],
      );
      return classroomId;
    }
    const classroomId = await classroom();
    async function seat(label: string, classId = classroomId) {
      const id = (
        await admin.query('SELECT id FROM classroom_management_add_seat($1,$2,$3,$4,true)', [
          identity['account_id'],
          classId,
          label,
          randomUUID().slice(0, 8),
        ])
      ).rows[0]!['id'] as string;
      await admin.query("UPDATE classroom_student_seats SET status='active' WHERE id=$1", [id]);
      const hash = hashSessionToken(randomUUID().repeat(2));
      await admin.query(
        'INSERT INTO classroom_seat_credentials(seat_id,credential_hash,version,last_request_id,issued_by_account_id) VALUES($1,$2,1,$3,$4)',
        [id, hash, randomUUID(), identity['account_id']],
      );
      await admin.query(
        "INSERT INTO classroom_student_sessions(seat_id,token_hash,expires_at,credential_version) VALUES($1,$2,now()+interval '1 hour',1)",
        [id, hash],
      );
      return { id, source: { kind: 'student_seat' as const, sessionHash: hash } };
    }
    const hash = hashSessionToken(randomUUID().repeat(2));
    await admin.query('SELECT auth_create_session($1,$2,$3,1)', [
      teacher.tenantId,
      teacher.teacherId,
      hash,
    ]);
    const source = { kind: 'account' as const, sessionHash: hash };
    const service = new ChessNetworkService(pool);
    return { teacher, identity, classroomId, classroom, seat, source, service, admin };
  }
  it('awards only mutually visible games and promotes the next pupil when access changes', async () => {
    const f = await fixture();
    const a = await f.seat('Checkers only');
    const b = await f.seat('Both games');
    const c = await f.seat('Third');
    const d = await f.seat('Fourth');
    await f.service.policy(
      f.source,
      f.classroomId,
      { enabled: true, scope: 'classroom', expectedVersion: 0 },
      randomUUID(),
    );
    const players = [];
    for (const seat of [a, b, c, d])
      players.push((await f.service.access(seat.source)).player.playerId);
    await f.admin.query(
      `INSERT INTO games.bot_wins(player_id,game,fingerprint,opponent,points,affiliations,circles)
       SELECT id,g,'visible-'||g,'test',(5-n)::int,
         jsonb_build_array(jsonb_build_object('classroomId',$2::text)),ARRAY['classroom']
       FROM unnest($1::uuid[]) WITH ORDINALITY AS p(id,n)
       CROSS JOIN unnest(ARRAY['chess','checkers']) g`,
      [players, f.classroomId],
    );
    // Prime the shared snapshot before changing the discipline mask.
    expect((await f.service.avatarHonors(a.source)).self.sort()).toEqual(['checkers', 'chess']);
    const set = async (version: number, game: string, seat?: string) => {
      const settings = seat
        ? { override: 'allow' }
        : {
            mode: 'allow',
            threshold: null,
            gameRules: { [game]: { mode: 'deny', threshold: null } },
          };
      const result = await f.admin.query(
        'SELECT classroom_games_policy_write($1,$2,$3,$4,$5,$6::jsonb) data',
        [
          f.identity['principal_id'],
          f.teacher.tenantId,
          f.classroomId,
          seat ?? null,
          seat ? 'seat' : 'class',
          JSON.stringify({ ...settings, expectedVersion: version }),
        ],
      );
      expect(result.rows[0]!['data']).toMatchObject({ version: version + 1 });
    };
    await set(0, 'chess');
    for (const [i, pupil] of [b, c, d].entries()) await set(i + 1, 'chess', pupil.id);
    expect((await f.service.avatarHonors(a.source)).self).toEqual(['checkers']);
    const roster = await f.service.avatarHonors(f.source, f.classroomId);
    expect(roster.seats[a.id]).toEqual(['checkers']);
    expect(roster.seats[d.id]?.sort()).toEqual(['checkers-10', 'chess']);
    const board = await f.service.champions(a.source, 'checkers-bots', 'classroom');
    expect(board.self).toMatchObject({ rank: 1, honors: ['checkers'] });
    expect(board.leaders[1]).toMatchObject({ rank: 2, honors: ['checkers'] });
    expect(board.leaders[3]).toMatchObject({ rank: 4, honors: ['checkers-10'] });
    expect((await f.service.avatarHonors(b.source)).self.sort()).toEqual(['checkers', 'chess']);
    // The same leader is visible to both, but the first pupil cannot
    // see chess awards on another discipline's board.
    await f.service.policy(
      f.source,
      f.classroomId,
      { enabled: true, scope: 'platform', expectedVersion: 1 },
      randomUUID(),
    );
    await f.admin.query(
      "UPDATE games.bot_wins SET circles=ARRAY['classroom','platform'] WHERE player_id=ANY($1::uuid[])",
      [players],
    );
    const readPlatform = (seat: typeof a) =>
      f.service.champions(seat.source, 'checkers-bots', 'platform');
    const [restricted, full] = await Promise.all([readPlatform(a), readPlatform(b)]);
    expect(restricted).toEqual(await readPlatform(a));
    expect(full).toEqual(await readPlatform(b));
    expect(restricted.leaders[1]!.honors).toEqual(['checkers']);
    expect(full.leaders[1]!.honors).toContain('chess');
    await f.service.policy(
      f.source,
      f.classroomId,
      { enabled: true, scope: 'classroom', expectedVersion: 2 },
      randomUUID(),
    );
    await set(4, 'checkers');
    expect((await f.service.avatarHonors(a.source)).self).toEqual(['chess']);
    expect((await f.service.avatarHonors(f.source, f.classroomId)).seats[a.id]).toEqual(['chess']);
  }, 60_000);

  it('keeps game-specific rules, scores and network scopes independent across all four games', async () => {
    const f = await fixture();
    const a = await f.seat('Several games');
    const write = async (version: number, gameRules: unknown) => {
      const row = await f.admin.query(
        "SELECT classroom_games_policy_write($1,$2,$3,NULL,'class',$4::jsonb) data",
        [
          f.identity['principal_id'],
          f.teacher.tenantId,
          f.classroomId,
          JSON.stringify({ mode: 'allow', threshold: null, expectedVersion: version, gameRules }),
        ],
      );
      return row.rows[0]!['data'];
    };
    const locked = { mode: 'deny', threshold: null };
    const byRating = { mode: 'rating_threshold', threshold: 100 };
    for (const invalid of [
      { other: locked },
      { memory: { ...locked, unknown: true } },
      { memory: { ...byRating, threshold: 101 } },
      { memory: { ...byRating, threshold: '90' } },
    ]) {
      expect(await write(0, invalid)).toMatchObject({ error: 'invalid_policy' });
    }
    const rules = { chess: locked, schulte: byRating };
    expect(await write(0, rules)).toMatchObject({ version: 1, gameRules: rules });
    expect(await write(0, {})).toMatchObject({ error: 'version_conflict' });
    await f.service.policy(
      f.source,
      f.classroomId,
      { enabled: true, scope: 'classroom', expectedVersion: 0 },
      randomUUID(),
    );
    const checkers = () =>
      new PgChessNetworkRepository(clients().pool).transaction(a.source, (tx) =>
        tx.query("SELECT games.checkers_read('access') data"),
      );
    expect((await f.service.access(a.source)).allowed).toBe(false);
    expect(await checkers()).toMatchObject({ access: { allowed: true } });
    expect(await f.service.trainingAccess(a.source, 'memory')).toEqual({
      allowed: true,
      scopes: ['classroom'],
    });
    expect(await f.service.trainingAccess(a.source, 'schulte')).toEqual({
      allowed: false,
      scopes: [],
    });
    await expect(f.service.schulte(a.source, 'classroom')).rejects.toMatchObject({
      code: 'POLICY_DENIED',
    });
    await expect(f.service.memory(a.source, 'platform')).rejects.toMatchObject({
      code: 'POLICY_DENIED',
    });
    await expect(f.service.memory(a.source, 'classroom')).resolves.toMatchObject({
      token: expect.any(String),
    });
    await expect(f.service.champions(a.source, 'memory', 'classroom')).resolves.toMatchObject({
      self: expect.any(Object),
    });
    const reversed = { checkers: locked, memory: locked };
    expect(await write(1, reversed)).toMatchObject({ version: 2, gameRules: reversed });
    expect(await checkers()).toMatchObject({ access: { allowed: false } });
    expect((await f.service.access(a.source)).allowed).toBe(true);
    await expect(f.service.memory(a.source, 'classroom')).rejects.toMatchObject({
      code: 'POLICY_DENIED',
    });
    await expect(f.service.champions(a.source, 'memory', 'classroom')).rejects.toMatchObject({
      code: 'POLICY_DENIED',
    });
    await expect(f.service.schulte(a.source, 'classroom')).resolves.toMatchObject({
      token: expect.any(String),
    });
    await f.admin.query('UPDATE classrooms SET safe_mode_default=true WHERE id=$1', [
      f.classroomId,
    ]);
    await f.admin.query('UPDATE classrooms SET safe_mode_default=false WHERE id=$1', [
      f.classroomId,
    ]);
    expect(await checkers()).toMatchObject({ access: { allowed: false } });
    await f.admin.query('UPDATE classroom_student_seats SET safe_mode=false WHERE id=$1', [a.id]);
    expect(await checkers()).toMatchObject({ access: { allowed: true } });
    expect(await f.service.trainingAccess(a.source, 'memory')).toEqual({
      allowed: true,
      scopes: ['classroom'],
    });
    await f.admin.query("SELECT classroom_games_policy_write($1,$2,$3,$4,'seat',$5::jsonb)", [
      f.identity['principal_id'],
      f.teacher.tenantId,
      f.classroomId,
      a.id,
      JSON.stringify({ override: 'deny', expectedVersion: 2 }),
    ]);
    expect(await f.service.trainingAccess(a.source, 'memory')).toEqual({
      allowed: false,
      scopes: [],
    });
  }, 60_000);

  it('restricts the game query plan and budgets to each transaction, including rollback', async () => {
    const f = await fixture();
    const connection = await clients().pool.connect();
    const scopedPool = {
      connect: async () => ({
        query: connection.query.bind(connection),
        release: () => undefined,
      }),
    } as unknown as pg.Pool;
    const repository = new PgChessNetworkRepository(scopedPool);
    const statement =
      "SELECT jsonb_build_array(current_setting('jit'), current_setting('lock_timeout'), current_setting('statement_timeout')) AS data";
    const inspect = async () => (await connection.query(statement)).rows[0].data;
    try {
      const defaults = await inspect();
      expect(await repository.transaction(f.source, (tx) => tx.query(statement))).toEqual([
        'off',
        '1s',
        '5s',
      ]);
      expect(await inspect()).toEqual(defaults);
      await expect(
        repository.ranking(f.source, async (tx) => {
          expect(await tx.query(statement)).toEqual(['off', '1s', '1500ms']);
          throw new Error('exercise rollback');
        }),
      ).rejects.toThrow('exercise rollback');
      expect(await inspect()).toEqual(defaults);
    } finally {
      connection.release();
    }
  });
  it('discovers only currently admitted online peers, binds a challenge to its recipient and serves scoped avatars', async () => {
    const f = await fixture();
    const a = await f.seat('Lobby first');
    const b = await f.seat('Lobby second');
    const c = await f.seat('Lobby third');
    const otherClass = await f.classroom('Other lobby class');
    const d = await f.seat('Other class pupil', otherClass);
    const foreign = await fixture();
    const outsider = await foreign.seat('Other school pupil');
    for (const [owner, id] of [
      [f, f.classroomId],
      [f, otherClass],
      [foreign, foreign.classroomId],
    ] as const)
      await owner.service.policy(
        owner.source,
        id,
        { enabled: true, scope: 'classroom', expectedVersion: 0 },
        randomUUID(),
      );
    await f.admin.query(
      "UPDATE classroom_student_seats SET avatar_key='asa-avatar-07' WHERE id=$1",
      [b.id],
    );
    const aid = (await f.service.access(a.source)).player.playerId;
    const bid = (await f.service.access(b.source)).player.playerId;
    const cid = (await f.service.access(c.source)).player.playerId;
    await f.service.lobby(a.source, 'classroom');
    expect((await f.service.notifications(b.source, true)).incoming).toEqual([]);
    // An empty poll must renew the same lease used by directed invitations.
    await f.admin.query(
      "UPDATE games.chess_presence SET seen_at=now()-interval '1 minute' WHERE player_id=$1",
      [bid],
    );
    expect((await f.service.notifications(b.source)).incoming).toEqual([]);
    await f.service.lobby(c.source, 'classroom');
    await f.service.lobby(d.source, 'classroom');
    await foreign.service.lobby(outsider.source, 'classroom');
    const image =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfL8AAAAASUVORK5CYII=';
    await f.admin.query(
      'UPDATE profiles SET avatar_data_url=$1,updated_at=clock_timestamp() WHERE account_id=$2',
      [image, f.identity['account_id']],
    );
    await f.service.lobby(f.source, 'classroom');
    const teacherId = (await f.service.access(f.source)).player.playerId;
    expect((await f.service.avatar(a.source, teacherId, 'classroom')).dataUrl).toBe(image);
    const room = await f.service.lobby(a.source, 'classroom');
    expect(room.players.map((p) => p.playerId).sort()).toEqual([bid, cid, teacherId].sort());
    expect(JSON.stringify(room)).not.toContain(image);
    expect(JSON.stringify(room)).not.toContain(b.id);
    expect(JSON.stringify(room)).not.toContain('Lobby second');
    expect(room.players.find((p) => p.playerId === bid)?.avatarUrl).toContain(
      `/players/${bid}/avatar?scope=classroom`,
    );
    expect(await f.service.avatar(a.source, bid, 'classroom')).toMatchObject({
      dataUrl: null,
      defaultPath: '/assets/avatars/default/avatar-07.webp',
    });
    await expect(f.service.avatar(d.source, bid, 'classroom')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(foreign.service.avatar(outsider.source, bid, 'classroom')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(f.service.lobby(a.source, 'school')).rejects.toMatchObject({
      code: 'POLICY_DENIED',
    });
    const input = {
      scope: 'classroom' as const,
      initialMs: 600000,
      incrementMs: 0,
      colorPreference: 'white' as const,
    };
    const key = randomUUID();
    const sent = await f.service.challenge(a.source, key, bid, input);
    expect(sent.invite?.direct).toBe(true);
    expect(sent.invite?.pin).toBeUndefined();
    expect((await f.service.challenge(a.source, key, bid, input)).invite?.id).toBe(sent.invite!.id);
    expect((await f.service.lobby(b.source, 'classroom')).incoming).toHaveLength(1);
    expect((await f.service.notifications(b.source)).incoming.map((i) => i.id)).toEqual([
      sent.invite!.id,
    ]);
    expect((await f.service.notifications(b.source, true)).incoming).toMatchObject([
      {
        id: sent.invite!.id,
        card: {
          invite: { code: sent.invite!.code, direct: true },
          from: { playerId: expect.any(String) },
        },
      },
    ]);
    expect((await f.service.notifications(c.source, true)).incoming).toEqual([]);
    expect(JSON.stringify(await f.service.notifications(b.source))).not.toContain(
      sent.invite!.code,
    );
    expect((await f.service.notifications(c.source)).incoming).toEqual([]);
    expect((await f.service.lobby(c.source, 'classroom')).incoming).toHaveLength(0);
    await expect(f.service.accept(c.source, randomUUID(), sent.invite!.code)).rejects.toMatchObject(
      { code: 'NOT_FOUND' },
    );
    const declined = randomUUID();
    expect(
      (await f.service.decline(b.source, declined, sent.invite!.id, sent.invite!.version)).replayed,
    ).toBe(false);
    expect(
      (await f.service.decline(b.source, declined, sent.invite!.id, sent.invite!.version)).replayed,
    ).toBe(true);
    expect((await f.service.notifications(b.source)).incoming).toEqual([]);
    const second = await f.service.challenge(a.source, randomUUID(), bid, input);
    const game = (await f.service.accept(b.source, randomUUID(), second.invite!.code)).match!;
    expect(game.status).toBe('active');
    expect(await f.service.matchHonors(a.source, 'chess', game.id)).toEqual({
      white: [],
      black: [],
    });
    const contestants = [teacherId, cid, bid, aid];
    await f.admin.query(
      `INSERT INTO games.bot_wins(player_id,game,fingerprint,opponent,points,affiliations,circles)
       SELECT id,'chess','top-ten','test',(5-n)::int,
         jsonb_build_array(jsonb_build_object('classroomId',$2::text)),ARRAY['classroom']
       FROM unnest($1::uuid[]) WITH ORDINALITY AS p(id,n)`,
      [contestants, f.classroomId],
    );
    expect(await f.service.matchHonors(b.source, 'chess', game.id)).toEqual({
      white: ['chess-10'],
      black: ['chess'],
    });
    await f.admin.query(
      "DELETE FROM games.bot_wins WHERE player_id=ANY($1::uuid[]) AND fingerprint='top-ten'",
      [contestants],
    );
    await expect(f.service.matchHonors(c.source, 'chess', game.id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await f.admin.query(
      "UPDATE games.chess_presence SET seen_at=clock_timestamp()-interval '1 minute' WHERE player_id=$1",
      [bid],
    );
    expect(await f.service.avatar(a.source, bid, 'classroom')).toMatchObject({
      defaultPath: '/assets/avatars/default/avatar-07.webp',
    });
    await expect(f.service.avatar(c.source, bid, 'classroom')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect((await f.service.lobby(a.source, 'classroom')).available).toBe(false);
    await expect(f.service.challenge(a.source, randomUUID(), cid, input)).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
    expect(
      (await f.service.lobby(c.source, 'classroom')).players.map((p) => p.playerId),
    ).not.toContain(aid);
    let version = game.version;
    for (const [source, move] of [
      [a.source, 'f2f3'],
      [b.source, 'e7e5'],
      [a.source, 'g2g4'],
      [b.source, 'd8h4'],
    ] as const) {
      const result = (await f.service.action(source, randomUUID(), game.id, version, 'move', move))
        .match!;
      version = result.version;
    }
    expect((await f.service.getMatch(a.source, game.id)).match).toMatchObject({
      status: 'finished',
      result: '0-1',
      termination: 'checkmate',
    });
    expect((await f.service.getMatch(b.source, game.id)).match.result).toBe('0-1');
    expect(await f.service.champions(b.source, 'chess', 'classroom')).toMatchObject({
      leaders: [
        { alias: (await f.service.access(b.source)).player.displayAlias, score: 1, me: true },
      ],
    });
    const roster = await f.service.avatarHonors(f.source, f.classroomId);
    expect(roster.seats[b.id]).toContain('chess');
    expect((await f.service.avatarHonors(b.source)).self).toContain('chess');
    expect((await f.service.avatarHonors(f.source, otherClass)).seats[b.id]).toBeUndefined();
    await expect(f.service.avatarHonors(outsider.source, f.classroomId)).rejects.toMatchObject({
      code: 'POLICY_DENIED',
    });
    await expect(f.service.avatarHonors(a.source, f.classroomId)).rejects.toMatchObject({
      code: 'POLICY_DENIED',
    });
    expect(
      await f.service.champions(f.source, 'chess', 'classroom', 5, 30, otherClass),
    ).toMatchObject({ leaders: [], room: otherClass });
    expect(
      await f.service.champions(f.source, 'chess', 'classroom', 5, 30, f.classroomId),
    ).toMatchObject({ leaders: [{ score: 1 }], room: f.classroomId });
    await expect(
      f.service.champions(f.source, 'chess', 'classroom', 5, 30, foreign.classroomId),
    ).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    expect(await foreign.service.champions(outsider.source, 'chess', 'classroom')).toMatchObject({
      leaders: [],
    });
    await expect(f.service.champions(a.source, 'chess', 'platform')).rejects.toMatchObject({
      code: 'POLICY_DENIED',
    });
    const policy = await f.service.namePolicy(f.source, f.classroomId);
    expect(policy).toEqual({ enabled: false, version: 0 });
    await expect(f.service.namePolicy(a.source, f.classroomId, true, 0)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(f.service.renamePlayer(b.source, 'chess', 'Гроссмейстер')).rejects.toMatchObject({
      code: 'POLICY_DENIED',
    });
    expect(await f.service.namePolicy(f.source, f.classroomId, true, 0)).toEqual({
      enabled: true,
      version: 1,
    });
    await f.service.renamePlayer(b.source, 'chess', 'Гроссмейстер');
    const named = await f.service.champions(a.source, 'chess', 'classroom', 5, 7);
    expect(named).toMatchObject({
      leaders: [
        {
          alias: 'Гроссмейстер',
          honors: ['chess'],
          rank: 1,
          games: 1,
          avatar: '/assets/avatars/default/avatar-07.webp',
        },
      ],
      self: { editable: true, games: 1, wins: 0 },
    });
    expect(JSON.stringify(named)).not.toContain(b.id);
    expect(JSON.stringify(named)).not.toContain(bid);
    expect((await f.service.access(b.source)).player.displayAlias).toBe('Гроссмейстер');
    expect(await f.service.champions(b.source, 'schulte', 'classroom')).toMatchObject({
      self: { custom: false },
    });
    await f.service.namePolicy(f.source, f.classroomId, false, 1);
    expect((await f.service.access(b.source)).player.displayAlias).not.toBe('Гроссмейстер');
    expect(await f.service.champions(b.source, 'chess', 'classroom')).toMatchObject({
      self: { editable: false, rank: 1, avatarOnly: true },
    });
    const attempt = async () => {
      const round = (await f.service.schulte(a.source, 'classroom')) as {
        token: string;
        board: number[];
      };
      expect(new Set(round.board).size).toBe(25);
      await f.admin.query(
        "UPDATE games.schulte_attempts SET started=started-interval '17 seconds' WHERE token=$1",
        [round.token],
      );
      return {
        token: round.token,
        steps: Array.from({ length: 25 }, (_, i) => round.board.indexOf(i + 1)),
      };
    };
    const bad = await attempt();
    expect(await f.service.schulte(a.source, 'classroom', bad.token, bad.steps.reverse())).toEqual({
      ranked: false,
    });
    const good = await attempt();
    expect(await f.service.schulte(b.source, 'classroom', good.token, good.steps)).toEqual({
      ranked: false,
    });
    await f.admin.query(
      "UPDATE games.schulte_attempts SET started=started-interval '2 hours' WHERE token=$1",
      [good.token],
    );
    await attempt(); // A second tab or a new round must not invalidate an offline finish.
    const replay = () => f.service.schulte(a.source, 'classroom', good.token, good.steps, 5, 16000);
    await expect(
      f.service.schulte(a.source, 'classroom', good.token, good.steps, 5, 16000, 'account:other'),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    const [first, duplicate] = await Promise.all([replay(), replay()]);
    expect(first).toMatchObject({ ranked: true, elapsed: expect.any(Number) });
    expect(duplicate).toEqual(first);
    expect(await replay()).toEqual(first);
    expect(
      await f.service.schulte(
        a.source,
        'classroom',
        good.token,
        [...good.steps].reverse(),
        5,
        16000,
      ),
    ).toEqual({ ranked: false });
    expect(await f.service.schulte(a.source, 'classroom', good.token, good.steps, 5, 9000)).toEqual(
      { ranked: false },
    );
    const rows = await f.admin.query(
      'SELECT elapsed,local_ms FROM games.schulte_times WHERE player_id=$1',
      [aid],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]!['local_ms']).toBe(16000);
    expect(rows.rows[0]!['elapsed']).toBeGreaterThan(7200000);
    expect(await f.service.champions(b.source, 'schulte', 'classroom')).toMatchObject({
      leaders: [
        {
          me: false,
          alias: (await f.service.access(a.source)).player.displayAlias,
          honors: ['schulte'],
          score: expect.any(Number),
        },
      ],
    });
    await f.admin.query(
      "UPDATE games.schulte_times SET played_at=now()-interval '31 days' WHERE player_id=$1",
      [aid],
    );
    expect(await f.service.champions(a.source, 'schulte', 'classroom')).toMatchObject({
      leaders: [],
      self: { honors: [] },
      personal: expect.any(Number),
      recent: null,
    });
    expect(await f.service.champions(a.source, 'schulte', 'classroom', 4)).toMatchObject({
      leaders: [],
      personal: null,
    });
    await f.admin.query(
      "UPDATE games.chess_presence SET seen_at=clock_timestamp()-interval '1 minute' WHERE player_id=$1",
      [bid],
    );
    expect(
      (await f.service.lobby(a.source, 'classroom')).players.map((p) => p.playerId),
    ).not.toContain(bid);
    await f.service.lobby(b.source, 'classroom');
    const pending = await f.service.challenge(a.source, randomUUID(), bid, input);
    await f.service.policy(
      f.source,
      f.classroomId,
      { enabled: false, scope: 'classroom', expectedVersion: 1 },
      randomUUID(),
    );
    await expect(f.service.lobby(a.source, 'classroom')).rejects.toMatchObject({
      code: 'POLICY_DENIED',
    });
    expect((await f.service.notifications(b.source)).incoming).toEqual([]);
    await expect(f.service.avatar(c.source, bid, 'classroom')).rejects.toMatchObject({
      code: 'POLICY_DENIED',
    });
    await f.service.policy(
      f.source,
      f.classroomId,
      { enabled: true, scope: 'classroom', expectedVersion: 2 },
      randomUUID(),
    );
    await expect(
      f.service.accept(b.source, randomUUID(), pending.invite!.code),
    ).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    expect((await f.service.lobby(b.source, 'classroom')).incoming).toHaveLength(0);
    await f.service.lobby(a.source, 'classroom');
    expect((await f.service.getInvite(a.source, pending.invite!.code)).invite.status).toBe(
      'cancelled',
    );
    expect((await f.service.challenge(a.source, randomUUID(), bid, input)).invite?.status).toBe(
      'open',
    );
  }, 60000);

  it('online circles include classmates, then school peers, then platform peers without widening either pupil policy', async () => {
    const f = await fixture();
    const foreign = await fixture();
    const otherClass = await f.classroom('Online second class');
    const a = await f.seat('Circle A');
    const b = await f.seat('Circle B');
    const d = await f.seat('School D', otherClass);
    const e = await foreign.seat('Platform E');
    for (const [owner, id] of [
      [f, f.classroomId],
      [f, otherClass],
      [foreign, foreign.classroomId],
    ] as const)
      await owner.service.policy(
        owner.source,
        id,
        { enabled: true, scope: 'platform', expectedVersion: 0 },
        randomUUID(),
      );
    const ids: string[] = [];
    for (const student of [a, b, d])
      ids.push((await f.service.access(student.source)).player.playerId);
    const eid = (await foreign.service.access(e.source)).player.playerId;
    for (const student of [a, b, d]) await f.service.lobby(student.source, 'classroom');
    await foreign.service.lobby(e.source, 'platform');
    expect((await f.service.lobby(a.source, 'classroom')).players.map((p) => p.playerId)).toContain(
      ids[1],
    );
    expect(
      (await f.service.lobby(a.source, 'classroom')).players.map((p) => p.playerId),
    ).not.toContain(ids[2]);
    expect((await f.service.lobby(a.source, 'school')).players.map((p) => p.playerId)).toEqual(
      expect.arrayContaining([ids[1], ids[2]]),
    );
    expect(
      (await f.service.lobby(a.source, 'school')).players.map((p) => p.playerId),
    ).not.toContain(eid);
    expect((await f.service.lobby(a.source, 'platform')).players.map((p) => p.playerId)).toContain(
      eid,
    );
    const input = {
      scope: 'classroom' as 'classroom' | 'school' | 'platform',
      initialMs: 600000,
      incrementMs: 0,
      colorPreference: 'white' as const,
    };
    await expect(f.service.challenge(a.source, randomUUID(), ids[2]!, input)).rejects.toMatchObject(
      { code: 'NOT_FOUND' },
    );
    const school = await f.service.challenge(a.source, randomUUID(), ids[2]!, {
      ...input,
      scope: 'school',
    });
    await f.service.decline(d.source, randomUUID(), school.invite!.id, school.invite!.version);
    const global = await f.service.challenge(a.source, randomUUID(), eid, {
      ...input,
      scope: 'platform',
    });
    await foreign.service.decline(
      e.source,
      randomUUID(),
      global.invite!.id,
      global.invite!.version,
    );
    await f.service.policy(
      f.source,
      otherClass,
      { enabled: true, scope: 'classroom', expectedVersion: 1 },
      randomUUID(),
    );
    await f.service.lobby(d.source, 'classroom');
    expect(
      (await f.service.lobby(a.source, 'school')).players.map((p) => p.playerId),
    ).not.toContain(ids[2]);
    await expect(
      f.service.challenge(a.source, randomUUID(), ids[2]!, { ...input, scope: 'school' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await f.service.policy(
      f.source,
      f.classroomId,
      { enabled: true, scope: 'school', expectedVersion: 1 },
      randomUUID(),
    );
    await f.service.lobby(a.source, 'school');
    await expect(f.service.lobby(a.source, 'platform')).rejects.toMatchObject({
      code: 'POLICY_DENIED',
    });
    expect(
      (await foreign.service.lobby(e.source, 'platform')).players.map((p) => p.playerId),
    ).not.toContain(ids[0]);
    await expect(foreign.service.avatar(e.source, ids[0]!, 'platform')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  }, 60000);

  it.each([7, 30])(
    'drops expired scores at the moving %i-day cutoff on a warm board',
    async (days) => {
      const f = await fixture();
      const a = await f.seat('Rank edge');
      await f.service.policy(
        f.source,
        f.classroomId,
        { enabled: true, scope: 'classroom', expectedVersion: 0 },
        randomUUID(),
      );
      const player = (await f.service.access(a.source)).player.playerId;
      const board = () => f.service.champions(a.source, 'schulte', 'classroom', 5, days);
      const bucket = 'classroom:' + f.classroomId + ':' + days;
      const history = async () =>
        (
          await f.admin.query(
            'SELECT computed_at::text stamp, totals FROM games.ranking_history WHERE bucket=$1',
            [bucket],
          )
        ).rows;
      // One timely finish, one offline receipt within the historical period and
      // one live receipt. All three are in the first minute of the rolling window.
      await f.admin.query(
        `INSERT INTO games.schulte_times(player_id,size,elapsed,circle,affiliations,played_at,recorded_at)
      SELECT $1,5,elapsed,'classroom',jsonb_build_array(jsonb_build_object('classroomId',$2::uuid)),
        played,coalesce(receipt,played)
      FROM (VALUES (18000,NULL::timestamptz),(15000,now()-interval '2 hours'),(16000,now())) s(elapsed,receipt)
      CROSS JOIN (SELECT now()-make_interval(hours=>24*$3::int)+interval '45 seconds' played) edge`,
        [player, f.classroomId, days],
      );
      expect(await board()).toMatchObject({
        leaders: [{ games: 3, score: 15000 }],
        self: { rank: 1, honors: ['schulte'] },
        recent: 15000,
      });
      const first = await history();
      // Move just the synthetic times over the cutoff instead of sleeping or
      // invalidating the snapshot. Its stable middle must be reusable unchanged.
      await f.admin.query(
        "UPDATE games.schulte_times SET played_at=played_at-interval '1 minute' WHERE player_id=$1",
        [player],
      );
      expect(await board()).toMatchObject({
        leaders: [],
        self: { games: 0, honors: [] },
        recent: null,
      });
      expect(await history()).toEqual(first);
      expect(first).toMatchObject([{ totals: [] }]);
    },
    30000,
  );
  it('reuses historical totals, merges a fresh finish once and rechecks access on warm reads', async () => {
    const f = await fixture();
    const a = await f.seat('Rank A');
    const b = await f.seat('Rank B');
    await f.service.policy(
      f.source,
      f.classroomId,
      { enabled: true, scope: 'classroom', expectedVersion: 0 },
      randomUUID(),
    );
    const player = (await f.service.access(a.source)).player.playerId;
    const insert = (seconds: number, elapsed: number) =>
      f.admin.query(
        `INSERT INTO games.schulte_times(player_id,size,elapsed,circle,affiliations,played_at,recorded_at)
      VALUES($1,5,$3,'classroom',jsonb_build_array(jsonb_build_object('classroomId',$2::uuid)),now()-interval '2 hours',now()-$4::int*interval '1 second')`,
        [player, f.classroomId, elapsed, seconds],
      );
    await insert(3600, 18000);
    const board = () => f.service.champions(b.source, 'schulte', 'classroom');
    const stamp = async () =>
      (
        await f.admin.query(
          'SELECT computed_at::text stamp,jsonb_array_length(totals) n FROM games.ranking_history WHERE bucket=$1',
          ['classroom:' + f.classroomId + ':30'],
        )
      ).rows;
    expect(await board()).toMatchObject({ leaders: [{ games: 1, score: 18000 }] });
    const first = await stamp();
    expect(first).toMatchObject([{ n: 1 }]);
    await insert(0, 14000);
    expect(await board()).toMatchObject({ leaders: [{ games: 2, score: 14000 }] });
    expect(await stamp()).toEqual(first);
    await f.admin.query(
      "UPDATE games.ranking_history SET computed_at=now()-interval '2 minutes' WHERE bucket=$1",
      ['classroom:' + f.classroomId + ':30'],
    );
    expect(await board()).toMatchObject({ leaders: [{ games: 2, score: 14000 }] });
    expect(await stamp()).not.toEqual(first);
    await f.service.policy(
      f.source,
      f.classroomId,
      { enabled: false, scope: 'classroom', expectedVersion: 1 },
      randomUUID(),
    );
    await expect(board()).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  }, 30000);
  type MemoryPrompt = { token: string; number: string };
  platformStandingsContract(fixture);

  it('issues 3 through 18 digits and binds each memory receipt to the exact admitted answer', async () => {
    const f = await fixture();
    const a = await f.seat('Memory A');
    const b = await f.seat('Memory B');
    const start = async () => (await f.service.memory(a.source, 'classroom')) as MemoryPrompt;
    const answer = async (round: MemoryPrompt, value = round.number) =>
      (await f.service.memory(a.source, 'classroom', round.token, value)) as {
        correct: boolean;
        score: number;
        best: number;
        next?: MemoryPrompt;
      };
    const policy = (enabled: boolean, expectedVersion: number) =>
      f.service.policy(
        f.source,
        f.classroomId,
        { enabled, scope: 'classroom', expectedVersion },
        randomUUID(),
      );
    await expect(start()).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    await policy(true, 0);
    const first = await start();
    expect(first).toEqual({
      token: expect.any(String),
      number: expect.stringMatching(/^[1-9]\d{2}$/),
    });
    await expect(
      f.service.memory(b.source, 'classroom', first.token, first.number),
    ).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
    await expect(
      f.service.memory(a.source, 'school', first.token, first.number),
    ).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    await expect(answer(first, '1e3')).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
    const anotherTab = await start();
    const miss = { correct: false, score: 0, best: 0 };
    expect(await answer(anotherTab, '000')).toEqual(miss);
    expect(await answer(anotherTab, '000')).toEqual(miss);
    await expect(answer(anotherTab)).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
    const [receipt, duplicate] = await Promise.all([answer(first), answer(first)]);
    expect(duplicate).toEqual(receipt);
    expect(receipt).toMatchObject({ correct: true, score: 3, best: 3 });
    await expect(answer(first, '000')).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
    let next = receipt.next!;
    for (let length = 4; length <= 18; length++) {
      expect(next.number).toMatch(/^[1-9]\d+$/);
      expect(next.number).toHaveLength(length);
      const result = await answer(next);
      expect(result).toMatchObject({ correct: true, score: length, best: length });
      if (length === 18) {
        expect(result).not.toHaveProperty('next');
        expect(await answer(next)).toEqual(result);
      } else {
        expect(result.next!.token).not.toBe(next.token);
        next = result.next!;
      }
    }
    await expect(answer(first)).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
    const repeated = await start();
    expect(await answer(repeated)).toMatchObject({ best: 18, score: 3 });
    expect(await answer(await start(), '000')).toEqual({ ...miss, best: 18 });
    const id = (await f.service.access(a.source)).player.playerId;
    for (let i = 0; i < 9; i++) await start();
    const pending = await start();
    expect(
      (
        await f.admin.query(
          `SELECT (SELECT count(*)::int FROM games.memory_rounds WHERE player_id=$1) chains,
                (SELECT count(*)::int FROM games.memory_scores WHERE player_id=$1) scores`,
          [id],
        )
      ).rows,
    ).toEqual([{ chains: 8, scores: 16 }]);
    await expect(answer(repeated)).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
    const stale = await start();
    await f.admin.query(
      "UPDATE games.memory_rounds SET touched=now()-interval '31 minutes' WHERE token=$1",
      [stale.token],
    );
    await expect(answer(stale)).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
    const solved = await start();
    await answer(solved);
    await policy(false, 1);
    await expect(answer(pending)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    await expect(answer(solved)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    await policy(true, 2);
    await expect(answer(pending)).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
    await expect(answer(solved)).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
  }, 60_000);

  it('ranks the longest memory answer across cached and live scores, scopes names and refreshes rings', async () => {
    const f = await fixture();
    const a = await f.seat('Digit player');
    const b = await f.seat('Other player');
    await f.service.policy(
      f.source,
      f.classroomId,
      { enabled: true, scope: 'classroom', expectedVersion: 0 },
      randomUUID(),
    );
    const peer = (await f.service.memory(b.source, 'classroom')) as MemoryPrompt;
    await f.service.memory(b.source, 'classroom', peer.token, peer.number);
    expect((await f.service.avatarHonors(b.source)).self).toEqual(['memory']);
    const id = (await f.service.access(a.source)).player.playerId;
    const first = (await f.service.memory(a.source, 'classroom')) as MemoryPrompt;
    const { next } = (await f.service.memory(a.source, 'classroom', first.token, first.number)) as {
      next: MemoryPrompt;
    };
    expect((await f.service.avatarHonors(a.source)).self).toEqual(['memory']);
    await f.admin.query(
      "UPDATE games.memory_scores SET played_at=now()-interval '8 days' WHERE player_id=$1",
      [id],
    );
    await f.admin.query(
      "UPDATE games.ranking_history SET computed_at=now()-interval '2 minutes' WHERE bucket=$1",
      ['classroom:' + f.classroomId + ':30'],
    );
    const board = (days: number) => f.service.champions(a.source, 'memory', 'classroom', 5, days);
    expect(await board(7)).toMatchObject({ recent: null, personal: 3, self: { honors: [] } });
    expect(await board(30)).toMatchObject({ recent: 3, self: { score: 3 } });
    await f.service.memory(a.source, 'classroom', next.token, next.number);
    await f.service.namePolicy(f.source, f.classroomId, true, 0);
    await f.service.renamePlayer(a.source, 'memory', 'Память');
    for (const days of [7, 30]) {
      const current = await board(days);
      expect(current).toMatchObject({
        self: { alias: 'Память', score: 4, honors: ['memory'], rank: 1 },
        personal: 4,
        recent: 4,
      });
      expect(JSON.stringify(current)).not.toContain(id);
      expect(JSON.stringify(current)).not.toContain(a.id);
    }
    expect(await f.service.champions(a.source, 'schulte', 'classroom')).toMatchObject({
      self: { custom: false, honors: ['memory'] },
    });
    expect((await f.service.avatarHonors(f.source, f.classroomId)).seats[a.id]).toEqual(['memory']);
    for (let i = 0; i < 3; i++) {
      const pupil = await f.seat('Longer answer ' + i);
      let round = (await f.service.memory(pupil.source, 'classroom')) as MemoryPrompt;
      for (let n = 3; n <= 5; n++) {
        const response = await f.service.memory(
          pupil.source,
          'classroom',
          round.token,
          round.number,
        );
        round = (response as { next: MemoryPrompt }).next;
      }
    }
    expect(await board(30)).toMatchObject({ self: { rank: 4, honors: ['memory-10'] } });
    expect((await f.service.avatarHonors(f.source, f.classroomId)).seats[a.id]).toEqual([
      'memory-10',
    ]);
    await f.service.namePolicy(f.source, f.classroomId, false, 1);
    expect(await board(30)).toMatchObject({ self: { custom: false, avatarOnly: true } });
  }, 60_000);

  it('runtime cannot read lobby tables or call unguarded avatar and legacy accept helpers', async () => {
    const client = await clients().pool.connect();
    try {
      for (const query of [
        'SELECT * FROM games.friend_pins',
        'SELECT * FROM games.award_snapshots',
        'SELECT * FROM games.ranking_history',
        'SELECT * FROM games.memory_rounds',
        'SELECT * FROM games.memory_scores',
        'SELECT * FROM games.memory_records',
        "SELECT * FROM games.ranking_totals('platform',30,NULL)",
        "SELECT * FROM games.ranking_window('platform',NULL,now(),NULL,now(),NULL)",
        'SELECT games.cached_awards(NULL,NULL)',
        "SELECT games.rank_for_circle('chess','platform',5,30,true,NULL)",
        'SELECT * FROM games.chess_presence',
        'SELECT * FROM games.chess_challenges',
        "SELECT games.chess_redeem_context_v1('')",
        'SELECT games.chess_avatar_revision(NULL)',
      ]) {
        await expect(client.query(query)).rejects.toMatchObject({ code: '42501' });
      }
    } finally {
      client.release();
    }
  });

  it('policy receipt replays the original version once, rejects changed intent and checks current teacher permission', async () => {
    const f = await fixture();
    const command = randomUUID();
    const input = { enabled: true, scope: 'school' as const, expectedVersion: 0 };
    const original = await f.service.policy(f.source, f.classroomId, input, command);
    const replay = await f.service.policy(f.source, f.classroomId, input, command);
    expect(original).toMatchObject({ version: 1, replayed: false });
    expect(replay).toEqual({ ...original, replayed: true });
    await expect(
      f.service.policy(f.source, f.classroomId, { ...input, scope: 'platform' }, command),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await expect(
      f.service.policy(f.source, f.classroomId, { ...input, expectedVersion: 1 }, command),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(
      (
        await f.admin.query(
          "SELECT count(*)::int n FROM audit_events WHERE entity_id=$1 AND action='classroom.games.network'",
          [f.classroomId],
        )
      ).rows[0]!['n'],
    ).toBe(1);
    expect(await f.service.policy(f.source, f.classroomId)).toMatchObject({
      version: 1,
      enabled: true,
    });
    await f.service.policy(
      f.source,
      f.classroomId,
      { ...input, expectedVersion: 1, enabled: false },
      randomUUID(),
    );
    expect(await f.service.policy(f.source, f.classroomId, input, command)).toEqual({
      ...original,
      replayed: true,
    });
    expect(await f.service.policy(f.source, f.classroomId)).toMatchObject({
      version: 2,
      enabled: false,
    });
    await f.admin.query("UPDATE classrooms SET status='archived' WHERE id=$1", [f.classroomId]);
    await expect(f.service.policy(f.source, f.classroomId, input, command)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
  it('limits four-digit attempts per player, retains leading zeros and never grants another class access', async () => {
    const f = await fixture();
    const a = await f.seat('Host');
    const b = await f.seat('Guest');
    const c = await f.seat('Other room', await f.classroom());
    await f.service.policy(
      f.source,
      f.classroomId,
      { enabled: true, scope: 'classroom', expectedVersion: 0 },
      randomUUID(),
    );
    expect((await f.service.avatarHonors(b.source)).self).toEqual([]);
    const input = {
      scope: 'classroom' as const,
      initialMs: 600000,
      incrementMs: 0,
      colorPreference: 'white' as const,
    };
    const invite = (await f.service.create(a.source, randomUUID(), input)).invite!;
    const second = (await f.service.create(a.source, randomUUID(), input)).invite!;
    expect(second.pin).not.toEqual(invite.pin);
    await f.service.cancel(a.source, randomUUID(), second.id, second.version);
    await expect(f.service.accept(b.source, randomUUID(), second.pin!)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    for (let n = 0; n < 5; n++)
      await expect(f.service.accept(c.source, randomUUID(), invite.pin!)).rejects.toMatchObject({
        code: 'POLICY_DENIED',
      });
    await expect(f.service.accept(c.source, randomUUID(), invite.pin!)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
    await expect(f.service.accept(b.source, randomUUID(), '00000')).rejects.toMatchObject({
      code: 'INVALID_COMMAND',
    });
    const pin = (
      await f.admin.query(
        "SELECT lpad(n::text,4,'0') pin FROM generate_series(0,999) n WHERE NOT EXISTS(SELECT 1 FROM games.friend_pins WHERE game='chess' AND pin=lpad(n::text,4,'0')) LIMIT 1",
      )
    ).rows[0]!['pin'] as string;
    await f.admin.query('UPDATE games.friend_pins SET pin=$1 WHERE invite_id=$2', [pin, invite.id]);
    expect((await f.service.accept(b.source, randomUUID(), pin)).match?.status).toBe('active');
  });
  it('real migrated runtime completes a two-pupil game with replay, reconnect and durable history/outbox', async () => {
    const f = await fixture();
    const a = await f.seat('First');
    const b = await f.seat('Second');
    expect((await f.service.access(a.source)).allowed).toBe(false);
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
    expect((await f.service.access(a.source)).scopes).toEqual(['classroom']);
    const command = randomUUID();
    const created = await f.service.create(a.source, command, {
      scope: 'classroom',
      initialMs: 600000,
      incrementMs: 5000,
      colorPreference: 'white',
    });
    expect(created.invite).toBeDefined();
    const replay = await f.service.create(a.source, command, {
      scope: 'classroom',
      initialMs: 600000,
      incrementMs: 5000,
      colorPreference: 'white',
    });
    expect(replay.invite?.id).toBe(created.invite!.id);
    expect(replay.replayed).toBe(true);
    expect(created.invite?.pin).toMatch(/^\d{4}$/);
    expect(replay.invite?.pin).toBe(created.invite!.pin);
    const acceptKey = randomUUID();
    const accepted = await f.service.accept(b.source, acceptKey, created.invite!.pin!);
    expect((await f.service.accept(b.source, acceptKey, created.invite!.pin!)).match?.id).toBe(
      accepted.match?.id,
    );
    const match = accepted.match!;
    const firstMove = randomUUID();
    const moved = await f.service.action(
      a.source,
      firstMove,
      match.id,
      match.version,
      'move',
      'e2e4',
    );
    expect(moved.match?.moves).toHaveLength(1);
    expect(
      (await f.service.action(a.source, firstMove, match.id, match.version, 'move', 'e2e4'))
        .replayed,
    ).toBe(true);
    const black = await f.service.getMatch(b.source, match.id);
    expect(black.match.currentFen).toBe(moved.match!.currentFen);
    const answered = await f.service.action(
      b.source,
      randomUUID(),
      match.id,
      black.match.version,
      'move',
      'e7e5',
    );
    const finished = await f.service.action(
      a.source,
      randomUUID(),
      match.id,
      answered.match!.version,
      'resign',
    );
    expect(finished.match).toMatchObject({
      status: 'finished',
      result: '0-1',
      termination: 'resignation',
    });
    expect((await f.service.history(b.source)).matches[0]).toMatchObject({
      id: match.id,
      result: '0-1',
    });
    expect(
      (
        await f.admin.query(
          "SELECT count(*)::int n FROM games.outbox WHERE match_id=$1 AND event_kind='match_finished'",
          [match.id],
        )
      ).rows[0]!['n'],
    ).toBe(1);
    const publicText = JSON.stringify(finished);
    for (const forbidden of [a.id, b.id, f.classroomId, f.teacher.tenantId, f.teacher.schoolId])
      expect(publicText).not.toContain(forbidden);
  }, 60_000);
  it('teacher network off aborts both players without a winner; foreign teacher and student writes are denied', async () => {
    const f = await fixture();
    const a = await f.seat('First');
    const b = await f.seat('Second');
    await expect(
      f.service.policy(
        a.source,
        f.classroomId,
        {
          enabled: true,
          scope: 'platform',
          expectedVersion: 0,
        },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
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
    const started = await f.service.accept(b.source, randomUUID(), invite.invite!.code);
    await f.service.policy(
      f.source,
      f.classroomId,
      {
        enabled: false,
        scope: 'classroom',
        expectedVersion: 1,
      },
      randomUUID(),
    );
    // POST is the first operation after revocation: no GET may rescue an aborted transaction.
    expect(
      (
        await f.service.action(
          a.source,
          randomUUID(),
          started.match!.id,
          started.match!.version,
          'move',
          'e2e4',
        )
      ).match,
    ).toMatchObject({ status: 'aborted', result: '*', termination: 'security_abort' });
    expect(
      (
        await f.admin.query('SELECT status FROM games.chess_matches WHERE id=$1', [
          started.match!.id,
        ])
      ).rows[0]!['status'],
    ).toBe('aborted');
    expect(
      (
        await f.admin.query(
          "SELECT count(*)::int n FROM games.outbox WHERE match_id=$1 AND event_kind='match_aborted'",
          [started.match!.id],
        )
      ).rows[0]!['n'],
    ).toBe(1);
    expect((await f.service.getMatch(b.source, started.match!.id)).match.status).toBe('aborted');
    await expect(
      f.service.create(a.source, randomUUID(), {
        scope: 'classroom',
        initialMs: 600000,
        incrementMs: 0,
        colorPreference: 'white',
      }),
    ).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    const other = await fixture();
    await expect(other.service.policy(other.source, f.classroomId)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  }, 60_000);

  it('enforces both directions of classroom/school/platform scopes including cross-tenant platform play', async () => {
    const f = await fixture();
    const otherClass = await f.classroom('Other class');
    const a = await f.seat('A');
    const b = await f.seat('B', otherClass);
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
    await f.service.policy(
      f.source,
      otherClass,
      {
        enabled: true,
        scope: 'platform',
        expectedVersion: 0,
      },
      randomUUID(),
    );
    const input = {
      scope: 'classroom' as const,
      initialMs: 600000,
      incrementMs: 0,
      colorPreference: 'white' as const,
    };
    const classInvite = await f.service.create(a.source, randomUUID(), input);
    await expect(
      f.service.accept(b.source, randomUUID(), classInvite.invite!.code),
    ).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    const widerInvite = await f.service.create(b.source, randomUUID(), {
      ...input,
      scope: 'platform',
    });
    await expect(
      f.service.accept(a.source, randomUUID(), widerInvite.invite!.code),
    ).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    await f.service.policy(
      f.source,
      f.classroomId,
      {
        enabled: true,
        scope: 'school',
        expectedVersion: 1,
      },
      randomUUID(),
    );
    const schoolInvite = await f.service.create(a.source, randomUUID(), {
      ...input,
      scope: 'school',
    });
    expect(
      (await f.service.accept(b.source, randomUUID(), schoolInvite.invite!.code)).match?.status,
    ).toBe('active');
    const foreign = await fixture();
    const c = await foreign.seat('C');
    await foreign.service.policy(
      foreign.source,
      foreign.classroomId,
      {
        enabled: true,
        scope: 'platform',
        expectedVersion: 0,
      },
      randomUUID(),
    );
    const ownSchool = await f.service.create(a.source, randomUUID(), { ...input, scope: 'school' });
    await expect(
      foreign.service.accept(c.source, randomUUID(), ownSchool.invite!.code),
    ).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    const platform = await foreign.service.create(c.source, randomUUID(), {
      ...input,
      scope: 'platform',
    });
    await expect(
      f.service.accept(a.source, randomUUID(), platform.invite!.code),
    ).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    await f.service.policy(
      f.source,
      f.classroomId,
      {
        enabled: true,
        scope: 'platform',
        expectedVersion: 2,
      },
      randomUUID(),
    );
    const shared = await f.service.accept(a.source, randomUUID(), platform.invite!.code);
    expect(shared.match?.scope).toBe('platform');
    expect(f.teacher.tenantId).not.toBe(foreign.teacher.tenantId);
    expect(
      (
        await f.admin.query(
          "SELECT count(*)::int n FROM information_schema.columns WHERE table_schema='games' AND table_name='chess_matches' AND column_name='tenant_id'",
        )
      ).rows[0]!['n'],
    ).toBe(0);
  }, 60_000);
  it('verified learner Account links share one player and retain every pupil restriction in personal context', async () => {
    const f = await fixture();
    const seat = await f.seat('Same name');
    expect(await f.service.legacyAllowed(f.source)).toBe(true);
    await f.service.policy(
      f.source,
      f.classroomId,
      {
        enabled: true,
        scope: 'platform',
        expectedVersion: 0,
      },
      randomUUID(),
    );
    const standalone = await f.service.access(seat.source);
    const personal = await f.service.access(f.source);
    await f.service.lobby(seat.source, 'platform');
    await f.service.lobby(f.source, 'platform');
    expect(standalone.player.playerId).not.toBe(personal.player.playerId);
    const seatRound = (await f.service.memory(seat.source, 'platform')) as MemoryPrompt;
    const { next } = (await f.service.memory(
      seat.source,
      'platform',
      seatRound.token,
      seatRound.number,
    )) as { next: MemoryPrompt };
    await f.service.memory(seat.source, 'platform', next.token, next.number);
    const accountRound = (await f.service.memory(f.source, 'platform')) as MemoryPrompt;
    await f.service.memory(f.source, 'platform', accountRound.token, accountRound.number);
    const createKey = randomUUID();
    const inviteInput = {
      scope: 'platform' as const,
      initialMs: 600000,
      incrementMs: 0,
      colorPreference: 'white' as const,
    };
    const verifyPupilSeats = async (ids: string[]) => {
      const result = await f.admin.query(
        `SELECT ARRAY(SELECT games.pupil_seats($1) ORDER BY 1) seats,
          has_function_privilege('asalab_app','games.pupil_seats(uuid)','EXECUTE') exposed`,
        [personal.player.playerId],
      );
      expect(result.rows).toEqual([{ seats: ids, exposed: false }]);
    };
    await verifyPupilSeats([]);
    const beforeLink = await f.service.create(seat.source, createKey, inviteInput);
    const collisionKey = randomUUID();
    await f.service.create(seat.source, collisionKey, inviteInput);
    await f.service.create(f.source, collisionKey, inviteInput);
    const learner = (
      await f.admin.query(
        "SELECT learner_identity_id FROM learner_identity_links WHERE link_kind='student_seat' AND seat_id=$1",
        [seat.id],
      )
    ).rows[0]!['learner_identity_id'];
    await f.admin.query('UPDATE classroom_student_seats SET account_id=$2 WHERE id=$1', [
      seat.id,
      f.identity['account_id'],
    ]);
    await verifyPupilSeats([seat.id]);
    await f.admin.query(
      "INSERT INTO learner_identity_links(id,tenant_id,school_id,learner_identity_id,link_kind,account_id) VALUES($1,$2,$3,$4,'account',$5)",
      [randomUUID(), f.teacher.tenantId, f.teacher.schoolId, learner, f.identity['account_id']],
    );
    const verifySeats = async () => {
      await verifyPupilSeats([seat.id]);
      const result = await f.admin.query(
        "SELECT ARRAY(SELECT games.unique_seats_for_account($1)) seats, has_function_privilege('asalab_app','games.unique_seats_for_account(uuid)','EXECUTE') exposed",
        [f.identity['account_id']],
      );
      expect(result.rows).toEqual([{ seats: [seat.id], exposed: false }]);
    };
    await verifySeats();
    // The independently persisted verified learner link remains authoritative.
    await f.admin.query('UPDATE classroom_student_seats SET account_id=NULL WHERE id=$1', [
      seat.id,
    ]);
    await verifySeats();
    // No direct player source has been merged yet. Keep the required school
    // evidence during the update, then isolate the verified-link path again.
    for (const active of [false, true]) {
      await f.admin.query('UPDATE classroom_student_seats SET account_id=$2 WHERE id=$1', [
        seat.id,
        f.identity['account_id'],
      ]);
      await f.admin.query(
        `UPDATE learner_identity_links SET status=CASE WHEN $2 THEN 'active' ELSE 'inactive' END,
         disabled_at=CASE WHEN $2 THEN NULL ELSE now() END
         WHERE learner_identity_id=$1 AND link_kind='account'`,
        [learner, active],
      );
      await f.admin.query('UPDATE classroom_student_seats SET account_id=NULL WHERE id=$1', [
        seat.id,
      ]);
      await verifyPupilSeats(active ? [seat.id] : []);
    }
    // This first authenticated read merges the two previously distinct players.
    expect(await f.service.legacyAllowed(f.source)).toBe(false);
    const linked = await f.service.access(seat.source);
    await verifyPupilSeats([seat.id]);
    expect(
      (
        await f.admin.query('SELECT ARRAY(SELECT games.pupil_seats($1)) seats', [
          standalone.player.playerId,
        ])
      ).rows,
    ).toEqual([{ seats: [seat.id] }]);
    expect(linked.player.playerId).toBe(personal.player.playerId);
    expect(await f.service.champions(f.source, 'memory', 'platform')).toMatchObject({
      personal: 4,
      recent: 4,
      self: { score: 4 },
    });
    const merged = (await f.service.memory(seat.source, 'platform')) as MemoryPrompt;
    expect(
      await f.service.memory(seat.source, 'platform', merged.token, merged.number),
    ).toMatchObject({ score: 3, best: 4 });
    expect((await f.service.access(f.source)).player.playerId).toBe(linked.player.playerId);
    await f.service.lobby(seat.source, 'platform');
    const observer = await f.seat('Lobby observer');
    expect(
      (await f.service.lobby(observer.source, 'platform')).players.filter(
        (p) => p.playerId === linked.player.playerId,
      ),
    ).toHaveLength(1);
    const replayAfterLink = await f.service.create(f.source, createKey, inviteInput);
    expect(replayAfterLink.invite?.id).toBe(beforeLink.invite!.id);
    expect(replayAfterLink.replayed).toBe(true);
    expect((await f.service.create(seat.source, createKey, inviteInput)).invite?.id).toBe(
      beforeLink.invite!.id,
    );
    await expect(f.service.create(f.source, collisionKey, inviteInput)).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
    });
    expect(
      (
        await f.admin.query(
          'SELECT canonical_player_id FROM games.player_alias_events WHERE old_player_id=$1',
          [standalone.player.playerId],
        )
      ).rows[0]!['canonical_player_id'],
    ).toBe(personal.player.playerId);
    await f.service.policy(
      f.source,
      f.classroomId,
      {
        enabled: false,
        scope: 'platform',
        expectedVersion: 1,
      },
      randomUUID(),
    );
    expect((await f.service.access(f.source)).allowed).toBe(false);
    expect((await f.service.access(seat.source)).allowed).toBe(false);
    await expect(f.service.lobby(f.source, 'platform')).rejects.toMatchObject({
      code: 'POLICY_DENIED',
    });
    await expect(f.service.lobby(seat.source, 'classroom')).rejects.toMatchObject({
      code: 'POLICY_DENIED',
    });
    const unrelated = await f.seat('Same name');
    expect((await f.service.access(unrelated.source)).player.playerId).not.toBe(
      personal.player.playerId,
    );
  }, 60_000);
  it('illegal/stale/foreign commands and offline deny fail closed, and membership revoke aborts on POST', async () => {
    const f = await fixture();
    const a = await f.seat('A');
    const b = await f.seat('B');
    const outsider = await f.seat('Outsider');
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
    const started = (await f.service.accept(b.source, randomUUID(), invite.invite!.code)).match!;
    await expect(f.service.getMatch(outsider.source, started.id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(
      f.service.action(a.source, randomUUID(), started.id, started.version, 'move', 'e2e5'),
    ).rejects.toMatchObject({ code: 'ILLEGAL_MOVE' });
    await expect(
      f.service.action(b.source, randomUUID(), started.id, started.version, 'move', 'e7e5'),
    ).rejects.toMatchObject({ code: 'NOT_YOUR_TURN' });
    const key = randomUUID();
    const moved = (
      await f.service.action(a.source, key, started.id, started.version, 'move', 'e2e4')
    ).match!;
    await expect(
      f.service.action(a.source, key, started.id, started.version, 'move', 'd2d4'),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await expect(
      f.service.action(b.source, randomUUID(), started.id, started.version, 'move', 'e7e5'),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await f.admin.query("UPDATE classroom_student_seats SET status='suspended' WHERE id=$1", [
      a.id,
    ]);
    expect(
      (await f.service.action(b.source, randomUUID(), started.id, moved.version, 'move', 'e7e5'))
        .match,
    ).toMatchObject({ status: 'aborted', result: '*' });
    await expect(f.service.access(a.source)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await f.admin.query("SELECT classroom_games_policy_write($1,$2,$3,NULL,'class',$4::jsonb)", [
      f.identity['principal_id'],
      f.teacher.tenantId,
      f.classroomId,
      JSON.stringify({ mode: 'deny', threshold: null, expectedVersion: 0 }),
    ]);
    expect((await f.service.access(b.source)).allowed).toBe(false);
  }, 60_000);
  it('result, receipt and outbox roll back together on finalization failure, then retry exactly once', async () => {
    const f = await fixture();
    const a = await f.seat('A');
    const b = await f.seat('B');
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
    const started = (await f.service.accept(b.source, randomUUID(), invite.invite!.code)).match!;
    await f.admin.query(
      "CREATE FUNCTION games.fail_test_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected finalizer failure'; END $$; CREATE TRIGGER test_outbox_failure BEFORE INSERT ON games.outbox FOR EACH ROW EXECUTE FUNCTION games.fail_test_outbox();",
    );
    const key = randomUUID();
    try {
      await expect(
        f.service.action(a.source, key, started.id, started.version, 'resign'),
      ).rejects.toThrow('injected finalizer failure');
    } finally {
      await f.admin.query(
        'DROP TRIGGER test_outbox_failure ON games.outbox; DROP FUNCTION games.fail_test_outbox();',
      );
    }
    expect(
      (await f.admin.query('SELECT status FROM games.chess_matches WHERE id=$1', [started.id]))
        .rows[0]!['status'],
    ).toBe('active');
    expect(
      (
        await f.admin.query(
          'SELECT count(*)::int n FROM games.command_receipts WHERE command_id=$1',
          [key],
        )
      ).rows[0]!['n'],
    ).toBe(0);
    expect(
      (await f.service.action(a.source, key, started.id, started.version, 'resign')).match?.status,
    ).toBe('finished');
    expect(
      (await f.service.action(a.source, key, started.id, started.version, 'resign')).replayed,
    ).toBe(true);
    expect(
      (
        await f.admin.query(
          "SELECT count(*)::int n FROM games.outbox WHERE match_id=$1 AND event_kind='match_finished'",
          [started.id],
        )
      ).rows[0]!['n'],
    ).toBe(1);
  }, 60_000);

  it('OFF then ON without readers durably invalidates the old grant before clocks or moves', async () => {
    const f = await fixture();
    const a = await f.seat('A');
    const b = await f.seat('B');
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
      initialMs: 60000,
      incrementMs: 0,
      colorPreference: 'white',
    });
    const game = (await f.service.accept(b.source, randomUUID(), invite.invite!.code)).match!;
    await f.service.policy(
      f.source,
      f.classroomId,
      {
        enabled: false,
        scope: 'classroom',
        expectedVersion: 1,
      },
      randomUUID(),
    );
    await f.service.policy(
      f.source,
      f.classroomId,
      {
        enabled: true,
        scope: 'classroom',
        expectedVersion: 2,
      },
      randomUUID(),
    );
    const afterForbiddenInterval = new ChessNetworkService(
      clients().pool,
      () => Date.now() + 120000,
    );
    const stopped = (
      await afterForbiddenInterval.action(
        a.source,
        randomUUID(),
        game.id,
        game.version,
        'move',
        'e2e4',
      )
    ).match!;
    expect(stopped).toMatchObject({
      status: 'aborted',
      result: '*',
      termination: 'security_abort',
    });
    expect(stopped.moves).toHaveLength(0);
    expect(
      (await f.admin.query('SELECT status FROM games.chess_matches WHERE id=$1', [game.id]))
        .rows[0]!['status'],
    ).toBe('aborted');
    expect(
      (
        await f.admin.query(
          "SELECT count(*)::int n FROM games.outbox WHERE match_id=$1 AND event_kind='match_aborted'",
          [game.id],
        )
      ).rows[0]!['n'],
    ).toBe(1);
    // A fresh game is admitted under the new explicit teacher grant.
    expect(
      (
        await f.service.create(a.source, randomUUID(), {
          scope: 'classroom',
          initialMs: 60000,
          incrementMs: 0,
          colorPreference: 'white',
        })
      ).invite?.status,
    ).toBe('open');
  }, 60000);

  it('two active participants merging into one verified Account aborts the duel without a self-result', async () => {
    const f = await fixture();
    const foreign = await fixture();
    const a = await f.seat('A');
    const b = await foreign.seat('B');
    await f.service.policy(
      f.source,
      f.classroomId,
      {
        enabled: true,
        scope: 'platform',
        expectedVersion: 0,
      },
      randomUUID(),
    );
    await foreign.service.policy(
      foreign.source,
      foreign.classroomId,
      {
        enabled: true,
        scope: 'platform',
        expectedVersion: 0,
      },
      randomUUID(),
    );
    const invite = await f.service.create(a.source, randomUUID(), {
      scope: 'platform',
      initialMs: 600000,
      incrementMs: 0,
      colorPreference: 'white',
    });
    const game = (await foreign.service.accept(b.source, randomUUID(), invite.invite!.code)).match!;
    for (const [fixture, pupil] of [
      [f, a],
      [foreign, b],
    ] as const) {
      await f.admin.query('UPDATE classroom_student_seats SET account_id=$2 WHERE id=$1', [
        pupil.id,
        f.identity['account_id'],
      ]);
      const learner = (
        await f.admin.query(
          "SELECT learner_identity_id FROM learner_identity_links WHERE seat_id=$1 AND link_kind='student_seat'",
          [pupil.id],
        )
      ).rows[0]!['learner_identity_id'];
      await f.admin.query(
        "INSERT INTO learner_identity_links(id,tenant_id,school_id,learner_identity_id,link_kind,account_id) VALUES($1,$2,$3,$4,'account',$5)",
        [
          randomUUID(),
          fixture.teacher.tenantId,
          fixture.teacher.schoolId,
          learner,
          f.identity['account_id'],
        ],
      );
      await fixture.service.access(pupil.source);
    }
    expect((await f.service.getMatch(a.source, game.id)).match).toMatchObject({
      status: 'aborted',
      result: '*',
      termination: 'security_abort',
    });
  }, 60000);

  it('retains the sole pre-existing Seat subject when first entering the newly linked personal Account', async () => {
    const f = await fixture();
    const account = await fixture();
    const a = await f.seat('Sole existing subject');
    await f.service.policy(
      f.source,
      f.classroomId,
      {
        enabled: true,
        scope: 'platform',
        expectedVersion: 0,
      },
      randomUUID(),
    );
    const prior = await f.service.access(a.source);
    expect(
      (
        await f.admin.query(
          "SELECT count(*)::int n FROM games.player_sources WHERE source_kind='account' AND source_id=$1",
          [account.identity['account_id']],
        )
      ).rows[0]!['n'],
    ).toBe(0);
    await f.admin.query('UPDATE classroom_student_seats SET account_id=$2 WHERE id=$1', [
      a.id,
      account.identity['account_id'],
    ]);
    const learner = (
      await f.admin.query(
        "SELECT learner_identity_id FROM learner_identity_links WHERE seat_id=$1 AND link_kind='student_seat'",
        [a.id],
      )
    ).rows[0]!['learner_identity_id'];
    await f.admin.query(
      "INSERT INTO learner_identity_links(id,tenant_id,school_id,learner_identity_id,link_kind,account_id) VALUES($1,$2,$3,$4,'account',$5)",
      [
        randomUUID(),
        f.teacher.tenantId,
        f.teacher.schoolId,
        learner,
        account.identity['account_id'],
      ],
    );
    expect(await account.service.legacyAllowed(account.source)).toBe(false);
    expect((await account.service.access(account.source)).player.playerId).toBe(
      prior.player.playerId,
    );
    expect((await f.service.access(a.source)).player.playerId).toBe(prior.player.playerId);
    await f.admin.query(
      "UPDATE learner_identity_links SET status='inactive',disabled_at=now() WHERE seat_id=$1 AND link_kind='student_seat'",
      [a.id],
    );
    await expect(f.service.access(a.source)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect((await account.service.access(account.source)).allowed).toBe(false);
    expect(await account.service.legacyAllowed(account.source)).toBe(false);
  }, 60000);

  it('intersects every verified pupil policy for a personal Account across schools', async () => {
    const f = await fixture();
    const foreign = await fixture();
    const account = await fixture();
    const a = await f.seat('A');
    const peer = await f.seat('Peer');
    const b = await foreign.seat('B');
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
    await foreign.service.policy(
      foreign.source,
      foreign.classroomId,
      {
        enabled: true,
        scope: 'school',
        expectedVersion: 0,
      },
      randomUUID(),
    );
    for (const [scope, pupil] of [
      [f, a],
      [foreign, b],
    ] as const) {
      await f.admin.query('UPDATE classroom_student_seats SET account_id=$2 WHERE id=$1', [
        pupil.id,
        account.identity['account_id'],
      ]);
      const learner = (
        await f.admin.query(
          "SELECT learner_identity_id FROM learner_identity_links WHERE seat_id=$1 AND link_kind='student_seat'",
          [pupil.id],
        )
      ).rows[0]!['learner_identity_id'];
      await f.admin.query(
        "INSERT INTO learner_identity_links(id,tenant_id,school_id,learner_identity_id,link_kind,account_id) VALUES($1,$2,$3,$4,'account',$5)",
        [
          randomUUID(),
          scope.teacher.tenantId,
          scope.teacher.schoolId,
          learner,
          account.identity['account_id'],
        ],
      );
    }
    expect((await account.service.access(account.source)).scopes).toEqual(['classroom']);
    const input = {
      scope: 'classroom' as const,
      initialMs: 600000,
      incrementMs: 0,
      colorPreference: 'white' as const,
    };
    const restricted = await account.service.create(account.source, randomUUID(), input);
    await expect(
      f.service.accept(peer.source, randomUUID(), restricted.invite!.code),
    ).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    await foreign.service.policy(
      foreign.source,
      foreign.classroomId,
      {
        enabled: true,
        scope: 'platform',
        expectedVersion: 1,
      },
      randomUUID(),
    );
    const permitted = await account.service.create(account.source, randomUUID(), input);
    expect(
      (await f.service.accept(peer.source, randomUUID(), permitted.invite!.code)).match?.status,
    ).toBe('active');
  }, 60000);
  it('expired/revoked sessions never reuse a cached player entitlement', async () => {
    const f = await fixture();
    const a = await f.seat('A');
    const b = await f.seat('B');
    await f.service.access(a.source);
    await f.service.access(b.source);
    await f.admin.query(
      'UPDATE classroom_student_sessions SET revoked_at=now() WHERE token_hash=$1',
      [a.source.sessionHash],
    );
    await f.admin.query(
      "UPDATE classroom_student_sessions SET expires_at=now()-interval '1 minute' WHERE token_hash=$1",
      [b.source.sessionHash],
    );
    await expect(f.service.access(a.source)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(f.service.access(b.source)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  }, 60000);
  return fixture;
}
