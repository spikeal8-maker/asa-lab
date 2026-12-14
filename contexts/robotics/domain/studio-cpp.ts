/** Studio simple wheel API. Only parsed commands reach the existing TT/L298N lowering. */
export type SensorComparison = '<' | '>' | '<=' | '>=' | '==';
export type SensorCondition =
  { kind: 'mark' } | { kind: 'distance'; comparison: SensorComparison; cm: number };

interface Token {
  text: string;
  line: number;
  column: number;
}
const numberToken = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
function diagnostic(token: Token, message: string) {
  return new Error('Строка ' + token.line + ', столбец ' + token.column + '. ' + message);
}
function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const pattern =
    /\s+|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[^\n]|[^"\\\n])*"|(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|[A-Za-z_]\w*|::|\+\+|<=|>=|==|./gi;
  let line = 1,
    column = 1;
  for (const [text] of source.replace(/\r\n?/g, '\n').matchAll(pattern)) {
    const token = { text, line, column };
    if (text.startsWith('/*') && (text.length < 4 || !text.endsWith('*/')))
      throw diagnostic(token, 'Не закрыт комментарий.');
    if (!/^\s/.test(text) && !text.startsWith('//') && !text.startsWith('/*')) tokens.push(token);
    const parts = text.split('\n');
    line += parts.length - 1;
    column = parts.length === 1 ? column + text.length : parts[parts.length - 1]!.length + 1;
  }
  tokens.push({ text: '', line, column });
  return tokens;
}

export function lowerStudioCpp(
  source: string,
  lowerCommand: (command: string) => string[],
  lowerCondition: (condition: SensorCondition) => string[],
): { setup: string[]; loop: string[] } {
  const tokens = tokenize(source);
  let cursor = 0,
    loopIndex = 0;
  const here = () => tokens[cursor]!;
  function take(text: string) {
    if (here().text !== text) return false;
    cursor++;
    return true;
  }
  function expect(text: string) {
    if (!take(text)) throw diagnostic(here(), 'Ожидается «' + text + '».');
  }
  function number() {
    const negative = take('-');
    if (!negative) take('+');
    const token = here();
    if (!numberToken.test(token.text) || !Number.isFinite(Number(token.text)))
      throw diagnostic(token, 'Ожидается конечное число.');
    cursor++;
    return (negative ? -1 : 1) * Number(token.text);
  }
  function enumArgument(kind: string, choices: string[]) {
    expect(kind);
    expect('::');
    const token = here();
    if (!choices.includes(token.text))
      throw diagnostic(token, 'Выберите ' + choices.join(', ') + '.');
    cursor++;
    return JSON.stringify(token.text.toLowerCase());
  }
  function motor(name: string) {
    const args: (number | string)[] = [];
    const side = () => enumArgument('Motor', ['Left', 'Right', 'All']);
    switch (name) {
      case 'set':
        args.push(side());
        expect(',');
        args.push(enumArgument('Direction', ['Forward', 'Backward']));
        expect(',');
        args.push(number());
        break;
      case 'wheels':
        args.push(number());
        expect(',');
        args.push(number());
        break;
      case 'turn':
        args.push(enumArgument('Turn', ['Left', 'Right']));
        expect(',');
        args.push(number());
        break;
      case 'lift':
        args.push(number());
        break;
      case 'stop':
        if (here().text !== ')') args.push(side());
        break;
      default:
        throw diagnostic(tokens[cursor - 2]!, 'Неизвестная команда motors.' + name + '.');
    }
    return 'motors.' + name + '(' + args.join(',') + ')';
  }
  function waitSeconds() {
    if (!take('(')) return number();
    const duration = number();
    expect(')');
    expect('/');
    const token = here(),
      divisor = number();
    if (divisor !== 1000 && divisor !== 1_000_000)
      throw diagnostic(token, 'Для времени используйте секунды, миллисекунды или микросекунды.');
    return duration / divisor;
  }
  function sensorCondition(): SensorCondition {
    expect('sensors');
    expect('.');
    const mark = take('on_mark');
    if (!mark) expect('distance_cm');
    expect('(');
    expect(')');
    if (mark) return { kind: 'mark' };
    const comparison = here().text;
    if (
      comparison !== '<' &&
      comparison !== '>' &&
      comparison !== '<=' &&
      comparison !== '>=' &&
      comparison !== '=='
    )
      throw diagnostic(here(), 'Сравните расстояние с числом с помощью <, >, <=, >= или ==.');
    cursor++;
    return { kind: 'distance', comparison, cm: number() };
  }
  function statements(out: string[], depth: number) {
    expect('{');
    while (!take('}')) {
      const start = here();
      if (!start.text) throw diagnostic(start, 'Ожидается «}».');
      if (take('if')) {
        if (depth >= 8) throw diagnostic(start, 'Превышен предел вложенности условий.');
        expect('(');
        const condition = sensorCondition();
        expect(')');
        try {
          out.push(...lowerCondition(condition));
        } catch (error) {
          throw diagnostic(start, error instanceof Error ? error.message : 'Ошибка условия.');
        }
        statements(out, depth + 1);
        if (take('else')) {
          out.push('} else {');
          statements(out, depth + 1);
        }
        out.push('}');
        continue;
      }
      if (take('for')) {
        if (depth >= 8) throw diagnostic(start, 'Превышен предел вложенности циклов.');
        expect('(');
        expect('int');
        const variable = here().text;
        if (!/^[A-Za-z_]\w*$/.test(variable)) throw diagnostic(here(), 'Задайте имя счётчика.');
        cursor++;
        expect('=');
        expect('0');
        expect(';');
        expect(variable);
        expect('<');
        let count: number;
        if (take('constrain')) {
          expect('(');
          expect('(');
          expect('int');
          expect(')');
          expect('(');
          count = Math.max(0, Math.min(1000, Math.trunc(number())));
          expect(')');
          expect(',');
          expect('0');
          expect(',');
          expect('1000');
          expect(')');
        } else {
          count = number();
          if (!Number.isInteger(count) || count < 0 || count > 1000)
            throw diagnostic(start, 'Число повторений должно быть целым от 0 до 1000.');
        }
        expect(';');
        if (take('++')) expect(variable);
        else {
          expect(variable);
          expect('++');
        }
        expect(')');
        const index = 'studioRepeat' + loopIndex++;
        out.push('for (int ' + index + ' = 0; ' + index + ' < ' + count + '; ' + index + '++) {');
        statements(out, depth + 1);
        out.push('}');
        continue;
      }
      let command: string | undefined;
      if (take('motors')) {
        expect('.');
        const name = here().text;
        if (!name) throw diagnostic(here(), 'Ожидается команда моторов.');
        cursor++;
        expect('(');
        command = motor(name);
      } else if (take('wait')) {
        expect('(');
        command = 'wait(' + waitSeconds() + ')';
      } else if (take('Serial')) {
        expect('.');
        const method = here();
        if (!['begin', 'print', 'println'].includes(method.text))
          throw diagnostic(method, 'Неизвестная команда Serial.' + method.text + '.');
        cursor++;
        expect('(');
        if (method.text === 'begin') {
          const baud = number();
          if (!Number.isSafeInteger(baud) || baud < 1 || baud > 0xffffffff)
            throw diagnostic(
              method,
              'Скорость порта должна быть положительным целым типа unsigned long.',
            );
          out.push('Serial.begin(' + baud + ');');
        } else {
          const text = here();
          if (!text.text.startsWith('"') || text.text.length < 2)
            throw diagnostic(text, 'Ожидается текст в двойных кавычках.');
          cursor++;
          command = 'print(' + text.text + (method.text === 'print' ? ', end=""' : '') + ')';
        }
      } else
        throw diagnostic(start, 'Неподдерживаемая команда «' + start.text + '» в простом C++.');
      expect(')');
      expect(';');
      if (command !== undefined) {
        try {
          out.push(...lowerCommand(command));
        } catch (error) {
          throw diagnostic(start, error instanceof Error ? error.message : 'Ошибка команды.');
        }
      }
    }
  }
  const result = { setup: [] as string[], loop: [] as string[] };
  const seen = new Set<string>();
  while (here().text) {
    expect('void');
    const name = here().text;
    if (name !== 'setup' && name !== 'loop')
      throw diagnostic(here(), 'Ожидается функция setup или loop.');
    if (seen.has(name)) throw diagnostic(here(), 'Функция ' + name + ' уже объявлена.');
    seen.add(name);
    cursor++;
    expect('(');
    expect(')');
    statements(result[name], 0);
  }
  if (!seen.size) throw diagnostic(here(), 'Добавьте void setup() или void loop().');
  return result;
}
