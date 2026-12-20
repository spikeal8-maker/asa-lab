import { randomUUID } from 'node:crypto';
import { defineModule, type ModuleDiagnostic } from '@asa-lab/module-sdk';
import { isPlainObject } from './validation.js';

// ASA-CAD spec/integration/m3x/v1/requests.schema.json. The hosted personal
// pilot creates millimetre parts only. CAD validates geometry in the browser.
// Keep the original JSON intact, including extension fields on valid parts.
type RecordValue = Record<string, unknown>;
interface Part extends RecordValue {
  documentId: string;
  sketches: RecordValue[];
  features: RecordValue[];
}

function emptyPart(): Part {
  return {
    kind: 'part',
    schemaVersion: 4,
    engineVersion: '0.1.0-m1',
    documentId: 'doc_' + randomUUID(),
    title: 'Деталь',
    units: 'mm',
    metadata: {},
    linkedDocuments: [],
    origin: { planes: ['XY', 'XZ', 'YZ'] },
    variables: {},
    sketches: [],
    constraints: [],
    dimensions: [],
    features: [],
    bodies: [],
    stableReferences: [],
  };
}

const id = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const ids = (v: unknown): v is string[] => Array.isArray(v) && v.every(id);
const point = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite);
const validString = (v: string) => !v.includes('\0') && !/[\uD800-\uDFFF]/u.test(v);

function storable(v: unknown, depth = 0): boolean {
  // Avoid a successful JSONB write that silently loses data (e.g. Infinity → null).
  if (v === null || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v === 'string') return validString(v);
  if (depth > 64) return false;
  if (Array.isArray(v)) return v.every((child) => storable(child, depth + 1));
  return (
    isPlainObject(v) &&
    Object.keys(v).every((key) => validString(key) && storable(v[key], depth + 1))
  );
}

function records(value: unknown, valid: (item: RecordValue) => boolean): value is RecordValue[] {
  const seen = new Set<string>();
  return (
    Array.isArray(value) &&
    value.every((item: unknown) => {
      if (!isPlainObject(item) || !id(item.id) || seen.has(item.id)) return false;
      seen.add(item.id);
      return valid(item);
    })
  );
}

function sketchEntity(entity: RecordValue): boolean {
  const data = entity.data;
  if (!isPlainObject(data)) return false;
  switch (entity.type) {
    case 'line':
      return point(data.from) && point(data.to);
    case 'circle':
      return point(data.center) && typeof data.diameter === 'number' && data.diameter > 0;
    case 'arc':
      return (
        point(data.center) &&
        typeof data.radius === 'number' &&
        data.radius > 0 &&
        Number.isFinite(data.startAngle) &&
        Number.isFinite(data.endAngle)
      );
    default:
      return false;
  }
}

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const vector = (v: unknown): v is number[] =>
  Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const principalPlanes = ['XY', 'XZ', 'YZ'];

function objectTree(nodes: unknown, seen = new Set<string>(), level = 0): boolean {
  return (
    level <= 12 &&
    Array.isArray(nodes) &&
    nodes.length > 0 &&
    nodes.every((item: unknown) => {
      if (
        !isPlainObject(item) ||
        !id(item.id) ||
        seen.has(item.id) ||
        seen.size >= 600 ||
        !id(item.name) ||
        !id(item.color) ||
        !/^#[0-9a-f]{6}$/i.test(item.color)
      )
        return false;
      seen.add(item.id);
      if (item.children !== undefined)
        return (
          item.shape === undefined &&
          id(item.mode) &&
          ['group', 'union', 'common'].includes(item.mode) &&
          objectTree(item.children, seen, level + 1)
        );
      const shape = item.shape;
      return (
        isPlainObject(shape) &&
        id(shape.kind) &&
        typeof shape.cut === 'boolean' &&
        [shape.width, shape.length, shape.height, shape.wall].every(
          (v) => positive(v) && v >= 0.01 && v <= 100000,
        ) &&
        [item.z, shape.x, shape.y, shape.angle].every(
          (v) => typeof v === 'number' && Math.abs(v) <= 100000,
        )
      );
    })
  );
}

// Structural subset of the hosted v4 commands. Keep reference lookup linear
// in the size of the history, and leave topology and solving to ASA-CAD.
function featureHistory(
  features: unknown,
  sketches: RecordValue[],
  references: RecordValue[],
): boolean {
  const byRef = new Map(references.map((ref) => [ref.id, ref]));
  const bySketch = new Map(sketches.map((sketch) => [sketch.id, sketch]));
  const earlier = new Set<unknown>();
  if (
    !sketches.every(
      (sketch) =>
        id(sketch.support) &&
        (principalPlanes.includes(sketch.support) || byRef.has(sketch.support)),
    )
  )
    return false;
  return records(features, (item) => {
    const { parameters: p, inputReferences: refs } = item;
    if (
      typeof item.name !== 'string' ||
      typeof item.suppressed !== 'boolean' ||
      !isPlainObject(p) ||
      !ids(refs) ||
      new Set(refs).size !== refs.length ||
      !refs.every((ref) => byRef.has(ref))
    )
      return false;
    const locators = refs.map((ref) => byRef.get(ref)!.locator as RecordValue);
    const planes = () => locators.every((loc) => loc.kind === 'face' && loc.surf === 'plane');
    const sourced = () => refs.every((ref) => earlier.has(byRef.get(ref)!.ownerFeatureId));
    const sketch = bySketch.get(p.sketchId);
    const first = earlier.size === 0;
    // Insert only after capturing the source check for operations that need it.
    const hasSource = sourced();
    earlier.add(item.id);
    switch (item.type) {
      case 'objects':
        return first && objectTree(p.objects);
      case 'extrude':
        return !!sketch && positive(p.distance);
      case 'cut-extrude':
        return (
          !!sketch &&
          (p.end === 'through-all' ||
            ((p.end === 'blind' || p.end === undefined) && positive(p.distance)))
        );
      case 'revolve':
      case 'cut-revolve': {
        const axis = p.axis;
        return (
          !!sketch &&
          positive(p.angle) &&
          p.angle <= 360 &&
          (axis === 'horizontal' ||
            axis === 'vertical' ||
            (isPlainObject(axis) &&
              id(axis.entityId) &&
              Array.isArray(sketch.entities) &&
              sketch.entities.some(
                (entity) => entity.type === 'line' && entity.id === axis.entityId,
              )))
        );
      }
      case 'fillet':
      case 'chamfer':
        return (
          positive(item.type === 'fillet' ? p.radius : p.distance) &&
          refs.length > 0 &&
          locators.every((loc) => loc.kind === 'edge')
        );
      case 'shell':
        return positive(p.thickness) && locators.every((loc) => loc.kind === 'face');
      case 'face-prism':
        return (
          refs.length === 1 &&
          planes() &&
          hasSource &&
          typeof p.offset === 'number' &&
          Math.abs(p.offset) >= 0.001 &&
          Math.abs(p.offset) <= 100000
        );
      case 'draft':
        return (
          typeof p.angle === 'number' &&
          Math.abs(p.angle) >= 0.01 &&
          Math.abs(p.angle) <= 89.99 &&
          id(p.plane) &&
          (p.plane === 'face'
            ? refs.length === 2
            : principalPlanes.includes(p.plane) && refs.length === 1) &&
          hasSource &&
          planes() &&
          locators.every((loc) => vector(loc.axis) && Math.abs(Math.hypot(...loc.axis) - 1) <= 1e-7)
        );
      case 'full-fillet':
        return (
          refs.length === 3 &&
          planes() &&
          locators.every(
            (loc) =>
              vector(loc.axis) &&
              Math.abs(Math.hypot(...loc.axis) - 1) <= 1e-7 &&
              vector(loc.centroid) &&
              positive(loc.area),
          )
        );
      default:
        return false;
    }
  });
}

function validPart(value: unknown): value is Part {
  if (
    !isPlainObject(value) ||
    value.kind !== 'part' ||
    value.schemaVersion !== 4 ||
    value.units !== 'mm' ||
    !id(value.documentId) ||
    !id(value.engineVersion) ||
    typeof value.title !== 'string' ||
    !isPlainObject(value.metadata) ||
    !isPlainObject(value.variables) ||
    !Object.values(value.variables).every(Number.isFinite) ||
    !Array.isArray(value.linkedDocuments) ||
    !value.linkedDocuments.every((ref: unknown) => isPlainObject(ref) && id(ref.documentId)) ||
    !isPlainObject(value.origin) ||
    !ids(value.origin.planes) ||
    value.origin.planes.length !== 3 ||
    value.origin.planes.join(',') !== 'XY,XZ,YZ'
  )
    return false;

  return (
    records(value.stableReferences, (ref) => id(ref.semanticRole) && isPlainObject(ref.locator)) &&
    records(
      value.bodies,
      (body) => typeof body.name === 'string' && typeof body.visible === 'boolean',
    ) &&
    records(
      value.sketches,
      (sketch) =>
        typeof sketch.name === 'string' &&
        id(sketch.support) &&
        records(sketch.entities, sketchEntity) &&
        ids(sketch.constraintIds) &&
        ids(sketch.dimensionIds),
    ) &&
    records(value.constraints, (constraint) => id(constraint.type) && ids(constraint.entityIds)) &&
    records(
      value.dimensions,
      (dimension) =>
        id(dimension.type) &&
        ids(dimension.entityIds) &&
        Number.isFinite(dimension.value) &&
        typeof dimension.driving === 'boolean',
    ) &&
    featureHistory(value.features, value.sketches, value.stableReferences) &&
    storable(value)
  );
}

const invalid = (code: string, message: string): readonly ModuleDiagnostic[] => [
  { code, message, severity: 'error' },
];

export function cadModule(enabled: boolean) {
  return defineModule<Part>(
    {
      moduleKey: 'cad',
      moduleVersion: '0.2.0',
      displayName: 'ASA-CAD',
      shortDescription: 'Параметрические 3D-модели в КОМПАС, Fusion и ASA 3D.',
      defaultProjectTitlePrefix: 'Деталь',
      projectType: 'cad-document',
      schemaVersion: 4,
      editorRoute: '/cad/projects/:projectId',
      viewerRoute: '/cad/view/:versionId',
      safeModeSupported: false,
      availability: enabled ? 'active' : 'disabled',
      previewKind: 'scene',
      iconKey: 'three-d',
      categories: ['design', 'engineering'],
      learningCapabilities: {
        assignable: false,
        editableEvidence: false,
        submitProjectVersion: false,
        preview: 'none',
      },
    },
    {
      createEmptyProject: emptyPart,
      validate: (payload) =>
        validPart(payload)
          ? { ok: true, payload, diagnostics: [] }
          : {
              ok: false,
              diagnostics: invalid(
                'cad_document_invalid',
                'Ожидается деталь ASA-CAD версии 4 в миллиметрах.',
              ),
            },
      validateReplacement: (previous, next) =>
        isPlainObject(previous) &&
        previous.kind === 'part' &&
        previous.schemaVersion === 4 &&
        previous.documentId === next.documentId
          ? { ok: true }
          : {
              ok: false,
              diagnostics: invalid(
                'cad_document_mismatch',
                'Документ ASA-CAD изменился. Откройте проект заново.',
              ),
            },
      createPreview: (doc) => ({
        kind: 'scene',
        summary: 'Эскизов: ' + doc.sketches.length + ' · Операций: ' + doc.features.length,
      }),
    },
  );
}
