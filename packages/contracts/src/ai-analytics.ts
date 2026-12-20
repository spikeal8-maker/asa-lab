import { adminDashboardDateBounds } from './admin-dashboard-period.js';

interface Totals {
  costRub?: string | null;
  unpriced?: number;
  requests: number;
  people: number;
  failed: number;
  input: string | null;
  output: string | null;
}
export interface AiAnalytics extends Totals {
  billing?: {
    kind: string;
    requests: number;
    completed: number;
    failed: number;
    costRub: string | null;
    local: number;
    unpriced: number;
    input: string | null;
    output: string | null;
  }[];
  schemaVersion: 2;
  timeZone: 'Europe/Moscow';
  from: string;
  to: string;
  generatedAt: string;
  journalFrom: string | null;
  completed: number;
  pending: number;
  durationMs: number | null;
  unknownInput: number;
  unknownOutput: number;
  modelCount: number;
  series: (Totals & { at: string })[];
  models: (Totals & { name: string | null; points: Record<string, number> })[];
  recent: {
    at: string;
    model: string | null;
    actual: string | null;
    provider: string | null;
    operation: string | null;
    status: string;
    error: string | null;
    durationMs: number | null;
    input: string | null;
    output: string | null;
  }[];
  switches: number;
  transitions: { from: string; to: string; count: number }[];
  search: { web: number; images: number; weather: number };
  files: { created: number; edits: number };
}

export function aiPeriodValid(from: unknown, to: unknown, now = Date.now()) {
  return (
    typeof from === 'string' && from >= '2000-01-01' && !!adminDashboardDateBounds(from, to, now)
  );
}
export function aiModelValid(model: unknown): model is string {
  return (
    typeof model === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,199}$/.test(model) &&
    !model.includes('://')
  );
}
export function isAiAnalytics(data: unknown, from: string, to: string): data is AiAnalytics {
  const d = data as AiAnalytics;
  const count = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  const tokens = (n: unknown) => n === null || (typeof n === 'string' && /^\d{1,40}$/.test(n));
  const label = (s: unknown) => s === null || (typeof s === 'string' && s.length <= 200);
  const stamp = (s: unknown) => typeof s === 'string' && Number.isFinite(Date.parse(s));
  const money = (n: unknown) =>
    n === null || (typeof n === 'string' && /^\d{1,30}(?:\.\d{1,10})?$/.test(n));
  const totals = (x: Totals) =>
    !!x &&
    count(x.requests) &&
    count(x.people) &&
    (x.costRub === undefined || money(x.costRub)) &&
    (x.unpriced === undefined || count(x.unpriced)) &&
    count(x.failed) &&
    x.requests >= x.people &&
    x.requests >= x.failed &&
    tokens(x.input) &&
    tokens(x.output);
  const days = 1 + (Date.parse(to) - Date.parse(from)) / 86400000;
  if (
    !d ||
    d.schemaVersion !== 2 ||
    d.from !== from ||
    d.to !== to ||
    d.timeZone !== 'Europe/Moscow' ||
    !stamp(d.generatedAt) ||
    !(d.journalFrom === null || stamp(d.journalFrom)) ||
    !totals(d) ||
    (d.billing !== undefined &&
      (!Array.isArray(d.billing) ||
        !d.billing.every(
          (b) =>
            b &&
            typeof b.kind === 'string' &&
            money(b.costRub) &&
            count(b.local) &&
            count(b.unpriced) &&
            count(b.requests) &&
            count(b.completed) &&
            count(b.failed) &&
            tokens(b.input) &&
            tokens(b.output),
        ) ||
        d.billing.reduce((s, b) => s + b.requests, 0) !== d.requests)) ||
    ![
      d.completed,
      d.pending,
      d.modelCount,
      d.unknownInput,
      d.unknownOutput,
      d.switches,
      d.search?.web,
      d.search?.images,
      d.search?.weather,
      d.files?.created,
      d.files?.edits,
    ].every(count) ||
    (d.durationMs !== null && !count(d.durationMs)) ||
    d.failed + d.completed + d.pending > d.requests ||
    d.unknownInput > d.requests ||
    d.unknownOutput > d.requests ||
    !Array.isArray(d.series) ||
    d.series.length !== (days === 1 ? 24 : days) ||
    !d.series.every(
      (x, i) =>
        totals(x) &&
        x.at ===
          new Date(Date.parse(from) + i * (days === 1 ? 3600000 : 86400000))
            .toISOString()
            .slice(0, 16)
            .replace('T', ' '),
    ) ||
    d.series.reduce((s, x) => s + x.requests, 0) !== d.requests
  )
    return false;
  const times = new Set(d.series.map((x) => x.at));
  return (
    Array.isArray(d.models) &&
    d.models.length === d.modelCount &&
    d.models.every(
      (x) =>
        totals(x) &&
        label(x.name) &&
        x.points &&
        typeof x.points === 'object' &&
        Object.entries(x.points).every(([k, n]) => times.has(k) && count(n)) &&
        Object.values(x.points).reduce((a, b) => a + b, 0) === x.requests,
    ) &&
    Array.isArray(d.transitions) &&
    d.transitions.length <= 10 &&
    d.transitions.every(
      (x) => x && typeof x.from === 'string' && typeof x.to === 'string' && count(x.count),
    ) &&
    Array.isArray(d.recent) &&
    d.recent.length === Math.min(15, d.requests) &&
    d.recent.every(
      (x) =>
        x &&
        stamp(x.at) &&
        [x.model, x.actual, x.provider, x.operation, x.error].every(label) &&
        ['admitted', 'running', 'succeeded', 'failed', 'cancelled', 'stopped'].includes(x.status) &&
        (x.durationMs === null || count(x.durationMs)) &&
        tokens(x.input) &&
        tokens(x.output),
    )
  );
}
