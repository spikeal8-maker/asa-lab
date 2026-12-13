import type { SchematicComponent, Terminal } from '../api';
import { componentPointPosition, terminalPosition } from './component-catalog';
import { productionBreadboard } from './production-manifest-adapter';
import type { Point } from './workbench-geometry';

// Shared paint and attachment rules. No workbench, edit commands or simulation state.
export const DEFAULT_WIRE_COLOR = '#e3212b';

export function breadboardsFirst<T extends { kind: string }>(components: readonly T[]): T[] {
  return [
    ...components.filter((part) => part.kind === 'breadboard'),
    ...components.filter((part) => part.kind !== 'breadboard'),
  ];
}

export function wiresAboveComponentBody({
  kind,
  componentTypeId,
}: {
  kind: string;
  componentTypeId?: string | undefined;
}): boolean {
  return (
    kind === 'breadboard' ||
    componentTypeId === 'arduino-uno' ||
    componentTypeId === 'regulated-power-supply' ||
    componentTypeId === 'l298n-motor-driver'
  );
}

export function terminalPositionInDocument(
  document: { readonly components: readonly SchematicComponent[] },
  component: SchematicComponent,
  terminal: Terminal,
): Point | null {
  const binding = component.holeBindings?.[terminal];
  if (binding) {
    const boardComponent = document.components.find(
      (item) => item.id === binding.breadboardComponentId,
    );
    const board = boardComponent
      ? productionBreadboard(boardComponent.componentTypeId ?? '')
      : null;
    const hole = board?.holes.find((candidate) => candidate.id === binding.holeId);
    if (boardComponent && hole) {
      return componentPointPosition(
        boardComponent,
        boardComponent.position,
        hole,
        boardComponent.rotation ?? 0,
      );
    }
  }
  return terminalPosition(component, component.position, terminal, component.rotation ?? 0);
}
