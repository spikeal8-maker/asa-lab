import {
  createStudioBlockWorkspace,
  type StudioAssemblyDocument,
  type StudioDriveProgram,
  type StudioBlockWorkspace,
} from '@asa-lab/robotics/document';
const emptyArmGraph = createStudioBlockWorkspace();
export function armEditor(assembly?: StudioAssemblyDocument, drive?: StudioDriveProgram) {
  const id = assembly?.selected;
  if (!assembly || !drive?.active || !id || id === 'user' || id === 'round' || id === 'ev3') return;
  const stored = drive.armWorkspaces?.[id];
  const mode =
    drive.armModes?.[id] ?? (stored || !assembly.armProgram?.[id]?.length ? 'blocks' : 'poses');
  return { id, mode, graph: mode === 'blocks' ? (stored ?? emptyArmGraph) : undefined };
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
  ws.blocks.blocks.forEach(visit);
}
