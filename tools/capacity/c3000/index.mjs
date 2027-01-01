import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { plan, describe, scenarios } from './plan.mjs';
import { merge } from './stats.mjs';
import { worker, safeError } from './worker.mjs';
import { host } from './host.mjs';

const print = (x) => console.log(JSON.stringify(x, null, 2));
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const save = (file, data) =>
  writeFileSync(file, JSON.stringify(data) + '\n', { mode: 0o600, flag: 'wx' });
function source() {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  if (git('status', '--porcelain', '--untracked-files=no')) throw Error('dirty-source');
  return git('rev-parse', 'HEAD');
}
async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === 'worker') {
    if (args.length !== 3 || !args[1].endsWith('Z')) throw Error('worker-needs-packet-utc-output');
    const result = await worker(read(args[0]), Date.parse(args[1]), source());
    save(args[2], result);
    const failures = result.actors.filter((a) => a.error);
    print({ shard: result.shard, failed: failures.length, firstError: failures[0]?.error });
    if (failures.length) process.exitCode = 2;
    return;
  }
  if (cmd === 'merge') {
    const report = merge(args.map(read));
    print(report);
    if (report.problems.length) process.exitCode = 2;
    return;
  }
  if (cmd === 'matrix') {
    if (args.length) throw Error('unexpected-arguments');
    const rows = [];
    for (const mix of [
      ...Object.keys(scenarios).filter((k) => k !== 'smoke'),
      'blocks>games>learning',
      'blocks=70,games=30>blocks=10,games=90',
    ])
      for (const users of [30, 60, 100, 300, 1000, 3000])
        for (const admission of ['warm', 'fresh'])
          for (const arrival of ['burst', 'ramp'])
            rows.push(
              describe(
                plan({
                  mix,
                  users,
                  arrival,
                  admission,
                  pace: arrival === 'burst' ? 'sync' : 'spread',
                }),
              ),
            );
    print(rows);
    return;
  }
  if (cmd === 'smoke') {
    if (args.length) throw Error('smoke-takes-no-arguments');
    const p = plan({
      users: 6,
      mix: 'smoke',
      seconds: 20,
      arrival: 'burst',
      admission: 'fresh',
      pace: 'sync',
    });
    const sha = source();
    const lab = await host(p, sha);
    try {
      const report = merge([await worker(lab.packets[0], Date.now() + 2500, sha)]);
      print(report);
      if (report.complete !== 6 || report.ticks !== 6 || report.identities !== 6)
        process.exitCode = 2;
    } finally {
      await lab.stop();
      rmSync(join(lab.dir, 'worker-0.json'), { force: true });
    }
    return;
  }
  if (cmd !== 'host' && cmd !== 'plan')
    throw Error('choose-plan-matrix-host-worker-merge-or-smoke');
  const opts = Object.fromEntries(
    ['users', 'shards', 'mix', 'scale', 'seconds', 'seed', 'arrival', 'admission', 'pace'].map(
      (key) => [key, { type: 'string' }],
    ),
  );
  if (cmd === 'host') opts.web = { type: 'boolean' };
  const { values } = parseArgs({ args, options: opts, strict: true });
  const p = plan(values);
  print(describe(p));
  if (cmd === 'plan') return;
  const lab = await host(p, source(), values.web);
  console.log('ready ' + lab.dir);
  console.log('UTC ' + new Date().toISOString());
  console.log(
    'Example common start (UTC) ' +
      new Date(Date.now() + 1000 * (describe(p).warmupSeconds + 300)).toISOString(),
  );
  await new Promise((resolve) => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
  await lab.stop();
  for (const packet of lab.packets)
    rmSync(join(lab.dir, values.web ? 'browser.json' : 'worker-' + packet.shard + '.json'), {
      force: true,
    });
}
main().catch((e) => {
  console.error('C3000:', safeError(e));
  process.exitCode = 1;
});
