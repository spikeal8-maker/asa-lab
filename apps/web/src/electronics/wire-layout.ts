import type { SchematicDocument, SchematicComponent } from '../api';
import { terminalPositionInDocument } from './circuit-presentation';
import { catalogEntry } from './component-catalog';
import { roundedWirePath, wirePoints, type Point } from './workbench-geometry';

type Reconnect = 'from' | 'to' | null;

// The wiper changes the resistance, never the physical terminals. All other
// replacements, including relocated boards and mirrored parts, invalidate.
function samePart(a: SchematicComponent, b: SchematicComponent) {
  return (
    a === b ||
    (a.kind === 'potentiometer' &&
      b.kind === a.kind &&
      a.id === b.id &&
      a.componentTypeId === b.componentTypeId &&
      a.variantId === b.variantId &&
      a.position === b.position &&
      a.rotation === b.rotation &&
      a.stateProperties === b.stateProperties &&
      a.holeBindings === b.holeBindings)
  );
}

function prepare(
  document: SchematicDocument,
  selectedId: string | undefined,
  endpoint: Reconnect,
  preview: Point | null,
) {
  const parts = new Map(document.components.map((c) => [c.id, c]));
  return document.connections.flatMap((wire) => {
    const fromComponent = parts.get(wire.from.componentId);
    const toComponent = parts.get(wire.to.componentId);
    if (!fromComponent || !toComponent) return [];
    const from = terminalPositionInDocument(document, fromComponent, wire.from.terminal);
    const to = terminalPositionInDocument(document, toComponent, wire.to.terminal);
    if (!from || !to) return [];
    const selected = selectedId === wire.id;
    const displayedFrom = selected && endpoint === 'from' && preview ? preview : from;
    const displayedTo = selected && endpoint === 'to' && preview ? preview : to;
    const points = wirePoints(displayedFrom, displayedTo, wire.vertices);
    return [
      {
        wire,
        selected,
        points,
        path: roundedWirePath(points),
      },
    ];
  });
}

export type WireRoutes = ReturnType<typeof prepare>;

// Per stage, one immutable layout only. Never retain drag previews or handlers.
export function createWireLayout() {
  let held:
    | {
        components: SchematicComponent[];
        connections: SchematicDocument['connections'];
        catalog: ReturnType<typeof catalogEntry>[];
        routes: WireRoutes;
        selectedId: string | undefined;
      }
    | undefined;
  return (
    document: SchematicDocument,
    selectedId: string | undefined,
    endpoint: Reconnect,
    preview: Point | null,
  ) => {
    if (endpoint) return prepare(document, selectedId, endpoint, preview);
    const prior = held;
    if (
      prior &&
      prior.selectedId === selectedId &&
      prior.connections === document.connections &&
      prior.components.length === document.components.length &&
      document.components.every(
        (c, i) => samePart(c, prior.components[i]!) && catalogEntry(c) === prior.catalog[i],
      )
    )
      return prior.routes;
    const routes = prepare(document, selectedId, null, null);
    held = {
      components: document.components,
      connections: document.connections,
      selectedId,
      catalog: document.components.map((c) => catalogEntry(c)),
      routes,
    };
    return routes;
  };
}
