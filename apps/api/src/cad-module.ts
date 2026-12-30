import { defineModule, type ModuleDiagnostic } from '@asa-lab/module-sdk';
import { isPlainObject } from './validation.js';
import {
  cadPreview,
  emptyCadDocument,
  id,
  records,
  validCadBase,
  type CadDocument,
  type RecordValue,
} from './cad-document.js';
import { validDrawing } from './cad-drawing.js';
import { validImport, type ImportBudget } from './cad-import.js';

// Keep v4 JSON intact, including extension fields. Geometry and constraint
// solving remain in ASA-CAD. The API checks the persisted structures.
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

function objectTree(
  nodes: unknown,
  budget: ImportBudget,
  seen = new Set<string>(),
  level = 0,
): boolean {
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
          objectTree(item.children, budget, seen, level + 1)
        );
      const shape = item.shape;
      return (
        isPlainObject(shape) &&
        id(shape.kind) &&
        (shape.kind === 'imported'
          ? validImport(shape.source, budget)
          : shape.source === undefined) &&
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
  budget: ImportBudget,
): boolean {
  const byRef = new Map(references.map((ref) => [ref.id, ref]));
  const bySketch = new Map(sketches.map((sketch) => [sketch.id, sketch]));
  const earlier = new Set<unknown>();
  let objectsSeen = false;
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
    // Insert only after capturing the source check for operations that need it.
    const hasSource = sourced();
    earlier.add(item.id);
    switch (item.type) {
      case 'objects': {
        if (objectsSeen || refs.length) return false;
        objectsSeen = true;
        const seen = new Set<string>();
        return (
          objectTree(p.objects, budget, seen) &&
          (p.excluded === undefined ||
            (Array.isArray(p.excluded) &&
              (!p.excluded.length || objectTree(p.excluded, budget, seen))))
        );
      }
      case 'edit-faces': {
        if (!hasSource || !locators.every((loc) => loc.kind === 'face')) return false;
        if (p.operation === 'remove') return refs.length >= 1 && refs.length <= 32;
        if (p.operation === 'replace')
          return (
            refs.length === 2 &&
            locators[0]?.surf === 'plane' &&
            (locators[1]?.surf === 'plane' || locators[1]?.surf === 'cylinder')
          );
        return (
          (p.operation === 'split' || p.operation === 'silhouette') &&
          refs.length === 1 &&
          (p.axis === 0 || p.axis === 1 || p.axis === 2) &&
          typeof p.offset === 'number' &&
          Math.abs(p.offset) <= 100000 &&
          (p.operation !== 'silhouette' || p.offset === 0)
        );
      }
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

function validPart(value: RecordValue, budget: ImportBudget): boolean {
  if (
    value.kind !== 'part' ||
    !isPlainObject(value.variables) ||
    !Object.values(value.variables).every(Number.isFinite) ||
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
    featureHistory(value.features, value.sketches, value.stableReferences, budget)
  );
}

function validAssembly(value: RecordValue) {
  const occurrenceIds = new Set<string>();
  if (
    !isPlainObject(value.variables) ||
    !Object.values(value.variables).every(Number.isFinite) ||
    !records(value.stableReferences, (r) => id(r.semanticRole) && isPlainObject(r.locator))
  )
    return false;
  const refs = new Set(value.stableReferences.map((r) => r.id));
  return (
    records(
      value.occurrences,
      (item) => {
        const { source, transform, part } = item;
        if (
          !isPlainObject(source) ||
          source.kind !== 'part' ||
          !id(source.projectId) ||
          !id(source.documentId) ||
          !Number.isSafeInteger(source.revision) ||
          Number(source.revision) < 1 ||
          !isPlainObject(transform) ||
          !vector(transform.translation) ||
          ![item.visible, item.suppressed, item.fixed].every((v) => typeof v === 'boolean') ||
          typeof item.name !== 'string'
        )
          return false;
        const rotation = transform.rotationQuaternion;
        // Old compositions contain a pinned reference only. An embedded part
        // belongs to that same identity and must independently pass Part checks.
        return (
          Array.isArray(rotation) &&
          rotation.length === 4 &&
          rotation.every(Number.isFinite) &&
          Math.abs(Math.hypot(...rotation) - 1) < 1e-6 &&
          (part === undefined ||
            (validCadBase(part) &&
              part.documentId === source.documentId &&
              validPart(part, { triangles: 0, step: 0 })))
        );
      },
      occurrenceIds,
    ) &&
    records(
      value.mates,
      (mate) =>
        id(mate.type) &&
        ids(mate.occurrenceIds) &&
        mate.occurrenceIds.every((id) => occurrenceIds.has(id)) &&
        ids(mate.references) &&
        mate.references.every((id) => refs.has(id)) &&
        isPlainObject(mate.parameters) &&
        typeof mate.suppressed === 'boolean',
    )
  );
}

function validCadDocument(value: unknown): value is CadDocument {
  if (!validCadBase(value) || !storable(value)) return false;
  const budget = { triangles: 0, step: 0 };
  switch (value.kind) {
    case 'part':
      return validPart(value, budget);
    case 'drawing':
      return validDrawing(value);
    case 'assembly':
      return validAssembly(value);
  }
}

const invalid = (code: string, message: string): readonly ModuleDiagnostic[] => [
  { code, message, severity: 'error' },
];

export function cadModule(enabled: boolean) {
  return defineModule<CadDocument>(
    {
      moduleKey: 'cad',
      moduleVersion: '0.3.0',
      displayName: 'ASA-CAD',
      shortDescription: 'Детали, чертежи и сборки в КОМПАС, Fusion и ASA 3D.',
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
      createEmptyProject: emptyCadDocument,
      validate: (payload) =>
        validCadDocument(payload)
          ? { ok: true, payload, diagnostics: [] }
          : {
              ok: false,
              diagnostics: invalid(
                'cad_document_invalid',
                'Проверьте деталь, сборку или чертёж ASA-CAD версии 4 в миллиметрах.',
              ),
            },
      validateReplacement: (previous, next) =>
        isPlainObject(previous) &&
        previous.kind === next.kind &&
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
      createPreview: cadPreview,
    },
  );
}
