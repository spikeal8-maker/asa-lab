const tools = {
  Python: 'python',
  'C++': 'cpp',
  'ИИ-чат': 'ai',
  Шахматы: 'chess',
  Шашки: 'checkers',
  Робототехника: 'robotics',
} as const;

export type EssayTool = (typeof tools)[keyof typeof tools];
export type SourceLanguage = 'python' | 'cpp';

/** The explicit, editable line in a published instruction is a rendering hint.
 * It grants no permissions and is never evidence of activity. */
export function resolveTaskTool(instructions?: string | null): EssayTool | null {
  if (!instructions) return null;
  for (const line of instructions.split('\n')) {
    for (const [name, tool] of Object.entries(tools))
      if (line.trim() === 'Инструмент ASA Lab · ' + name) return tool;
  }
  return null;
}

const keywords = {
  python: new Set(
    'False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case print input range len str int float list dict set'.split(
      ' ',
    ),
  ),
  cpp: new Set(
    'alignas auto bool break case catch char class const constexpr continue default delete do double else enum explicit false float for if include int long namespace new nullptr private protected public return short signed sizeof static std string struct switch template throw true try typedef typename unsigned using vector virtual void while cin cout'.split(
      ' ',
    ),
  ),
};

export type SourceToken = {
  kind: 'plain' | 'keyword' | 'number' | 'comment' | 'string';
  text: string;
};

/** Linear scanner. Tokens are rendered by React as text without evaluating the source. */
export function sourceTokens(source: string, language: SourceLanguage): SourceToken[] {
  const tokens: SourceToken[] = [];
  let i = 0;
  while (i < source.length) {
    const start = i;
    const c = source[i++]!;
    let kind: SourceToken['kind'] = 'plain';
    if (
      (language === 'python' && c === '#') ||
      (language === 'cpp' && c === '/' && source[i] === '/')
    ) {
      kind = 'comment';
      const end = source.indexOf('\n', i);
      i = end < 0 ? source.length : end;
    } else if (language === 'cpp' && c === '/' && source[i] === '*') {
      kind = 'comment';
      const end = source.indexOf('*/', i + 1);
      i = end < 0 ? source.length : end + 2;
    } else if (c === '"' || c === "'") {
      kind = 'string';
      const triple = language === 'python' && source[i] === c && source[i + 1] === c;
      if (triple) i += 2;
      while (i < source.length) {
        const ch = source[i++]!;
        if (ch === '\\') i = Math.min(i + 1, source.length);
        else if (!triple && (ch === c || ch === '\n')) break;
        else if (triple && ch === c && source[i] === c && source[i + 1] === c) {
          i += 2;
          break;
        }
      }
    } else if (/[a-zA-Z_]/u.test(c)) {
      while (i < source.length && /\w/u.test(source[i]!)) i++;
      if (keywords[language].has(source.slice(start, i))) kind = 'keyword';
    } else if (/\d/u.test(c)) {
      kind = 'number';
      while (i < source.length && /[\w.]/u.test(source[i]!)) i++;
    }
    const value = source.slice(start, i);
    const prev = tokens.at(-1);
    if (prev && prev.kind === kind) prev.text += value;
    else tokens.push({ kind, text: value });
    if (tokens.length >= 5000) {
      tokens.push({ kind: 'plain', text: source.slice(i) });
      break;
    }
  }
  return tokens;
}

export function insertIndent(source: string, caret: number, language: SourceLanguage) {
  const line = source.slice(0, caret).split('\n').at(-1) ?? '';
  const indent = line.match(/^[\t ]*/u)?.[0] ?? '';
  const extra = line.trimEnd().endsWith(language === 'python' ? ':' : '{') ? '    ' : '';
  return '\n' + indent + extra;
}
