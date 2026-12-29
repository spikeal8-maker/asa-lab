import { numericValue, parseNumericLiteral, type ArduinoValue } from './arduino-values.js';

export interface Token {
  readonly kind: 'number' | 'identifier' | 'operator' | 'punctuation' | 'quoted';
  readonly value: string;
}

export type ExpressionSyntax =
  | { readonly kind: 'literal'; readonly value: ArduinoValue }
  | { readonly kind: 'binding'; readonly name: string }
  | { readonly kind: 'unary'; readonly operator: string; readonly operand: ExpressionSyntax }
  | {
      readonly kind: 'binary';
      readonly operator: string;
      readonly left: ExpressionSyntax;
      readonly right: ExpressionSyntax;
    }
  | { readonly kind: 'call'; readonly name: string; readonly args: readonly ExpressionSyntax[] }
  | {
      readonly kind: 'conditional';
      readonly condition: ExpressionSyntax;
      readonly whenTrue: ExpressionSyntax;
      readonly whenFalse: ExpressionSyntax;
    };
export interface PreparedExpression {
  readonly tokens: readonly Token[];
  readonly syntax?: ExpressionSyntax;
}
export function removeComments(source: string, offsets?: number[]): string {
  let output = '';
  const emit = (text: string, start: number): void => {
    output += text;
    for (let offset = 0; offset < text.length; offset += 1) offsets?.push(start + offset);
  };
  let quote: '"' | "'" | null = null;
  let lineComment = false;
  let blockComment = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index] ?? '';
    const next = source[index + 1] ?? '';
    if (lineComment) {
      if (character === '\n') {
        lineComment = false;
        emit('\n', index);
      }
      continue;
    }
    if (blockComment) {
      emit(character === '\n' ? '\n' : ' ', index);
      if (character === '*' && next === '/') {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      emit(character, index);
      if (character === '\\') {
        emit(next, index + 1);
        index += 1;
      } else if (character === quote) {
        quote = null;
      }
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      emit(character, index);
      continue;
    }
    if (character === '/' && next === '/') {
      lineComment = true;
      index += 1;
      continue;
    }
    if (character === '/' && next === '*') {
      emit(' ', index);
      blockComment = true;
      index += 1;
      continue;
    }
    emit(character, index);
  }
  return output;
}

export function tokenize(expression: string): readonly Token[] {
  const tokens: Token[] = [];
  for (let index = 0; index < expression.length;) {
    const character = expression[index] ?? '';
    if (/\s/.test(character)) {
      index += 1;
      continue;
    }
    if (character === '"' || character === "'") {
      const end = quotedEnd(expression, index);
      if (end === expression.length) throw new SyntaxError('Закройте кавычки.');
      tokens.push({ kind: 'quoted', value: expression.slice(index, end + 1) });
      index = end + 1;
      continue;
    }
    const number =
      /^(?:0[xX][\da-fA-F]+(?:[uU][lL]?|[lL][uU]?)?|0[bB][01]+(?:[uU][lL]?|[lL][uU]?)?|(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?(?:[uU][lL]?|[lL][uU]?|[fF])?)/.exec(
        expression.slice(index),
      );
    if (number) {
      tokens.push({ kind: 'number', value: number[0] });
      index += number[0].length;
      continue;
    }
    const identifier = /^[A-Za-z_][A-Za-z0-9_]*/.exec(expression.slice(index));
    if (identifier) {
      tokens.push({ kind: 'identifier', value: identifier[0] });
      index += identifier[0].length;
      continue;
    }
    const operator = ['++', '--', '&&', '||', '==', '!=', '<=', '>='].find((candidate) =>
      expression.startsWith(candidate, index),
    );
    if (operator) {
      tokens.push({ kind: 'operator', value: operator });
      index += operator.length;
      continue;
    }
    if ('+-*/%!<>'.includes(character)) {
      tokens.push({ kind: 'operator', value: character });
      index += 1;
      continue;
    }
    if ('(),.?:[]'.includes(character)) {
      tokens.push({ kind: 'punctuation', value: character });
      index += 1;
      continue;
    }
    throw new SyntaxError(`Недопустимый символ «${character}» в выражении.`);
  }
  return tokens;
}

export function lexicalValue(token: Token): ArduinoValue | undefined {
  if (token.kind === 'number') return parseNumericLiteral(token.value);
  if (token.value === 'true' || token.value === 'false')
    return numericValue('bool', Number(token.value === 'true'));
  const constants: Readonly<Record<string, number>> = {
    HIGH: 1,
    LOW: 0,
    INPUT: 0,
    OUTPUT: 1,
    INPUT_PULLUP: 2,
    LED_BUILTIN: 13,
    HEX: 16,
    DEC: 10,
    OCT: 8,
    BIN: 2,
  };
  if (Object.hasOwn(constants, token.value)) return numericValue('int', constants[token.value]!);
  const analog = /^A([0-5])$/.exec(token.value);
  if (analog) return numericValue('byte', 14 + Number(analog[1]));
  const digital = /^D(\d{1,2})$/.exec(token.value);
  return digital ? numericValue('int', Number(digital[1])) : undefined;
}

// Syntax only: never retain bindings, input samples, current time or evaluated calls.
// Conditional Arduino macros and member calls keep the original token evaluator,
// including its repeated reads, suppression and continuation semantics.
export function prepareExpression(tokens: readonly Token[]): PreparedExpression {
  if (
    tokens.some(
      (token, index) =>
        token.kind === 'quoted' ||
        ['.', '[', 'char', 'String', '++', '--'].includes(token.value) ||
        (['min', 'max', 'abs', 'constrain'].includes(token.value) &&
          tokens[index + 1]?.value === '('),
    )
  )
    return { tokens };
  const precedence: Readonly<Record<string, number>> = {
    '||': 1,
    '&&': 2,
    '==': 3,
    '!=': 3,
    '<': 4,
    '<=': 4,
    '>': 4,
    '>=': 4,
    '+': 5,
    '-': 5,
    '*': 6,
    '/': 6,
    '%': 6,
  };
  let index = 0;
  let nodes = 0;
  const countNode = (): void => {
    // Long flat expressions use the original iterative parser, not a deep AST.
    if (++nodes > 256) throw new SyntaxError();
  };
  const take = (value: string): boolean => {
    if (tokens[index]?.value !== value) return false;
    index++;
    return true;
  };
  const primary = (): ExpressionSyntax => {
    countNode();
    const token = tokens[index++];
    if (!token) throw new SyntaxError();
    if (['!', '-', '+'].includes(token.value))
      return { kind: 'unary', operator: token.value, operand: primary() };
    if (token.value === '(') {
      const node = conditional();
      if (!take(')')) throw new SyntaxError();
      return node;
    }
    if (token.kind !== 'number' && token.kind !== 'identifier') throw new SyntaxError();
    if (token.kind === 'identifier' && take('(')) {
      const args: ExpressionSyntax[] = [];
      if (!take(')')) {
        do {
          args.push(conditional());
        } while (take(','));
        if (!take(')')) throw new SyntaxError();
      }
      return { kind: 'call', name: token.value, args };
    }
    const value = lexicalValue(token);
    return value ? { kind: 'literal', value } : { kind: 'binding', name: token.value };
  };
  const binary = (minimum: number): ExpressionSyntax => {
    let left = primary();
    while (index < tokens.length) {
      const operator = tokens[index]!.value;
      const priority = precedence[operator] ?? 0;
      if (priority < minimum) break;
      index++;
      countNode();
      left = { kind: 'binary', operator, left, right: binary(priority + 1) };
    }
    return left;
  };
  const conditional = (): ExpressionSyntax => {
    const condition = binary(1);
    if (!take('?')) return condition;
    countNode();
    const whenTrue = conditional();
    if (!take(':')) throw new SyntaxError();
    return { kind: 'conditional', condition, whenTrue, whenFalse: conditional() };
  };
  try {
    const syntax = conditional();
    return index === tokens.length ? { tokens: [], syntax } : { tokens };
  } catch {
    // The original validator alone owns supported syntax and diagnostic priority.
    return { tokens };
  }
}

export function quotedEnd(source: string, start: number): number {
  for (let index = start + 1; index < source.length; index++) {
    if (source[index] === '\\') index++;
    else if (source[index] === source[start]) return index;
  }
  return source.length;
}
