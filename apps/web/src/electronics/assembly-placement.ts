import { parseElectronicsDocument, photoresistorLightSourceId } from '@asa-lab/electronics';
import type { SchematicDocument } from '../api';
import { newClientId } from '../client-id';
import { buildAssembly, type Assembly } from './assemblies';
import { sceneBounds } from './workbench-document';
import { STAGE_HEIGHT, STAGE_WIDTH } from './workbench-model';

export class AssemblyPlacementError extends Error {}

type Bounds = NonNullable<ReturnType<typeof sceneBounds>>;

function placements(scene: Bounds, group: Bounds) {
  // Keep the entire wire route, sensor cones and annotations clear. Try the
  // shorter layout first and allow the opposite side at a workspace boundary.
  const gap = 48;
  const dx = Math.round(scene.minX - group.minX);
  const dy = Math.round(scene.minY - group.minY);
  const horizontal = [
    { x: Math.ceil(scene.maxX + gap - group.minX), y: dy },
    { x: Math.floor(scene.minX - gap - group.maxX), y: dy },
  ];
  const vertical = [
    { x: dx, y: Math.ceil(scene.maxY + gap - group.minY) },
    { x: dx, y: Math.floor(scene.minY - gap - group.maxY) },
  ];
  const width = scene.maxX - scene.minX + group.maxX - group.minX + gap;
  const height = scene.maxY - scene.minY + group.maxY - group.minY + gap;
  return width / STAGE_WIDTH <= height / STAGE_HEIGHT
    ? [...horizontal, ...vertical]
    : [...vertical, ...horizontal];
}

export function placeAssembly(base: SchematicDocument, recipe: Assembly): SchematicDocument {
  const scene = sceneBounds(base, true);
  if (!base.components.length && !base.connections.length && !base.annotations?.length)
    return buildAssembly(base, recipe);

  // The router uses recipe-local identifiers and absolute turns. Build once
  // on a blank document, then move the whole group as a single transaction.
  const template = buildAssembly(
    {
      schemaVersion: 4,
      components: [],
      connections: [],
      viewport: base.viewport,
      simulation: base.simulation,
    },
    recipe,
  );
  const bounds = sceneBounds(template, true);
  if (!scene || !bounds) throw new AssemblyPlacementError('Не удалось определить границы цепи.');

  const prefix = newClientId();
  const ids = new Map(template.components.map((part, i) => [part.id, prefix + '-c' + i]));
  for (const offset of placements(scene, bounds)) {
    const shift = (point: { x: number; y: number }) => ({
      x: point.x + offset.x,
      y: point.y + offset.y,
    });
    const components = template.components.map((part) => {
      const lamp = photoresistorLightSourceId(part);
      const source = lamp && ids.get(lamp);
      return {
        ...part,
        id: ids.get(part.id)!,
        position: shift(part.position),
        ...(source
          ? { stateProperties: { ...part.stateProperties, lightSourceComponentId: source } }
          : {}),
        ...(part.holeBindings
          ? {
              holeBindings: Object.fromEntries(
                Object.entries(part.holeBindings).map(([name, binding]) => [
                  name,
                  { ...binding, breadboardComponentId: ids.get(binding.breadboardComponentId)! },
                ]),
              ),
            }
          : {}),
      };
    });
    const connections = template.connections.map((wire, i) => ({
      ...wire,
      id: prefix + '-w' + i,
      from: { ...wire.from, componentId: ids.get(wire.from.componentId)! },
      to: { ...wire.to, componentId: ids.get(wire.to.componentId)! },
      ...(wire.vertices ? { vertices: wire.vertices.map(shift) } : {}),
    }));
    const next = {
      ...base,
      components: [...base.components, ...components],
      connections: [...base.connections, ...connections],
    };
    const parsed = parseElectronicsDocument(next);
    if (parsed.ok) return next;
    if (parsed.reasonCode === 'electronics_document_size')
      throw new AssemblyPlacementError(
        'Сборка превысит лимит деталей или проводов. Откройте новый проект.',
      );
    if (
      parsed.reasonCode !== 'electronics_component_position' &&
      parsed.reasonCode !== 'electronics_wire_position'
    )
      throw new AssemblyPlacementError('Не удалось проверить соединения. Ваша цепь не изменена.');
  }
  throw new AssemblyPlacementError(
    'Вокруг цепи нет места для сборки. Переместите детали ближе к центру поля.',
  );
}
