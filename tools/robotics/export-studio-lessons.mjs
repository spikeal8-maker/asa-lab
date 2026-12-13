// Input: the owner's Studio v29 checkout at 9d5fdcbb93c1c218506fce6fa7d40175994a6fd5.
// Only teaching material and block data are exported, never executable browser code.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { argv } from 'node:process';
import { format } from 'prettier';
const source = (p) => import(pathToFileURL(resolve(argv[2], 'src', p)).href);
const { FIELD_PRESETS, createFieldPresetV9 } = await source('field-catalog-v9.js');
const { robotPresetConfig } = await source('robot-presets-v14.js');
const { createManipulatorConfig } = await source('manipulator-v15.js');
const { PROGRAM_EXAMPLES_V21, programExampleWorkspaceV21 } =
  await source('program-examples-v21.js');
const { programExampleCategoryV24 } = await source('program-example-library-v24.js');
const { manipulatorTaskLayoutV19, manipulatorTaskProgramV19 } =
  await source('manipulator-task-v17.js');
const { manipulatorFieldDescriptorV21 } = await source('manipulator-fields-v21.js');
const { templateProgramV19 } = await source('program-runtime-v14.js');
const tt = robotPresetConfig('user');
const arm = (kind) => ({
  manipulator: {
    ...createManipulatorConfig(kind),
    sensors: { keyboard: true, pointer: true, distance: true, color: true },
  },
});
const native = [
  'robot_motors',
  'robot_motor',
  'robot_motor_stop',
  'robot_turn',
  'robot_wheels',
  'asa_repeat',
  'asa_comment',
  'asa_number',
  'asa_text',
  'asa_wait',
];
function graph(ws) {
  function blocks(list) {
    return list.reduceRight((next, b) => build(b, next), null);
  }
  function build(b, next) {
    let type = native.includes(b.type)
      ? b.type
      : 'lesson_' + b.type.replace(/^(asa_robot_|asa_|robot_)/, '');
    const fields = Object.fromEntries(
      Object.entries(b.fields || {}).map(([k, v]) => [
        k,
        b.type === 'asa_number' ? Number(v) : String(v),
      ]),
    );
    const inputs = {};
    for (const [key, val] of Object.entries(b.inputs || {})) {
      if (type === 'lesson_serial_print' && val.type === 'asa_text') {
        type = 'asa_serial_print';
        fields.ENDING = 'LINE';
      }
      inputs[key] = {
        [val.type === 'asa_number' || val.type === 'asa_text' ? 'shadow' : 'block']: build(val),
      };
    }
    if (b.body?.length) inputs.DO = { block: blocks(b.body) };
    if (b.elseBody?.length) inputs.ELSE = { block: blocks(b.elseBody) };
    return {
      type,
      ...(Object.keys(fields).length && { fields }),
      ...(Object.keys(inputs).length && { inputs }),
      ...(next && { next: { block: next } }),
    };
  }
  const hat = (type, id, x, list) => ({
    type,
    id,
    x,
    y: 22,
    ...(list.length && { inputs: { DO: { block: blocks(list) } } }),
  });
  return JSON.stringify({
    blocks: {
      languageVersion: 0,
      blocks: [
        hat('robot_start', 'studio-start', 22, ws.setup),
        hat('robot_forever', 'studio-forever', 226, ws.loop),
      ],
    },
  });
}
const examples = PROGRAM_EXAMPLES_V21.filter((e) => e.controls.includes('simple')).map((e) => {
  const {
    id,
    family,
    title,
    goal,
    preparation,
    algorithm,
    difficulty,
    result,
    stopping,
    assembly,
    sensors,
    compatibleFields,
  } = e;
  const open = (robot) => graph(programExampleWorkspaceV21(id, { robot, control: 'simple' }));
  const mobile = family === 'mobile';
  const program = open(mobile ? tt : arm('articulated'));
  const alternative = open(mobile ? robotPresetConfig('round') : arm('parallel'));
  return {
    id,
    family,
    title,
    goal,
    preparation,
    algorithm,
    difficulty,
    result,
    stopping,
    assembly,
    sensors,
    compatibleFields,
    folder: programExampleCategoryV24(e),
    program,
    ...(program !== alternative && { alternative }),
  };
});
const tasks = FIELD_PRESETS.filter((f) => f.id !== 'empty').map(({ id, lessonId }) => {
  const profile = manipulatorFieldDescriptorV21(id);
  const model = id.includes('arm-parallel')
    ? 'arm-parallel'
    : id.includes('arm-articulated-long')
      ? 'arm-articulated-long'
      : id.includes('arm-articulated')
        ? 'arm-articulated'
        : 'user';
  if (profile) {
    const config = { kind: profile.kind, profile: profile.profile };
    const { startAngles, tool } = manipulatorTaskLayoutV19(config, profile.task);
    return {
      id,
      model,
      startAngles,
      tool,
      program: graph(manipulatorTaskProgramV19(config, profile.task)),
    };
  }
  const example = examples.find((e) => e.id === (lessonId || id));
  if (example) return { id, model, example: example.id };
  const { program } = createFieldPresetV9(id, { seed: 1, robot: tt });
  return {
    id,
    model,
    program: graph(
      program.workspace ??
        templateProgramV19(id === 'pusher' ? 'empty' : program.pattern, 'simple', program),
    ),
  };
});
if (tasks.length !== 36 || examples.length !== 60) throw Error('Studio lesson catalog changed');
const file = 'apps/web/src/robotics/assets/studio-lessons.json';
await writeFile(
  file,
  await format(JSON.stringify({ examples, tasks }), { filepath: file, printWidth: 100 }),
);
