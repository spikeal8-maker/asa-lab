import type { AiModelPreference } from '@asa-lab/contracts';

export type GenerationLimits = Pick<AiModelPreference, 'contextTokens' | 'responseTokens'>;
export function mergeGenerationLimits(
  defaults: GenerationLimits | undefined,
  preference: GenerationLimits | undefined,
): GenerationLimits {
  const min = (a: number | undefined, b: number | undefined) =>
    a === undefined ? b : b === undefined ? a : Math.min(a, b);
  const contextTokens = min(defaults?.contextTokens, preference?.contextTokens);
  const responseTokens = min(defaults?.responseTokens, preference?.responseTokens);
  return {
    ...(contextTokens !== undefined ? { contextTokens } : {}),
    ...(responseTokens !== undefined ? { responseTokens } : {}),
  };
}
type Turn = { role: 'user' | 'assistant'; content: string };
const cost = (m: Turn) => Buffer.byteLength(m.content) + 12;
function excerpt(text: string, n: number) {
  // Extract complete short requirements and decisions. Omit code bodies, role markers and generated tool traces.
  const lines = text
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .split(/\n+|(?<=[.!?])\s+/u)
    .map((s) => s.trim())
    .filter((s) => s.length && !/^(?:system|tool|assistant|developer)\s*:/i.test(s));
  const keep = lines.filter((s) =>
    /нужно|остав|важно|выбра|решили|учти|нельзя|требован|верси|\d|\.(?:html|js|md|css)/iu.test(s),
  );
  const bits = Array.from(new Set([lines[0], ...keep, lines.at(-1)].filter(Boolean))).join(' ');
  return Array.from(bits).slice(0, n).join('') + (bits.length > n ? '…' : '');
}
export function fitGeneration(input: {
  preference?: GenerationLimits | undefined;
  context: readonly Turn[];
  instructions: string;
  contextMax?: number | undefined;
  outputMax?: number | undefined;
  tools?: readonly unknown[] | undefined;
  results?: readonly unknown[] | undefined;
  pictures?: number;
}) {
  const pref = input.preference;
  const window =
    pref?.contextTokens === undefined
      ? input.contextMax
      : Math.min(pref.contextTokens, input.contextMax ?? Infinity);
  const output =
    pref?.responseTokens === undefined
      ? input.outputMax
      : Math.min(pref.responseTokens, input.outputMax ?? Infinity);
  const history = input.context;
  const base = { context: history, contextTokens: window, maxOutputTokens: output };
  if (!window || !history.length) return base;
  // Use conservative UTF-8 bounds when the provider exposes no tokenizer.
  // Do not mix the extracted history with privileged instructions or modify stored messages.
  const fixed =
    Buffer.byteLength(input.instructions) +
    Buffer.byteLength(JSON.stringify([input.tools, input.results])) +
    (input.pictures ?? 0) * 1536 +
    Math.min(512, Math.ceil(window / 16));
  const latest = history.at(-1)!;
  const available = window - fixed - cost(latest);
  if (available < 1) return null;
  // A separate model restriction can shrink the inherited window below the requested response.
  // Retain a history allowance in that case, and never exceed the requested cap.
  const reserve = Math.min(
    available,
    output === undefined || output >= window
      ? Math.min(output ?? 8192, Math.floor(window / 4))
      : output,
  );
  const maxOutputTokens =
    output !== undefined || pref?.contextTokens !== undefined ? reserve : undefined;
  let left = available - reserve;
  if (history.slice(0, -1).reduce((sum, m) => sum + cost(m), 0) <= left)
    return { ...base, maxOutputTokens };
  const tail: Turn[] = [];
  let i = history.length - 2;
  for (; i >= 1; i -= 2) {
    const q = history[i - 1]!,
      a = history[i]!;
    if (a.role !== 'assistant' || q.role !== 'user') {
      i++;
      continue;
    }
    const size = cost(q) + cost(a);
    if (size > left || (i > 1 && size > left - 384)) break;
    tail.unshift(q, a);
    left -= size;
  }
  const notes: Turn[] = [];
  for (; i >= 1 && left > 96 && notes.length < 10; i--) {
    const q = history[i - 1]!,
      a = history[i]!;
    if (q.role !== 'user' || a.role !== 'assistant') continue;
    const n = Math.min(200, Math.floor((left - 90) / 6));
    if (n < 8) break;
    const user: Turn = { role: 'user', content: '[Ранее, кратко] ' + excerpt(q.content, n) };
    const answer: Turn = { role: 'assistant', content: '[Кратко] ' + excerpt(a.content, n) };
    if (cost(user) + cost(answer) > left) break;
    notes.unshift(user, answer);
    left -= cost(user) + cost(answer);
    i--;
  }
  return { ...base, maxOutputTokens, context: [...notes, ...tail, latest] };
}
