// Run through tools/access-a-sandbox.mjs. Compare both SQL versions in the
// same transaction with identical inputs. Never use wall time as a CI gate.
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import { URL } from 'node:url';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
const connectionString = process.env.TEST_DATABASE_URL;
if (
  process.env.ASA_ACCESS_A_SANDBOX !== 'true' ||
  !connectionString ||
  new URL(connectionString).hostname !== '127.0.0.1' ||
  new URL(connectionString).pathname !== '/asa_access_a_test'
)
  throw new Error('Use tools/access-a-sandbox.mjs');
const db = new pg.Client({ connectionString });
await db.connect();
try {
  await db.query('BEGIN');
  const ref = readFileSync('migrations/0356_games_top_ten.sql', 'utf8');
  await db.query(
    'CREATE TEMP TABLE identities AS SELECT i,gen_random_uuid() id, gen_random_uuid() account FROM generate_series(1,120) i',
  );
  await db.query(ref.replace('FUNCTION games.rank_data(', 'FUNCTION pg_temp.rank_baseline('));
  await db.query(`
INSERT INTO accounts(id,email,password_hash,birth_date,country) SELECT account,i||'@benchmark.invalid','fixture','1990-01-01','RU' FROM identities;
INSERT INTO games.players(id,alias) SELECT id,'p'||i FROM identities;
INSERT INTO games.player_sources SELECT 'account',account,id FROM identities;
UPDATE games.players SET canonical_id=(SELECT id FROM identities WHERE i=3) WHERE id=(SELECT id FROM identities WHERE i=120);
SELECT set_config('app.game_player_id',id::text,true) FROM identities WHERE i=3;
INSERT INTO games.bot_wins(player_id,game,fingerprint,opponent,points,affiliations,circles)
SELECT id,CASE WHEN n%2=0 THEN 'chess' ELSE 'checkers' END,'test-'||n,'demo',1+(i+n)%9,'[]',ARRAY['platform'] FROM identities CROSS JOIN generate_series(1,200) n;
INSERT INTO games.schulte_times(player_id,size,elapsed,circle,affiliations)
SELECT id,5,5000+i+n,'platform','[]' FROM identities CROSS JOIN generate_series(1,300) n;
ANALYZE games.bot_wins; ANALYZE games.schulte_times; ANALYZE games.players;`);
  for (const game of ['schulte', 'chess-bots', 'checkers-bots', 'live', 'last-place']) {
    if (game === 'last-place') {
      // The last eligible player requires checking the rights of everyone ahead.
      await db.query(
        "SELECT set_config('app.game_player_id',id::text,true) FROM identities WHERE i=119",
      );
    }
    const samples = [[], []];
    for (let i = 0; i < 6; i++) {
      const rows = [];
      for (const k of i % 2 ? [1, 0] : [0, 1]) {
        const start = performance.now();
        const result = await db.query(
          'SELECT ' +
            (k ? 'games.rank_data' : 'pg_temp.rank_baseline') +
            "($1,'platform',5,30,$2) result",
          [game === 'live' ? 'chess' : game === 'last-place' ? 'schulte' : game, game === 'live'],
        );
        const value = result.rows[0].result;
        if (i) samples[k].push(performance.now() - start);
        assert(!value.error);
        if (game === 'live') assert(Object.keys(value).length >= 10);
        else assert.equal(value.leaders.length, 10);
        if (game === 'last-place') assert.equal(value.self.rank, 119);
        if (game === 'schulte') assert.equal(value.self.games, 600);
        rows[k] = value;
      }
      assert.deepEqual(rows[1], rows[0]);
    }
    const [baselineMs, optimizedMs] = samples.map((a) =>
      Number(a.sort((x, y) => x - y)[2].toFixed(1)),
    );
    process.stdout.write(
      JSON.stringify({ game, median: { baselineMs, optimizedMs }, identical: true }) + '\n',
    );
  }
} finally {
  await db.query('ROLLBACK');
  await db.end();
}
