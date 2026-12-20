import { STUDIO_RANGE_PORTS } from '@asa-lab/robotics/world-document';
import {
  createStudioBlockWorkspace,
  parseStudioBlockWorkspace,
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
    const row: Row = { line: at, tokens: pending };
    pending = [];
    current().rows.push(row);
    if (open) {
      if (stack.length > 24) fail(at, 'Слишком много вложенных условий.');
      row.children = [];
      stack.push({ indent: -1, rows: row.children });
    }
  }
  for (const [i, raw] of source.replace(/\r\n?/g, '\n').split('\n').entries()) {
    const line = raw.replace(/\t/g, '    ');
    if (
      !cpp &&
      /^\s*(from asa_robot import [\w ,]+|import (?:math|random)|global [\w ,]+)\s*$/.test(line)
    )
      continue;
    const parts =
      line.match(
        /"[^"\n]*"|'[^'\n]*'|\/\/.*|#.*|[A-Za-z_]\w*(?:(?:\.|::)\w+)*|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|\+\+|--|[<>=!+*/%-]=|&&|\|\||\S/g,
      ) ?? [];
    for (const t of parts) {
      if (t.startsWith(cpp ? '//' : '#')) break;
      if (pending.length === 0) at = i + 1;
      if (t === '(') level++;
      if (t === ')' && --level < 0) fail(at);
      if (cpp && level === 0 && [';', '{', '}'].includes(t)) {
        if (t === '}') {
          if (pending.length || stack.length === 1) fail(at);
          stack.pop();
        } else append(t === '{');
      } else pending.push(t);
    }
    if (cpp || !pending.length) continue;
    const indent = line.length - line.trimStart().length;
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
const operators = new Map<string, [number, string]>([
  ['or', [1, 'logic_or']],
  ['||', [1, 'logic_or']],
  ['and', [2, 'logic_and']],
  ['&&', [2, 'logic_and']],
  ['==', [3, 'compare_eq']],
  ['!=', [3, 'compare_ne']],
  ['<', [3, 'compare_lt']],
  ['>', [3, 'compare_gt']],
  ['<=', [3, 'compare_le']],
  ['>=', [3, 'compare_ge']],
  ['+', [4, 'math_add']],
  ['-', [4, 'math_minus']],
  ['*', [5, 'math_multiply']],
  ['/', [5, 'math_divide']],
  ['%', [5, 'math_mod']],
]);
const id = /^[A-Za-z_]\w*$/;
const quoted = /^(?:"[^"]*"|'[^']*')$/;
const enumValue = (t: string) => t.replace(/^.*::/, '').replace(/^["']|["']$/g, '');
const binary = (op: string, a: Block, b: Block) =>
  block('lesson_' + operators.get(op)![1], { A: a, B: b });

function expression(tokens: string[], line: number): Block {
  let pos = 0;
  const requireToken = (t: string) => {
    if (tokens[pos++] !== t) fail(line);
  };
  function parse(min: number, depth: number): Block {
    if (depth > 32) fail(line, 'Разделите длинное выражение.');
    const t = tokens[pos++] ?? '';
    const inner = (prec = 1) => parse(prec, depth + 1);
    let left: Block;
    if (t === '(') {
      left = inner();
      requireToken(')');
    } else if (t === '!' || t === 'not')
      left = block('lesson_logic_not', { VALUE: inner(t === '!' ? 6 : 3) });
    else if (t === '-' || t === '+') {
      left = inner(6);
      if (t === '-') left = binary('-', literal(0), left);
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
        case 'int':
          left = block('lesson_int', { VALUE: inner() });
          break;
        case 'float':
          left = inner();
          break;
        case 'millis':
        case 'micros':
        case 'abs':
          left = block('lesson_' + t, t === 'abs' ? { VALUE: inner() } : {});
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
        case 'sensors.reflection':
        case 'sensors.reflectance':
        case 'sensors.line': {
          const side = field().toLowerCase();
          const index =
            side === 'left'
              ? '0'
              : side === 'right'
                ? '1'
                : side === 'center' || side === 'third'
                  ? '2'
                  : side;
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
          left = block('lesson_motor_' + t.slice(7), {}, { MOTOR: field().toUpperCase() });
          break;
        case 'keyboard.pressed':
        case 'input.key_pressed':
        case 'input.keyPressed': {
          const name = field()
            .toLowerCase()
            .replace(/^(?:arrow|key|digit)/, '');
          const token = name.charAt(0).toUpperCase() + name.slice(1);
          const key = /^[a-z]$/.test(name)
            ? 'Key' + token
            : /^\d$/.test(name)
              ? 'Digit' + name
              : ['space', 'escape', 'enter'].includes(name)
                ? token
                : 'Arrow' + token;
          left = block('lesson_key_pressed', {}, { KEY: key });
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
    } else if (id.test(t)) left = variable(t);
    else fail(line);
    while (pos < tokens.length) {
      const sign = tokens[pos]!,
        info = operators.get(sign);
      if (!info || info[0] < min) break;
      pos++;
      const color = tokens[pos] ?? '';
      if (
        left.type === 'lesson_ev3_color' &&
        (sign === '==' || sign === '!=') &&
        quoted.test(color)
      ) {
        if (!/^#[0-9a-f]{6}$/i.test(color.slice(1, -1)))
          fail(line, 'Задайте цвет в формате #RRGGBB.');
        pos++;
        left = binary(sign, left, literal(parseInt(color.slice(2, -1), 16)));
      } else left = binary(sign, left, inner(info[0] + 1));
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
  if (source.length > STUDIO_DRIVE_MAX_SOURCE_LENGTH) throw Error('Программа слишком длинная.');
  const roots = createStudioBlockWorkspace(),
    setup: Row[] = [],
    methods = new Map<string, Row>();
  for (const row of suites(source, cpp)) {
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
  function sequence(rows: Row[], loops = 0, calls: string[] = []): Block | undefined {
    let first: Block | undefined, last: Block | undefined;
    function add(b: Block) {
      if (last) last.next = { block: b };
      else first = b;
      last = b;
    }
    for (let k = 0; k < rows.length; k++) {
      const row = rows[k]!,
        { line, tokens: t, children } = row;
      if (++count > 256 || calls.length > 8) fail(line, 'Слишком много команд.');
      const name = t[0]!,
        value = (part: string[]) => expression(part, line);
      if (children) {
        const body = (isLoop = false) => sequence(children, loops + Number(isLoop), calls);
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
            const alt = sequence(more.children, loops, calls);
            if (head === 'else' && more.tokens.length === 1) {
              if (alt) parent.inputs!.ELSE = { block: alt };
              break;
            }
            if (head === 'else' && more.tokens[1] !== 'if') fail(more.line);
            const next = block('lesson_if', {
              CONDITION: expression(more.tokens.slice(head === 'else' ? 2 : 1), more.line),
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
            to: Block;
          if (!cpp && t[2] === 'in' && t[3] === 'range') {
            const args = argumentsOf({ ...row, tokens: t.slice(3) });
            if (args.length === 2) from = value(args[0]!);
            else if (args.length !== 1) fail(line);
            to = value(args.at(-1)!);
          } else if (cpp) {
            const split = t.indexOf(';'),
              end = t.lastIndexOf(';');
            index = t[3]!;
            if (
              t[1] !== '(' ||
              t[2] !== 'int' ||
              t[4] !== '=' ||
              split === end ||
              t[split + 1] !== index ||
              t[split + 2] !== '<' ||
              !['++' + index, index + '++'].includes(t.slice(end + 1, -1).join('')) ||
              t.at(-1) !== ')'
            )
              fail(line);
            from = value(t.slice(5, split));
            to = value(t.slice(split + 3, end));
          } else fail(line);
          add(
            block(
              'lesson_for',
              { FROM: from, TO: binary('-', to, literal(1)), DO: body(true) },
              { NAME: index === '_' ? 'i' : index, DIRECTION: 'UP' },
            ),
          );
          continue;
        }
        fail(line);
      }
      if (t.length === 1 && name === 'pass' && !cpp) continue;
      if (t.length === 1 && ['continue', 'break', 'return'].includes(name)) {
        if (!loops && name !== 'return') fail(line, 'Команда вне цикла.');
        add(block('lesson_' + name));
        continue;
      }
      const start = cpp && ['int', 'float', 'double', 'bool', 'long'].includes(name) ? 1 : 0;
      const op = t[start + 1] ?? '';
      if (['=', '+=', '-=', '*=', '/=', '%='].includes(op)) {
        const key = t[start]!;
        if (!id.test(key)) fail(line);
        const v = value(t.slice(start + 2));
        add(
          block(
            'lesson_var_set',
            { VALUE: op === '=' ? v : binary(op[0]!, variable(key), v) },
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
      switch (name) {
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
          const on = choice(0);
          if (!(name === 'robot.activate' ? ['0', '1'] : ['TRUE', 'FALSE']).includes(on))
            fail(line);
          add(
            block('lesson_tool_active', {}, { ACTIVE: on === 'TRUE' || on === '1' ? 'ON' : 'OFF' }),
          );
          break;
        }
        case 'Serial.begin':
          n(1);
          if (!cpp || choice(0) !== '9600') fail(line);
          break;
        case 'print':
        case 'Serial.println':
        case 'Serial.print': {
          n(1);
          const text = args[0]!;
          if (text.length === 1 && quoted.test(text[0]!))
            add(
              block(
                'lesson_write',
                { TEXT: block('asa_text', {}, { VALUE: text[0]!.slice(1, -1) }) },
                { ENDING: name === 'Serial.print' ? 'NONE' : 'LINE' },
              ),
            );
          else
            add(
              block(
                'lesson_serial_print',
                { TEXT: arg(0) },
                { ENDING: name === 'Serial.print' ? 'NONE' : 'LINE' },
              ),
            );
          break;
        }
        default: {
          const fn = methods.get(name);
          if (!fn || ['setup', 'loop'].includes(name) || calls.includes(name))
            fail(line, 'Проверьте имя команды «' + name + '».');
          const parameter = fn.tokens.at(-2)!;
          n(parameter === '(' ? 0 : 1);
          add(
            block(
              'lesson_call',
              {
                VALUE: args.length ? arg(0) : undefined,
                DO: sequence(fn.children!, 0, [...calls, name]),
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
  return parseStudioBlockWorkspace(roots);
}

// Preserve the hardware compiler for existing sketches, including the Arduino pin API.
export function extendedStudioText(source: string) {
  source = source.replace(/"[^"\n]*"|'[^'\n]*'|\/\/[^\n]*|#[^\n]*/g, (token) =>
    quoted.test(token) ? '""' : '',
  );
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
  if (
    /\bSerial\.(?:println|print|read|available)\s*\(/.test(source) &&
    !/\bSerial\.begin\(/.test(source)
  )
    return true;
  return /\b(?:input|keyboard|pointer|pusher|robot|random|math)\.|\b(?:sensors\.(?:distance|reflection|reflectance|line|mark)\s*\(|motors\.(?:lift_angle|lift_load|lift_blocked|power|rpm|angle|slip|turns|torque)\s*\(|while\b|elif\b|break\b|continue\b|return\b|(?:int|float|abs|min|max|random_int|map_range|map|constrain|serialAvailable|serialRead|millis|micros|print|fmod|delay|delayMicroseconds)\s*\(|(?:def|void)\s+(?!loop\b|setup\b)\w+)/.test(
    source,
  );
}
