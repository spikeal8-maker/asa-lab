import type { PublicArtifactProvenance } from './public-artifact.js';

type Row = Record<string, unknown>;
export interface PublicCadArtifact {
  readonly schemaVersion: 9;
  readonly status: 'display';
  readonly viewerFamily: 'cad';
  readonly provenance: PublicArtifactProvenance;
  readonly capabilities: {
    readonly readOnly: true;
    readonly interactive: true;
    readonly download: false;
  };
  readonly document: Row & { kind: 'part' | 'assembly' | 'drawing' };
}

function invalid(): never {
  throw Error('Invalid CAD projection');
}
function row(v: unknown): Row {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Row) : invalid();
}
function list(v: unknown): unknown[] {
  return Array.isArray(v) ? v : invalid();
}
function rows(v: unknown) {
  return list(v).map(row);
}
function id(v: unknown) {
  return typeof v === 'string' && v.length ? v : invalid();
}
function token(v: unknown) {
  return typeof v === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(v) ? v : invalid();
}
function color(v: unknown) {
  return typeof v === 'string' && /^#[a-f\d]{6}$/i.test(v) ? v : invalid();
}
function numeric(v: unknown): unknown {
  return Array.isArray(v)
    ? v.map(numeric)
    : typeof v === 'number' && Number.isFinite(v)
      ? v
      : invalid();
}

// Only named geometry fields. An object passed where a scalar belongs cannot
// transport metadata, URLs, source code or a nested document to the viewer.
function pick(v: Row, numbers = '', flags = '', tokens = '', labels = ''): Row {
  const out: Row = {};
  for (const key of numbers.split(' ')) if (key && key in v) out[key] = numeric(v[key]);
  for (const key of flags.split(' '))
    if (key && key in v) out[key] = typeof v[key] === 'boolean' ? v[key] : invalid();
  for (const key of tokens.split(' ')) if (key && key in v) out[key] = token(v[key]);
  // Text actually drawn as part of a model or sheet is visible content.
  for (const key of labels.split(' '))
    if (key && key in v)
      out[key] = typeof v[key] === 'string' && v[key].length <= 240 ? v[key] : invalid();
  return out;
}

function drawing(v: Row) {
  const sheets = rows(v.sheets);
  if (!sheets.length) invalid();
  return {
    modelReferences: [],
    sheets: sheets.map((s, index) => {
      const hidden = new Set(
        rows(s.layers ?? [])
          .filter((l) => l.visible === false)
          .map((l) => l.name),
      );
      const entities = rows(s.entities);
      const invisible = new Set(entities.filter((e) => hidden.has(e.layer)).map((e) => e.id));
      const visible = entities.filter(
        (e) =>
          !invisible.has(e.id) &&
          !invisible.has(e.source) &&
          !list(e.links ?? []).some((link) => link !== null && invisible.has(row(link).id)),
      );
      const names = new Map(
        visible.map((e, i) => [id(e.id), 'draft_' + (index + 1) + '_' + (i + 1)]),
      );
      return {
        id: 'sheet_' + (index + 1),
        name: 'Лист ' + (index + 1),
        ...pick(s, 'scale', '', 'orientation format'),
        stamp: { designation: '', name: '', author: '', checked: '', material: '', group: '' },
        entities: visible.map((e) => ({
          id: names.get(id(e.id)),
          ...pick(
            e,
            'points sides',
            'hatch solid centerMark',
            'type style direction',
            e.style !== 'auxiliary' && (e.type === 'text' || e.type === 'leader') ? 'text' : '',
          ),
          ...(e.source !== undefined ? { source: names.get(id(e.source)) ?? invalid() } : {}),
          ...(e.measure !== undefined
            ? {
                measure: pick(
                  row(e.measure),
                  'decimals upper lower',
                  '',
                  'placement position',
                  'prefix suffix',
                ),
              }
            : {}),
          ...(e.lettering !== undefined
            ? { lettering: pick(row(e.lettering), 'height rotation', 'upright', 'face align') }
            : {}),
        })),
      };
    }),
  };
}

function part(v: Row) {
  // Stable local ids keep constraints, supports and topology references intact
  // without disclosing any project, feature, component or sketch identifiers.
  const ids = new Map<string, string>();
  function ref(value: unknown) {
    const key = id(value);
    if (!ids.has(key)) ids.set(key, 'i_' + (ids.size + 1));
    return ids.get(key)!;
  }
  function anchor(value: unknown) {
    const r = row(value);
    return { entityId: ref(r.entityId), ...pick(r, '', '', 'point') };
  }
  function shape(value: unknown) {
    const s = row(value);
    const out = pick(
      s,
      'width length height x y angle wall basis deform archRatio wrapRadius',
      'cut flip independent',
      'kind',
      s.kind === 'text' ? 'text' : '',
    );
    if (s.lettering !== undefined)
      out.lettering = pick(row(s.lettering), 'rounding arc', '', 'font');
    if (s.outlines !== undefined)
      out.outlines = rows(s.outlines).map((o) => pick(o, 'outline holes'));
    if (s.wrapLink !== undefined) {
      const link = row(s.wrapLink);
      out.wrapLink = { host: ref(link.host), ...pick(link, 'azimuth level size') };
    }
    if (s.source !== undefined) {
      // STEP contains the original file, including its header, paths and author.
      const source = row(s.source);
      if (source.format !== 'stl' && source.format !== 'obj') invalid();
      out.source = pick(source, 'vertices indices', '', 'format');
    }
    return out;
  }
  function visibleObjects(value: unknown, parent?: Row): Row[] {
    const items = rows(value);
    const visible = items.filter((item) => item.hidden !== true);
    // A hidden operand can still affect a Boolean result or a pattern.
    // Use the saved cover if the displayed result cannot be isolated.
    if (
      !visible.length ||
      (visible.length !== items.length &&
        parent &&
        (parent.mode !== 'group' || parent.pattern !== undefined))
    )
      invalid();
    return visible.map(object);
  }
  function object(item: Row): Row {
    const out: Row = {
      id: ref(item.id),
      name: 'Объект',
      color: color(item.color),
      ...pick(item, 'z', 'hidden transparent', 'mode'),
    };
    // Older v9 artifacts omit opacity and use the viewer default. An opaque
    // object may retain a private value for the next transparency toggle.
    if (item.transparent === true && item.opacity !== undefined) {
      const opacity = item.opacity;
      if (typeof opacity !== 'number' || !Number.isFinite(opacity) || opacity <= 0 || opacity > 1)
        invalid();
      out.opacity = opacity;
    }
    if (item.children !== undefined) out.children = visibleObjects(item.children, item);
    else out.shape = shape(item.shape);
    if (item.pattern !== undefined)
      out.pattern = pick(row(item.pattern), 'count stride step origin axis angle', 'even', 'kind');
    return out;
  }
  function parameters(p: Row) {
    const out = pick(
      p,
      'distance angle entryPosition coneAngle offset radius thickness',
      'symmetric reverse requireGrowth',
      'plane end entrySide anchor bottom',
    );
    if (p.sketchId !== undefined) out.sketchId = ref(p.sketchId);
    if (p.axis !== undefined)
      out.axis =
        typeof p.axis === 'string' ? token(p.axis) : { entityId: ref(row(p.axis).entityId) };
    if (p.hole !== undefined) out.hole = pick(row(p.hole), 'diameter depth angle', '', 'kind');
    if (p.objects !== undefined) out.objects = visibleObjects(p.objects);
    return out;
  }
  return {
    origin: { planes: ['XY', 'XZ', 'YZ'] },
    variables: {},
    sketches: rows(v.sketches).map((s) => ({
      id: ref(s.id),
      name: 'Эскиз',
      support: ['XY', 'XZ', 'YZ'].includes(id(s.support)) ? s.support : ref(s.support),
      entities: rows(s.entities).map((e) => ({
        id: ref(e.id),
        type: token(e.type),
        data: pick(
          row(e.data),
          'from to center diameter radius startAngle endAngle',
          'construction',
          'role',
        ),
      })),
      constraintIds: list(s.constraintIds).map(ref),
      dimensionIds: list(s.dimensionIds).map(ref),
    })),
    constraints: rows(v.constraints).map((c) => {
      const result: Row = {
        id: ref(c.id),
        type: token(c.type),
        entityIds: list(c.entityIds).map(ref),
      };
      if (c.data !== undefined) {
        const data = row(c.data);
        result.data =
          data.refs !== undefined
            ? { refs: list(data.refs).map(anchor) }
            : { source: anchor(data.source) };
      }
      return result;
    }),
    dimensions: rows(v.dimensions).map((d) => ({
      id: ref(d.id),
      entityIds: list(d.entityIds).map(ref),
      ...pick(d, 'value', 'driving', 'type'),
    })),
    features: rows(v.features)
      .filter((f) => f.suppressed !== true)
      .map((f) => ({
        id: ref(f.id),
        name: 'Операция',
        type: token(f.type),
        ...pick(f, '', 'suppressed'),
        parameters: parameters(row(f.parameters)),
        inputReferences: list(f.inputReferences).map(ref),
      })),
    bodies: rows(v.bodies).map((b) => ({ id: ref(b.id), name: 'Тело', ...pick(b, '', 'visible') })),
    stableReferences: rows(v.stableReferences).map((r) => ({
      id: ref(r.id),
      ...(r.ownerFeatureId === undefined ? {} : { ownerFeatureId: ref(r.ownerFeatureId) }),
      semanticRole: 'geometry',
      locator: pick(
        row(r.locator),
        'axis centroid area radius mid length pos',
        '',
        'kind surf curve',
      ),
    })),
  };
}

function partColor(editor: unknown) {
  if (editor === 'vassalite') return '#e91d2d';
  if (editor === 'fusion') return '#b1bfcb';
  if (editor === 'kompas') return '#c8d3df';
  return undefined;
}

function projection(value: unknown, serial = 0): PublicCadArtifact['document'] {
  const doc = row(value);
  if (doc.schemaVersion !== 4 || doc.units !== 'mm' || (serial > 0 && doc.kind !== 'part'))
    invalid();
  const metadata = row(doc.metadata);
  const custom =
    typeof metadata.color === 'string' && /^#[a-f\d]{6}$/i.test(metadata.color)
      ? metadata.color
      : Object.entries(metadata).find(
          ([key, v]) => /color/i.test(key) && typeof v === 'string' && /^#[a-f\d]{6}$/i.test(v),
        )?.[1];
  const tint = custom ?? (doc.kind === 'part' ? partColor(metadata.cadEditor) : undefined);
  const base = {
    documentId: 'doc_public_' + serial,
    title: '',
    schemaVersion: 4,
    engineVersion: '0.1.0-m1',
    units: 'mm',
    linkedDocuments: [],
    metadata: tint ? { color: tint } : {},
  };
  if (doc.kind === 'part') return { ...base, kind: 'part', ...part(doc) };
  if (doc.kind === 'drawing') return { ...base, kind: 'drawing', ...drawing(doc) };
  if (doc.kind !== 'assembly') return invalid();
  return {
    ...base,
    kind: 'assembly',
    variables: {},
    mates: [],
    stableReferences: [],
    occurrences: rows(doc.occurrences)
      .filter((o) => o.visible === true && o.suppressed === false)
      .map((o, i) => {
        const component = projection(o.part, i + 1);
        return {
          id: 'occ_' + (i + 1),
          name: 'Компонент',
          visible: true,
          suppressed: false,
          fixed: true,
          transform: pick(row(o.transform), 'translation rotationQuaternion'),
          source: {
            kind: 'part',
            projectId: 'public',
            documentId: component.documentId,
            revision: 1,
          },
          part: component,
        };
      }),
  };
}

// Insist on ordinary JSON, including for programmatic callers. Do not invoke
// accessors, custom serializers, or tolerate hidden keys when projecting.
function inspect(input: unknown) {
  let nodes = 0;
  function visit(v: unknown, depth: number) {
    if (++nodes > 150000 || depth > 64) invalid();
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)))
      return;
    if (typeof v === 'string' && v.length <= 1048576) return;
    if (!v || typeof v !== 'object') invalid();
    const array = Array.isArray(v);
    if (Object.getPrototypeOf(v) !== (array ? Array.prototype : Object.prototype)) invalid();
    const keys = Reflect.ownKeys(v);
    if (array && keys.length !== v.length + 1) invalid();
    for (const key of keys) {
      if (array && key === 'length') continue;
      const d = Object.getOwnPropertyDescriptor(v, key);
      if (
        typeof key !== 'string' ||
        key.length > 256 ||
        !d?.enumerable ||
        !('value' in d) ||
        (array && !/^(0|[1-9]\d*)$/.test(key))
      )
        invalid();
      visit(d.value, depth + 1);
    }
  }
  visit(input, 0);
  if (new TextEncoder().encode(JSON.stringify(input)).length > 1048576) invalid();
}
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    !a ||
    !b ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && same((a as Row)[k], (b as Row)[k]))
  );
}

/** Accept only a canonical closed display projection at the viewer boundary. */
export function validatePublicCadArtifact(
  value: unknown,
):
  | { readonly ok: true; readonly artifact: PublicCadArtifact }
  | { readonly ok: false; readonly reason: 'invalid-public-artifact' } {
  try {
    inspect(value);
    const v = row(value),
      p = row(v.provenance);
    if (
      typeof p.publicationId !== 'string' ||
      !/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(p.publicationId) ||
      !Number.isSafeInteger(p.revisionNumber) ||
      Number(p.revisionNumber) < 1
    )
      invalid();
    const artifact: PublicCadArtifact = {
      schemaVersion: 9,
      status: 'display',
      viewerFamily: 'cad',
      provenance: { publicationId: p.publicationId, revisionNumber: Number(p.revisionNumber) },
      capabilities: { readOnly: true, interactive: true, download: false },
      document: projection(v.document),
    };
    if (!same(artifact, v)) invalid();
    return { ok: true, artifact };
  } catch {
    return { ok: false, reason: 'invalid-public-artifact' };
  }
}

/** Called only after the CAD provider has accepted the saved revision. */
export function publicCadArtifact(
  document: unknown,
  provenance: PublicArtifactProvenance,
): PublicCadArtifact | null {
  try {
    inspect(document);
    const validation = validatePublicCadArtifact({
      schemaVersion: 9,
      status: 'display',
      viewerFamily: 'cad',
      provenance,
      capabilities: { readOnly: true, interactive: true, download: false },
      document: projection(document),
    });
    return validation.ok ? validation.artifact : null;
  } catch {
    return null;
  }
}
