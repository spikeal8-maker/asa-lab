import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
import {
  createEmptyThreeDDocument,
  createThreeDNode,
} from '../../contexts/three-d/domain/document';
import { emptyCadDocument } from '../../apps/api/src/cad-document';
import { profileTeacherIdentity } from './classroom-profile-fixture';
import { seedTeacher } from './helpers';

const db = new PGlite();
const client = {
  async query(sql: string, params?: unknown[]) {
    if (params?.length) return db.query(sql, params);
    const rows = await db.exec(sql);
    return { rows: rows.at(-1)?.rows ?? [] };
  },
  release() {},
};
const pool = { ...client, connect: async () => client } as unknown as pg.Pool;

beforeAll(async () => {
  await applyPlan(client, planMigrations('migrations'));
}, 90000);
afterAll(async () => db.close());

async function user(verified = true) {
  const teacher = await seedTeacher(pool, 'rating');
  const actor = await profileTeacherIdentity(pool, teacher);
  if (verified)
    await db.query("UPDATE accounts SET email_verification_state='verified' WHERE id=$1", [
      actor.account_id,
    ]);
  return { ...teacher, ...actor };
}
type User = Awaited<ReturnType<typeof user>>;
function box(width = 20) {
  const node = createThreeDNode('box', randomUUID());
  return {
    ...createEmptyThreeDDocument(),
    nodes: [{ ...node, dimensions: { ...node.dimensions, width } }],
  };
}

async function project(owner: User, doc: unknown, revision = 2, duplicate?: string | null) {
  const id = randomUUID();
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.tenant_id',$1,true)", [owner.tenantId]);
    await tx.query(
      "INSERT INTO projects(id,tenant_id,project_scope,module_key,title,owner_principal_id,license) VALUES($1,$2,'personal','three-d','Модель',$3,'reserved')",
      [id, owner.tenantId, owner.principal_id],
    );
    if (duplicate !== null)
      await tx.query('SELECT record_project_writer_evidence($1,$2,$3,$4)', [
        owner.principal_id,
        id,
        duplicate ? 'ordinary_duplicate' : 'native',
        duplicate ?? null,
      ]);
    await tx.query(
      'INSERT INTO project_drafts(project_id,tenant_id,document_json,updated_by_principal_id,revision) VALUES($1,$2,$3,$4,$5)',
      [id, owner.tenantId, JSON.stringify(doc), owner.principal_id, revision],
    );
  });
  return id;
}

async function publish(owner: User, id: string) {
  await db.query(
    `INSERT INTO project_snapshots(project_id,tenant_id,image,content_type,width,height,source_revision,captured_by_principal_id)
      SELECT project_id,tenant_id,decode(repeat('11',64),'hex'),'image/png',16,16,revision,$2
      FROM project_drafts WHERE project_id=$1
      ON CONFLICT(project_id) DO UPDATE SET source_revision=excluded.source_revision`,
    [id, owner.principal_id],
  );
  return (
    await db.query<{ id: string }>(
      "SELECT project_publication_publish($1,$2)#>>'{publication,publicationId}' id",
      [owner.principal_id, id],
    )
  ).rows[0]!.id;
}

async function read(owner: User) {
  return (
    await db.query<{ source_kind: string; source_key: string; points: number; evidence: string }>(
      'SELECT * FROM personal_rating_project_sources($1) ORDER BY source_kind,source_key',
      [[owner.principal_id]],
    )
  ).rows;
}

it('recognizes content in all five editors and rejects starter or disconnected documents', async () => {
  const check = async (module: string, doc: unknown) =>
    (
      await db.query<{ ok: boolean }>(
        'SELECT personal_rating_project_fingerprint($1,$2) IS NOT NULL ok',
        [module, JSON.stringify(doc)],
      )
    ).rows[0]!.ok;
  for (const module of ['electronics', 'cad', 'blocks', 'robotics', 'three-d'])
    expect(await check(module, { schemaVersion: 1, nodes: {} })).toBe(false);
  expect(await check('three-d', createEmptyThreeDDocument())).toBe(false);
  expect(await check('three-d', box())).toBe(true);
  const circuit = {
    schemaVersion: 4,
    components: [
      { id: 'p', kind: 'source' },
      { id: 'r', kind: 'resistor' },
    ],
    connections: [
      { from: { componentId: 'p', terminal: '+' }, to: { componentId: 'r', terminal: 'a' } },
    ],
  };
  expect(await check('electronics', circuit)).toBe(true);
  const fingerprint = async (module: string, document: unknown) => {
    const result = (
      await db.query<{ value: string }>(
        "SELECT encode(personal_rating_project_fingerprint($1,$2),'hex') AS value",
        [module, JSON.stringify(document)],
      )
    ).rows[0]!.value;
    expect(result).toMatch(/^[a-f0-9]{64}$/);
    return result;
  };
  const wire = circuit.connections[0]!;
  expect(await fingerprint('electronics', circuit)).toBe(
    await fingerprint('electronics', {
      ...circuit,
      connections: [{ from: wire.to, to: wire.from }],
    }),
  );
  expect(await fingerprint('electronics', circuit)).not.toBe(
    await fingerprint('electronics', {
      ...circuit,
      connections: [{ from: wire.to, to: { ...wire.from, terminal: '-' } }],
    }),
  );
  expect(
    await check('electronics', { ...circuit, components: circuit.components.slice(0, 1) }),
  ).toBe(false);
  for (const kind of ['part', 'assembly', 'drawing'] as const)
    expect(await check('cad', emptyCadDocument(kind))).toBe(false);
  const line = { id: 'line', type: 'line', data: { from: [0, 1], to: [2, 3] } };
  expect(await check('cad', { ...emptyCadDocument(), sketches: [{ entities: [line] }] })).toBe(
    true,
  );
  expect(
    await check('cad', {
      ...emptyCadDocument('assembly'),
      occurrences: [{ id: 'a', source: { documentId: 'part' } }],
    }),
  ).toBe(true);
  expect(
    await check('cad', { ...emptyCadDocument('drawing'), sheets: [{ entities: [line] }] }),
  ).toBe(true);
  const scratch = (blocks: unknown) => ({
    schemaVersion: 1,
    format: 'scratch-3',
    projectJson: { targets: [{ blocks }] },
  });
  const flag = { opcode: 'event_whenflagclicked', next: 'b', shadow: false };
  const move = { opcode: 'motion_movesteps', parent: 'a', shadow: false };
  expect(await check('blocks', scratch({ a: flag, b: move }))).toBe(true);
  expect(await check('blocks', scratch({ a: flag, b: { ...move, shadow: true } }))).toBe(false);
  expect(await check('blocks', scratch({ a: flag }))).toBe(false);
  const nested = (text: string) => {
    const id = randomUUID(),
      child = randomUUID(),
      inner = randomUUID();
    return scratch({
      a: flag,
      b: {
        opcode: 'looks_say',
        parent: 'a',
        shadow: false,
        inputs: { MESSAGE: [3, id, [10, '']] },
      },
      [id]: {
        opcode: 'operator_join',
        parent: 'b',
        shadow: false,
        inputs: { STRING1: [3, child, [10, '']], STRING2: [1, [10, '!']] },
      },
      [child]: {
        opcode: 'operator_join',
        parent: id,
        shadow: false,
        inputs: { STRING1: [1, [10, text]], STRING2: [1, [10, '?']] },
      },
      [inner]: { opcode: 'event_whenflagclicked', parent: null, shadow: false },
    });
  };
  expect(await fingerprint('blocks', nested('hello'))).toBe(
    await fingerprint('blocks', nested('hello')),
  );
  expect(await fingerprint('blocks', nested('hello'))).not.toBe(
    await fingerprint('blocks', nested('bye')),
  );
  const loop = (steps: number) => {
    const start = randomUUID(),
      body = randomUUID();
    return scratch({
      [start]: {
        opcode: 'control_forever',
        shadow: false,
        parent: null,
        inputs: { SUBSTACK: [2, body] },
      },
      [body]: { ...move, parent: start, inputs: { STEPS: [1, [4, String(steps)]] } },
    });
  };
  expect(await fingerprint('blocks', loop(4))).toBe(await fingerprint('blocks', loop(4)));
  expect(await fingerprint('blocks', loop(4))).not.toBe(await fingerprint('blocks', loop(8)));
  expect(
    await check('blocks', scratch({ a: { ...flag, parent: 'b' }, b: { ...move, next: 'a' } })),
  ).toBe(false);
  const twoResistors = (series: boolean, reverse = false) => {
    const a = randomUUID(),
      b = randomUUID();
    const parts = [
      { id: 'p', kind: 'source' },
      { id: a, kind: 'resistor' },
      { id: b, kind: 'resistor' },
    ];
    const connect = (from: string, pin: string, to: string, end: string) => ({
      from: { componentId: from, terminal: pin },
      to: { componentId: to, terminal: end },
    });
    return {
      schemaVersion: 4,
      components: reverse ? parts.reverse() : parts,
      connections: [
        connect('p', '+', a, 'a'),
        connect(a, 'b', b, 'a'),
        connect(series ? b : a, 'b', 'p', '-'),
      ],
    };
  };
  const series = await fingerprint('electronics', twoResistors(true));
  expect(await fingerprint('electronics', twoResistors(true, true))).toBe(series);
  expect(await fingerprint('electronics', twoResistors(false))).not.toBe(series);
  const robot = (inputs: unknown) => ({
    schemaVersion: 3,
    world: { field: { obstacles: [{ id: 'barrier', xMeters: 1, yMeters: 2 }] } },
    studioDrive: {
      workspace: {
        blocks: { blocks: [{ type: 'robot_start', inputs }, { type: 'robot_forever' }] },
      },
    },
  });
  expect(await check('robotics', robot({}))).toBe(false);
  const code = (source: string) => ({
    schemaVersion: 3,
    studioDrive: { mode: 'python', pythonEdited: true, source },
  });
  expect(
    await check('robotics', code('def setup():\n    pass\ndef loop():\n    pass\n# motors.stop()')),
  ).toBe(false);
  expect(await check('robotics', code('def loop():\n    motors.wheels(25, 30)'))).toBe(true);
  expect(await check('robotics', robot({ DO: { block: { type: 'studio_stop' } } }))).toBe(true);
  const script = (speed: number) =>
    robot({
      DO: {
        block: {
          type: 'studio_drive',
          id: randomUUID(),
          inputs: {
            POWER: { block: { type: 'asa_number', id: randomUUID(), fields: { NUM: speed } } },
          },
          next: { block: { type: 'studio_stop', id: randomUUID() } },
        },
      },
    });
  const first = await fingerprint('robotics', script(25));
  expect(await fingerprint('robotics', script(25))).toBe(first);
  expect(await fingerprint('robotics', script(30))).not.toBe(first);
});

it('caches both outcomes by revision, never touches strangers and rechecks ownership and provenance', async () => {
  const author = await user();
  const other = await user();
  const first = await project(author, box());
  const empty = await project(author, createEmptyThreeDDocument());
  const outside = await project(other, box(15));
  await project(author, box(16), 1);
  await project(author, box(17), 2, null);
  await project(author, box(18), 2, first);
  await project(author, box());
  await db.exec("BEGIN; SET LOCAL track_functions='all'");
  try {
    const calls = async () =>
      (
        await db.query<{ n: number }>(
          "SELECT calls::integer n FROM pg_stat_xact_user_functions WHERE funcid='personal_rating_project_fingerprint(text,jsonb)'::regprocedure",
        )
      ).rows[0]?.n ?? 0;
    expect((await read(author)).map((row) => row.points)).toEqual([10]);
    expect(await calls()).toBe(3);
    expect((await read(author)).map((row) => row.points)).toEqual([10]);
    expect(await calls()).toBe(3);
    expect(
      (await db.query('SELECT 1 FROM personal_rating_project_cache WHERE project_id=$1', [outside]))
        .rows,
    ).toHaveLength(0);
    await db.query(
      'UPDATE project_drafts SET revision=revision+1,document_json=$1 WHERE project_id=$2',
      [JSON.stringify(box(33)), empty],
    );
    expect(await read(author)).toHaveLength(2);
    expect(await calls()).toBe(4);
    await db.query('UPDATE project_drafts SET updated_by_principal_id=$1 WHERE project_id=$2', [
      other.principal_id,
      empty,
    ]);
    expect(await read(author)).toHaveLength(1);
    expect(await calls()).toBe(4);
  } finally {
    await db.exec('ROLLBACK');
  }
  await db.exec('SET ROLE asalab_app');
  try {
    await expect(read(author)).rejects.toMatchObject({ code: '42501' });
    await expect(db.query('SELECT * FROM personal_rating_project_cache')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(
      db.query("SELECT personal_rating_project_fingerprint('cad','{}')"),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      db.query('SELECT personal_rating_reaction_person($1)', [author.principal_id]),
    ).rejects.toMatchObject({ code: '42501' });
  } finally {
    await db.exec('RESET ROLE');
  }
});

it('keeps only the exact frozen version through trash and rechecks moderation and reactions after a cache hit', async () => {
  const owner = await user();
  const reader = await user();
  const unverified = await user(false);
  const id = await project(owner, box());
  const publication = await publish(owner, id);
  const like = (actor: string) =>
    db.query(
      "INSERT INTO project_reactions(publication_id,reactor_principal_id,kind) VALUES($1,$2,'like')",
      [publication, actor],
    );
  for (const u of [reader, owner, unverified]) await like(u.principal_id);
  const scores = async () => (await read(owner)).map((row) => row.points);
  expect(await scores()).toEqual([10, 20, 8]);
  const [draft, frozen, reaction] = await read(owner);
  expect(draft!.evidence).toMatch(/^draft:2:[0-9a-f]{64}$/);
  expect(frozen!.evidence).toMatch(/^version:[0-9a-f-]{36}$/);
  expect(reaction!.evidence).toBe(reaction!.source_key);
  await db.query(
    'DELETE FROM project_reactions WHERE publication_id=$1 AND reactor_principal_id=$2',
    [publication, reader.principal_id],
  );
  expect(await scores()).toEqual([10, 20]);
  await like(reader.principal_id);
  await db.query(
    'UPDATE project_drafts SET revision=revision+1,document_json=$1 WHERE project_id=$2',
    [JSON.stringify(createEmptyThreeDDocument()), id],
  );
  expect(await scores()).toEqual([10, 20, 8]);
  expect(await publish(owner, id)).toBe(publication);
  expect(await scores()).toEqual([]);
  await db.query(
    'UPDATE project_drafts SET revision=revision+1,document_json=$1 WHERE project_id=$2',
    [JSON.stringify(box(21)), id],
  );
  expect(await publish(owner, id)).toBe(publication);
  await db.query("UPDATE projects SET status='trashed' WHERE id=$1", [id]);
  expect(await scores()).toEqual([10, 20, 8]);
  const [retained, replacement] = await read(owner);
  expect(retained!.evidence).toBe(replacement!.evidence);
  expect(retained!.evidence).not.toBe(frozen!.evidence);
  await db.query(
    "INSERT INTO project_publication_moderation(publication_id,hidden,reason,actor_principal_id) VALUES($1,true,'test',$2)",
    [publication, reader.principal_id],
  );
  expect(await scores()).toEqual([]);
  await db.query(
    'UPDATE project_publication_moderation SET hidden=false,reason=NULL WHERE publication_id=$1',
    [publication],
  );
  expect(await scores()).toEqual([10, 20, 8]);
  await db.query(
    "UPDATE project_publication_state SET state='revoked',revoked_at=now() WHERE id=$1",
    [publication],
  );
  expect(await scores()).toEqual([]);
});

async function bindAccount(author: User) {
  const hash = randomUUID().replaceAll('-', '').repeat(2);
  await db.query(
    `INSERT INTO sessions_v2(principal_id,active_workspace_id,token_hash,expires_at)
     SELECT principal_id,workspace_id,$3,now()+interval '1 hour' FROM auth_account_for_user($1,$2)`,
    [author.tenantId, author.teacherId, hash],
  );
  const summary = async () =>
    (
      await db.query<{ result: unknown }>(
        "SELECT personal_rating_read('account',$1,$2,$3) result",
        [author.account_id, author.principal_id, hash],
      )
    ).rows[0]!.result;
  return summary;
}

it('reconciles once through the restricted owner projection, reusing positive and negative frozen results', async () => {
  const author = await user();
  const work = await project(author, box());
  const empty = await project(author, createEmptyThreeDDocument());
  await publish(author, work);
  await publish(author, empty);
  const summary = await bindAccount(author);
  await db.exec("BEGIN; SET LOCAL track_functions='all'");
  try {
    const calls = async () =>
      (
        await db.query<{ n: number }>(
          "SELECT calls::integer n FROM pg_stat_xact_user_functions WHERE funcid='personal_rating_project_fingerprint(text,jsonb)'::regprocedure",
        )
      ).rows[0]?.n ?? 0;
    const baseline = await calls();
    await db.exec('SET LOCAL ROLE asalab_app');
    const first = await summary();
    expect(first).toMatchObject({ value: 30, points: { projects: 10, publications: 20 } });
    await db.exec('RESET ROLE');
    expect((await calls()) - baseline).toBe(4);
    await db.exec('SET LOCAL ROLE asalab_app');
    expect(await summary()).toEqual(first);
    await db.exec('RESET ROLE');
    expect((await calls()) - baseline).toBe(4);
    expect(
      (
        await db.query(
          'SELECT count(*)::int n,count(fingerprint)::int positive FROM personal_rating_project_cache WHERE project_id=ANY($1)',
          [[work, empty]],
        )
      ).rows,
    ).toEqual([{ n: 4, positive: 2 }]);
  } finally {
    await db.exec('ROLLBACK');
  }
});

it('deduplicates a verified account and both school aliases and rejects own and suspended seats', async () => {
  const owner = await user();
  const reader = await user();
  const publication = await publish(owner, await project(owner, box()));
  const alias = async (school: User, accountId: string | null) => {
    const classroom = randomUUID(),
      seat = randomUUID(),
      handle = randomUUID().slice(0, 8);
    await db.query(
      "INSERT INTO classrooms(id,tenant_id,school_id,academic_period_id,title,created_by) VALUES($1,$2,$3,$4,'Урок',$5)",
      [classroom, school.tenantId, school.schoolId, school.periodId, school.teacherId],
    );
    await db.query(
      `INSERT INTO classroom_student_seats
       (id,tenant_id,classroom_id,display_label,login_handle,normalized_login_handle,safe_mode,status,created_by,account_id)
       VALUES($1,$2,$3,'Ученик',$4,$4,true,'active',$5,$6)`,
      [seat, school.tenantId, classroom, handle, school.teacherId, accountId],
    );
    await db.query('SELECT learning_audience_ensure_seat_identity($1)', [seat]);
    const actor = (
      await db.query<{ principal_id: string }>(
        'SELECT principal_id FROM student_seat_principal($1)',
        [seat],
      )
    ).rows[0]!;
    return { seat, ...actor };
  };
  const one = await alias(owner, reader.account_id);
  const two = await alias(reader, reader.account_id);
  const self = await alias(reader, owner.account_id);
  const standalone = await alias(owner, null);
  for (const actor of [one, two, reader, self, standalone])
    await db.query(
      "INSERT INTO project_reactions(publication_id,reactor_principal_id,kind) VALUES($1,$2,'like')",
      [publication, actor.principal_id],
    );
  const likes = async () => (await read(owner)).filter((row) => row.points === 8);
  expect(await likes()).toHaveLength(2);
  await db.query("UPDATE classroom_student_seats SET status='suspended' WHERE id=$1", [
    standalone.seat,
  ]);
  expect(await likes()).toHaveLength(1);
  await db.query(
    "UPDATE learner_identity_links SET status='inactive',disabled_at=now() WHERE account_id=$1",
    [reader.account_id],
  );
  expect(await likes()).toHaveLength(1);
});

it('limits distinct works and publications independently and accepts at most five reactions per original', async () => {
  const owner = await user();
  const publications: string[] = [];
  for (let i = 0; i < 11; i++)
    publications.push(await publish(owner, await project(owner, box(i + 10))));
  await publish(owner, await project(owner, box(10)));
  const readers = [];
  for (let i = 0; i < 6; i++) {
    const reader = await user();
    readers.push(reader.principal_id);
    await db.query(
      "INSERT INTO project_reactions(publication_id,reactor_principal_id,kind) VALUES($1,$2,'like')",
      [publications[0], reader.principal_id],
    );
  }
  const sources = await read(owner);
  expect(sources.filter((row) => row.points === 10)).toHaveLength(10);
  expect(sources.filter((row) => row.points === 20)).toHaveLength(10);
  expect(sources.filter((row) => row.points === 8)).toHaveLength(5);
  expect(await read(owner)).toEqual(sources);
  for (const id of publications.slice(1, 3))
    await db.query(
      "INSERT INTO project_reactions(publication_id,reactor_principal_id,kind) SELECT $1,actor,'like' FROM unnest($2::uuid[]) actor",
      [id, readers],
    );
  const summary = await bindAccount(owner);
  const capped = await summary();
  expect(capped).toMatchObject({
    value: 380,
    points: { projects: 100, publications: 200, reactions: 80 },
  });
  expect(await summary()).toEqual(capped);
}, 30000);
