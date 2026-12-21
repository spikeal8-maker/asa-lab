import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { CAD_PROJECT_MEDIA_TYPE, registerCadDraftTransport } from './cad-draft-transport.js';
import {
  validatePublicProjectDisplayArtifact,
  validateStudentPublicationReviewArtifact,
} from '@asa-lab/contracts';
import { projectRequestFingerprint } from '@asa-lab/projects';
import { createApiModuleRegistry } from './module-registry.js';
import { cadTemplate, emptyCadDocument } from './cad-document.js';
import { createPublicArtifactAdapters } from './public-project-artifact.js';
import { createStudentPublicationReviewArtifact } from './student-publication-review.js';

const registry = createApiModuleRegistry(true);
const cad = registry.getCreatable('cad')!.provider!;
const provenance = { publicationId: '123e4567-e89b-42d3-a456-426614174001', revisionNumber: 4 };
const toPublic = (v: unknown) => createPublicArtifactAdapters(registry).get('cad')!(v, provenance);
const shape = {
  kind: 'box',
  width: 10,
  length: 10,
  height: 10,
  wall: 1,
  angle: 0,
  cut: false,
  x: 5,
  y: 5,
};
function model(geometry: Record<string, unknown> = shape) {
  return {
    ...emptyCadDocument('part'),
    title: 'PRIVATE model title',
    metadata: { author: 'PRIVATE', bodyColor: '#123f00' },
    features: [
      {
        id: 'PRIVATE feature',
        name: 'PRIVATE name',
        type: 'objects',
        inputReferences: [],
        suppressed: false,
        parameters: {
          objects: [
            {
              id: 'PRIVATE object',
              name: 'PRIVATE',
              note: 'PRIVATE',
              color: '#112233',
              z: 0,
              shape: geometry,
            },
          ],
        },
      },
    ],
  };
}
function composition() {
  const part = model();
  const occurrence = {
    id: 'PRIVATE occurrence',
    name: 'PRIVATE part',
    source: {
      kind: 'part',
      revision: 5,
      projectId: 'PRIVATE project',
      documentId: part.documentId,
    },
    part,
    fixed: true,
    visible: true,
    suppressed: false,
    transform: { translation: [1, 2, 3], rotationQuaternion: [0, 0, 0, 1] },
  };
  return { ...emptyCadDocument('assembly'), occurrences: [occurrence] };
}
function paper() {
  const drawing = emptyCadDocument('drawing');
  if (drawing.kind !== 'drawing') throw Error();
  const sheet = drawing.sheets[0]!;
  Object.assign(sheet.stamp as object, { author: 'PRIVATE', fields: { signature: 'PRIVATE' } });
  Object.assign(sheet, { layers: [{ name: 'Скрыт', visible: false }] });
  sheet.entities.push(
    {
      id: 'hidden',
      type: 'text',
      style: 'main',
      text: 'PRIVATE',
      points: [[1, 2]],
      layer: 'Скрыт',
    },
    {
      id: 'PRIVATE circle',
      type: 'circle',
      style: 'main',
      points: [
        [10, 10],
        [15, 10],
      ],
    },
    {
      id: 'PRIVATE size',
      type: 'diameter',
      style: 'thin',
      source: 'PRIVATE circle',
      points: [[20, 10]],
    },
  );
  return drawing;
}

describe('ASA CAD hosted drawing and assembly templates', () => {
  it('creates an independent copy only from a valid same-kind document and keys retries by content', () => {
    const document = paper();
    const options = { cadKind: 'drawing', cadEditor: 'fusion', cadDocument: document };
    const valid = (value: unknown) => cad.validate(value).ok;
    const template = cadTemplate(options, valid)!;
    const copy = template.createEmptyProject();
    expect(copy.documentId).not.toBe(document.documentId);
    expect(copy.metadata.cadEditor).toBe('fusion');
    expect(copy.sheets).toEqual(document.sheets);
    expect(cadTemplate(options, valid)?.templateId).toBe(template.templateId);
    expect(
      cadTemplate({ ...options, cadDocument: { ...document, title: 'Changed' } }, valid)
        ?.templateId,
    ).not.toBe(template.templateId);
    expect(cadTemplate({ ...options, cadKind: 'part' }, valid)).toBeNull();
    expect(cadTemplate({ ...options, cadDocument: { ...document, sheets: [] } }, valid)).toBeNull();
    expect(cadTemplate(options)).toBeNull();
  });
  it('admits a large project only for the CAD create route, retaining safe JSON parsing', async () => {
    const app = Fastify();
    registerCadDraftTransport(app);
    app.post('/api/projects', async () => ({ ok: true }));
    app.post('/api/other', async () => ({ ok: true }));
    const payload = {
      module: 'cad',
      cadDocument: { ...paper(), metadata: { note: 'Я'.repeat(530000) } },
    };
    const post = (body: unknown, url = '/api/projects') =>
      app.inject({
        method: 'POST',
        url,
        headers: { 'content-type': CAD_PROJECT_MEDIA_TYPE },
        payload: typeof body === 'string' ? body : JSON.stringify(body),
      });
    try {
      expect((await post(payload)).statusCode).toBe(200);
      expect((await post(payload, '/api/other')).statusCode).toBe(415);
      expect((await post({ ...payload, module: 'three-d' })).statusCode).toBe(400);
      expect(
        (await post('{"module":"cad","cadDocument":{"__proto__":{"bad":1}}}')).statusCode,
      ).toBe(400);
    } finally {
      await app.close();
    }
  });
  it.each([
    ['part', 'vassalite', 'Деталь'],
    ['drawing', 'fusion', 'Чертёж'],
    ['assembly', 'kompas', 'Сборка'],
  ])('creates independent %s drafts with their own summaries', (cadKind, cadEditor, title) => {
    const template = cadTemplate({ cadKind, cadEditor })!;
    expect(template.defaultProjectTitlePrefix).toBe(title);
    const first = template.createEmptyProject();
    const second = template.createEmptyProject();
    expect(first.documentId).not.toBe(second.documentId);
    expect(cad.validate(first)).toMatchObject({
      ok: true,
      payload: { kind: cadKind, metadata: { cadEditor } },
    });
    expect(cad.createPreview(first)).toMatchObject({ cadKind, cadEditor });
    expect(cad.validateReplacement!(first, second).ok).toBe(false);
  });
  it('rejects unsupported combinations and keeps type and editor in create retries', () => {
    for (const options of [
      { cadKind: 'assembly', cadEditor: 'fusion' },
      { cadKind: 'drawing', cadEditor: 'vassalite' },
      { cadKind: 'unknown' },
      { cadEditor: null },
      { cadKind: 1 },
      { cadEditor: 'other' },
    ])
      expect(cadTemplate(options)).toBeNull();
    const key = (cadKind: string, cadEditor: string) =>
      projectRequestFingerprint({
        scope: 'personal',
        classroomId: null,
        moduleKey: 'cad',
        title: 'Проект',
        automaticTitle: true,
        templateId: cadTemplate({ cadKind, cadEditor })!.templateId,
      });
    expect(key('drawing', 'fusion')).not.toBe(key('drawing', 'kompas'));
    expect(key('assembly', 'kompas')).not.toBe(key('drawing', 'kompas'));
    const draft = paper();
    expect(
      cad.validateReplacement!(draft, { ...composition(), documentId: draft.documentId }).ok,
    ).toBe(false);
  });
  it('validates sheets, dimensions and pinned components without following references', () => {
    for (const document of [paper(), composition(), model()]) {
      expect(cad.validate(document)).toEqual({ ok: true, payload: document, diagnostics: [] });
      expect(cad.validateReplacement!(document, structuredClone(document))).toEqual({ ok: true });
    }
    const a = composition(),
      o = a.occurrences[0]!,
      d = paper(),
      s = d.sheets[0]!;
    for (const item of [
      { ...o, transform: { ...o.transform, translation: [1, 2] } },
      { ...o, transform: { ...o.transform, rotationQuaternion: [0, 0, 0, 0] } },
      { ...o, source: { ...o.source, revision: 0 } },
      { ...o, part: model() },
      { ...o, part: { ...o.part, features: [{}] } },
      { ...o, visible: 'false' },
    ])
      expect(cad.validate({ ...a, occurrences: [item] }).ok).toBe(false);
    for (const sheet of [
      { ...s, format: 'A5' },
      { ...s, stamp: {} },
      { ...s, scale: -1 },
      { ...s, entities: [s.entities[2]] },
      { ...s, entities: [...s.entities, s.entities[1]] },
      { ...s, entities: [{ ...s.entities[1], points: [[0, 1]] }] },
    ])
      expect(cad.validate({ ...d, sheets: [sheet] }).ok).toBe(false);
    expect(cad.validate({ ...d, sheets: [] }).ok).toBe(false);
  });
  it('accepts bounded STL, OBJ and STEP source geometry and rejects broken indices and file envelopes', () => {
    const vertices = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
      indices = [0, 1, 2, 0, 3, 1, 0, 2, 3, 1, 3, 2];
    const upload = (source: unknown) => model({ ...shape, kind: 'imported', source });
    for (const format of ['stl', 'obj'])
      expect(cad.validate(upload({ format, vertices, indices })).ok).toBe(true);
    for (const broken of [[...indices, 1], indices.map((n) => n + 1), Array(24579).fill(0)])
      expect(cad.validate(upload({ format: 'obj', vertices, indices: broken })).ok).toBe(false);
    const step = upload({
      format: 'step',
      text: 'ISO-10303-21;\nHEADER;PRIVATE;\nEND-ISO-10303-21;',
    });
    expect(cad.validate(step).ok).toBe(true);
    expect(cad.validate(upload({ format: 'step', text: 'truncated' })).ok).toBe(false);
    expect(toPublic(step)).toBeNull();
  });
});

describe('CAD public display v9', () => {
  const objectPath = 'document.features.0.parameters.objects.0';
  it.each([0.45, 0.72, 1])('preserves visible opacity %s in the gallery and review', (opacity) => {
    const assembly = composition();
    const doc = assembly.occurrences[0]!.part;
    Object.assign(doc.features[0]!.parameters.objects[0]!, { transparent: true, opacity });
    const display = toPublic(doc);
    expect(display).toHaveProperty(objectPath + '.opacity', opacity);
    expect(display).toHaveProperty(objectPath + '.transparent', true);
    expect(toPublic(assembly)).toHaveProperty(
      'document.occurrences.0.part.features.0.parameters.objects.0.opacity',
      opacity,
    );
    expect(validatePublicProjectDisplayArtifact(display)).toEqual({ ok: true, artifact: display });
    expect(
      createStudentPublicationReviewArtifact(registry, 'cad', doc, provenance.publicationId, 4),
    ).toEqual(display);
  });

  it('keeps older transparent v9 artifacts unchanged and omits inactive opacity', () => {
    const doc = model();
    const item = doc.features[0]!.parameters.objects[0]!;
    Object.assign(item, { transparent: true });
    const saved = toPublic(doc);
    expect(saved).toHaveProperty(objectPath + '.transparent', true);
    expect(saved).not.toHaveProperty(objectPath + '.opacity');
    const before = structuredClone(saved);
    expect(validatePublicProjectDisplayArtifact(saved)).toEqual({ ok: true, artifact: before });
    expect(validateStudentPublicationReviewArtifact(saved)).toEqual(before);
    expect(saved).toEqual(before);
    Object.assign(item, { transparent: false, opacity: 0.72 });
    const opaque = toPublic(doc);
    expect(opaque).toHaveProperty(objectPath + '.transparent', false);
    expect(opaque).not.toHaveProperty(objectPath + '.opacity');
  });

  it('rejects out-of-range and non-scalar opacity on publication and review', () => {
    const doc = model();
    const saved = JSON.parse(JSON.stringify(toPublic(doc)));
    for (const opacity of [0, -1, 1.01, Infinity, NaN, '0.45', [0.45], null, { note: 'PRIVATE' }]) {
      const fields = { transparent: true, opacity };
      Object.assign(doc.features[0]!.parameters.objects[0]!, fields);
      Object.assign(saved.document.features[0].parameters.objects[0], fields);
      expect(toPublic(doc)).toBeNull();
      expect(validatePublicProjectDisplayArtifact(saved).ok).toBe(false);
      expect(validateStudentPublicationReviewArtifact(saved)).toBeNull();
    }
  });

  it('omits concealed geometry, extra labels and private inter-project links', () => {
    const doc = model({ ...shape, text: 'PRIVATE' });
    const objects = doc.features[0]!.parameters.objects;
    const other = {
      ...objects[0]!,
      id: 'hidden',
      hidden: true,
      shape: { ...shape, kind: 'text', text: 'PRIVATE' },
    };
    objects.push(other);
    const artifact = toPublic({ ...doc, linkedDocuments: [{ documentId: 'PRIVATE' }] });
    expect(artifact).not.toBeNull();
    expect(JSON.stringify(artifact)).not.toContain('PRIVATE');
    expect(JSON.stringify(artifact)).not.toContain('hidden');
    const selected = composition();
    selected.occurrences[0]!.visible = false;
    expect(toPublic(selected)).toMatchObject({ document: { occurrences: [] } });
  });
  it.each([
    ['vassalite', '#e91d2d'],
    ['fusion', '#b1bfcb'],
    ['kompas', '#c8d3df'],
  ])('preserves the visible part tint without exposing %s editor metadata', (cadEditor, color) => {
    const doc = emptyCadDocument('part');
    const artifact = (metadata: object) => toPublic({ ...doc, metadata });
    expect(artifact({ cadEditor })).toMatchObject({ document: { metadata: { color } } });
    expect(artifact({ cadEditor, bodyColor: '#111111' })).toMatchObject({
      document: { metadata: { color: '#111111' } },
    });
    expect(JSON.stringify(artifact({ cadEditor }))).not.toContain('cadEditor');
    expect(JSON.stringify(artifact({}))).not.toContain('"color"');
  });
  it.each([model(), paper(), composition()])(
    'uses only the immutable display fields of $kind',
    (doc) => {
      const original = structuredClone(doc);
      const display = toPublic(doc);
      expect(display).toMatchObject({
        schemaVersion: 9,
        viewerFamily: 'cad',
        provenance,
        document: { kind: doc.kind },
      });
      expect(JSON.stringify(display)).not.toContain('PRIVATE');
      expect(JSON.stringify(display)).not.toContain(doc.documentId);
      expect(doc).toEqual(original);
      if (display?.schemaVersion !== 9) throw Error();
      expect(cad.validate(display.document).ok).toBe(true);
      if (doc.kind !== 'drawing') expect(JSON.stringify(display.document)).toContain('#112233');
      expect(validatePublicProjectDisplayArtifact(display).ok).toBe(true);
      expect(validateStudentPublicationReviewArtifact(display)).toEqual(display);
      expect(
        createStudentPublicationReviewArtifact(registry, 'cad', doc, provenance.publicationId, 4),
      ).toEqual(display);
      expect(validatePublicProjectDisplayArtifact({ ...display, preview: 'private' }).ok).toBe(
        false,
      );
      expect(
        validatePublicProjectDisplayArtifact({
          ...display,
          document: { ...display.document, metadata: { owner: 'bob' } },
        }).ok,
      ).toBe(false);
      expect(
        validatePublicProjectDisplayArtifact({
          ...display,
          capabilities: { readOnly: true, interactive: true, download: true },
        }).ok,
      ).toBe(false);
    },
  );
});
