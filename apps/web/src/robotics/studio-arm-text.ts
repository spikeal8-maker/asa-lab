import { extendedStudioText, parseStudioText } from './studio-text';
import {
  createStudioBlockWorkspace,
  editedStudioLesson,
  parseStudioBlockWorkspace,
  STUDIO_DRIVE_MAX_SOURCE_LENGTH,
  type StudioBlockWorkspace,
} from '@asa-lab/robotics/document';

type Block = StudioBlockWorkspace['blocks']['blocks'][number];
type Command = readonly [string, string];
export function armCommands(
  axes: number,
  cpp: boolean,
  sensors: { color: boolean; distance: boolean },
): Command[] {
  const result: Command[] = [];
  const add = (code: string, description: string) =>
    result.push([code + (cpp ? ';' : ''), description]);
  for (let n = 1; n <= axes; n++) {
    const range = n === 2 ? '0…85' : n === 3 ? '−60…85' : '−90…90';
    add(
      (cpp ? 'armJoint(' : 'robot.joint(') + n + ', 30)',
      'Ось J' + n + ' · ' + range + '°. Задать целевой угол в градусах.',
    );
  }
  add('wait(1)', 'Дать приводу одну секунду на перемещение.');
  add(cpp ? 'armGripper(0)' : 'robot.gripper(0)', 'Полностью закрыть захват.');
  add(cpp ? 'armGripper(100)' : 'robot.gripper(100)', 'Полностью раскрыть захват.');
  add(
    cpp ? 'armTool(ArmTool::Gripper)' : 'robot.tool("gripper")',
    'Установить механический захват.',
  );
  add(cpp ? 'armTool(ArmTool::Suction)' : 'robot.tool("suction")', 'Установить присоску.');
  add(cpp ? 'armTool(ArmTool::Pen)' : 'robot.tool("pen")', 'Установить ручку для рисования.');
  add(
    cpp ? 'armToolActive(true)' : 'robot.tool_active(True)',
    'Включить установленный инструмент.',
  );
  add(
    cpp ? 'armToolActive(false)' : 'robot.tool_active(False)',
    'Выключить инструмент, отпустить груз.',
  );
  const conditional = (test: string, description: string) =>
    result.push([
      cpp
        ? 'if (' + test + ') {\n  armToolActive(true);\n}'
        : 'if ' + test + ':\n    robot.tool_active(True)',
      description,
    ]);
  if (sensors.distance)
    conditional(
      cpp ? 'sensors.distanceCm() < 5' : 'sensors.distance_cm() < 5',
      'Включить инструмент ближе 5 см от поверхности.',
    );
  if (sensors.color)
    for (const [channel, name] of [
      ['R', 'красного'],
      ['G', 'зелёного'],
      ['B', 'синего'],
    ])
      conditional(
        cpp
          ? 'sensors.color(ColorChannel::' +
              ({ R: 'Red', G: 'Green', B: 'Blue' } as const)[channel] +
              ') > 150'
          : 'sensors.color("' + channel.toLowerCase() + '") > 150',
        'Сравнить яркость ' + name + ' канала (0…255).',
      );
  return result;
}

// Map v29's documented names to the same bounded statements as earlier Lab drafts.
// Only full calls in the current language are recognised. No general expression evaluation.
function studioCall(statement: string, cpp: boolean) {
  if (!cpp)
    return statement.replace(
      /^robot\.tool_active\(\s*(True|False)\s*\)$/,
      (_, value: string) => 'robot.activate(' + (value === 'True' ? 1 : 0) + ')',
    );
  return statement
    .replace(/^armJoint\(/, 'robot.joint(')
    .replace(/^armGripper\(/, 'robot.gripper(')
    .replace(
      /^armTool\(\s*ArmTool::(Gripper|Suction|Pen)\s*\)$/,
      (_, tool: string) => 'robot.tool("' + tool.toLowerCase() + '")',
    )
    .replace(
      /^armToolActive\(\s*(true|false)\s*\)$/,
      (_, value: string) => 'robot.activate(' + (value === 'true' ? 1 : 0) + ')',
    );
}
function studioSensor(expression: string, cpp: boolean) {
  return cpp
    ? expression
        .replace(/^sensors\.distanceCm\(\)/, 'sensors.distance()')
        .replace(
          /^sensors\.color\(\s*ColorChannel::(Red|Green|Blue)\s*\)/,
          (_, v: string) => 'sensors.color("' + v.charAt(0) + '")',
        )
    : expression
        .replace(/^sensors\.distance_cm\(\)/, 'sensors.distance()')
        .replace(
          /^sensors\.color\(\s*(["'])([rgb])\1\s*\)/,
          (_, _quote: string, v: string) => 'sensors.color("' + v.toUpperCase() + '")',
        );
}

// Small, deliberately closed lesson grammar. No eval, imports or general C++/Python runtime.
export function parseArmText(source: string, cpp: boolean, original?: StudioBlockWorkspace) {
  if (source.length > STUDIO_DRIVE_MAX_SOURCE_LENGTH) throw Error('Программа слишком длинная.');
  if (original) {
    try {
      const changed = editedStudioLesson(original, source, cpp);
      if (changed) return changed;
    } catch {
      /* New statements may have replaced the generated example. */
    }
  }
  if (
    (cpp && /^\s*wait\s*\(/.test(source)) ||
    extendedStudioText(source.replace(/robot\.|sensors\.distance\(\)/g, '')) ||
    /\bfor\b|\/\/|^\s*#|\{\s*\}/m.test(source)
  )
    return parseStudioText(source, cpp);
  const graph = createStudioBlockWorkspace();
  const rows = source
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((row, index) => {
      const text = row.replace(cpp ? /\/\/.*$/ : /#.*$/, '').replace(/\t/g, '    ');
      return { n: index + 1, indent: text.length - text.trimStart().length, text: text.trim() };
    })
    .filter((row) => row.text.length);
  let i = 0;
  const number = (value: string) => ({
    shadow: { type: 'asa_number', fields: { VALUE: Number(value) } },
  });
  const fail = (n: number): never => {
    throw Error(
      'Строка ' + n + '. Проверьте команду, отступы и скобки. Откройте справочник манипулятора.',
    );
  };
  const seen = new Set<string>();
  function body(parent: Block, indent: number, depth: number): void {
    if (depth > 12) throw Error('Слишком много вложенных условий.');
    let previous: Block | undefined;
    while (i < rows.length) {
      const row = rows[i]!,
        text = row.text;
      if (cpp && text === '}') {
        i++;
        return;
      }
      if (!cpp && row.indent < indent) return;
      if (!cpp && row.indent !== indent) fail(row.n);
      i++;
      if (!cpp && text === 'pass') continue;
      let block: Block;
      const condition = (cpp ? /^if\s*\(\s*(.*?)\s*\)\s*\{$/ : /^if\s+(.+):$/).exec(text);
      if (condition) {
        const test =
          /^sensors\.(distance\(\)|color\("([RGB])"\))\s*(<|>|==)\s*(\d+(?:\.\d+)?)$/.exec(
            studioSensor(condition[1]!.trim(), cpp),
          );
        if (!test) return fail(row.n);
        const probe: Block = test[2]
          ? { type: 'lesson_color', fields: { CHANNEL: test[2] } }
          : { type: 'lesson_distance' };
        const compare: Block = {
          type: 'lesson_compare_' + (test[3] === '>' ? 'gt' : test[3] === '<' ? 'lt' : 'eq'),
          inputs: { A: { block: probe }, B: number(test[4]!) },
        };
        block = { type: 'lesson_if', inputs: { CONDITION: { block: compare } } };
        if (!cpp && (rows[i]?.indent ?? 0) <= indent) fail(row.n);
        body(block, rows[i]?.indent ?? 0, depth + 1);
      } else {
        if (cpp ? !text.endsWith(';') : text.endsWith(';')) fail(row.n);
        const statement = studioCall(cpp ? text.slice(0, -1).trim() : text, cpp);
        const joint = /^robot\.joint\(\s*([1-5])\s*,\s*([-+]?\d+(?:\.\d+)?)\s*\)$/.exec(statement);
        const tool = /^robot\.tool\("(gripper|suction|pen)"\)$/.exec(statement);
        const call = /^(wait|robot\.gripper|robot\.activate)\(\s*(\d+(?:\.\d+)?)\s*\)$/.exec(
          statement,
        );
        if (joint)
          block = {
            type: 'lesson_joint_set',
            fields: { JOINT: joint[1]! },
            inputs: { ANGLE: number(joint[2]!) },
          };
        else if (tool) block = { type: 'lesson_tool', fields: { TOOL: tool[1]! } };
        else if (call && call[1] === 'wait' && Number(call[2]) <= 40)
          block = {
            type: 'asa_wait',
            fields: { UNIT: 'SECONDS' },
            inputs: { TIME: number(call[2]!) },
          };
        else if (call && call[1] === 'robot.gripper' && Number(call[2]) <= 100)
          block = { type: 'lesson_gripper', inputs: { GRIPPER: number(call[2]!) } };
        else if (call && call[1] === 'robot.activate' && /^[01]$/.test(call[2]!))
          block = {
            type: 'lesson_tool_active',
            fields: { ACTIVE: call[2] === '1' ? 'ON' : 'OFF' },
          };
        else return fail(row.n);
      }
      if (previous) previous.next = { block };
      else parent.inputs = { ...parent.inputs, DO: { block } };
      previous = block;
    }
    if (cpp) fail(rows.at(-1)?.n ?? 1);
  }
  while (i < rows.length) {
    const row = rows[i++]!;
    const head = (
      cpp ? /^void\s+(setup|loop)\s*\(\s*\)\s*\{$/ : /^def\s+(setup|loop)\s*\(\s*\):$/
    ).exec(row.text);
    if (!head && !cpp && i === 1 && row.indent === 0) {
      i = 0;
      body(graph.blocks.blocks[0]!, 0, 1);
      break;
    }
    if (!head || row.indent !== 0 || seen.has(head[1]!)) return fail(row.n);
    seen.add(head[1]!);
    if (!cpp && !rows[i]?.indent) fail(row.n);
    body(graph.blocks.blocks[head[1] === 'loop' ? 1 : 0]!, rows[i]?.indent ?? 0, 1);
  }
  if (!rows.length) throw Error('Добавьте команду манипулятора.');
  return parseStudioBlockWorkspace(graph);
}
