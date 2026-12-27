import type { ReactNode } from 'react';
import type { SchematicComponent, SchematicDocument, Terminal } from '../api';
import { catalogEntry, renderedSize, type CatalogEntry } from './component-catalog';
import type { Point, Viewport } from './workbench-geometry';

export const STAGE_WIDTH = 1600;
export const STAGE_HEIGHT = 980;
export const DEFAULT_VIEWPORT: Viewport = { x: 0, y: 0, zoom: 1 };

/** How far the canvas may be scaled.
 *
 * The ceiling used to be 3.2, which stopped while a 5mm LED was still a small
 * shape on screen — you could not get close enough to see which hole a leg was
 * in. Owner artwork is vector, so it stays sharp all the way up.
 *
 * The numbers are the domain contract's, not a preference: parseElectronicsDocument
 * rejects a viewport outside 0.1..8, so anything wider here produces a document
 * the server refuses to store. Raising the ceiling past 8 means changing that
 * contract first — a canvas that lets you reach a state which cannot be saved is
 * worse than one that stops.
 */
export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 8;

/** How close a dragged wire vertex has to be before it lines up with a neighbour.
 *
 * Measured on screen and divided by the zoom at the point of use, so the magnet
 * feels the same whatever the scale. As a world distance it grew with every step
 * of zoom until it swallowed the area the pointer was working in.
 */
export const MAGNET_SCREEN_UNITS = 10;
export const WIRE_COLOR_NAMES: Readonly<Record<string, string>> = {
  '#e3212b': 'Красный',
  '#2a3035': 'Чёрный',
  '#149447': 'Зелёный',
  '#2c62c9': 'Синий',
  '#e7a400': 'Жёлтый',
  '#8d45c7': 'Фиолетовый',
  '#ed701c': 'Оранжевый',
  '#cf3983': 'Розовый',
  '#009bbf': 'Голубой',
  '#895434': 'Коричневый',
  '#747f8c': 'Серый',
  '#ffffff': 'Белый',
};
export const WIRE_COLORS = Object.keys(WIRE_COLOR_NAMES);
export const QUICK_WIRE_COLORS = WIRE_COLORS.slice(0, 6);
export const EXTRA_WIRE_COLORS = WIRE_COLORS.slice(6);

export type WorkbenchView = 'breadboard' | 'schematic' | 'bom';

export type Selection =
  | { kind: 'component'; id: string; ids: string[] }
  | { kind: 'wire'; id: string; vertexIndex?: number; segmentIndex?: number }
  | {
      kind: 'annotation';
      editing?: boolean;
      id: string;
      ids: string[];
      copied?: readonly import('../api').SchematicAnnotation[];
    }
  | null;
export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error';

export interface TerminalRef {
  componentId: string;
  terminal: Terminal;
}

export interface ComponentDrag {
  componentId: string;
  componentIds: string[];
  pointerId: number;
  offset: Point;
  startedAt: Point;
  startedDocument: SchematicDocument;
  startClient: Point;
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
  /** CSS pixels, independent of the current circuit zoom. */
  dragThreshold: number;
}

export interface CatalogPlacement {
  readonly entry: CatalogEntry;
  clientPoint: Point | null;
  startClientPoint: Point | null;
  pointerId: number | null;
  mode: 'pointer' | 'keyboard';
}

export interface ActuatorPress {
  componentId: string;
  pointerId: number;
  kind: 'button';
}

export interface PotentiometerDrag {
  componentId: string;
  pointerId: number;
}

export interface PanDrag {
  pointerId: number;
  startClient: Point;
  startViewport: Viewport;
}

export interface MarqueeDrag {
  pointerId: number;
  start: Point;
  current: Point;
  additive: boolean;
}

export interface VertexDrag {
  pointerId: number;
  wireId: string;
  vertexIndex: number;
  startedDocument: SchematicDocument;
  startClient: Point;
}

export interface SegmentDrag {
  pointerId: number;
  wireId: string;
  segmentIndex: number;
  startPointer: Point;
  startedDocument: SchematicDocument;
}

export interface EndpointDrag {
  pointerId: number;
  wireId: string;
  endpoint: 'from' | 'to';
}

export interface HistoryState {
  entries: SchematicDocument[];
  cursor: number;
}

export function selectedComponentIds(selection: Selection): string[] {
  return selection?.kind === 'component' ? selection.ids : [];
}

export function nextComponentSelection(
  current: Selection,
  componentId: string,
  additive: boolean,
): Selection {
  if (!additive || current?.kind !== 'component') {
    return { kind: 'component', id: componentId, ids: [componentId] };
  }
  const ids = current.ids.includes(componentId)
    ? current.ids.filter((id) => id !== componentId)
    : [...current.ids, componentId];
  if (ids.length === 0) return null;
  return {
    kind: 'component',
    id: ids.includes(current.id) ? current.id : (ids[0] as string),
    ids,
  };
}

export function initials(name: string): string {
  const letters = name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase());
  return letters.join('') || 'AS';
}

export function componentTransform(component: SchematicComponent): string {
  const entry = catalogEntry(component);
  if (!entry) return `translate(${component.position.x} ${component.position.y})`;
  const baseSize = renderedSize(entry, 0);
  const rotation = component.rotation ?? 0;
  const rendered = renderedSize(entry, rotation);
  const mirrorX = component.stateProperties?.['mirrorX'] === true ? -1 : 1;
  const mirrorY = component.stateProperties?.['mirrorY'] === true ? -1 : 1;
  return [
    `translate(${component.position.x + rendered.width / 2} ${component.position.y + rendered.height / 2})`,
    `rotate(${rotation})`,
    `scale(${mirrorX} ${mirrorY})`,
    `translate(${-baseSize.width / 2} ${-baseSize.height / 2})`,
  ].join(' ');
}

export interface ToolButtonProps {
  label: string;
  disabled?: boolean;
  active?: boolean;
  danger?: boolean;
  onClick?: () => void;
  children: ReactNode;
}
