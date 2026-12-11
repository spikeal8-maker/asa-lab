// Workspace shape and block/field names follow Studio's program-simple-v16 and
// program-scratch-adapter-v15. The domain can read native Scratch JSON on the
// server without loading a browser renderer.
const slots: Record<string, readonly string[]> = {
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
};

const choices: Record<string, Record<string, readonly string[]>> = {
  robot_motor: { MOTOR: ['LEFT', 'RIGHT'], DIRECTION: ['FORWARD', 'BACKWARD'] },
  robot_motors: { DIRECTION: ['FORWARD', 'BACKWARD'] },
  robot_turn: { DIRECTION: ['LEFT', 'RIGHT'] },
  robot_motor_stop: { MOTOR: ['ALL', 'LEFT', 'RIGHT'] },
  asa_wait: { UNIT: ['SECONDS', 'MILLISECONDS', 'MICROSECONDS'] },
  asa_serial_print: { ENDING: ['LINE', 'NONE'] },
};

interface Connection {
  block?: StudioBlock;
  shadow?: StudioBlock;
}
interface StudioBlock {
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
        { type: 'robot_forever', id: 'studio-forever', x: 360, y: 22 },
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
function isHat(type: string) {
  return type === 'robot_start' || type === 'robot_forever';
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

export function parseStudioBlockWorkspace(value: unknown): StudioBlockWorkspace {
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
    if (depth > 128 || visited.size >= 256 || visited.has(block)) throw invalid();
    visited.add(block);
    const type = block.type;
    if (typeof type !== 'string' || !Object.hasOwn(slots, type)) throw invalid();
    if (isHat(type)) {
      if (placement !== 'root' || hats.has(type)) throw invalid();
      hats.add(type);
    }
    if (
      (placement === 'number' && type !== 'asa_number') ||
      (placement === 'text' && type !== 'asa_text') ||
      (placement === 'statement' && (type === 'asa_number' || type === 'asa_text'))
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
        } else if (typeof field !== 'string' || !allowed[name]!.includes(field)) throw invalid();
      }
    }
    for (const [name, input] of Object.entries(
      object(block.inputs === undefined ? {} : block.inputs, slots[type]!),
    )) {
      const statement = name === 'DO';
      const inputType = statement ? 'statement' : type === 'asa_serial_print' ? 'text' : 'number';
      const conn = object(input, statement ? ['block'] : ['block', 'shadow']);
      if (conn.shadow !== undefined) visit(conn.shadow, inputType, depth + 1);
      if (conn.block !== undefined) visit(conn.block, inputType, depth + 1);
    }
    if (block.next !== undefined) {
      if (isHat(type) || type === 'asa_number' || type === 'asa_text') throw invalid();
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
function command(node: StudioBlock, language: TextLanguage, depth: number): string {
  const cpp = language === 'cpp';
  const argument = (kind: string, value: string) =>
    cpp ? kind + '::' + value[0]!.toUpperCase() + value.slice(1) : JSON.stringify(value);
  const end = cpp ? ';' : '';
  function number(name: string, min: number, max: number): number {
    const connection = node.inputs?.[name];
    const literal = connection?.block ?? connection?.shadow;
    if (!literal || !enabled(literal) || literal.fields?.VALUE === undefined)
      throw new Error(`Добавьте число в блок «${node.type}» (${name}).`);
    const n = numeric(literal.fields.VALUE);
    if (n < min || n > max) throw new Error(`Значение ${name} должно быть от ${min} до ${max}.`);
    return n;
  }
  function field(name: string) {
    const raw = node.fields?.[name];
    if (typeof raw !== 'string' || !choices[node.type]?.[name]?.includes(raw)) throw invalid();
    return raw.toLowerCase();
  }
  switch (node.type) {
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
  function body(first: StudioBlock | undefined, depth: number): string {
    const indent = (cpp ? '  ' : '    ').repeat(depth);
    const commands: string[] = [];
    let node = first;
    let executable = false;
    while (node) {
      if (enabled(node)) {
        commands.push(
          ...command(node, language, depth)
            .split('\n')
            .map((line) => indent + line),
        );
        if (node.type === 'asa_repeat') {
          const nested = body(node.inputs?.DO?.block, depth + 1);
          if (nested) commands.push(nested);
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
    return body(enabled(root) ? root.inputs?.DO?.block : undefined, 1);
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

export function generateStudioBlockPython(workspace: StudioBlockWorkspace): string {
  return generateText(workspace, 'python');
}
export function generateStudioBlockCpp(workspace: StudioBlockWorkspace): string {
  return generateText(workspace, 'cpp');
}
