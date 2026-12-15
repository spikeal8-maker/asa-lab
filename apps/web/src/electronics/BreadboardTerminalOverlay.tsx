import { memo, useMemo, useState, type MutableRefObject } from 'react';
import type { SchematicComponent } from '../api';
import { componentPointPosition } from './component-catalog';
import { productionBreadboard } from './production-manifest-adapter';
import {
  TERMINAL_HIT_RADIUS,
  TERMINAL_HIT_CORNER_RADIUS,
  TERMINAL_MARKER_SIZE,
} from './workbench-geometry';
import type { ElectronicsWorkbenchController } from './use-electronics-workbench';

type BreadboardHover = { boardId: string; groupId: string; holeId: string } | null;

export const BreadboardTerminalOverlay = memo(function BreadboardTerminalOverlay({
  component,
  label,
  selected,
  hidden,
  pendingHoleId,
  dropHoleId,
  controllerRef,
}: {
  component: SchematicComponent;
  label: string;
  selected: boolean;
  hidden: boolean;
  pendingHoleId: string | null;
  dropHoleId: string | null;
  controllerRef: MutableRefObject<ElectronicsWorkbenchController>;
}): JSX.Element {
  // Hover is local to a single board and must not re-render the entire stage.
  const [hover, setHoveredBreadboardNet] = useState<BreadboardHover>(null);
  const hoveredHoleId = hover?.holeId;
  const { id: boardId, componentTypeId, rotation = 0 } = component;
  const mirrorX = component.stateProperties?.['mirrorX'] === true;
  const mirrorY = component.stateProperties?.['mirrorY'] === true;
  // Idle holes need only their accessible hit targets. The decorative marker
  // and net ring exist only while their hole or group is active, so the large
  // board does not carry thousands of invisible SVG nodes through idle work.
  const targets = useMemo(() => {
    const points = new Map<string, { x: number; y: number; groupId: string }>();
    const groups = new Map<string, string[]>();
    // Store local coordinates. Moving a board translates one SVG group and
    // preserves focus and all the hit targets, including the 882-hole board.
    const local = {
      id: boardId,
      kind: 'breadboard' as const,
      componentTypeId: componentTypeId ?? '',
      position: { x: 0, y: 0 },
      rotation,
      value: 0,
      stateProperties: { mirrorX, mirrorY },
    };
    const hits = (productionBreadboard(componentTypeId ?? '')?.holes ?? []).map((hole) => {
      const point = componentPointPosition(local, local.position, hole, rotation);
      if (!point) return null;
      points.set(hole.id, { ...point, groupId: hole.groupId });
      const ids = groups.get(hole.groupId) ?? [];
      ids.push(hole.id);
      groups.set(hole.groupId, ids);
      const highlight = () =>
        setHoveredBreadboardNet({ boardId: boardId, groupId: hole.groupId, holeId: hole.id });
      const terminalHitRadius = TERMINAL_HIT_RADIUS;
      return (
        <rect
          key={hole.id}
          className="workbench-breadboard-hole-hit"
          data-hole-id={hole.id}
          data-group-id={hole.groupId}
          onPointerEnter={highlight}
          onPointerLeave={() => setHoveredBreadboardNet(null)}
          x={point.x - terminalHitRadius}
          y={point.y - terminalHitRadius}
          width={terminalHitRadius * 2}
          height={terminalHitRadius * 2}
          rx={TERMINAL_HIT_CORNER_RADIUS}
          data-terminal-component-id={boardId}
          data-terminal-id={hole.id}
          role="button"
          tabIndex={0}
          aria-label={`${label}: отверстие ${hole.id}`}
          onFocus={highlight}
          onBlur={() => setHoveredBreadboardNet(null)}
          onPointerDown={(event) =>
            controllerRef.current.startWireTerminalPointer(event, boardId, hole.id)
          }
          onClick={(event) => {
            event.stopPropagation();
            const controller = controllerRef.current;
            if (!controller.consumeTerminalClick(event.detail)) {
              controller.clickTerminal(boardId, hole.id, event.shiftKey, {
                x: event.clientX,
                y: event.clientY,
              });
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              controllerRef.current.clickTerminal(boardId, hole.id);
            }
          }}
        />
      );
    });
    // Preserve the entire hit layer across hover and wiring changes.
    return { hits: <g>{hits}</g>, points, groups };
  }, [boardId, componentTypeId, rotation, mirrorX, mirrorY, label, controllerRef]);
  const hoveredGroupId =
    hover?.groupId ?? targets.points.get(dropHoleId ?? pendingHoleId ?? '')?.groupId;
  const activeIds = new Set(hoveredGroupId ? targets.groups.get(hoveredGroupId) : undefined);
  if (pendingHoleId) activeIds.add(pendingHoleId);
  if (dropHoleId) activeIds.add(dropHoleId);
  const holes = Array.from(activeIds, (id) => {
    const hole = targets.points.get(id);
    if (!hole) return null;
    const connected = hoveredGroupId === hole.groupId;
    const dropTarget = dropHoleId === id;
    const pending = pendingHoleId === id || dropTarget;
    const active = pending || hoveredHoleId === id;
    return (
      <g
        key={id}
        data-marker-hole={id}
        pointerEvents="none"
        className={`workbench-breadboard-terminal${pending ? ' pending' : ''}${dropTarget ? ' drop-target' : ''}${connected ? ' connected' : ''}`}
        transform={`translate(${hole.x} ${hole.y})`}
      >
        {active && (
          <>
            <rect
              className="workbench-contact-square"
              x={-TERMINAL_MARKER_SIZE / 2}
              y={-TERMINAL_MARKER_SIZE / 2}
              width={TERMINAL_MARKER_SIZE}
              height={TERMINAL_MARKER_SIZE}
              rx={1}
              style={{ opacity: 1 }}
            />
            <circle className="workbench-breadboard-hole" r="2.3" style={{ opacity: 1 }} />
          </>
        )}
        {connected && <circle className="workbench-breadboard-net-ring" r="4.5" />}
      </g>
    );
  });
  return (
    <g
      className={selected ? 'workbench-component-selected' : undefined}
      data-testid="component-terminal-overlay"
      data-component-id={component.id}
      data-kind={component.kind}
    >
      <g
        transform={`translate(${component.position.x} ${component.position.y})`}
        display={hidden ? 'none' : undefined}
      >
        {targets.hits}
        {holes}
      </g>
    </g>
  );
});
