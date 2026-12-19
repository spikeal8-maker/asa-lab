import {
  createStudioBlockWorkspace,
  generateStudioBlockPython,
  generateStudioBlockCpp,
  type StudioAssemblyDocument,
  type StudioDriveProgram,
  type StudioBlockWorkspace,
} from '@asa-lab/robotics/document';
import { parseArmText } from './studio-arm-text';
import { studioArmConfig } from './studio-arm-config';
const emptyArmGraph = createStudioBlockWorkspace();
export function armEditor(assembly?: StudioAssemblyDocument, drive?: StudioDriveProgram) {
  const id = assembly?.selected;
  if (!assembly || !drive?.active || !id || id === 'user' || id === 'round' || id === 'ev3') return;
  const stored = drive.armWorkspaces?.[id];
  const mode =
    drive.armModes?.[id] ?? (stored || !assembly.armProgram?.[id]?.length ? 'blocks' : 'poses');
  const config = studioArmConfig(id, assembly.arms[id]);
  const graph = stored ?? emptyArmGraph;
  const drafts = drive.armText?.[id];
  const generate = (cpp: boolean) => {
    try {
      return cpp ? generateStudioBlockCpp(graph) : generateStudioBlockPython(graph);
    } catch {
      return '';
    }
  };
  const panel: StudioDriveProgram = {
    active: true,
    mode: mode === 'poses' ? 'blocks' : mode,
    workspace: graph,
    ...(drafts?.pythonBlocks ? { pythonBlocks: drafts.pythonBlocks } : {}),
    ...(drafts?.cppBlocks ? { cppBlocks: drafts.cppBlocks } : {}),
    source: drafts?.python ?? generate(false),
    cppSource: drafts?.cpp ?? generate(true),
    pythonEdited: drafts?.python !== undefined,
    cppEdited: drafts?.cpp !== undefined,
  };
  const save = (next: StudioDriveProgram): StudioDriveProgram => {
    const target = next.mode ?? 'blocks';
    const code = target === 'cpp' ? next.cppSource : next.source;
    const origin = target === 'cpp' ? next.cppBlocks : next.pythonBlocks;
    const anchor = origin
      ? target === 'cpp'
        ? { cppBlocks: origin }
        : { pythonBlocks: origin }
      : {};
    const text =
      target === 'blocks'
        ? {}
        : { armText: { ...drive.armText, [id]: { ...drafts, ...anchor, [target]: code ?? '' } } };
    return {
      ...drive,
      ...text,
      armModes: { ...drive.armModes, [id]: target },
      ...(next.workspace && next.workspace !== graph
        ? { armWorkspaces: { ...drive.armWorkspaces, [id]: next.workspace } }
        : {}),
    };
  };
  return {
    id,
    mode,
    config,
    panel,
    save,
    graph: mode === 'blocks' ? graph : undefined,
    text: mode === 'python' ? panel.source : mode === 'cpp' ? panel.cppSource : undefined,
  };
}
export function armExecutable(assembly?: StudioAssemblyDocument, drive?: StudioDriveProgram) {
  const editor = armEditor(assembly, drive);
  if (!editor) return;
  if (editor.text !== undefined)
    return parseArmText(
      editor.text,
      editor.mode === 'cpp',
      (editor.mode === 'cpp' ? editor.panel.cppBlocks : editor.panel.pythonBlocks) ??
        editor.panel.workspace,
    );
  return editor.graph;
}
export function checkArmInputs(
  ws: StudioBlockWorkspace,
  axes: number,
  sensors: { color: boolean; distance: boolean },
) {
  type Block = StudioBlockWorkspace['blocks']['blocks'][number];
  function visit(b?: Block): void {
    if (!b) return;
    if (b.enabled !== false && !b.disabledReasons?.length) {
      if (b.type === 'lesson_joint_set' && Number(b.fields?.JOINT) > axes)
        throw Error(
          'Оси ' + b.fields?.JOINT + ' нет в этой сборке. Выберите ось от 1 до ' + axes + '.',
        );
      if (b.type === 'lesson_color' && !sensors.color)
        throw Error('Для этой программы включите датчик цвета на вкладке «Робот».');
      if (b.type === 'lesson_distance' && !sensors.distance)
        throw Error('Для этой программы включите датчик расстояния на вкладке «Робот».');
      for (const input of Object.values(b.inputs ?? {})) visit(input.block ?? input.shadow);
    }
    visit(b.next?.block);
  }
  // Match createLessonMachine's entry points. Detached stacks are workspace drafts.
  for (const type of ['robot_start', 'robot_forever']) {
    const head = ws.blocks.blocks.find((block) => block.type === type);
    if (!head || head.enabled === false || head.disabledReasons?.length) continue;
    const first = head.inputs?.DO;
    visit(first?.block ?? first?.shadow);
  }
}
