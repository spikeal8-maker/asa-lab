import { STUDIO_RANGE_PORTS } from '@asa-lab/robotics/world-document';
import {
  isStudioStep,
  studioSteps,
  createStudioBlockWorkspace,
  checkStudioTextWorkspace,
  STUDIO_DRIVE_MAX_SOURCE_LENGTH,
  type StudioBlockWorkspace,
} from '@asa-lab/robotics/document';

type Block = StudioBlockWorkspace['blocks']['blocks'][number];
type Row = { line: number; tokens: string[]; children?: Row[] };
function fail(line: number, detail = 'Проверьте команду, параметры и скобки.'): never {
  throw Error('Строка ' + line + '. ' + detail);
}

// Only syntax from the Studio command cards. No source code is evaluated.
// Both languages produce the same nested suites before lowering to checked blocks.
function suites(source: string, cpp: boolean) {
  const output: Row[] = [],
    stack = [{ indent: 0, rows: output }];
  let pending: string[] = [],
    at = 1,
    level = 0;
  const current = () => stack.at(-1)!;
  function append(open: boolean) {
    if (!pending.length) fail(at);
    // Collapse literal keys of the numeric dictionary emitted by Studio.
    if (!cpp)
      for (let i = 0; i < pending.length - 3; i++) {
        if (
          pending[i] === '_vars' &&
          pending[i + 1] === '[' &&
          quoted.test(pending[i + 2]!) &&
          pending[i + 3] === ']'
        ) {
          const key = enumValue(pending[i + 2]!);
          const name = 'v_' + Array.from(key, (c) => c.codePointAt(0)!.toString(16)).join('_');
          if (name.length > 64) fail(at, 'Сократите имя переменной.');
          pending.splice(i, 4, name);
        }
      }
    const row: Row = { line: at, tokens: pending };
    pending = [];
    current().rows.push(row);
    if (open) {
      if (stack.length > 24) fail(at, 'Слишком много вложенных условий.');
      row.children = [];
      stack.push({ indent: -1, rows: row.children });
    }
  }
  // The earlier C++ importer permitted block comments and spaced member
  // access. Leave strings intact and preserve line numbers for diagnostics.
  source = source.replace(/\r\n?/g, '\n');
  if (cpp)
    source = source.replace(
      /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g,
      (part, offset: number) => {
        if (!part.startsWith('/*')) return part;
        if (part.length < 4 || !part.endsWith('*/'))
          fail(source.slice(0, offset).split('\n').length, 'Не закрыт комментарий.');
        return part.replace(/[^\n]/g, ' ');
      },
    );
  const lines = source.split('\n');
  for (const [i, raw] of lines.entries()) {
    const line = raw.replace(/\t/g, '    ');
    if (
      !cpp &&
      /^\s*(from asa_robot import (?:\([\w ,]+\)|[\w ,]+)|from collections import defaultdict|_vars\s*=\s*defaultdict\(float\)|import (?:math|random)|global [\w ,]+)\s*$/.test(
        line,
      )
    )
      continue;
    const parts =
      line.match(
        /"(?:\\.|[^"\\\n])*"|'[^'\n]*'|\/\/=?|#.*|[A-Za-z_]\w*(?:\s*(?:\.|::)\s*\w+)*|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|\+\+|--|[<>=!+*/%-]=|&&|\|\||\S/g,
      ) ?? [];
    for (const token of parts) {
      const t = /^[A-Za-z_]/.test(token) ? token.replace(/\s+/g, '') : token;
      if (t.startsWith(cpp ? '//' : '#')) break;
      if (pending.length === 0) at = i + 1;
      if (t === '(') level++;
      if (t === ')' && --level < 0) fail(at);
      if (cpp && level === 0 && t === ':' && ['case', 'default'].includes(pending[0] ?? '')) {
        append(false);
        continue;
      }
      if (cpp && level === 0 && [';', '{', '}'].includes(t)) {
        if (t === '}') {
          if (pending.length || stack.length === 1) fail(at);
          stack.pop();
        } else append(t === '{');
      } else pending.push(t);
    }
    if (cpp || !pending.length || level > 0) continue;
    const firstLine = lines[at - 1]!.replace(/\t/g, '    ');
    const indent = firstLine.length - firstLine.trimStart().length;
    if (current().indent < 0) {
      if (indent <= stack.at(-2)!.indent) fail(at, 'Добавьте отступ.');
      current().indent = indent;
    }
    while (indent < current().indent) stack.pop();
    if (indent !== current().indent || level) fail(at, 'Проверьте отступ и скобки.');
    const open = pending.at(-1) === ':';
    if (open) pending.pop();
    append(open);
  }
  if (pending.length || level || (cpp && stack.length !== 1) || current().indent === -1) fail(at);
  return output;
}

const literal = (value: number): Block => ({ type: 'asa_number', fields: { VALUE: value } });
const variable = (name: string): Block => ({ type: 'lesson_var_get', fields: { NAME: name } });
function block(
  type: string,
  values: Record<string, Block | undefined> = {},
  fields?: Block['fields'],
): Block {
  const b: Block = { type };
  for (const [key, child] of Object.entries(values))
    if (child) (b.inputs ??= {})[key] = { block: child };
  if (fields) b.fields = fields;
  return b;
}
const comparisonRank = 4;
const unaryRank = 7;
const operators = new Map<string, [number, string]>([
  ['or', [1, 'py_or']],
  ['||', [1, 'logic_or']],
  ['and', [2, 'py_and']],
  ['&&', [2, 'logic_and']],
  ['==', [comparisonRank, 'compare_eq']],
  ['!=', [comparisonRank, 'compare_ne']],
  ['<', [comparisonRank, 'compare_lt']],
  ['>', [comparisonRank, 'compare_gt']],
  ['<=', [comparisonRank, 'compare_le']],
  ['>=', [comparisonRank, 'compare_ge']],
  ['+', [5, 'math_add']],
  ['-', [5, 'math_minus']],
  ['*', [6, 'math_multiply']],
  ['/', [6, 'math_divide']],
  ['%', [6, 'math_mod']],
  ['//', [6, 'floor_div']],
]);
const id = /^[A-Za-z_]\w*$/;
const quoted = /^(?:"(?:\\.|[^"\\\n])*"|'[^']*')$/;
function messageText(token: string): string {
  if (token.startsWith('"') && token.includes('\\')) {
    try {
      return JSON.parse(token) as string;
    } catch {
      /* Older lessons used literal backslashes. */
    }
  }
  return token.slice(1, -1);
}
const enumValue = (t: string) => t.replace(/^.*::/, '').replace(/^["']|["']$/g, '');
// Studio stores physical codes. Accept a Russian key label both in a
// short command and when a keyboard supplies only KeyboardEvent.key.
export function studioKeyCode(label: string) {
  const name = label.toLowerCase().replace(/^(?:arrow|key|digit)/, '');
  if (name === ' ') return 'Space';
  if (name.length === 1) {
    const ru = 'йцукенгшщзфывапролдячсмить'.indexOf(name);
    if (ru >= 0) return 'Key' + 'QWERTYUIOPASDFGHJKLZXCVBNM'.charAt(ru);
    if (/^[a-z]$/.test(name)) return 'Key' + name.toUpperCase();
    if (/^\d$/.test(name)) return 'Digit' + name;
  }
  const token = name.charAt(0).toUpperCase() + name.slice(1);
  return ['space', 'escape', 'enter'].includes(name) ? token : 'Arrow' + token;
}
const binary = (op: string, a: Block, b: Block) =>
  block('lesson_' + operators.get(op)![1], { A: a, B: b });

// In a < b < c, B holds the next comparison, whose left input is b.
// Keep each operand once: a serial read or random draw cannot be duplicated.
function comparisons(items: Block[], signs: string[]) {
  let i = signs.length - 1;
  let result = binary(signs[i]!, items[i]!, items[i + 1]!);
  while (i-- > 0)
    result = block('lesson_compare_chain', { A: items[i], B: result }, { OP: signs[i]! });
  return result;
}

const readings = new Map(
  Object.entries({
    bit: 'digitalRead',
    adc: 'analogRead',
    div: 'floor_div',
    echo: 'pulseIn',
    dist: 'sensors.distance_cm',
    color: 'sensors.color',
    mark: 'sensors.mark',
    key: 'keyboard.pressed',
    touch: 'pointer.available',
    x: 'pointer.x',
    y: 'pointer.y',
    ready: 'Serial.available',
    read: 'Serial.read',
    rand: 'random_int',
    limit: 'constrain',
    push_pos: 'robotServo.read',
    height: 'motors.lift_angle',
    load: 'motors.lift_load',
    stuck: 'motors.lift_blocked',
    watts: 'motors.power',
    rpm: 'motors.rpm',
    turns: 'motors.turns',
    angle: 'motors.angle',
    torque: 'motors.torque',
    slip: 'motors.slip',
  }),
);
const actions = new Map(
  Object.entries({
    seed: 'randomSeed',
    pwm: 'analogWrite',
    write: 'digitalWrite',
    ms: 'delay',
    us: 'delayMicroseconds',
    show: 'Serial.println',
    say: 'Serial.print',
    push: 'robot.servo',
    joint: 'robot.joint',
    open: 'robot.gripper',
    lift: 'motors.lift',
  }),
);
const quickCalls = new Set([
  ...Object.keys(studioSteps).map((k) => k.slice(7)),
  ...readings.keys(),
  ...actions.keys(),
  'line',
  'pin',
  'bool',
  'chain',
  'and_value',
  'or_value',
  'mod',
  'byte',
  'light',
  'stop',
  'wheel',
  'drive',
  'spin',
  'on',
  'off',
  'pen',
  'claw',
  'suction',
  'repeat',
  'map',
]);
function motor(value: string) {
  if (value === '1') return 'LEFT';
  if (value === '2') return 'RIGHT';
  return value.toUpperCase();
}
function expression(tokens: string[], line: number, cpp: boolean): Block {
  let pos = 0;
  const requireToken = (t: string) => {
    if (tokens[pos++] !== t) fail(line);
  };
  function parse(min: number, depth: number): Block {
    if (depth > 32) fail(line, 'Разделите длинное выражение.');
    const token = tokens[pos++] ?? '';
    const t = tokens[pos] === '(' ? (readings.get(token) ?? token) : token;
    const inner = (prec = 1) => parse(prec, depth + 1);
    let left: Block;
    if (cpp && (t === '++' || t === '--')) {
      const name = tokens[pos++] ?? '';
      if (!id.test(name)) fail(line);
      left = block(
        'lesson_increment',
        {},
        { NAME: name, MODE: t === '++' ? 'PRE_INC' : 'PRE_DEC' },
      );
    } else if (cpp && t === '(' && tokens[pos] === 'int' && tokens[pos + 1] === ')') {
      // The C++ export of a repeat count uses constrain((int)(n), 0, 1000).
      pos += 2;
      left = block('lesson_int', { VALUE: inner(unaryRank) });
    } else if (t === '(') {
      left = inner();
      requireToken(')');
    } else if (t === 'HIGH' || t === 'LOW' || /^A[0-5]$/.test(t)) {
      left = literal(t === 'HIGH' ? 1 : t === 'LOW' ? 0 : 14 + Number(t.slice(1)));
    } else if (t === '!' || t === 'not')
      left = block('lesson_logic_not', {
        VALUE: inner(cpp || t === '!' ? unaryRank : comparisonRank),
      });
    else if (t === '-' || t === '+') {
      left = inner(unaryRank);
      if (t === '-')
        left =
          left.type === 'asa_number'
            ? literal(-Number(left.fields?.VALUE))
            : binary('-', literal(0), left);
    } else if (t && Number.isFinite(Number(t))) left = literal(Number(t));
    else if (['True', 'False', 'true', 'false'].includes(t))
      left = block('lesson_boolean', {}, { VALUE: t.toUpperCase() });
    else if (tokens[pos] === '(') {
      pos++;
      const field = () => enumValue(tokens[pos++] ?? '');
      const next = () => {
        requireToken(',');
        return inner();
      };
      switch (t) {
        case 'analogRead':
        case 'digitalRead':
          left = block(
            'lesson_pin_read',
            { PIN: inner() },
            { MODE: t === 'analogRead' ? 'ANALOG' : 'DIGITAL' },
          );
          break;
        case 'pulseIn': {
          const PIN = inner(),
            LEVEL = next();
          left = block('lesson_pulse', {
            PIN,
            LEVEL,
            TIME: tokens[pos] === ')' ? literal(1000000) : next(),
          });
          break;
        }
        case 'servoRead':
        case 'robotServo.read':
          if (t === 'servoRead' && field() !== '3')
            fail(line, 'Сервопривод толкателя подключён к D3.');
          left = block('lesson_servo_read');
          break;
        case 'byte':
        case 'boolean':
        case 'bool':
          left = block(t === 'byte' ? 'lesson_byte' : 'lesson_bool', { VALUE: inner() });
          break;
        case 'long':
        case 'int':
          left = block('lesson_int', { VALUE: inner() });
          break;
        case 'double':
        case 'float':
          left = inner();
          break;
        case 'millis':
        case 'micros':
        case 'abs':
          left = block('lesson_' + t, t === 'abs' ? { VALUE: inner() } : {});
          break;
        // Value-preserving equivalents for Python exports in Studio C++.
        case 'and_value':
        case 'or_value':
        case 'mod':
          if (!cpp) fail(line);
          left = block(
            t === 'mod' ? 'lesson_py_mod' : t === 'and_value' ? 'lesson_py_and' : 'lesson_py_or',
            { A: inner(), B: next() },
          );
          break;
        case 'chain': {
          if (!cpp) fail(line);
          const items = [inner()],
            signs: string[] = [];
          while (tokens[pos] === ',') {
            pos++;
            const symbol = field();
            if (operators.get(symbol)?.[0] !== comparisonRank) fail(line);
            signs.push(symbol);
            items.push(next());
          }
          if (signs.length < 2) fail(line);
          left = comparisons(items, signs);
          break;
        }
        case 'floor_div':
          left = block('lesson_floor_div', { A: inner(), B: next() });
          break;
        case 'math.fmod':
        case 'fmod':
        case 'min':
        case 'max':
          left = block('lesson_math_' + (t.endsWith('fmod') ? 'mod' : t), {
            A: inner(),
            B: next(),
          });
          break;
        case 'map':
        case 'map_range':
          left = block('lesson_map', {
            VALUE: inner(),
            MIN: next(),
            MAX: next(),
            LOW: next(),
            HIGH: next(),
          });
          break;
        case 'random': {
          const first = inner(),
            two = tokens[pos] === ',';
          left = block('lesson_random', {
            MIN: two ? first : literal(0),
            MAX: binary('-', two ? next() : first, literal(1)),
          });
          break;
        }
        case 'random.randint':
        case 'random_int':
          left = block('lesson_random', { MIN: inner(), MAX: next() });
          break;
        case 'constrain':
          left = block('lesson_constrain', { VALUE: inner(), MIN: next(), MAX: next() });
          break;
        case 'Serial.available':
        case 'serialAvailable':
          left = block('lesson_available');
          break;
        case 'Serial.read':
        case 'serialRead':
          left = block('lesson_read');
          break;
        case 'sensors.on_mark':
        case 'sensors.mark':
          left = block('lesson_mark');
          break;
        case 'distanceCm':
        case 'sensors.distance_cm':
        case 'sensors.distanceCm':
        case 'sensors.distance': {
          const name =
            tokens[pos] === ')'
              ? 'primary'
              : field()
                  .toLowerCase()
                  .replace(
                    /^range-(front|rear|left|right)-([12])$/,
                    (_, side: string, n: string) => side + (n === '2' ? '2' : ''),
                  );
          if (name === 'primary') left = block('lesson_distance');
          else {
            const channel = STUDIO_RANGE_PORTS.find(
              (slot) => slot.name === name || String(slot.port) === name,
            );
            if (!channel)
              fail(line, 'Проверьте имя дальномера или укажите номер разъёма от 1 до 8.');
            left = block('lesson_range', {}, { PORT: String(channel.port) });
          }
          break;
        }
        case 'line':
        case 'light': {
          const index = tokens[pos] === ')' ? '1' : field();
          if (!/^[1-5]$/.test(index)) fail(line, 'Выберите датчик линии от 1 до 5.');
          left = block(
            t === 'line' ? 'lesson_line' : 'lesson_reflectance',
            {},
            { INDEX: String(Number(index) - 1) },
          );
          break;
        }
        case 'sensors.reflection':
        case 'sensors.reflectance':
        case 'sensors.line': {
          const side = field().toLowerCase().replace('_', '');
          const aliases = [
            ['left', 'line-front-1'],
            ['right', 'line-front-2'],
            ['third', 'center', 'line-front-3'],
            ['rearleft', 'line-rear-1'],
            ['rearright', 'line-rear-2'],
          ];
          const port = aliases.findIndex((options) => options.includes(side));
          const index = port < 0 ? side : String(port);
          left = block(
            t === 'sensors.line' ? 'lesson_line' : 'lesson_reflectance',
            {},
            { INDEX: index },
          );
          break;
        }
        case 'sensors.color': {
          if (tokens[pos] === ')') {
            left = block('lesson_ev3_color');
            break;
          }
          const channel = field().toLowerCase();
          if (!['red', 'green', 'blue', 'r', 'g', 'b'].includes(channel)) fail(line);
          left = block('lesson_color', {}, { CHANNEL: channel.charAt(0).toUpperCase() });
          break;
        }
        case 'motors.lift_angle':
        case 'motors.lift_load':
        case 'motors.lift_blocked':
          left = block('lesson_' + t.slice(7));
          break;
        case 'sensors.motorAngle':
        case 'sensors.motor_angle':
        case 'sensors.motorPower':
        case 'sensors.motor_power':
        case 'sensors.motorTurns':
        case 'sensors.motor_turns':
          left = block(
            'lesson_motor_' + t.replace(/^sensors\.motor_?/, '').toLowerCase(),
            {},
            { MOTOR: field().toUpperCase() },
          );
          break;
        case 'motors.angle':
        case 'motors.turns':
        case 'motors.rpm':
        case 'motors.torque':
        case 'motors.slip':
        case 'motors.power':
          left = block('lesson_motor_' + t.slice(7), {}, { MOTOR: motor(field()) });
          break;
        case 'keyboard.pressed':
        case 'input.key_pressed':
        case 'input.keyPressed': {
          left = block('lesson_key_pressed', {}, { KEY: studioKeyCode(field()) });
          break;
        }
        case 'pointer.available':
        case 'input.pointerAvailable':
        case 'input.pointer_available':
          left = block('lesson_pointer_available');
          break;
        case 'pointer.x':
        case 'input.pointerX':
        case 'input.pointer_x':
          left = block('lesson_pointer_x');
          break;
        case 'pointer.y':
        case 'input.pointerY':
        case 'input.pointer_y':
          left = block('lesson_pointer_y');
          break;
        default:
          fail(line, 'Нет команды «' + t + '» в упрощённом режиме.');
      }
      requireToken(')');
    } else if (cpp && id.test(t) && (tokens[pos] === '++' || tokens[pos] === '--')) {
      left = block(
        'lesson_increment',
        {},
        { NAME: t, MODE: tokens[pos++] === '++' ? 'POST_INC' : 'POST_DEC' },
      );
    } else if (id.test(t)) left = variable(t);
    else fail(line);
    while (pos < tokens.length) {
      // C++ alternative tokens have the same boolean result as && and ||.
      const raw = tokens[pos]!;
      const sign = cpp && raw === 'and' ? '&&' : cpp && raw === 'or' ? '||' : raw;
      const info = operators.get(sign);
      if (!info) break;
      // Relational comparisons bind tighter than equality in C++. Python
      // evaluates all adjacent comparison operators as one chain instead.
      const rank = cpp && (sign === '==' || sign === '!=') ? comparisonRank - 1 : info[0];
      if (rank < min) break;
      const rightOperand = (previous: Block, symbol: string) => {
        pos++;
        const color = tokens[pos] ?? '';
        if (
          previous.type === 'lesson_ev3_color' &&
          (symbol === '==' || symbol === '!=') &&
          quoted.test(color)
        ) {
          if (!/^#[0-9a-f]{6}$/i.test(color.slice(1, -1)))
            fail(line, 'Задайте цвет в формате #RRGGBB.');
          pos++;
          return literal(parseInt(color.slice(2, -1), 16));
        }
        return inner(rank + 1);
      };
      const right = rightOperand(left, sign);
      if (
        !cpp &&
        rank === comparisonRank &&
        operators.get(tokens[pos] ?? '')?.[0] === comparisonRank
      ) {
        const items = [left, right],
          signs = [sign];
        while (operators.get(tokens[pos] ?? '')?.[0] === comparisonRank) {
          const symbol = tokens[pos]!;
          signs.push(symbol);
          items.push(rightOperand(items.at(-1)!, symbol));
        }
        left = comparisons(items, signs);
      } else {
        left =
          sign === '%' && !cpp
            ? block('lesson_py_mod', { A: left, B: right })
            : binary(sign, left, right);
      }
    }
    return left;
  }
  const result = parse(1, 0);
  if (pos !== tokens.length) fail(line);
  return result;
}

function argumentsOf(row: Row) {
  const tokens = row.tokens;
  if (tokens[1] !== '(' || tokens.at(-1) !== ')') fail(row.line);
  if (tokens.length === 3) return [];
  let start = 2,
    depth = 0;
  const args: string[][] = [];
  for (let k = 2; k < tokens.length - 1; k++) {
    if (tokens[k] === '(') depth++;
    if (tokens[k] === ')') depth--;
    if (depth === 0 && tokens[k] === ',') {
      args.push(tokens.slice(start, k));
      start = k + 1;
    }
  }
  args.push(tokens.slice(start, -1));
  if (args.some((a) => !a.length)) fail(row.line);
  return args;
}

export function parseStudioText(source: string, cpp: boolean) {
  return parseStudioProgram(source, cpp).workspace;
}
export function parseStudioProgram(source: string, cpp: boolean) {
  if (source.length > STUDIO_DRIVE_MAX_SOURCE_LENGTH) throw Error('Программа слишком длинная.');
  const roots = createStudioBlockWorkspace(),
    setup: Row[] = [],
    methods = new Map<string, Row>();
  const rows = suites(source, cpp);
  // The exported Studio Python file contains its own launcher. The Lab
  // interpreter already runs these two hats on the simulation clock.
  if (
    !cpp &&
    rows.at(-2)?.tokens.join('') === 'setup()' &&
    rows.at(-1)?.tokens.join(' ') === 'while True' &&
    rows.at(-1)?.children?.length === 1 &&
    rows.at(-1)?.children?.[0]?.tokens.join('') === 'loop()' &&
    ['setup', 'loop'].every((k) =>
      rows.some((row) => row.tokens[0] === 'def' && row.tokens[1] === k),
    )
  )
    rows.splice(-2);
  for (const row of rows) {
    if (row.tokens[0] !== (cpp ? 'void' : 'def')) {
      setup.push(row);
      continue;
    }
    const [, name] = row.tokens;
    if (!name || !id.test(name) || !row.children || methods.has(name)) fail(row.line);
    const signature = row.tokens.slice(2);
    if (signature.join('') !== '()') {
      const parameter = signature.at(-2) ?? '';
      if (
        ['setup', 'loop'].includes(name) ||
        !id.test(parameter) ||
        signature[0] !== '(' ||
        signature.at(-1) !== ')' ||
        (cpp
          ? signature.length !== 4 || !['double', 'int', 'float'].includes(signature[1]!)
          : signature.length !== 3)
      )
        fail(row.line);
    }
    methods.set(name, row);
  }
  let count = 0;
  let sequenceId = 0;
  function sequence(
    rows: Row[],
    loops = 0,
    calls: string[] = [],
    inSwitch = false,
  ): Block | undefined {
    let first: Block | undefined, last: Block | undefined;
    let lineNumber = 0;
    function add(b: Block) {
      b.id = 'source:' + lineNumber + ':' + ++sequenceId;
      if (last) last.next = { block: b };
      else first = b;
      last = b;
    }
    for (let k = 0; k < rows.length; k++) {
      const row = rows[k]!,
        { line, tokens: t, children } = row;
      if (++count > 256 || calls.length > 8) fail(line, 'Слишком много команд.');
      lineNumber = line;
      const raw = t[0]!;
      const custom = methods.has(raw) && quickCalls.has(raw);
      const name = custom ? 'user_call' : t[1] === '(' ? (actions.get(raw) ?? raw) : raw,
        value = (part: string[]) => expression(part, line, cpp);
      if (children) {
        const body = (isLoop = false) =>
          sequence(children, loops + Number(isLoop), calls, inSwitch);
        if (name === 'repeat') {
          const args = argumentsOf(row);
          if (args.length !== 1) fail(line);
          add(block('asa_repeat', { COUNT: value(args[0]!), DO: body(true) }));
          continue;
        }
        if (cpp && name === 'do') {
          const test = rows[++k];
          if (t.length !== 1 || !test || test.children || test.tokens[0] !== 'while')
            fail(line, 'После do требуется while с условием.');
          add(block('lesson_do_while', { CONDITION: value(test.tokens.slice(1)), DO: body(true) }));
          continue;
        }
        if (cpp && name === 'switch') {
          let firstCase: Block | undefined, prev: Block | undefined;
          const labels = new Set<string>();
          for (let n = 0; n < children.length;) {
            const label = children[n++]!;
            const token = label.tokens[0];
            const key = label.tokens.slice(1).join('');
            if (
              (token === 'default' ? key !== '' : token !== 'case' || !/^[-+]?\d+$/.test(key)) ||
              label.children
            )
              fail(label.line, 'Ожидается case с целым числом или default.');
            const id = token === 'default' ? 'default' : String(Number(key));
            if (labels.has(id)) fail(label.line, 'Метка case уже задана.');
            labels.add(id);
            const start = n;
            while (n < children.length && !['case', 'default'].includes(children[n]!.tokens[0]!))
              n++;
            const item = block('lesson_case', {
              VALUE: token === 'case' ? literal(Number(key)) : undefined,
              DO: sequence(children.slice(start, n), loops, calls, true),
            });
            if (prev) prev.next = { block: item };
            else firstCase = item;
            prev = item;
          }
          add(block('lesson_switch', { VALUE: value(t.slice(1)), DO: firstCase }));
          continue;
        }
        if (name === 'while') {
          add(block('lesson_while', { CONDITION: value(t.slice(1)), DO: body(true) }));
          continue;
        }
        if (name === 'if') {
          const root = block('lesson_if', { CONDITION: value(t.slice(1)), DO: body() });
          add(root);
          let parent = root;
          while (k + 1 < rows.length) {
            const more = rows[k + 1]!,
              head = more.tokens[0];
            if (!more.children || (head !== 'else' && head !== 'elif')) break;
            k++;
            parent.type = 'lesson_if_else';
            const alt = sequence(more.children, loops, calls, inSwitch);
            if (head === 'else' && more.tokens.length === 1) {
              if (alt) parent.inputs!.ELSE = { block: alt };
              break;
            }
            if (head === 'else' && more.tokens[1] !== 'if') fail(more.line);
            const next = block('lesson_if', {
              CONDITION: expression(more.tokens.slice(head === 'else' ? 2 : 1), more.line, cpp),
              DO: alt,
            });
            parent.inputs!.ELSE = { block: next };
            parent = next;
          }
          continue;
        }
        if (name === 'for') {
          let index = t[1]!,
            from = literal(0),
            to: Block,
            step = literal(1),
            direction = 'RANGE';
          if (!cpp && t[2] === 'in' && t[3] === 'range') {
            const args = argumentsOf({ ...row, tokens: t.slice(3) });
            if (!args.length || args.length > 3) fail(line);
            if (args.length >= 2) from = value(args[0]!);
            to = value(args.length === 1 ? args[0]! : args[1]!);
            if (args.length === 3) step = value(args[2]!);
          } else if (cpp) {
            const split = t.indexOf(';'),
              end = t.lastIndexOf(';');
            const n = ['int', 'double', 'long'].includes(t[2]!) ? 3 : 2;
            index = t[n]!;
            const test = t[split + 2]!;
            if (
              t[1] !== '(' ||
              t[n + 1] !== '=' ||
              split === end ||
              t[split + 1] !== index ||
              !['<', '<=', '>', '>='].includes(test) ||
              t.at(-1) !== ')'
            )
              fail(line);
            const up = test.startsWith('<'),
              inc = t.slice(end + 1, -1),
              op = up ? '++' : '--';
            direction = up ? 'UP' : 'DOWN';
            if (inc[0] === index && inc[1] === (up ? '+=' : '-=')) step = value(inc.slice(2));
            else if (![op + index, index + op].includes(inc.join('')))
              fail(line, 'Проверьте направление счётчика.');
            from = value(t.slice(n + 2, split));
            to = value(t.slice(split + 3, end));
            if (test.length === 1) to = binary(up ? '-' : '+', to, literal(1));
          } else fail(line);
          add(
            block(
              'lesson_stride',
              { FROM: from, TO: to, STEP: step, DO: body(true) },
              { NAME: index, DIRECTION: direction },
            ),
          );
          continue;
        }
        fail(line);
      }
      if (t.length === 1 && name === 'pass' && !cpp) continue;
      if (t.length === 1 && ['continue', 'break', 'return'].includes(name)) {
        if (!loops && name !== 'return' && !(inSwitch && name === 'break'))
          fail(line, 'Команда вне цикла.');
        add(block('lesson_' + name));
        continue;
      }
      if (cpp && t.length === 2 && ['++', '--'].some((op) => t.includes(op))) {
        const key = t.find((part) => id.test(part));
        if (!key) fail(line);
        add(
          block('lesson_var_change', { VALUE: literal(t.includes('++') ? 1 : -1) }, { NAME: key }),
        );
        continue;
      }
      let start = 0;
      if (cpp) {
        if (t[start] === 'const') start++;
        if (t[start] === 'unsigned') start++;
        if (['int', 'float', 'double', 'bool', 'boolean', 'byte', 'long'].includes(t[start] ?? ''))
          start++;
        else if (start) fail(line);
      }
      const op = t[start + 1] ?? '';
      if (['=', '+=', '-=', '*=', '/=', '%=', '//='].includes(op)) {
        const key = t[start]!;
        if (!id.test(key)) fail(line);
        let v = value(t.slice(start + 2));
        if (start) {
          const cast = t[start - 1]!;
          if (['byte', 'bool', 'boolean', 'long', 'int'].includes(cast))
            v = block(
              cast === 'byte'
                ? 'lesson_byte'
                : cast.startsWith('bool')
                  ? 'lesson_bool'
                  : 'lesson_int',
              { VALUE: v },
            );
        }
        add(
          block(
            'lesson_var_set',
            {
              VALUE:
                op === '='
                  ? v
                  : op === '%=' && !cpp
                    ? block('lesson_py_mod', { A: variable(key), B: v })
                    : binary(op.slice(0, -1), variable(key), v),
            },
            { NAME: key },
          ),
        );
        continue;
      }
      if (!cpp && /^arm(?:Joint|Tool|Gripper)/.test(name)) fail(line);
      const args = argumentsOf(row);
      const arg = (i: number) => value(args[i] ?? []);
      const choice = (i: number) => {
        if (args[i]?.length !== 1) fail(line);
        return enumValue(args[i]![0]!).toUpperCase();
      };
      const n = (length: number) => {
        if (args.length !== length) fail(line);
      };
      const step = 'lesson_' + name;
      if (isStudioStep(step)) {
        const empty = studioSteps[step].initial === null;
        n(empty ? 0 : 1);
        add(block(step, empty ? {} : { VALUE: arg(0) }));
        continue;
      }
      switch (name) {
        case 'pen':
        case 'claw':
        case 'suction':
          n(0);
          add(block('lesson_tool', {}, { TOOL: name === 'claw' ? 'gripper' : name }));
          break;
        case 'on':
        case 'off':
          n(0);
          add(block('lesson_tool_active', {}, { ACTIVE: name === 'on' ? 'ON' : 'OFF' }));
          break;
        case 'stop':
          if (args.length > 1) fail(line);
          add(
            args.length
              ? block('robot_motor_stop', {}, { MOTOR: motor(choice(0)) })
              : block('robot_stop'),
          );
          break;
        case 'wheel': {
          n(2);
          const side = motor(choice(0));
          if (side !== 'LEFT' && side !== 'RIGHT')
            fail(line, 'Выберите левый (1) или правый (2) мотор.');
          add(block('lesson_wheel', { ANGLE: arg(1) }, { MOTOR: side }));
          break;
        }
        case 'drive':
        case 'spin': {
          const both = args.length === 1;
          n(name === 'spin' || both ? 1 : 2);
          // Blocks with an explicit direction take a magnitude. Preserve the
          // signed short notation and evaluate a dynamic expression only once.
          const input = arg(both ? 0 : 1);
          const reverse = input.type === 'asa_number' && Number(input.fields?.VALUE) < 0;
          const speed = reverse ? literal(-Number(input.fields?.VALUE)) : input;
          const direction = reverse ? 'BACKWARD' : 'FORWARD';
          if (name === 'spin')
            add(block('robot_turn', { SPEED: speed }, { DIRECTION: reverse ? 'LEFT' : 'RIGHT' }));
          else
            add(
              both
                ? block('robot_motors', { SPEED: speed }, { DIRECTION: direction })
                : block(
                    'robot_motor',
                    { SPEED: speed },
                    { DIRECTION: direction, MOTOR: motor(choice(0)) },
                  ),
            );
          break;
        }
        case 'randomSeed':
          n(1);
          add(block('lesson_random_seed', { VALUE: arg(0) }));
          break;
        case 'pin': {
          n(2);
          const mode = choice(1);
          if (!['IN', 'OUT', 'PULL'].includes(mode)) fail(line, 'Выберите режим in, out или pull.');
          add(
            block(
              'lesson_pin_mode',
              { PIN: arg(0) },
              { MODE: mode === 'IN' ? 'INPUT' : mode === 'OUT' ? 'OUTPUT' : 'INPUT_PULLUP' },
            ),
          );
          break;
        }
        case 'pinMode': {
          n(2);
          add(block('lesson_pin_mode', { PIN: arg(0) }, { MODE: choice(1) }));
          break;
        }
        case 'digitalWrite':
        case 'analogWrite':
          n(2);
          add(
            block(
              'lesson_pin_write',
              { PIN: arg(0), VALUE: arg(1) },
              { MODE: name === 'analogWrite' ? 'ANALOG' : 'DIGITAL' },
            ),
          );
          break;
        case 'servoWrite':
          if (args.length === 2 && choice(0) !== '3')
            fail(line, 'Сервопривод толкателя подключён к D3.');
          if (args.length !== 2) n(1);
          add(block('lesson_servo', { ANGLE: arg(args.length - 1) }));
          break;
        case 'robotServo.write':
          n(1);
          add(block('lesson_servo', { ANGLE: arg(0) }));
          break;
        case 'sensors.begin':
        case 'motors.begin':
          // Runtime bindings are already established before setup().
          n(0);
          break;
        case 'wheels':
        case 'motors.wheels':
          n(2);
          add(block('robot_wheels', { LEFT: arg(0), RIGHT: arg(1) }));
          break;
        case 'motors.set': {
          n(3);
          const MOTOR = choice(0),
            DIRECTION = choice(1);
          add(
            MOTOR === 'ALL'
              ? block('robot_motors', { SPEED: arg(2) }, { DIRECTION })
              : block('robot_motor', { SPEED: arg(2) }, { MOTOR, DIRECTION }),
          );
          break;
        }
        case 'motors.turn':
          n(2);
          add(block('robot_turn', { SPEED: arg(1) }, { DIRECTION: choice(0) }));
          break;
        case 'motors.stop':
          if (args.length > 1) fail(line);
          add(block('robot_motor_stop', {}, { MOTOR: args.length ? choice(0) : 'ALL' }));
          break;
        case 'wait':
        case 'delay':
        case 'delayMicroseconds':
          n(1);
          add(
            block(
              'asa_wait',
              { TIME: arg(0) },
              {
                UNIT:
                  name === 'wait' ? 'SECONDS' : name === 'delay' ? 'MILLISECONDS' : 'MICROSECONDS',
              },
            ),
          );
          break;
        case 'motors.lift':
        case 'pusher.angle':
        case 'robot.servo':
          n(1);
          add(block(name === 'motors.lift' ? 'lesson_lift' : 'lesson_servo', { ANGLE: arg(0) }));
          break;
        case 'robot.joint':
        case 'armJoint':
          n(2);
          add(block('lesson_joint_set', { ANGLE: arg(1) }, { JOINT: choice(0) }));
          break;
        case 'robot.gripper':
        case 'armGripper':
          n(1);
          add(block('lesson_gripper', { GRIPPER: arg(0) }));
          break;
        case 'robot.tool':
        case 'armTool':
          n(1);
          add(block('lesson_tool', {}, { TOOL: choice(0).toLowerCase() }));
          break;
        case 'robot.activate':
        case 'robot.tool_active':
        case 'armToolActive': {
          n(1);
          if (
            args[0]!.length !== 1 ||
            !['TRUE', 'FALSE', '1', '0'].includes(enumValue(args[0]![0]!).toUpperCase())
          ) {
            const enabled = arg(0);
            if (enabled.type === 'asa_number')
              fail(line, 'Для включения инструмента укажите True или False.');
            add(block('lesson_tool_enable', { VALUE: enabled }));
            break;
          }
          const on = choice(0);
          add(
            block('lesson_tool_active', {}, { ACTIVE: on === 'TRUE' || on === '1' ? 'ON' : 'OFF' }),
          );
          break;
        }
        case 'Serial.begin': {
          n(1);
          // Match the imported Arduino unsigned-long argument. The Studio
          // program monitor has no hardware baud clock to configure.
          const baud = arg(0);
          const rate = baud.type === 'asa_number' ? Number(baud.fields?.VALUE) : NaN;
          if (!cpp || !Number.isSafeInteger(rate) || rate < 1 || rate > 0xffffffff)
            fail(line, 'Скорость порта должна быть целым числом от 1 до 4294967295.');
          break;
        }
        case 'print':
        case 'Serial.println':
        case 'Serial.print': {
          const same =
            name === 'Serial.print' ||
            (name === 'print' && args.length === 2 && /^end=(?:""|'')$/.test(args[1]!.join('')));
          if (!(same && name === 'print')) n(1);
          const text = args[0]!;
          if (text.length === 1 && quoted.test(text[0]!))
            add(
              block(
                'lesson_write',
                { TEXT: block('asa_text', {}, { VALUE: messageText(text[0]!) }) },
                { ENDING: same ? 'NONE' : 'LINE' },
              ),
            );
          else
            add(block('lesson_serial_print', { TEXT: arg(0) }, { ENDING: same ? 'NONE' : 'LINE' }));
          break;
        }
        default: {
          const fn = methods.get(raw);
          if (!fn || ['setup', 'loop'].includes(name) || calls.includes(raw))
            fail(line, 'Проверьте имя команды «' + name + '».');
          const parameter = fn.tokens.at(-2)!;
          n(parameter === '(' ? 0 : 1);
          add(
            block(
              'lesson_call',
              {
                VALUE: args.length ? arg(0) : undefined,
                DO: sequence(fn.children!, 0, [...calls, raw]),
              },
              args.length ? { NAME: parameter } : undefined,
            ),
          );
        }
      }
    }
    return first;
  }
  const programs = [
    setup.concat(methods.get('setup')?.children ?? []),
    methods.get('loop')?.children ?? [],
  ];
  programs.forEach((body, k) => {
    const child = sequence(body);
    if (child) roots.blocks.blocks[k]!.inputs = { DO: { block: child } };
  });
  return {
    workspace: checkStudioTextWorkspace(roots),
    standalone: methods.size === 0,
    holdOutputs:
      (methods.has('loop') || (cpp && methods.has('setup'))) &&
      !roots.blocks.blocks[1]!.inputs?.DO?.block,
  };
}

// This dispatch runs only inside a Studio program. The circuit editor has its own compiler.
export function extendedStudioText(source: string, cpp = false) {
  source = source.replace(/"(?:\\.|[^"\\\n])*"|'[^'\n]*'|\/\/[^\n]*|#[^\n]*/g, (token) =>
    quoted.test(token) ? '""' : '',
  );
  // A standalone C++ wait has no setup/loop wrapper. Check the first statement
  // after removing comments, without rerouting wrapped or legacy Python programs.
  if (cpp && /^\s*wait\s*\(/.test(source)) return true;
  for (const [, call] of source.matchAll(/(?:^|[^.\w])([a-zA-Z_]\w*)\s*\(/g))
    if (quickCalls.has(call!)) return true;
  if (/\b(?:do\s*\{|(?:const|unsigned|byte|boolean)\s+\w+)|(?:\+\+|--)/.test(source)) return true;
  if (
    /\b(?:randomSeed|random|switch|servoRead|servoWrite|robotServo\.(?:read|write)|pinMode|analogWrite|analogRead|digitalWrite|digitalRead|pulseIn|range|for)\s*\(|\b_vars\s*\[/.test(
      source,
    )
  )
    return true;
  if (
    /\b(?:sensors\.(?:distance_cm|distanceCm)\s*\(\s*[^)\s]|sensors\.motor_?(?:angle|power|turns)\s*\(|(?:sensors|motors)\.begin\s*\()|(?:^|[^.\w])(?:distanceCm|wheels)\s*\(/i.test(
      source,
    )
  )
    return true;
  if (
    /(?:^|[\n;{])\s*(?:(?:float|int|double|bool|long)\s+)?[a-zA-Z_]\w*\s*[-+*/%]?=(?!=)/.test(
      source,
    )
  )
    return true;
  if (/\bSerial\.(?:println|print|read|available|begin)\s*\(/.test(source)) return true;
  return /\b(?:input|keyboard|pointer|pusher|robot|random|math)\.|\b(?:sensors\.(?:distance|reflection|reflectance|line|mark)\s*\(|motors\.(?:lift_angle|lift_load|lift_blocked|power|rpm|angle|slip|turns|torque)\s*\(|while\b|elif\b|break\b|continue\b|return\b|(?:int|float|abs|min|max|random_int|map_range|map|constrain|serialAvailable|serialRead|millis|micros|print|fmod|floor_div|delay|delayMicroseconds)\s*\(|(?:def|void)\s+(?!loop\b|setup\b)\w+)/.test(
    source,
  );
}
