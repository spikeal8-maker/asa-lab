import { baseline, plan, shardIds, timing } from './plan.mjs';
import { digest } from '../contracts.mjs';

// Sparse millisecond histograms can be merged losslessly across generators.
// Use the ceiling of elapsed time so a 400.2 ms operation misses a 400 ms SLO.
export function record(book, name, ms, status, ok, sent = 0, received = 0, n = 1) {
  const b = (book[name] ??= { count: 0, errors: 0, sent: 0, received: 0, hist: {}, statuses: {} });
  const bucket = Math.ceil(ms);
  b.hist[bucket] = (b.hist[bucket] ?? 0) + n;
  b.statuses[status] = (b.statuses[status] ?? 0) + n;
  b.count += n;
  b.errors += ok ? 0 : n;
  b.sent += sent;
  b.received += received;
}
export function combine(books) {
  const result = {};
  for (const book of books)
    for (const [name, stat] of Object.entries(book)) {
      if (!/^[a-z0-9][a-z0-9.:-]{1,120}$/i.test(name)) throw Error('invalid-metric');
      const r = (result[name] ??= {
        count: 0,
        errors: 0,
        sent: 0,
        received: 0,
        hist: {},
        statuses: {},
      });
      for (const key of ['count', 'errors', 'sent', 'received']) {
        if (!Number.isSafeInteger(stat[key]) || stat[key] < 0) throw Error('bad-counter');
        r[key] += stat[key];
      }
      for (const key of ['hist', 'statuses']) {
        let total = 0;
        for (const [k, n] of Object.entries(stat[key])) {
          if (!/^\d+$/.test(k) || !Number.isSafeInteger(n) || n <= 0)
            throw Error('invalid-histogram');
          total += n;
          r[key][k] = (r[key][k] ?? 0) + n;
        }
        if (total !== stat.count || total === 0) throw Error('incomplete-histogram');
      }
    }
  return result;
}
export function summary(stat) {
  const { hist, ...result } = stat;
  let cumulative = 0;
  for (const k of Object.keys(hist)
    .map(Number)
    .sort((a, b) => a - b)) {
    cumulative += hist[k];
    for (const q of [50, 95, 99, 100])
      if (cumulative >= Math.ceil((stat.count * q) / 100))
        result[q === 100 ? 'max' : 'p' + q] ??= k;
  }
  return result;
}
export function merge(reports) {
  if (!reports.length) throw Error('missing-reports');
  const { config, runId, sourceSha, epoch, planHash } = reports[0];
  const p = plan(config);
  if (
    p.hash !== planHash ||
    !/^([a-f0-9]{40})$/.test(sourceSha) ||
    !Number.isSafeInteger(epoch) ||
    !runId
  )
    throw Error('different-plan-or-source');
  if (
    reports.length !== config.shards ||
    new Set(reports.map((r) => r.shard)).size !== config.shards
  )
    throw Error('missing-or-duplicate-shard');
  const seen = new Set(),
    problems = new Set();
  const participants = [];
  let ticks = 0,
    expectedTicks = 0;
  for (const r of reports) {
    if (
      r.runId !== runId ||
      r.sourceSha !== sourceSha ||
      r.epoch !== epoch ||
      r.planHash !== planHash ||
      digest(r.config) !== digest(config)
    )
      throw Error('different-run');
    const expected = shardIds(p, r.shard);
    if (digest(r.actors.map((x) => x.id)) !== digest(expected))
      throw Error('invalid-shard-membership');
    if (!Number.isFinite(r.lagP99Ms) || r.lagP99Ms > 100) problems.add('generator-delay');
    for (const actor of r.actors) {
      participants.push(actor);
      if (actor.identity) {
        if (seen.has(actor.identity)) throw Error('duplicate-session-identity');
        seen.add(actor.identity);
      }
      const planned = p.phases.reduce((v, _, i) => v + timing(p, i, actor.id).rounds, 0);
      expectedTicks += planned;
      ticks += actor.ticks;
      if (
        !actor.identity ||
        actor.completed !== p.phases.length ||
        actor.ticks !== planned ||
        actor.error
      )
        problems.add('incomplete-or-unverified');
    }
  }
  const book = combine(reports.map((r) => r.book));
  const metrics = Object.fromEntries(Object.entries(book).map(([k, b]) => [k, summary(b)]));
  let writes = 0,
    writeErrors = 0;
  const exceeded = [];
  for (const [name, metric] of Object.entries(metrics)) {
    const [phase, , kind] = name.split('.');
    if (metric.errors) problems.add('failed-request');
    if (phase === 'prepare') continue;
    if (kind === 'write') {
      writes += metric.count;
      writeErrors += metric.errors;
    }
    const target = baseline.slo[kind + 'P95Ms'];
    if (target && metric.p95 > target) exceeded.push({ name, observed: metric.p95, target });
    if (kind === 'drift' && metric.p95 > 250) problems.add('schedule-slippage');
  }
  if (!writes) problems.add('missing-writes');
  if (writeErrors >= writes * baseline.slo.saveErrorRateBelow) problems.add('write-errors');
  if (exceeded.length) problems.add('latency');
  for (let i = 0; i < p.phases.length; i++)
    for (const [m, n] of Object.entries(p.counts[i])) {
      if (
        n &&
        (metrics['p' + i + '.' + m + '.opened']?.count !== n ||
          metrics['p' + i + '.' + m + '.verified']?.count !== n)
      )
        problems.add('missing-evidence');
    }
  const failures = {};
  for (const a of participants) if (a.error) failures[a.error] = (failures[a.error] ?? 0) + 1;
  const complete = participants.filter((a) => a.completed === p.phases.length && !a.error).length;
  return {
    runId,
    sourceSha,
    epoch,
    config,
    planHash,
    counts: p.counts,
    identities: seen.size,
    complete,
    ticks,
    expectedTicks,
    writes,
    writeErrors,
    failures,
    exceeded,
    generators: reports.map(({ shard, lagP99Ms, peakInFlight, rssMaxBytes, clock }) => ({
      clock,
      shard,
      lagP99Ms,
      peakInFlight,
      rssMaxBytes,
    })),
    problems: [...problems],
    apiTrial: problems.size ? 'REVIEW' : 'WITHIN_OBSERVED_LIMITS',
    capacityAcceptance: 'NOT_ASSESSED',
    metrics,
  };
}
