import {
  isStudioStep,
  studioSteps,
  travel,
  rotateWheel,
  type ChassisDimensions,
} from './studio-steps.js';
import { studioPins, counter } from './studio-expressions.js';
import type { StudioBlock as Block, StudioBlockWorkspace } from './studio-blocks.js';
import type { StudioArmSettings } from './studio-assembly.js';

export interface LessonInput {
  readonly serial?: number[];
  readonly keys: ReadonlySet<string>;
  readonly pointer?: { x: number; y: number } | undefined;
}
const floor = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const pick = (b: Block, key: string) => b.inputs?.[key]?.block ?? b.inputs?.[key]?.shadow;
function field(b: Block, key: string) {
  const value = b.fields?.[key];
  if (value === undefined) throw Error('Выберите параметр блока.');
  return String(value);
}
function live(b: Block) {
  return b.enabled !== false && !b.disabledReasons?.length;
}
function hat(ws: StudioBlockWorkspace, type: string) {
  const b = ws.blocks.blocks.find((b) => b.type === type);
  let first = b && live(b) ? pick(b, 'DO') : undefined;
  while (first && !live(first)) first = first.next?.block;
  return first;
}
function* chain(first?: Block) {
  for (let b = first; b; b = b.next?.block) if (live(b)) yield b;
}
const binary: Record<string, string> = {
  lesson_compare_lt: '<',
  lesson_compare_ne: '!=',
  lesson_compare_le: '<=',
  lesson_compare_ge: '>=',
  lesson_compare_gt: '>',
  lesson_math_minus: '-',
  lesson_math_add: '+',
  lesson_math_multiply: '*',
  lesson_math_divide: '/',
  lesson_logic_and: '&&',
  lesson_logic_or: '||',
  lesson_compare_eq: '==',
  lesson_math_mod: '%',
};
const ops: Record<string, string> = { ADD: '+', SUB: '-', MUL: '*', DIV: '/' };
const op = (b: Block) => (b.type === 'studio_math' ? ops[field(b, 'OP')] : binary[b.type]);
function comparison(symbol: string, a: number, b: number) {
  switch (symbol) {
    case '<':
      return a < b;
    case '>':
      return a > b;
    case '<=':
      return a <= b;
    case '>=':
      return a >= b;
    case '==':
      return a === b;
    case '!=':
      return a !== b;
    default:
      throw Error('Выберите знак сравнения.');
  }
}
function chainParts(node: Block) {
  const operands: Block[] = [];
  const signs: string[] = [];
  while (node.type === 'lesson_compare_chain') {
    operands.push(requireInput(node, 'A'));
    signs.push(field(node, 'OP'));
    node = requireInput(node, 'B');
  }
  if (!node.type.startsWith('lesson_compare_') || !op(node))
    throw Error('Завершите цепочку сравнений.');
  operands.push(requireInput(node, 'A'), requireInput(node, 'B'));
  signs.push(op(node)!);
  return { operands, signs };
}
const unit = (b: Block) =>
  ({ SECONDS: 1, MILLISECONDS: 1000, MICROSECONDS: 1e6 })[field(b, 'UNIT')] ?? 1;
function requireInput(b: Block, key: string) {
  const child = pick(b, key);
  if (!child || !live(child)) throw Error('Заполните входы программы.');
  return child;
}
// Text views are rendered from the very same checked graph as the simulation.
// Strings and comments are data. The simulator never evaluates a generated script.
export function lessonSource(
  ws: StudioBlockWorkspace,
  cpp: boolean,
  literal?: (block: Block, key: string, formatted: string) => string,
  format: 'full' | 'short' | 'legacy-python' = 'full',
) {
  const short = format === 'short';
  const legacyPython = format === 'legacy-python';
  function parameter(b: Block, key: string, formatted: string) {
    return literal ? literal(b, key, formatted) : formatted;
  }
  const names = new Set<string>();
  const declared = new Set<string>();
  const once = short && !hat(ws, 'robot_forever') && !!hat(ws, 'robot_start');
  const negate = (s: string) => (s.startsWith('-') ? s.slice(1) : '-' + s);
  const quote = (s: string) => JSON.stringify(s);
  function value(b: Block, condition = false): string {
    const v = (key: string, truth = false): string => value(requireInput(b, key), truth);
    if (b.type === 'lesson_compare_chain') {
      const { operands, signs } = chainParts(b);
      const parts = operands.map((operand) => value(operand));
      if (!cpp) {
        return '(' + parts.map((text, i) => (i ? signs[i - 1] + ' ' + text : text)).join(' ') + ')';
      }
      // Keep direct C++ comparisons for stable samples. For expressions with
      // side effects, the bounded Studio chain reads each middle operand once.
      if (
        operands
          .slice(1, -1)
          .every((operand) =>
            [
              'asa_number',
              'lesson_var_get',
              'lesson_lift_angle',
              'lesson_lift_blocked',
              'lesson_lift_load',
            ].includes(operand.type),
          )
      ) {
        return (
          '(' +
          signs.map((sign, i) => parts[i] + ' ' + sign + ' ' + parts[i + 1]).join(' && ') +
          ')'
        );
      }
      return (
        'chain(' +
        parts.map((text, i) => (i ? quote(signs[i - 1]!) + ', ' + text : text)).join(', ') +
        ')'
      );
    }
    if (b.type === 'lesson_py_mod') {
      return cpp ? 'mod(' + v('A') + ', ' + v('B') + ')' : '(' + v('A') + ' % ' + v('B') + ')';
    }
    const symbol = op(b);
    // Only the exact-source compatibility check uses these old spellings.
    // In the saved graph, logical operators returned 0/1 and % used the
    // dividend's sign even though the Python preview omitted the conversions.
    if (legacyPython) {
      if (b.type === 'lesson_logic_not') return 'not (' + v('VALUE') + ')';
      if (symbol === '%' || symbol === '&&' || symbol === '||') {
        const sign = symbol === '%' ? ' % ' : symbol === '&&' ? ' and ' : ' or ';
        return '(' + v('A') + sign + v('B') + ')';
      }
    }
    const pythonValue = b.type === 'lesson_py_and' || b.type === 'lesson_py_or';
    if (pythonValue || symbol === '&&' || symbol === '||') {
      const and = b.type === 'lesson_py_and' || symbol === '&&';
      if (cpp && pythonValue && !condition)
        return (and ? 'and_value(' : 'or_value(') + v('A') + ', ' + v('B') + ')';
      const truth = condition || !pythonValue;
      const sign = cpp ? (and ? ' && ' : ' || ') : and ? ' and ' : ' or ';
      const expr = '(' + v('A', truth) + sign + v('B', truth) + ')';
      return !cpp && !pythonValue && !condition ? 'bool' + expr : expr;
    }
    if (b.type === 'lesson_logic_not') return (cpp ? '!(' : '(not ') + v('VALUE', true) + ')';
    if (b.type === 'lesson_bool') return 'bool(' + v('VALUE', true) + ')';
    if (!cpp && symbol === '%')
      return (short ? 'fmod(' : 'math.fmod(') + v('A') + ', ' + v('B') + ')';
    if (short) {
      switch (b.type) {
        case 'lesson_pin_read':
          return (field(b, 'MODE') === 'ANALOG' ? 'adc' : 'bit') + '(' + v('PIN') + ')';
        case 'lesson_pulse':
          return 'echo(' + [v('PIN'), v('LEVEL'), v('TIME')].join(', ') + ')';
        case 'lesson_floor_div':
          if (cpp) return 'div(' + v('A') + ', ' + v('B') + ')';
          break;
        case 'lesson_servo_read':
          return 'push_pos()';
        case 'lesson_available':
          return 'ready()';
        case 'lesson_read':
          return 'read()';
        case 'lesson_random':
          return 'rand(' + v('MIN') + ', ' + v('MAX') + ')';
        case 'lesson_ev3_color':
          return 'color()';
        case 'lesson_color':
          return 'color(' + quote(field(b, 'CHANNEL')) + ')';
        case 'lesson_mark':
          return 'mark()';
        case 'lesson_range':
          return 'dist(' + field(b, 'PORT') + ')';
        case 'lesson_distance':
          return 'dist()';
        case 'lesson_map':
          return (
            'map(' + ['VALUE', 'MIN', 'MAX', 'LOW', 'HIGH'].map((key) => v(key)).join(', ') + ')'
          );
        case 'lesson_lift_load':
          return 'load()';
        case 'lesson_lift_blocked':
          return 'stuck()';
        case 'lesson_lift_angle':
          return 'height()';
        case 'lesson_motor_angle':
        case 'lesson_motor_torque':
        case 'lesson_motor_slip':
        case 'lesson_motor_rpm':
        case 'lesson_motor_turns':
        case 'lesson_motor_power':
          return (
            (b.type === 'lesson_motor_power' ? 'watts' : b.type.slice(13)) +
            '(' +
            (field(b, 'MOTOR') === 'LEFT' ? 1 : 2) +
            ')'
          );
        case 'lesson_line':
        case 'lesson_reflectance':
          return (
            (b.type === 'lesson_line' ? 'line' : 'light') +
            '(' +
            (field(b, 'INDEX') === '0' ? '' : Number(field(b, 'INDEX')) + 1) +
            ')'
          );
        case 'lesson_key_pressed':
          return (
            'key(' +
            quote(
              field(b, 'KEY')
                .replace(/^(Arrow|Key|Digit)/, '')
                .toLowerCase(),
            ) +
            ')'
          );
        case 'lesson_pointer_available':
          return 'touch()';
        case 'lesson_pointer_x':
          return 'x()';
        case 'lesson_pointer_y':
          return 'y()';
        case 'lesson_constrain':
          return 'limit(' + [v('VALUE'), v('MIN'), v('MAX')].join(', ') + ')';
      }
    }
    if (symbol) return '(' + v('A') + ' ' + symbol + ' ' + v('B') + ')';
    switch (b.type) {
      case 'asa_number':
        return parameter(b, 'VALUE', String(Number(field(b, 'VALUE'))));
      case 'asa_text':
        return parameter(b, 'VALUE', quote(field(b, 'VALUE')));
      case 'lesson_servo_read':
        return 'servoRead(3)';
      case 'lesson_floor_div':
        return cpp
          ? 'floor_div(' + v('A') + ', ' + v('B') + ')'
          : '(' + v('A') + ' // ' + v('B') + ')';
      case 'lesson_pin_read':
        return (
          (field(b, 'MODE') === 'ANALOG' ? 'analogRead' : 'digitalRead') + '(' + v('PIN') + ')'
        );
      case 'lesson_pulse':
        return 'pulseIn(' + v('PIN') + ', ' + v('LEVEL') + ', ' + v('TIME') + ')';
      case 'lesson_var_get':
      case 'studio_get': {
        const name = field(b, 'NAME');
        if (once && !declared.has(name)) names.add(name);
        return name;
      }
      case 'lesson_available':
        return 'Serial.available()';
      case 'lesson_read':
        return 'Serial.read()';
      case 'lesson_boolean':
        return field(b, 'VALUE') === 'TRUE' ? (cpp ? 'true' : 'True') : cpp ? 'false' : 'False';
      case 'lesson_random':
        return 'random_int(' + v('MIN') + ', ' + v('MAX') + ')';
      case 'lesson_micros':
        return 'micros()';
      case 'lesson_ev3_color':
        return 'sensors.color()';
      case 'lesson_mark':
        return 'sensors.on_mark()';
      case 'lesson_byte':
      case 'lesson_int':
        return b.type.slice(7) + '(' + v('VALUE') + ')';
      case 'lesson_millis':
        return 'millis()';
      case 'lesson_color':
        return 'sensors.color("' + field(b, 'CHANNEL') + '")';
      case 'lesson_range':
        return 'sensors.distance_cm(' + parameter(b, 'PORT', field(b, 'PORT')) + ')';
      case 'lesson_math_max':
      case 'lesson_math_min':
        return b.type.slice(-3) + '(' + v('A') + ', ' + v('B') + ')';
      case 'lesson_distance':
        return 'sensors.distance()';
      case 'lesson_map':
        return (
          'map_range(' +
          ['VALUE', 'MIN', 'MAX', 'LOW', 'HIGH'].map((key) => v(key)).join(', ') +
          ')'
        );
      case 'lesson_abs':
        return 'abs(' + v('VALUE') + ')';
      case 'lesson_lift_load':
      case 'lesson_lift_blocked':
      case 'lesson_lift_angle':
        return 'motors.' + b.type.slice(7) + '()';
      case 'lesson_motor_angle':
      case 'lesson_motor_torque':
      case 'lesson_motor_slip':
      case 'lesson_motor_rpm':
      case 'lesson_motor_power':
      case 'lesson_motor_turns':
        return (
          'motors.' +
          b.type.slice(13) +
          '(' +
          parameter(b, 'MOTOR', quote(field(b, 'MOTOR').toLowerCase())) +
          ')'
        );
      case 'lesson_line':
      case 'lesson_reflectance':
        return 'sensors.' + b.type.slice(7) + '(' + parameter(b, 'INDEX', field(b, 'INDEX')) + ')';
      case 'lesson_key_pressed':
        return 'keyboard.pressed(' + parameter(b, 'KEY', quote(field(b, 'KEY'))) + ')';
      case 'lesson_pointer_available':
      case 'lesson_pointer_x':
      case 'lesson_pointer_y':
        return 'pointer.' + b.type.slice(15) + '()';
      case 'lesson_constrain':
        return 'constrain(' + [v('VALUE'), v('MIN'), v('MAX')].join(', ') + ')';
      default:
        throw Error('Неизвестный вход команды.');
    }
  }
  let count = 0;
  function body(first: Block | undefined, depth: number): string[] {
    const lines: string[] = [],
      pad = (cpp ? '  ' : '    ').repeat(depth);
    let statements = 0;
    for (const b of chain(first)) {
      const v = (key: string) => value(requireInput(b, key)),
        f = (key: string) => parameter(b, key, quote(field(b, key).toLowerCase()));
      const write = (line: string) => lines.push(pad + line + (cpp ? ';' : ''));
      const kind = b.type;
      if (kind === 'asa_comment') {
        lines.push(pad + (cpp ? '// ' : '# ') + field(b, 'TEXT').replace(/[\r\n]/g, ' '));
        continue;
      }
      statements++;
      if (kind === 'lesson_wheel') {
        write('wheel(' + (field(b, 'MOTOR') === 'LEFT' ? 1 : 2) + ', ' + v('ANGLE') + ')');
        continue;
      }
      if (isStudioStep(kind)) {
        write(kind.slice(7) + '(' + (studioSteps[kind].initial === null ? '' : v('VALUE')) + ')');
        continue;
      }
      if (short) {
        switch (kind) {
          case 'lesson_random_seed':
            write('seed(' + v('VALUE') + ')');
            continue;
          case 'lesson_pin_mode': {
            const mode = field(b, 'MODE');
            write(
              'pin(' +
                v('PIN') +
                ', ' +
                quote(mode === 'OUTPUT' ? 'out' : mode === 'INPUT' ? 'in' : 'pull') +
                ')',
            );
            continue;
          }
          case 'lesson_pin_write':
            write(
              (field(b, 'MODE') === 'ANALOG' ? 'pwm' : 'write') +
                '(' +
                v('PIN') +
                ', ' +
                v('VALUE') +
                ')',
            );
            continue;
          case 'asa_wait':
            write(
              (unit(b) === 1 ? 'wait' : unit(b) === 1000 ? 'ms' : 'us') + '(' + v('TIME') + ')',
            );
            continue;
          case 'robot_stop':
          case 'robot_motor_stop':
            write(
              'stop(' +
                (kind === 'robot_stop' || field(b, 'MOTOR') === 'ALL'
                  ? ''
                  : field(b, 'MOTOR') === 'LEFT'
                    ? 1
                    : 2) +
                ')',
            );
            continue;
          case 'robot_motors':
          case 'robot_motor':
            write(
              'drive(' +
                (kind === 'robot_motor' ? (field(b, 'MOTOR') === 'LEFT' ? '1, ' : '2, ') : '') +
                (field(b, 'DIRECTION') === 'FORWARD' ? v('SPEED') : negate(v('SPEED'))) +
                ')',
            );
            continue;
          case 'robot_turn':
            write(
              'spin(' + (field(b, 'DIRECTION') === 'LEFT' ? negate(v('SPEED')) : v('SPEED')) + ')',
            );
            continue;
          case 'robot_wheels':
            write('wheels(' + v('LEFT') + ', ' + v('RIGHT') + ')');
            continue;
          case 'lesson_write':
          case 'asa_serial_print':
          case 'lesson_serial_print':
            write((b.fields?.ENDING === 'NONE' ? 'say' : 'show') + '(' + v('TEXT') + ')');
            continue;
          case 'lesson_servo':
            write('push(' + v('ANGLE') + ')');
            continue;
          case 'lesson_lift':
            write('lift(' + v('ANGLE') + ')');
            continue;
          case 'lesson_joint_set':
            write('joint(' + field(b, 'JOINT') + ', ' + v('ANGLE') + ')');
            continue;
          case 'lesson_gripper':
            write('open(' + v('GRIPPER') + ')');
            continue;
          case 'lesson_tool':
            write((field(b, 'TOOL') === 'gripper' ? 'claw' : field(b, 'TOOL')) + '()');
            continue;
          case 'lesson_tool_active':
            write(field(b, 'ACTIVE') === 'ON' ? 'on()' : 'off()');
            continue;
        }
      }
      if (kind === 'lesson_stride') {
        const variable = field(b, 'NAME'),
          up = field(b, 'DIRECTION') === 'UP';
        const start = v('FROM'),
          end = v('TO'),
          step = v('STEP');
        if (!declared.has(variable)) names.add(variable);
        const head = cpp
          ? 'for (' +
            variable +
            ' = ' +
            start +
            '; ' +
            variable +
            (up ? ' <= ' : ' >= ') +
            end +
            '; ' +
            variable +
            (up ? ' += ' : ' -= ') +
            step +
            ') {'
          : 'for ' +
            variable +
            ' in range(' +
            start +
            ', ' +
            end +
            (up ? ' + 1, ' : ' - 1, -(') +
            step +
            (up ? '' : ')') +
            '):';
        lines.push(pad + head, ...body(pick(b, 'DO'), depth + 1));
        if (cpp) lines.push(pad + '}');
        continue;
      }
      if (
        kind === 'lesson_if' ||
        kind === 'lesson_for' ||
        kind === 'lesson_forever' ||
        kind === 'lesson_if_else' ||
        kind === 'lesson_while' ||
        kind === 'asa_repeat' ||
        kind === 'studio_if_distance' ||
        kind === 'studio_if_mark'
      ) {
        const loop = kind === 'lesson_while',
          i = 'i' + count++;
        if (kind === 'lesson_for' || kind === 'lesson_forever') {
          let control = cpp ? 'while (true)' : 'while True';
          if (kind === 'lesson_for') {
            const variable = field(b, 'NAME'),
              up = field(b, 'DIRECTION') === 'UP',
              start = v('FROM'),
              end = v('TO');
            if (!declared.has(variable)) names.add(variable);
            control = cpp
              ? 'for (' +
                variable +
                ' = ' +
                start +
                '; ' +
                variable +
                (up ? ' <= ' : ' >= ') +
                end +
                '; ' +
                variable +
                (up ? '++' : '--') +
                ')'
              : 'for ' +
                variable +
                ' in range(' +
                start +
                ', ' +
                end +
                (up ? ' + 1' : ' - 1, -1') +
                ')';
          }
          lines.push(pad + control + (cpp ? ' {' : ':'), ...body(pick(b, 'DO'), depth + 1));
          if (cpp) lines.push(pad + '}');
          continue;
        }
        const test =
          kind === 'studio_if_mark'
            ? short
              ? 'mark()'
              : 'sensors.mark()'
            : kind === 'studio_if_distance'
              ? (short ? 'dist() ' : 'sensors.distance() ') +
                { LT: '<', GT: '>', LE: '<=', GE: '>=', EQ: '==' }[field(b, 'OP')] +
                ' ' +
                v('CM')
              : kind === 'asa_repeat'
                ? v('COUNT')
                : value(requireInput(b, 'CONDITION'), true);
        const header =
          kind === 'asa_repeat'
            ? cpp
              ? short
                ? 'repeat(' + test + ')'
                : 'for (int ' + i + ' = 0; ' + i + ' < ' + test + '; ++' + i + ')'
              : 'for ' + i + ' in range(' + test + ')'
            : (loop ? 'while ' : 'if ') +
              (cpp && !(short && test.startsWith('(') && test.endsWith(')'))
                ? '(' + test + ')'
                : test);
        lines.push(pad + header + (cpp ? ' {' : ':'), ...body(pick(b, 'DO'), depth + 1));
        if (pick(b, 'ELSE'))
          lines.push(pad + (cpp ? '} else {' : 'else:'), ...body(pick(b, 'ELSE'), depth + 1));
        if (cpp) lines.push(pad + '}');
        continue;
      }
      switch (kind) {
        case 'lesson_break':
        case 'lesson_continue':
        case 'lesson_return':
          write(kind.slice(7));
          break;
        case 'lesson_var_set':
        case 'lesson_var_change':
        case 'studio_set':
        case 'studio_change': {
          const key = field(b, 'NAME');
          const rhs = v('VALUE');
          const change = kind.endsWith('change');
          // One-shot programs can declare a variable at its first unconditional assignment.
          // Preserve the model's zero for reads before assignment and conditional writes.
          const inline = once && depth === 0 && !change && !names.has(key) && !declared.has(key);
          if (inline) declared.add(key);
          else if (!declared.has(key)) names.add(key);
          write((cpp && inline ? 'double ' : '') + key + (change ? ' += ' : ' = ') + rhs);
          break;
        }
        case 'robot_motors':
        case 'robot_motor':
          write(
            'motors.set(' +
              (kind === 'robot_motor' ? f('MOTOR') : '"all"') +
              ', ' +
              f('DIRECTION') +
              ', ' +
              v('SPEED') +
              ')',
          );
          break;
        case 'robot_wheels':
          write('motors.wheels(' + v('LEFT') + ', ' + v('RIGHT') + ')');
          break;
        case 'robot_turn':
          write('motors.turn(' + f('DIRECTION') + ', ' + v('SPEED') + ')');
          break;
        case 'robot_motor_stop':
        case 'robot_stop':
          write('motors.stop(' + (kind === 'robot_stop' ? '"all"' : f('MOTOR')) + ')');
          break;
        case 'asa_wait':
          write('wait(' + v('TIME') + (unit(b) === 1 ? '' : ' / ' + unit(b)) + ')');
          break;
        case 'lesson_write':
        case 'asa_serial_print':
        case 'lesson_serial_print': {
          const same = b.fields?.ENDING === 'NONE';
          write(
            (cpp ? (same ? 'Serial.print' : 'Serial.println') : 'print') +
              '(' +
              v('TEXT') +
              (same && !cpp ? ', end=""' : '') +
              ')',
          );
          break;
        }
        case 'lesson_random_seed':
          write('randomSeed(' + v('VALUE') + ')');
          break;
        case 'lesson_pin_mode':
          write('pinMode(' + v('PIN') + ', ' + field(b, 'MODE') + ')');
          break;
        case 'lesson_pin_write':
          write(
            (field(b, 'MODE') === 'ANALOG' ? 'analogWrite' : 'digitalWrite') +
              '(' +
              v('PIN') +
              ', ' +
              v('VALUE') +
              ')',
          );
          break;
        case 'lesson_servo':
          write('robot.servo(' + v('ANGLE') + ')');
          break;
        case 'lesson_lift':
          write('motors.lift(' + v('ANGLE') + ')');
          break;
        case 'lesson_joint_set':
          write(
            'robot.joint(' + parameter(b, 'JOINT', field(b, 'JOINT')) + ', ' + v('ANGLE') + ')',
          );
          break;
        case 'lesson_gripper':
          write('robot.gripper(' + v('GRIPPER') + ')');
          break;
        case 'lesson_tool':
          write('robot.tool(' + f('TOOL') + ')');
          break;
        case 'lesson_tool_active':
          write('robot.activate(' + (field(b, 'ACTIVE') === 'ON' ? 1 : 0) + ')');
          break;
        default:
          throw Error('Проверьте команды программы.');
      }
    }
    if (!cpp && !statements) lines.push(pad + 'pass');
    return lines;
  }
  if (once) {
    const program = body(hat(ws, 'robot_start'), 0);
    const defaults = Array.from(
      names,
      (n) => (cpp ? 'double ' : '') + n + ' = 0' + (cpp ? ';' : ''),
    );
    return [...defaults, ...program].join('\n') + '\n';
  }
  const setup = body(hat(ws, 'robot_start'), 1),
    loop = body(hat(ws, 'robot_forever'), 1);
  const globals = names.size && !cpp ? ['    global ' + [...names].join(', ')] : [];
  return [
    ...Array.from(names, (n) => (cpp ? 'double ' : '') + n + ' = 0' + (cpp ? ';' : '')),
    cpp ? 'void setup() {' : 'def setup():',
    ...globals,
    ...setup,
    cpp ? '}' : '',
    cpp ? 'void loop() {' : 'def loop():',
    ...globals,
    ...loop,
    cpp ? '}' : '',
    '',
  ].join('\n');
}

interface Observations {
  /** Standalone simple-editor programs only. Explicit setup/loop keep their own lifecycle. */
  allowKeyBindings?: boolean;
  /** Imported empty loop() can latch outputs. A standalone motor switch also
   * needs to reach the wheels if the stack finishes before its first tick. */
  holdOutputs?: boolean | 'instant' | undefined;
  onStep?: ((id: string | undefined) => void) | undefined;
  chassis?: ChassisDimensions;
  ev3Color?: () => string;
  color?: (channel: string) => number;
  distance: (port?: number) => number;
  reflection: (index: number) => number;
  mark: () => boolean;
  input: LessonInput;
  rpm: number;
  /** Physical speed per unit duty for encoder plans only. */
  measuredRpm?: number | undefined;
  leadSeconds?: number | undefined;
  powerForSpeed?: ((rpm: number, limit: number, loadNm: number) => number) | undefined;
  drive?: () => import('./studio-actuators.js').DriveSample | undefined;
  servo?: (degrees: number) => void;
  servoRead?: () => number;
  rover?: boolean;
  ping?: boolean;
  lift?: (degrees: number) => void;
  arm?: StudioArmSettings;
  print?: (message: string, newline?: boolean) => void;
}
function checkSeconds(value: number) {
  if (!Number.isFinite(value) || value < 0 || value * 1e6 > 4294967295)
    throw Error('Задайте длительность от 0 до 4294 секунд.');
  return value;
}
// Check the editable stacks before starting even when the path is initially unreachable.
// The two lifecycle hats are functions. Only an explicit loop owns break/continue.
function checkProgram(first?: Block, inside = false, inSwitch = false) {
  for (const node of chain(first)) {
    if (!inside && ((!inSwitch && node.type === 'lesson_break') || node.type === 'lesson_continue'))
      throw Error(
        'Поместите «' +
          (node.type === 'lesson_break' ? 'Выйти из цикла' : 'Следующий шаг цикла') +
          '» внутрь «Повторить» или «Пока».',
      );
    // Reject invalid literals before the first movement. Computed expressions
    // are evaluated only once by the interpreter at their actual instruction.
    const literal = (key: string) => {
      const value = pick(node, key);
      return value?.type === 'asa_number' ? Number(field(value, 'VALUE')) : undefined;
    };
    if (node.type === 'lesson_lift') {
      const angle = literal('ANGLE');
      if (angle !== undefined && (angle < 0 || angle > 105))
        throw Error(
          'Задайте положение от 0 до 105. Для EV3 это градусы, для складского захвата — миллиметры.',
        );
    }
    if (node.type === 'asa_wait') checkSeconds((literal('TIME') ?? 0) / unit(node));
    if (
      node.type === 'robot_wheels' ||
      node.type === 'robot_motors' ||
      node.type === 'robot_motor' ||
      node.type === 'robot_turn'
    ) {
      const wheels = node.type === 'robot_wheels';
      const min = wheels ? -100 : 0;
      for (const key of wheels ? ['LEFT', 'RIGHT'] : ['SPEED']) {
        const power = literal(key) ?? 0;
        if (power < min || power > 100)
          throw Error('Задайте мощность мотора от ' + min + ' до 100 %.');
      }
    }
    const loop = [
      'asa_repeat',
      'lesson_while',
      'lesson_forever',
      'lesson_for',
      'lesson_stride',
      'lesson_do_while',
    ].includes(node.type);
    checkProgram(
      pick(node, 'DO'),
      loop || (inside && node.type !== 'lesson_call'),
      node.type === 'lesson_switch' || (inSwitch && node.type !== 'lesson_call'),
    );
    checkProgram(pick(node, 'ELSE'), inside, inSwitch);
  }
}
// A standalone list of key -> power bindings is a live controller. Compile
// it once, leaving the saved blocks and the user's program IDs untouched.
// Never repeat instructions with side effects, time or encoder targets.
function keyboardLoop(start: Block): Block | undefined {
  let drives = false;
  function keys(b?: Block): boolean {
    if (!b || !live(b)) return false;
    if (b.type === 'lesson_key_pressed') return true;
    if (b.type === 'lesson_logic_not') return keys(pick(b, 'VALUE'));
    if (b.type.startsWith('lesson_compare_')) {
      const a = pick(b, 'A'),
        c = pick(b, 'B');
      const constant = (v?: Block) => v?.type === 'asa_number' || v?.type === 'lesson_boolean';
      return (constant(a) && keys(c)) || (constant(c) && keys(a));
    }
    return /^lesson_(logic|py)_(and|or)$/.test(b.type) && keys(pick(b, 'A')) && keys(pick(b, 'B'));
  }
  function bindings(first: Block | undefined, branch: boolean): boolean {
    for (const b of chain(first)) {
      if (b.type === 'asa_comment') continue;
      if (b.type === 'lesson_if' || b.type === 'lesson_if_else') {
        if (
          !keys(pick(b, 'CONDITION')) ||
          !bindings(pick(b, 'DO'), true) ||
          !bindings(pick(b, 'ELSE'), true)
        )
          return false;
        continue;
      }
      if (!branch) return false;
      if (b.type === 'robot_stop' || b.type === 'robot_motor_stop') continue;
      if (!/^robot_(motor|motors|turn|wheels)$/.test(b.type)) return false;
      const inputs = b.type === 'robot_wheels' ? ['LEFT', 'RIGHT'] : ['SPEED'];
      if (!inputs.every((key) => pick(b, key)?.type === 'asa_number')) return false;
      drives = true;
    }
    return true;
  }
  // Reset both commands before dispatch so releasing one key cannot leave
  // its wheel powered. The physics engine only receives the final pair.
  return bindings(start, false) && drives
    ? { type: 'robot_stop', next: { block: start } }
    : undefined;
}

export function createLessonMachine(ws: StudioBlockWorkspace, obs: Observations) {
  const start = hat(ws, 'robot_start');
  const forever = hat(ws, 'robot_forever');
  checkProgram(start);
  checkProgram(forever);
  const bindings = obs.allowKeyBindings && start && !forever ? keyboardLoop(start) : undefined;
  const values = new Map<string, number>();
  const pins = studioPins(obs);
  // Seed the simulator per run so pause, reset and display frame rate do not
  // change a lesson's sequence. Samples include both integer endpoints.
  let randomState = 0x9e3779b9;
  let now = 0,
    left = 0,
    right = 0,
    leftTurns = 0,
    rightTurns = 0;
  // One model step can cross several program deadlines. Advance each delay
  // from its scheduled time, never from the coarser physics sample.
  let modelUs = 0,
    programUs = 0,
    budget = 0;
  function* nextSample(): Generator<void> {
    const current = modelUs;
    do {
      yield;
    } while (modelUs === current);
    programUs = modelUs;
  }
  let arm = obs.arm;
  const target = arm?.angles.slice() ?? [];
  let grip = arm?.gripper ?? 0;
  let power = 35;
  const feedback = () =>
    obs.drive?.() ?? {
      left: { turns: leftTurns, rpm: left },
      right: { turns: rightTurns, rpm: right },
    };
  // One estimate per wheel bank and per encoder move. Filter transients
  // from impact and startup, and reset at stop so a later move never
  // inherits an earlier payload. Timed instructions still set duty directly.
  function speedController(side: 'left' | 'right') {
    let load = 0,
      last = now;
    return (speed: number) => {
      if (!speed || !obs.powerForSpeed) return speed;
      const reading = obs.drive?.();
      const wheel = reading?.[side];
      const dt = now - last;
      last = now;
      const torque = wheel && !wheel.slipping ? wheel.torqueNm / (reading?.axles?.length ?? 1) : 0;
      load += (torque - load) * -Math.expm1(-dt / 0.1);
      return obs.powerForSpeed(speed, rpm(power), load);
    };
  }
  let plan:
    { from: readonly number[]; goal: number[]; elapsed: number; duration: number } | undefined;
  function finite(n: number) {
    if (!Number.isFinite(n)) throw Error('Недопустимый результат вычисления.');
    return n;
  }
  function read(b: Block, key: string): number {
    return evaluate(requireInput(b, key));
  }
  function evaluate(child: Block): number {
    if (child.type === 'lesson_compare_chain') {
      const { operands, signs } = chainParts(child);
      let left = evaluate(operands[0]!);
      for (let i = 0; i < signs.length; i++) {
        const right = evaluate(operands[i + 1]!);
        if (!comparison(signs[i]!, left, right)) return 0;
        left = right;
      }
      return 1;
    }
    const v = (k: string) => read(child, k),
      symbol = op(child);
    if (symbol) {
      const a = v('A');
      if (symbol === '&&' && !a) return 0;
      if (symbol === '||' && a) return 1;
      const c = v('B');
      switch (symbol) {
        case '==':
        case '<=':
        case '>=':
        case '!=':
        case '<':
        case '>':
          return Number(comparison(symbol, a, c));
        case '||':
          return Number(!!a || !!c);
        case '%':
          return finite(a % c);
        case '+':
          return finite(a + c);
        case '-':
          return finite(a - c);
        case '*':
          return finite(a * c);
        case '/':
          return finite(a / c);
        case '&&':
          return Number(!!a && !!c);
      }
    }
    switch (child.type) {
      case 'lesson_increment': {
        const name = field(child, 'NAME'),
          mode = field(child, 'MODE');
        const before = values.get(name) ?? 0;
        const after = finite(before + (mode.endsWith('INC') ? 1 : -1));
        values.set(name, after);
        return mode.startsWith('PRE') ? after : before;
      }
      case 'lesson_servo_read':
        if (!obs.servoRead) throw Error('Установите подключённый толкатель SG90 на роботе TT.');
        return obs.servoRead();
      case 'lesson_py_and':
        return v('A') && v('B');
      case 'lesson_py_or':
        return v('A') || v('B');
      case 'lesson_floor_div':
        return finite(Math.floor(v('A') / v('B')));
      case 'lesson_py_mod': {
        const a = v('A'),
          c = v('B');
        // Python gives the result the divisor's sign. Avoid cancellation
        // from subtracting a rounded quotient, especially for decimal steps.
        const mod = finite(a % c);
        return mod && mod < 0 !== c < 0 ? mod + c : mod;
      }
      case 'lesson_byte':
        return Math.trunc(v('VALUE')) & 255;
      case 'lesson_bool':
        return Number(Boolean(v('VALUE')));
      case 'lesson_pin_read':
        return pins.read(v('PIN'), field(child, 'MODE') === 'ANALOG');
      case 'lesson_pulse':
        return pins.pulse(v('PIN'), v('LEVEL'), v('TIME'));
      case 'asa_number':
        return finite(Number(field(child, 'VALUE')));
      case 'lesson_var_get':
      case 'studio_get':
        return values.get(field(child, 'NAME')) ?? 0;
      case 'lesson_color':
        if (!obs.color) throw Error('Установите датчик цвета на манипулятор.');
        return obs.color(field(child, 'CHANNEL'));
      case 'lesson_math_min':
        return Math.min(read(child, 'A'), read(child, 'B'));
      case 'lesson_math_max':
        return Math.max(read(child, 'A'), read(child, 'B'));
      case 'lesson_range':
        return obs.distance(Number(field(child, 'PORT')));
      case 'lesson_distance':
        return obs.distance();
      case 'lesson_available':
        return obs.input.serial?.length ?? 0;
      case 'lesson_read':
        return obs.input.serial?.shift() ?? -1;
      case 'lesson_boolean':
        return Number(field(child, 'VALUE') === 'TRUE');
      case 'lesson_random': {
        const low = v('MIN'),
          high = v('MAX');
        if (
          !Number.isSafeInteger(low) ||
          !Number.isSafeInteger(high) ||
          high < low ||
          high - low >= 0x100000000
        )
          throw Error('Для случайного числа задайте целые границы по возрастанию.');
        randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
        return low + Math.floor((randomState / 0x100000000) * (high - low + 1));
      }
      case 'lesson_micros':
        return programUs;
      case 'lesson_int':
        return Math.trunc(v('VALUE'));
      case 'lesson_ev3_color': {
        if (!obs.ev3Color) throw Error('Для чтения цвета S3 выберите EV3.');
        return parseInt(obs.ev3Color().slice(1), 16);
      }
      case 'lesson_mark':
        return Number(obs.mark());
      case 'lesson_millis':
        return Math.floor(programUs / 1000);
      case 'lesson_reflectance':
      case 'lesson_line': {
        const reflection = obs.reflection(Number(field(child, 'INDEX')));
        return child.type === 'lesson_line' ? Number(reflection < 512) : reflection;
      }
      case 'lesson_logic_not':
        return Number(!v('VALUE'));
      case 'lesson_constrain':
        return floor(v('VALUE'), v('MIN'), v('MAX'));
      case 'lesson_abs':
        return Math.abs(v('VALUE'));
      case 'lesson_map': {
        const from = v('MIN'),
          low = v('LOW');
        return finite(low + ((v('VALUE') - from) * (v('HIGH') - low)) / (v('MAX') - from));
      }
      case 'lesson_lift_angle':
      case 'lesson_lift_load':
      case 'lesson_lift_blocked': {
        if (!obs.lift) throw Error('Выберите EV3 или установите захват на TT или N20.');
        const lift = obs.drive?.()?.lift;
        if (child.type === 'lesson_lift_load') return (lift?.loadKg ?? 0) * 1000;
        if (child.type === 'lesson_lift_blocked') return Number(lift?.blocked ?? false);
        return lift?.degrees ?? 105;
      }
      case 'lesson_motor_angle':
      case 'lesson_motor_torque':
      case 'lesson_motor_slip':
      case 'lesson_motor_rpm':
      case 'lesson_motor_power':
      case 'lesson_motor_turns': {
        const leftSide = field(child, 'MOTOR') === 'LEFT';
        const wheel = obs.drive?.()?.[leftSide ? 'left' : 'right'];
        if (child.type === 'lesson_motor_rpm') return wheel?.rpm ?? (leftSide ? left : right);
        if (
          ['lesson_motor_power', 'lesson_motor_slip', 'lesson_motor_torque'].includes(child.type)
        ) {
          if (!wheel && now > 0) throw Error('Для показаний привода включите динамику поля.');
          if (child.type === 'lesson_motor_torque') return (wheel?.torqueNm ?? 0) * 1000;
          if (child.type === 'lesson_motor_slip') return Number(wheel?.slipping ?? false);
          return wheel?.powerW ?? 0;
        }
        const turns = wheel?.turns ?? (leftSide ? leftTurns : rightTurns);
        return child.type === 'lesson_motor_angle' ? turns * 360 : turns;
      }
      case 'lesson_key_pressed':
        return Number(obs.input.keys.has(field(child, 'KEY')));
      case 'lesson_pointer_available':
        return Number(!!obs.input.pointer);
      case 'lesson_pointer_x':
        return obs.input.pointer?.x ?? 0;
      case 'lesson_pointer_y':
        return obs.input.pointer?.y ?? 0;
      default:
        throw Error('Проверьте вход команды.');
    }
  }
  const rpm = (n: number) => (floor(n, -100, 100) * obs.rpm) / 100;
  const encoderLimit = () => (power * (obs.measuredRpm ?? obs.rpm)) / 100;
  type Flow = 'break' | 'continue' | 'return' | undefined;
  function* run(first?: Block, inLoop = false): Generator<void, Flow> {
    // Count loop bodies as well as instructions so even nested empty repeats
    // have bounded cost. Yielding preserves the stack and the program clock.
    if (--budget === 0) yield;
    for (const b of chain(first)) {
      if (--budget === 0) yield;
      const v = (key: string) => read(b, key);
      const type = b.type;
      obs.onStep?.(b.id);
      if (isStudioStep(type)) {
        if (type === 'lesson_grip' || type === 'lesson_release') {
          if (!arm || arm.tool !== 'gripper')
            throw Error('Для этой команды выберите захват на манипуляторе.');
          grip = type === 'lesson_grip' ? 0 : 1;
          while (arm.gripper !== grip) yield* nextSample();
        } else {
          if (arm) throw Error('Для этой программы нужен колёсный робот.');
          const amount = v('VALUE');
          if (type === 'lesson_power') {
            if (amount < 1 || amount > 100) throw Error('Задайте мощность от 1 до 100 %.');
            power = amount;
          } else {
            const leftMotor = speedController('left'),
              rightMotor = speedController('right');
            for (const pair of travel(
              type,
              amount,
              type.endsWith('_s') ? rpm(power) : encoderLimit(),
              obs.chassis,
              feedback,
              () => now,
              obs.leadSeconds,
            )) {
              if (obs.powerForSpeed && !type.endsWith('_s')) {
                left = leftMotor(pair[0]);
                right = rightMotor(pair[1]);
              } else [left, right] = pair;
              yield* nextSample();
            }
            left = right = 0;
          }
        }
        continue;
      }
      if (type.startsWith('robot_') && arm) throw Error('Для этой программы нужен колёсный робот.');
      switch (type) {
        case 'asa_comment':
          break;
        case 'lesson_break':
        case 'lesson_continue':
          if (!inLoop) throw Error('Эта команда должна находиться внутри цикла.');
          return type === 'lesson_break' ? 'break' : 'continue';
        case 'lesson_return':
          return 'return';
        case 'lesson_call': {
          const parameter = b.fields?.NAME;
          if (!parameter) {
            yield* run(pick(b, 'DO'));
            break;
          }
          const key = String(parameter);
          const previous = values.get(key);
          // Evaluate the argument before shadowing the caller, including nested calls.
          values.set(key, v('VALUE'));
          try {
            yield* run(pick(b, 'DO'));
          } finally {
            if (previous === undefined) values.delete(key);
            else values.set(key, previous);
          }
          break;
        }
        case 'lesson_serial_print':
        case 'lesson_write':
        case 'asa_serial_print': {
          const child = requireInput(b, 'TEXT');
          // Display a measured range in cm without sub-micron raycast noise. Keep
          // the full value for expressions, variables and control decisions.
          const measurement = child.type === 'lesson_range' || child.type === 'lesson_distance';
          const message =
            child.type === 'asa_text'
              ? field(child, 'VALUE')
              : measurement
                ? String(Number(v('TEXT').toFixed(2)))
                : String(v('TEXT'));
          obs.print?.(message, b.fields?.ENDING !== 'NONE');
          break;
        }
        case 'asa_wait':
          programUs += Math.round(checkSeconds(v('TIME') / unit(b)) * 1e6);
          if (programUs > modelUs) yield;
          break;
        case 'lesson_var_set':
        case 'lesson_var_change':
        case 'studio_set':
        case 'studio_change': {
          const name = field(b, 'NAME');
          values.set(
            name,
            finite(v('VALUE') + (type.endsWith('change') ? (values.get(name) ?? 0) : 0)),
          );
          break;
        }
        case 'lesson_random_seed':
          randomState = Math.trunc(v('VALUE')) >>> 0;
          break;
        case 'lesson_do_while': {
          do {
            const before = programUs;
            const flow = yield* run(pick(b, 'DO'), true);
            if (flow === 'return') return flow;
            if (flow === 'break') break;
            if (programUs === before) yield* nextSample();
          } while (v('CONDITION'));
          break;
        }
        case 'lesson_switch': {
          const value = v('VALUE'),
            cases = [...chain(pick(b, 'DO'))];
          let start = -1,
            fallback = -1;
          for (const [i, item] of cases.entries()) {
            if (item.type !== 'lesson_case') throw Error('Проверьте ветвь switch.');
            if (!pick(item, 'VALUE')) fallback = i;
            else if (read(item, 'VALUE') === value) {
              start = i;
              break;
            }
          }
          if (start === -1) start = fallback;
          for (let i = start; i >= 0 && i < cases.length; i++) {
            const flow = yield* run(pick(cases[i]!, 'DO'), true);
            if (flow === 'break') break;
            if (flow) return flow;
          }
          break;
        }
        case 'lesson_stride': {
          const from = v('FROM'),
            { stride, count } = counter(from, v('TO'), v('STEP'), field(b, 'DIRECTION'));
          for (let i = 0; i < count; i++) {
            values.set(field(b, 'NAME'), from + i * stride);
            const flow = yield* run(pick(b, 'DO'), true);
            if (flow === 'return') return flow;
            if (flow === 'break') break;
          }
          break;
        }
        case 'lesson_for': {
          const from = v('FROM'),
            to = v('TO'),
            direction = field(b, 'DIRECTION') === 'UP' ? 1 : -1;
          if (
            !Number.isSafeInteger(from) ||
            !Number.isSafeInteger(to) ||
            Math.abs(to - from) >= 10000
          )
            throw Error('Задайте целые границы счётчика, до 10 000 шагов.');
          for (let index = from; direction * (to - index) >= 0; index += direction) {
            values.set(field(b, 'NAME'), index);
            const flow = yield* run(pick(b, 'DO'), true);
            if (flow === 'return') return flow;
            if (flow === 'break') break;
          }
          break;
        }
        case 'lesson_forever':
          while (true) {
            const before = programUs;
            const flow = yield* run(pick(b, 'DO'), true);
            if (flow === 'return') return flow;
            if (flow === 'break') break;
            if (programUs === before) yield* nextSample();
          }
          break;
        case 'lesson_if':
        case 'lesson_if_else':
        case 'studio_if_distance':
        case 'studio_if_mark': {
          const test = () => {
            if (type === 'lesson_if' || type === 'lesson_if_else') return !!v('CONDITION');
            if (type === 'studio_if_mark') return obs.mark();
            const a = obs.distance(),
              c = v('CM');
            return { LT: a < c, GT: a > c, EQ: a === c, LE: a <= c, GE: a >= c }[field(b, 'OP')];
          };
          const flow = yield* run(pick(b, test() ? 'DO' : 'ELSE'), inLoop);
          if (flow) return flow;
          break;
        }
        case 'lesson_while':
          while (v('CONDITION')) {
            const before = programUs;
            const flow = yield* run(pick(b, 'DO'), true);
            if (flow === 'return') return flow;
            if (flow === 'break') break;
            if (programUs === before) yield* nextSample();
          }
          break;
        case 'asa_repeat': {
          const n = Math.floor(v('COUNT'));
          if (n > 10000 || n < 0) throw Error('Проверьте число повторений.');
          for (let i = 0; i < n; i++) {
            const flow = yield* run(pick(b, 'DO'), true);
            if (flow === 'return') return flow;
            if (flow === 'break') break;
          }
          break;
        }
        case 'robot_motor':
        case 'robot_motors':
        case 'robot_motor_stop':
        case 'robot_stop': {
          const side = type === 'robot_motors' || type === 'robot_stop' ? 'ALL' : field(b, 'MOTOR');
          const n = type.endsWith('stop')
            ? 0
            : rpm(v('SPEED') * (field(b, 'DIRECTION') === 'FORWARD' ? 1 : -1));
          if (side !== 'RIGHT') left = n;
          if (side !== 'LEFT') right = n;
          break;
        }
        case 'lesson_wheel': {
          if (arm) throw Error('Для этой команды нужен колёсный робот.');
          const side = field(b, 'MOTOR') === 'LEFT' ? 'left' : 'right';
          const motor = speedController(side);
          for (const speed of rotateWheel(
            v('ANGLE'),
            encoderLimit(),
            () => feedback()[side],
            () => now,
            obs.leadSeconds,
          )) {
            const command = motor(speed);
            if (side === 'left') left = command;
            else right = command;
            yield* nextSample();
          }
          if (side === 'left') left = 0;
          else right = 0;
          break;
        }
        case 'robot_wheels':
          left = rpm(v('LEFT'));
          right = rpm(v('RIGHT'));
          break;
        case 'robot_turn':
          left = rpm(v('SPEED') * (field(b, 'DIRECTION') === 'LEFT' ? -1 : 1));
          right = -left;
          break;
        case 'lesson_pin_mode':
        case 'lesson_pin_write': {
          const mode = field(b, 'MODE');
          const result =
            type === 'lesson_pin_mode'
              ? pins.mode(v('PIN'), mode)
              : pins.write(v('PIN'), v('VALUE'), mode === 'ANALOG');
          if (result.left !== undefined) left = rpm(result.left);
          if (result.right !== undefined) right = rpm(result.right);
          break;
        }
        case 'lesson_tool_enable':
          if (!arm) throw Error('Для этой программы нужен манипулятор.');
          {
            const enabled = v('VALUE');
            if (enabled !== 0 && enabled !== 1)
              throw Error('Для включения инструмента нужно логическое значение.');
            arm = { ...arm, toolActive: Boolean(enabled) };
          }
          break;
        case 'lesson_servo': {
          if (!obs.servo)
            throw Error('Для этой команды нужен подключённый толкатель SG90 на роботе TT.');
          obs.servo(v('ANGLE'));
          break;
        }
        case 'lesson_lift': {
          if (!obs.lift) throw Error('Выберите EV3 или установите захват на TT или N20.');
          obs.lift(v('ANGLE'));
          break;
        }
        case 'lesson_joint_set':
        case 'lesson_gripper':
        case 'lesson_tool':
        case 'lesson_tool_active': {
          if (!arm) throw Error('Для этой программы нужен манипулятор.');
          if (type === 'lesson_joint_set') {
            const index = Number(field(b, 'JOINT')) - 1;
            if (index >= target.length) throw Error('У этой сборки нет выбранной оси.');
            target[index] = floor(
              v('ANGLE'),
              index === 1 ? 0 : index === 2 ? -60 : -90,
              index === 1 || index === 2 ? 85 : 90,
            );
          } else if (type === 'lesson_gripper') grip = floor(v('GRIPPER') / 100, 0, 1);
          else if (type === 'lesson_tool')
            arm = { ...arm, tool: field(b, 'TOOL') as StudioArmSettings['tool'] };
          else arm = { ...arm, toolActive: field(b, 'ACTIVE') === 'ON' };
          break;
        }
        default:
          throw Error('Неизвестная команда задания.');
      }
    }
    return undefined;
  }
  function* main() {
    if (!bindings) yield* run(start);
    const loop = bindings ?? forever;
    if (loop)
      while (true) {
        const before = programUs;
        yield* run(loop);
        if (programUs === before) yield* nextSample();
      }
  }
  const program = main();
  let done = false;
  return {
    step(dt: number) {
      now += dt;
      leftTurns += (left * dt) / 60;
      rightTurns += (right * dt) / 60;
      if (arm) {
        const approach = (x: number, y: number, n: number) => x + floor(y - x, -n * dt, n * dt);
        // Joint commands issued in a single lesson tick share an arrival time.
        // A smooth ramp avoids driving the wrist into a load as the heavy links
        // brake. Limit both peak rate and peak acceleration of the reference.
        if (!plan || target.some((angle, i) => angle !== plan!.goal[i])) {
          const span = Math.max(...target.map((a, i) => Math.abs(a - arm!.angles[i]!)));
          plan = {
            from: arm.angles,
            goal: [...target],
            elapsed: 0,
            duration: Math.max((1.5 * span) / 110, Math.sqrt((6 * span) / 1150)),
          };
        }
        plan.elapsed += dt;
        const t = plan.duration ? Math.min(1, plan.elapsed / plan.duration) : 1;
        const blend = t * t * (3 - 2 * t);
        arm = {
          ...arm,
          angles: plan.from.map((a, i) => (t === 1 ? target[i]! : a + (target[i]! - a) * blend)),
          gripper: approach(arm.gripper, grip, 2.5),
        };
      }
      modelUs = Math.round(now * 1e6);
      if (!done && programUs <= modelUs) {
        budget = 4096;
        done = !!program.next().done;
      }
      const finished =
        done &&
        !(
          (obs.holdOutputs === true || (obs.holdOutputs === 'instant' && programUs === 0)) &&
          (left !== 0 || right !== 0)
        ) &&
        (!arm || (arm.angles.every((a, i) => a === target[i]) && arm.gripper === grip));
      return { leftRpm: finished ? 0 : left, rightRpm: finished ? 0 : right, arm, finished };
    },
  };
}
