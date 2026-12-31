import { isStudioStep, studioSteps } from './studio-steps.js';
import { STUDIO_RANGE_PORTS } from './world-document.js';
import { lessonSource } from './studio-lesson-runtime.js';
// Workspace shape and block/field names follow Studio's program-simple-v16 and
// program-scratch-adapter-v15. The domain can read native Scratch JSON on the
// server without loading a browser renderer.
const slots: Record<string, readonly string[]> = {
  ...Object.fromEntries(
    Object.entries(studioSteps).map(([name, spec]) => [
      name,
      spec.initial === null ? [] : ['VALUE'],
    ]),
  ),
  lesson_if: ['CONDITION', 'DO'],
  lesson_for: ['FROM', 'TO', 'DO'],
  lesson_stride: ['FROM', 'TO', 'STEP', 'DO'],
  lesson_do_while: ['CONDITION', 'DO'],
  lesson_switch: ['VALUE', 'DO'],
  lesson_case: ['VALUE', 'DO'],
  lesson_random_seed: ['VALUE'],
  lesson_increment: [],
  lesson_servo_read: [],
  lesson_floor_div: ['A', 'B'],
  lesson_compare_chain: ['A', 'B'],
  lesson_py_mod: ['A', 'B'],
  lesson_py_or: ['A', 'B'],
  lesson_py_and: ['A', 'B'],
  lesson_pin_mode: ['PIN'],
  lesson_pin_write: ['PIN', 'VALUE'],
  lesson_pin_read: ['PIN'],
  lesson_pulse: ['PIN', 'LEVEL', 'TIME'],
  lesson_byte: ['VALUE'],
  lesson_bool: ['VALUE'],
  lesson_tool_enable: ['VALUE'],
  lesson_forever: ['DO'],
  lesson_random: ['MIN', 'MAX'],
  lesson_boolean: [],
  lesson_available: [],
  lesson_read: [],
  lesson_write: ['TEXT'],
  lesson_if_else: ['CONDITION', 'DO', 'ELSE'],
  lesson_while: ['CONDITION', 'DO'],
  lesson_var_set: ['VALUE'],
  lesson_var_change: ['VALUE'],
  lesson_var_get: [],
  lesson_compare_lt: ['A', 'B'],
  lesson_compare_gt: ['A', 'B'],
  lesson_math_minus: ['A', 'B'],
  lesson_math_add: ['A', 'B'],
  lesson_math_multiply: ['A', 'B'],
  lesson_math_divide: ['A', 'B'],
  lesson_logic_and: ['A', 'B'],
  lesson_logic_not: ['VALUE'],
  lesson_constrain: ['VALUE', 'MIN', 'MAX'],
  lesson_millis: [],
  lesson_micros: [],
  lesson_mark: [],
  lesson_int: ['VALUE'],
  lesson_break: [],
  lesson_continue: [],
  lesson_return: [],
  lesson_call: ['VALUE', 'DO'],
  lesson_ev3_color: [],
  lesson_distance: [],
  lesson_range: [],
  lesson_compare_le: ['A', 'B'],
  lesson_compare_ge: ['A', 'B'],
  lesson_compare_ne: ['A', 'B'],
  lesson_math_min: ['A', 'B'],
  lesson_math_max: ['A', 'B'],
  lesson_color: [],
  lesson_line: [],
  lesson_reflectance: [],
  lesson_motor_angle: [],
  lesson_motor_power: [],
  lesson_motor_slip: [],
  lesson_motor_torque: [],
  lesson_motor_rpm: [],
  lesson_wheel: ['ANGLE'],
  lesson_servo: ['ANGLE'],
  lesson_lift: ['ANGLE'],
  lesson_lift_angle: [],
  lesson_lift_load: [],
  lesson_lift_blocked: [],
  lesson_math_mod: ['A', 'B'],
  lesson_compare_eq: ['A', 'B'],
  lesson_logic_or: ['A', 'B'],
  lesson_abs: ['VALUE'],
  lesson_map: ['VALUE', 'MIN', 'MAX', 'LOW', 'HIGH'],
  lesson_motor_turns: [],
  lesson_key_pressed: [],
  lesson_pointer_available: [],
  lesson_pointer_x: [],
  lesson_pointer_y: [],
  lesson_serial_print: ['TEXT'],
  lesson_joint_set: ['ANGLE'],
  lesson_gripper: ['GRIPPER'],
  lesson_tool: [],
  lesson_tool_active: [],
  robot_start: ['DO'],
  robot_forever: ['DO'],
  robot_motor: ['SPEED'],
  robot_motors: ['SPEED'],
  robot_turn: ['SPEED'],
  robot_motor_stop: [],
  robot_wheels: ['LEFT', 'RIGHT'],
  robot_stop: [],
  asa_wait: ['TIME'],
  asa_number: [],
  asa_text: [],
  asa_comment: [],
  asa_serial_print: ['TEXT'],
  asa_repeat: ['COUNT', 'DO'],
  studio_math: ['A', 'B'],
  studio_get: [],
  studio_set: ['VALUE'],
  studio_change: ['VALUE'],
  studio_if_distance: ['CM', 'DO', 'ELSE'],
  studio_if_mark: ['DO', 'ELSE'],
};

const variables = ['SPEED', 'POWER', 'TIME', 'COUNT'];
export const lessonKeys = [
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
  'Enter',
  'Escape',
  ...Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', (letter) => 'Key' + letter),
  ...Array.from('0123456789', (digit) => 'Digit' + digit),
];
export const lessonVariables = [
  'i',
  'j',
  'k',
  'clear_samples',
  'correction',
  'dark_samples',
  'difference',
  'distance_cm',
  'error',
  'gentle_power',
  'initial_turns',
  'left_progress',
  'left_start',
  'leg_start',
  'lift',
  'line_correction',
  'line_error',
  'power',
  'previous_error',
  'remaining',
  'right_progress',
  'right_start',
  'started_at',
  'stop_on_stripe',
  'stripe_armed',
  'target_turns',
  'wheel_circumference_cm',
  'wheel_cm',
  'yaw',
  'value',
  'distance',
  'detected',
  'brightness',
  'speed',
  'count',
  'x',
  'y',
  'time',
  'left',
  'right',
  'pwm',
  'available',
  'present',
  'seconds',
  'angle',
  'turns',
  'pressed',
  'red',
  'green',
  'blue',
  'incoming',
  'elapsed',
  'width',
  'equal',
  'whole',
  'remainder',
  'stopped',
  'moving',
  'middle',
  'outside',
];
const comparisons = { LT: '<', LE: '<=', GT: '>', GE: '>=', EQ: '==' };
const choices: Record<string, Record<string, readonly string[]>> = {
  lesson_compare_chain: { OP: ['<', '<=', '>', '>=', '==', '!='] },
  lesson_increment: { NAME: lessonVariables, MODE: ['PRE_INC', 'POST_INC', 'PRE_DEC', 'POST_DEC'] },
  lesson_call: { NAME: lessonVariables },
  lesson_stride: { NAME: lessonVariables, DIRECTION: ['RANGE', 'UP', 'DOWN'] },
  lesson_pin_mode: { MODE: ['INPUT', 'INPUT_PULLUP', 'OUTPUT'] },
  lesson_pin_write: { MODE: ['DIGITAL', 'ANALOG'] },
  lesson_pin_read: { MODE: ['DIGITAL', 'ANALOG'] },
  lesson_boolean: { VALUE: ['TRUE', 'FALSE'] },
  lesson_for: { NAME: ['i', 'j', 'k'], DIRECTION: ['UP', 'DOWN'] },
  lesson_serial_print: { ENDING: ['LINE', 'NONE'] },
  lesson_write: { ENDING: ['LINE', 'NONE'] },
  lesson_var_get: { NAME: lessonVariables },
  lesson_var_set: { NAME: lessonVariables },
  lesson_var_change: { NAME: lessonVariables },
  lesson_wheel: { MOTOR: ['LEFT', 'RIGHT'] },
  lesson_motor_angle: { MOTOR: ['LEFT', 'RIGHT'] },
  lesson_motor_power: { MOTOR: ['LEFT', 'RIGHT'] },
  lesson_motor_slip: { MOTOR: ['LEFT', 'RIGHT'] },
  lesson_motor_torque: { MOTOR: ['LEFT', 'RIGHT'] },
  lesson_motor_rpm: { MOTOR: ['LEFT', 'RIGHT'] },
  lesson_motor_turns: { MOTOR: ['LEFT', 'RIGHT'] },
  lesson_range: { PORT: STUDIO_RANGE_PORTS.map((slot) => String(slot.port)) },
  lesson_line: { INDEX: ['0', '1', '2', '3', '4'] },
  lesson_color: { CHANNEL: ['R', 'G', 'B'] },
  lesson_reflectance: { INDEX: ['0', '1', '2', '3', '4'] },
  lesson_key_pressed: { KEY: lessonKeys },
  lesson_joint_set: { JOINT: ['1', '2', '3', '4', '5'] },
  lesson_tool: { TOOL: ['gripper', 'pen', 'suction'] },
  lesson_tool_active: { ACTIVE: ['ON', 'OFF'] },
  robot_motor: { MOTOR: ['LEFT', 'RIGHT'], DIRECTION: ['FORWARD', 'BACKWARD'] },
  robot_motors: { DIRECTION: ['FORWARD', 'BACKWARD'] },
  robot_turn: { DIRECTION: ['LEFT', 'RIGHT'] },
  robot_motor_stop: { MOTOR: ['ALL', 'LEFT', 'RIGHT'] },
  asa_wait: { UNIT: ['SECONDS', 'MILLISECONDS', 'MICROSECONDS'] },
  asa_serial_print: { ENDING: ['LINE', 'NONE'] },
  studio_math: { OP: ['ADD', 'SUB', 'MUL', 'DIV'] },
  studio_get: { NAME: variables },
  studio_set: { NAME: variables },
  studio_change: { NAME: variables },
  studio_if_distance: { OP: Object.keys(comparisons) },
};

interface Connection {
  block?: StudioBlock;
  shadow?: StudioBlock;
}
export interface StudioBlock {
  type: string;
  id?: string;
  x?: number;
  y?: number;
  fields?: Record<string, string | number>;
  inputs?: Record<string, Connection>;
  next?: Connection;
  enabled?: boolean;
  disabledReasons?: string[];
}

export interface StudioBlockWorkspace {
  blocks: { languageVersion: number; blocks: StudioBlock[] };
}

export function createStudioBlockWorkspace(): StudioBlockWorkspace {
  return {
    blocks: {
      languageVersion: 0,
      blocks: [
        { type: 'robot_start', id: 'studio-start', x: 22, y: 22 },
        { type: 'robot_forever', id: 'studio-forever', x: 226, y: 22 },
      ],
    },
  };
}

const invalid = () => new Error('Некорректная схема блоков простого робота.');

function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object') throw invalid();
  const prototype = Object.getPrototypeOf(value);
  if (
    Array.isArray(value) ||
    (prototype !== null && Object.getPrototypeOf(prototype) !== null) ||
    !Object.keys(value).every((key) => keys.includes(key))
  )
    throw invalid();
  return value as Record<string, unknown>;
}
export function studioFieldOptions(type: string) {
  return choices[type] ?? {};
}
function isHat(type: string) {
  return type === 'robot_start' || type === 'robot_forever';
}
function isNumber(type: string) {
  if (isStudioStep(type)) return false;
  if (type.startsWith('lesson_'))
    return ![
      'lesson_break',
      'lesson_continue',
      'lesson_return',
      'lesson_call',
      'lesson_stride',
      'lesson_do_while',
      'lesson_switch',
      'lesson_case',
      'lesson_random_seed',
      'lesson_pin_mode',
      'lesson_pin_write',
      'lesson_tool_enable',
      'lesson_servo',
      'lesson_wheel',
      'lesson_lift',
      'lesson_var_set',
      'lesson_var_change',
      'lesson_if',
      'lesson_for',
      'lesson_forever',
      'lesson_write',
      'lesson_if_else',
      'lesson_while',
      'lesson_serial_print',
      'lesson_joint_set',
      'lesson_gripper',
      'lesson_tool',
      'lesson_tool_active',
    ].includes(type);
  return type === 'asa_number' || type === 'studio_math' || type === 'studio_get';
}
function numeric(value: unknown): number {
  if (
    typeof value !== 'number' &&
    (typeof value !== 'string' ||
      value.length > 24 ||
      !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value))
  )
    throw invalid();
  const number = Number(value);
  if (!Number.isFinite(number)) throw invalid();
  return number;
}

const flags = ['enabled', 'collapsed', 'movable', 'deletable', 'editable', 'inline'];
const blockKeys = ['type', 'id', 'x', 'y', 'fields', 'inputs', 'next', 'disabledReasons', ...flags];

// Only the lesson interpreter (a Map of numbers) accepts named locals.
// Keep studio_* fields and the hardware compiler on their fixed vocabulary.
function validName(type: string, key: string, raw: string) {
  return (
    key === 'NAME' &&
    [
      'lesson_increment',
      'lesson_var_get',
      'lesson_var_set',
      'lesson_var_change',
      'lesson_call',
      'lesson_for',
      'lesson_stride',
    ].includes(type) &&
    /^[a-zA-Z_]\w{0,63}$/.test(raw) &&
    ![
      '__proto__',
      'prototype',
      'constructor',
      'setup',
      'loop',
      'True',
      'False',
      'true',
      'false',
      'while',
      'for',
      'if',
      'else',
      'def',
      'return',
      'break',
      'continue',
      'void',
      'double',
      'int',
      'float',
      'bool',
    ].includes(raw)
  );
}
export function parseStudioBlockWorkspace(value: unknown): StudioBlockWorkspace {
  return checkedWorkspace(value, 256);
}
// Text may expand one instruction into several typed operands (e.g. the
// 30-segment guest track). Keep saved Blockly documents at their original cap.
export function checkStudioTextWorkspace(value: StudioBlockWorkspace) {
  return checkedWorkspace(value, 1024);
}
function checkedWorkspace(value: unknown, nodeLimit: number): StudioBlockWorkspace {
  const workspace = object(value, ['blocks']);
  const container = object(workspace.blocks, ['languageVersion', 'blocks']);
  if (
    container.languageVersion !== 0 ||
    !Array.isArray(container.blocks) ||
    container.blocks.length > 256
  )
    throw invalid();
  const visited = new Set<object>();
  const ids = new Set<string>();
  const hats = new Set<string>();
  function visit(
    value: unknown,
    placement: 'root' | 'number' | 'text' | 'statement',
    depth: number,
  ) {
    const block = object(value, blockKeys);
    if (depth > 128 || visited.size >= nodeLimit || visited.has(block)) throw invalid();
    visited.add(block);
    const type = block.type;
    if (typeof type !== 'string' || !Object.hasOwn(slots, type)) throw invalid();
    if (isHat(type)) {
      if (placement !== 'root' || hats.has(type)) throw invalid();
      hats.add(type);
    }
    if (
      (placement === 'number' && !isNumber(type)) ||
      (placement === 'text' && type !== 'asa_text') ||
      (placement === 'statement' && (isNumber(type) || type === 'asa_text'))
    )
      throw invalid();
    if (block.id !== undefined) {
      if (typeof block.id !== 'string' || !block.id || block.id.length > 128 || ids.has(block.id))
        throw invalid();
      ids.add(block.id);
    }
    for (const name of ['x', 'y']) {
      const n = block[name];
      if (
        n !== undefined &&
        (placement !== 'root' ||
          typeof n !== 'number' ||
          !Number.isFinite(n) ||
          Math.abs(n) > 1_000_000)
      )
        throw invalid();
    }
    for (const name of flags)
      if (block[name] !== undefined && typeof block[name] !== 'boolean') throw invalid();
    if (
      block.disabledReasons !== undefined &&
      (!Array.isArray(block.disabledReasons) ||
        block.disabledReasons.length > 8 ||
        !block.disabledReasons.every(
          (reason) => typeof reason === 'string' && reason.length <= 100,
        ))
    )
      throw invalid();
    if (block.fields !== undefined) {
      const allowed = choices[type] ?? {};
      const textField = type === 'asa_comment' ? 'TEXT' : type === 'asa_text' ? 'VALUE' : null;
      const fields = object(
        block.fields,
        textField ? [textField] : type === 'asa_number' ? ['VALUE'] : Object.keys(allowed),
      );
      for (const [name, field] of Object.entries(fields)) {
        if (type === 'asa_number') numeric(field);
        else if (textField) {
          if (
            typeof field !== 'string' ||
            field.length > 512 ||
            [...field].some(
              (character) => character.charCodeAt(0) < 32 && !'\t\n\r'.includes(character),
            )
          )
            throw invalid();
        } else if (
          typeof field !== 'string' ||
          (!allowed[name]!.includes(field) && !validName(type, name, field))
        )
          throw invalid();
      }
    }
    for (const [name, input] of Object.entries(
      object(block.inputs === undefined ? {} : block.inputs, slots[type]!),
    )) {
      const statement = name === 'DO' || name === 'ELSE';
      const inputType = statement
        ? 'statement'
        : type === 'asa_serial_print' || type === 'lesson_write'
          ? 'text'
          : 'number';
      const conn = object(input, statement ? ['block'] : ['block', 'shadow']);
      if (conn.shadow !== undefined) {
        visit(conn.shadow, inputType, depth + 1);
        const booleanDefault =
          name === 'CONDITION' && (conn.shadow as StudioBlock).type === 'lesson_boolean';
        if (
          inputType === 'number' &&
          !booleanDefault &&
          (conn.shadow as StudioBlock).type !== 'asa_number'
        )
          throw invalid();
      }
      if (conn.block !== undefined) visit(conn.block, inputType, depth + 1);
    }
    if (block.next !== undefined) {
      if (isHat(type) || isNumber(type) || type === 'asa_text') throw invalid();
      visit(object(block.next, ['block']).block, 'statement', depth + 1);
    }
  }
  for (const root of container.blocks) visit(root, 'root', 0);
  if (hats.size !== 2) throw invalid();
  return structuredClone(value) as StudioBlockWorkspace;
}

function enabled(node: StudioBlock) {
  return node.enabled !== false && !node.disabledReasons?.length;
}
type TextLanguage = 'python' | 'cpp';
function readField(node: StudioBlock, name: string) {
  const raw = node.fields?.[name];
  if (typeof raw !== 'string' || !choices[node.type]?.[name]?.includes(raw)) throw invalid();
  return raw;
}

function readVariable(values: ReadonlyMap<string, number>, key: string) {
  const value = values.get(key);
  if (value === undefined)
    throw new Error('Сначала задайте значение ' + key + ' в блоке «При запуске».');
  return value;
}

function finite(value: number) {
  if (!Number.isFinite(value)) throw new Error('Результат вычисления выходит за пределы чисел.');
  return value;
}

// Evaluate the checked numeric tree, never arbitrary expressions from the workspace.
function inputValue(node: StudioBlock, name: string, values: ReadonlyMap<string, number>): number {
  const connection = node.inputs?.[name];
  const child = connection?.block ?? connection?.shadow;
  if (
    !child ||
    !enabled(child) ||
    (child.type === 'asa_number' && child.fields?.VALUE === undefined)
  )
    throw new Error(`Добавьте число в блок «${node.type}» (${name}).`);
  if (child.type === 'asa_number') return numeric(child.fields?.VALUE);
  if (child.type === 'studio_get') return readVariable(values, readField(child, 'NAME'));
  if (child.type !== 'studio_math') throw invalid();
  const a = inputValue(child, 'A', values);
  const b = inputValue(child, 'B', values);
  switch (readField(child, 'OP')) {
    case 'ADD':
      return finite(a + b);
    case 'SUB':
      return finite(a - b);
    case 'MUL':
      return finite(a * b);
    case 'DIV':
      if (b === 0) throw new Error('Деление на ноль. Измените делитель в блоке «Операторы».');
      return finite(a / b);
    default:
      throw invalid();
  }
}

function command(
  node: StudioBlock,
  language: TextLanguage,
  depth: number,
  values: ReadonlyMap<string, number>,
): string {
  const cpp = language === 'cpp';
  const argument = (kind: string, value: string) =>
    cpp ? kind + '::' + value[0]!.toUpperCase() + value.slice(1) : JSON.stringify(value);
  const end = cpp ? ';' : '';
  function number(name: string, min: number, max: number): number {
    const n = inputValue(node, name, values);
    if (n < min || n > max) throw new Error(`Значение ${name} должно быть от ${min} до ${max}.`);
    return n;
  }
  const field = (name: string) => readField(node, name).toLowerCase();
  switch (node.type) {
    case 'studio_if_mark':
      return cpp ? 'if (sensors.on_mark()) {' : 'if sensors.on_mark():';
    case 'studio_if_distance': {
      const op = comparisons[readField(node, 'OP') as keyof typeof comparisons];
      const condition = `sensors.distance_cm() ${op} ${number('CM', 0, 999)}`;
      return cpp ? `if (${condition}) {` : `if ${condition}:`;
    }
    case 'asa_comment':
      return String(node.fields?.TEXT ?? '')
        .split(/\r\n|\r|\n/)
        .map((line) => (cpp ? '// ' : '# ') + line)
        .join('\n');
    case 'asa_serial_print': {
      const text = node.inputs?.TEXT?.block ?? node.inputs?.TEXT?.shadow;
      if (!text || !enabled(text) || typeof text.fields?.VALUE !== 'string')
        throw new Error('Добавьте текст для вывода в монитор.');
      if (cpp)
        return (
          (node.fields?.ENDING === 'NONE' ? 'Serial.print(' : 'Serial.println(') +
          JSON.stringify(text.fields.VALUE) +
          ');'
        );
      const ending = node.fields?.ENDING === 'NONE' ? ', end=""' : '';
      return 'print(' + JSON.stringify(text.fields.VALUE) + ending + ')';
    }
    case 'asa_repeat': {
      const count = number('COUNT', 0, 1000);
      const index = 'repeat_' + depth;
      return cpp
        ? `for (int ${index} = 0; ${index} < constrain((int)(${count}), 0, 1000); ++${index}) {`
        : 'for _ in range(' + Math.floor(count) + '):';
    }
    case 'robot_motor':
    case 'robot_motors': {
      const motor = node.type === 'robot_motor' ? field('MOTOR') : 'all';
      return `motors.set(${argument('Motor', motor)}, ${argument('Direction', field('DIRECTION'))}, ${number('SPEED', 0, 100)})${end}`;
    }
    case 'robot_wheels':
      return `motors.wheels(${number('LEFT', -100, 100)}, ${number('RIGHT', -100, 100)})${end}`;
    case 'robot_turn':
      return `motors.turn(${argument('Turn', field('DIRECTION'))}, ${number('SPEED', 0, 100)})${end}`;
    case 'robot_motor_stop': {
      const motor = field('MOTOR');
      if (cpp) return 'motors.stop(' + argument('Motor', motor) + ');';
      return motor === 'all' ? 'motors.stop()' : `motors.stop("${motor}")`;
    }
    case 'robot_stop':
      return 'motors.stop()' + end;
    case 'asa_wait': {
      const unit = field('UNIT');
      const divisor = unit === 'microseconds' ? 1_000_000 : unit === 'milliseconds' ? 1_000 : 1;
      const time = number('TIME', 0, 600 * divisor);
      if (cpp) return divisor === 1 ? `wait(${time});` : `wait((${time}) / ${divisor}.0);`;
      const seconds = time / divisor;
      const microseconds = Math.round(seconds * 1_000_000);
      return `wait(${microseconds / 1_000_000})`;
    }
    default:
      throw invalid();
  }
}

function generateText(workspace: StudioBlockWorkspace, language: TextLanguage): string {
  const cpp = language === 'cpp';
  const roots = parseStudioBlockWorkspace(workspace).blocks.blocks;
  // Only top-level setup assignments are unconditional and run once. Fold them in
  // execution order so later commands (including loop()) use their current values.
  const values = new Map<string, number>();
  function body(first: StudioBlock | undefined, depth: number, startup = false): string {
    const indent = (cpp ? '  ' : '    ').repeat(depth);
    const commands: string[] = [];
    let node = first;
    let executable = false;
    while (node) {
      if (enabled(node) && (node.type === 'studio_set' || node.type === 'studio_change')) {
        if (!startup)
          throw new Error(
            'Задавайте и изменяйте переменные в блоке «При запуске» вне циклов и условий.',
          );
        const key = readField(node, 'NAME');
        const initial = node.type === 'studio_change' ? readVariable(values, key) : 0;
        const result = finite(initial + inputValue(node, 'VALUE', values));
        values.set(key, result);
        commands.push(indent + (cpp ? '// ' : '# ') + key + ' = ' + result);
      } else if (enabled(node)) {
        commands.push(
          ...command(node, language, depth, values)
            .split('\n')
            .map((line) => indent + line),
        );
        if (
          node.type === 'asa_repeat' ||
          node.type === 'studio_if_distance' ||
          node.type === 'studio_if_mark'
        ) {
          const nested = body(node.inputs?.DO?.block, depth + 1);
          if (nested) commands.push(nested);
          if (node.inputs?.ELSE?.block) {
            commands.push(indent + (cpp ? '} else {' : 'else:'));
            const alternate = body(node.inputs.ELSE.block, depth + 1);
            if (alternate) commands.push(alternate);
          }
          if (cpp) commands.push(indent + '}');
        }
        if (node.type !== 'asa_comment') executable = true;
      }
      node = node.next?.block;
    }
    if (!cpp && !executable) commands.push(indent + 'pass');
    return commands.join('\n');
  }
  function hat(type: string) {
    const root = roots.find((node) => node.type === type)!;
    return body(enabled(root) ? root.inputs?.DO?.block : undefined, 1, type === 'robot_start');
  }
  if (cpp) {
    // Studio v29 program-runtime-v14.js, generateProgramCodeV14({runtimeOnly:true}).
    const section = (type: string) => {
      const lines = hat(type);
      return lines ? lines + '\n' : '';
    };
    return (
      '// ASA Robotics Studio · C++ / API симулятора\n// Учебный код выполняется в Studio.\n\n' +
      'void setup() {\n  Serial.begin(9600);\n' +
      section('robot_start') +
      '}\nvoid loop() {\n' +
      section('robot_forever') +
      '}\n'
    );
  }
  return `def setup():\n${hat('robot_start')}\n\ndef loop():\n${hat('robot_forever')}\n`;
}

export function hasLessonBlocks(workspace: StudioBlockWorkspace) {
  const visited = new Set<StudioBlock>();
  function check(b: StudioBlock | undefined): boolean {
    if (!b) return false;
    if (visited.has(b) || visited.size >= 256) throw invalid();
    visited.add(b);
    return (
      check(b.next?.block) ||
      (enabled(b) &&
        (b.type.startsWith('lesson_') || Object.values(b.inputs ?? {}).some((c) => check(c.block))))
    );
  }
  return workspace.blocks.blocks.some(
    (root) => (root.type === 'robot_start' || root.type === 'robot_forever') && check(root),
  );
}
export function generateStudioSimple(workspace: StudioBlockWorkspace, cpp: boolean) {
  const checked = parseStudioBlockWorkspace(workspace);
  // Keep the original bounds checks for basic motor programs.
  if (!hasLessonBlocks(checked)) generateText(checked, cpp ? 'cpp' : 'python');
  return lessonSource(checked, cpp, undefined, 'short');
}
export function generateStudioBlockPython(workspace: StudioBlockWorkspace): string {
  return hasLessonBlocks(workspace)
    ? lessonSource(parseStudioBlockWorkspace(workspace), false)
    : generateText(workspace, 'python');
}
export function generateStudioBlockCpp(workspace: StudioBlockWorkspace): string {
  return hasLessonBlocks(workspace)
    ? lessonSource(parseStudioBlockWorkspace(workspace), true)
    : generateText(workspace, 'cpp');
}

// Accept the generated lesson dialect without executing user code. Match complete
// tokens, including Python indentation and statement boundaries, so an inserted
// command, a different condition or a commented-out statement cannot run old blocks.
function lessonTokens(source: string, cpp: boolean) {
  const tokens: string[] = [];
  const text = source.replace(/\r\n?/g, '\n');
  const next =
    /[ \t]+|\n|"(?:\\[^\n]|[^"\\\n])*"|[a-zA-Z_]\w*|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|\+\+|--|\+=|-=|==|!=|<=|>=|&&|\|\||[^\s]/y;
  let indent = 0;
  let start = true;
  for (let i = 0; i < text.length;) {
    if (cpp ? text.startsWith('//', i) : text[i] === '#') {
      const stop = text.indexOf('\n', i);
      i = stop === -1 ? text.length : stop;
      continue;
    }
    if (cpp && text.startsWith('/*', i)) {
      const stop = text.indexOf('*/', i + 2);
      if (stop === -1) throw invalid();
      i = stop + 2;
      continue;
    }
    next.lastIndex = i;
    const token = next.exec(text)?.[0];
    if (!token || token === '"' || token === "'") throw invalid();
    i = next.lastIndex;
    if (token === '\n') {
      start = true;
      indent = 0;
      continue;
    }
    if (token[0] === ' ' || token[0] === '\t') {
      if (start && !cpp) for (const ch of token) indent += ch === '\t' ? 8 - (indent % 8) : 1;
      continue;
    }
    if (start && !cpp) tokens.push('indent:' + indent);
    start = false;
    tokens.push(token);
  }
  return tokens;
}

/** Rebuild only literal inputs of a checked lesson. The stored blocks are
 * immutable. Unsupported changes go through the ordinary language compiler. */
export function editedStudioLesson(
  original: StudioBlockWorkspace,
  source: string,
  cpp: boolean,
): StudioBlockWorkspace | undefined {
  const ws = parseStudioBlockWorkspace(original);
  // A project may contain an old Python preview and its saved block graph.
  // Never apply historical block semantics to a hand-edited Python expression.
  if (
    !cpp &&
    /%|\b(?:and|or|not)\b/.test(source) &&
    source === lessonSource(ws, false, undefined, 'legacy-python')
  )
    return ws;
  const fields = new Map<string, { block: StudioBlock; key: string; quoted: boolean }>();
  const pattern = lessonSource(ws, cpp, (block, key, formatted) => {
    const name = '__studio_argument_' + fields.size;
    fields.set(name, { block, key, quoted: formatted.startsWith('"') });
    return name;
  });
  const input = lessonTokens(source, cpp);
  // A scalar in the middle of a Python comparison chain appears twice in C++.
  // If the user changes only one copy, reparse the now distinct comparisons.
  const numbers = new Map<string, number>();
  let at = 0;
  for (const token of lessonTokens(pattern, cpp)) {
    const slot = fields.get(token);
    const raw = input[at++];
    if (raw === undefined) return;
    if (!slot) {
      if (token !== raw) return;
      continue;
    }
    const { block, key, quoted } = slot;
    if (!block.fields) return;
    if (quoted) {
      if (!raw.startsWith('"')) return;
      const decoded: unknown = JSON.parse(raw);
      if (typeof decoded !== 'string') return;
      const allowed = choices[block.type]?.[key];
      const value = allowed
        ? allowed.find((v) => (key === 'KEY' ? v === decoded : v.toLowerCase() === decoded))
        : decoded;
      if (value === undefined) return;
      block.fields[key] = value;
    } else if (block.type === 'asa_number') {
      const signed = raw === '-' || raw === '+';
      if (signed && input[at] === undefined) return;
      const value = numeric(signed ? raw + input[at++] : raw);
      if (numbers.has(token) && numbers.get(token) !== value) return;
      numbers.set(token, value);
      block.fields[key] = value;
    } else {
      block.fields[key] = raw;
    }
  }
  if (at !== input.length) return;
  return parseStudioBlockWorkspace(ws);
}
