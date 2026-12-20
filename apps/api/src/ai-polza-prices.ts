// Store only published rates. Never persist arbitrary provider metadata or use the
// current price to reconstruct a historical charge.
const units = [
  'prompt_per_million',
  'completion_per_million',
  'image_input_per_million',
  'image_output_per_million',
  'stt_per_minute',
  'tts_per_million_characters',
  'video_per_second',
  'per_request',
  'input_cache_read_per_million',
  'input_cache_write_per_million',
  'input_cache_write_12h_per_million',
  'internal_reasoning_per_million',
  'audio_per_million',
  'input_audio_cache_per_million',
  'web_search_per_thousand',
] as const;
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
function amount(value: unknown) {
  if (
    typeof value !== 'number' &&
    (typeof value !== 'string' || !/^\d{1,10}(?:\.\d{1,10})?$/.test(value))
  )
    return;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n < 1e10 ? n : undefined;
}
export function polzaReceipt(payload: unknown) {
  const usage = object(object(payload).usage);
  if (usage.currency !== undefined && usage.currency !== 'RUB') return {};
  const costRub = amount(usage.cost_rub ?? usage.cost);
  return costRub === undefined ? {} : { costRub };
}
// Audio receipts may have a different envelope from media jobs. Never
// infer a charge from wall time, the current tariff or a balance delta.
export function transcriptionCost(payload: unknown) {
  const row = object(payload);
  const usage = object(row.usage);
  if ([row.currency, usage.currency].some((c) => c != null && c !== 'RUB')) return;
  for (const value of [
    usage.cost_rub,
    usage.costRub,
    row.cost_rub,
    row.costRub,
    usage.cost,
    row.cost,
  ]) {
    const rub = amount(value);
    if (rub !== undefined) return rub;
  }
  return undefined;
}

export function transcriptionId(payload: unknown, headers: Headers) {
  const row = object(payload);
  const id =
    row.id ?? row.generation_id ?? headers.get('x-generation-id') ?? headers.get('x-request-id');
  return typeof id === 'string' && /^gen_[a-zA-Z0-9_-]{1,100}$/.test(id) ? id : undefined;
}

export function historyCharge(payload: unknown, id: string, model: string) {
  const items = object(payload).items;
  if (!Array.isArray(items)) return;
  const matches = items.map(object).filter((row) => row.id === id);
  const row = matches[0];
  if (
    matches.length !== 1 ||
    !row ||
    row.model !== model ||
    row.status !== 'completed' ||
    row.requestType !== 'audio'
  )
    return;
  return transcriptionCost(row);
}

export function catalogPrices(raw: unknown) {
  const p = object(raw);
  if (p.currency !== 'RUB') return;
  const rows: { unit: string; rub: number; conditions: string[] }[] = [];
  function rates(src: Record<string, unknown>, conditions: string[]) {
    for (const unit of units) {
      const rub = amount(src[unit]);
      if (rub !== undefined) rows.push({ unit, rub, conditions });
    }
  }
  rates(p, []);
  if (Array.isArray(p.overrides))
    for (const value of p.overrides.slice(0, 32)) {
      const o = object(value);
      if (Number.isSafeInteger(o.min_prompt_tokens))
        rates(o, ['min_prompt_tokens=' + o.min_prompt_tokens]);
    }
  if (Array.isArray(p.tiers))
    for (const value of p.tiers.slice(0, 256)) {
      const t = object(value);
      if (
        !Array.isArray(t.conditions) ||
        t.conditions.length > 24 ||
        !t.conditions.every(
          (c) => typeof c === 'string' && c.length <= 128 && /^[\w.:=<>, +/%!-]+$/.test(c),
        )
      )
        continue;
      const unit =
        p.billingUnit === 'input_output_duration'
          ? t.input_cost_rub == null && !t.conditions.includes('has_video=false')
            ? 'combined_second'
            : 'output_second'
          : p.unitParam === 'duration'
            ? 'video_per_second'
            : p.unitParam === 'max_images'
              ? 'per_image'
              : 'per_request';
      const rub = amount(t.cost_rub),
        input = amount(t.input_cost_rub);
      if (input !== undefined)
        rows.push({
          unit: p.billingUnit === 'input_output_duration' ? 'input_second' : 'input_unit',
          rub: input,
          conditions: t.conditions,
        });
      if (rub !== undefined) rows.push({ unit, rub, conditions: t.conditions });
    }
  return rows.length ? rows : undefined;
}
