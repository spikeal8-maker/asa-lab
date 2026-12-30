import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { SaveDraftUseCase, type ProjectRepositoryPort } from '@asa-lab/projects';
import { validationMessage } from './validation.js';
import {
  CAD_DRAFT_BODY_LIMIT,
  CAD_DRAFT_MEDIA_TYPE,
  isCadDraftTransport,
  registerCadDraftTransport,
} from './cad-draft-transport.js';
import { createApiModuleRegistry } from './module-registry.js';

const registry = createApiModuleRegistry(true);
const provider = registry.getCreatable('cad')!.provider!;
const part = provider.createEmptyProject() as Record<string, unknown>;
const legacy = registry.getCreatable('three-d')!.provider!;

describe('Personal v4 parts and legacy scenes', () => {
  it('rolls back just creation while preserving reads, validation and existing three-d support', () => {
    const off = createApiModuleRegistry();
    expect(off.getCreatable('cad')).toBeNull();
    expect(off.get('cad')!.provider!.validate(part).ok).toBe(true);
    expect(off.getCreatable('three-d')).toBe(registry.getCreatable('three-d'));
    expect(registry.listLearningAssignable()).toEqual(off.listLearningAssignable());
    expect(registry.list().find((module) => module.moduleKey === 'cad')).toMatchObject({
      projectType: 'cad-document',
      schemaVersion: 4,
      creatable: true,
      editorRoute: '/cad/projects/:projectId',
      learningCapabilities: { assignable: false },
    });
  });

  it('creates an independent part per request and keeps supported data unchanged', () => {
    const next = provider.createEmptyProject() as Record<string, unknown>;
    expect(next.documentId).not.toBe(part.documentId);
    expect(next.sketches).not.toBe(part.sketches);
    const edited = {
      ...part,
      title: 'Фланец',
      metadata: { note: 'Проверка' },
      variables: { width: 80 },
    };
    expect(provider.validate(edited)).toEqual({ ok: true, payload: edited, diagnostics: [] });
    expect(provider.validateReplacement!(part, edited)).toEqual({ ok: true });
    expect(provider.validateReplacement!(part, next).ok).toBe(false);
    expect(provider.validateReplacement!({ ...part, schemaVersion: 5 }, part).ok).toBe(false);
    expect(provider.createPreview(edited)).toMatchObject({ kind: 'scene' });
    expect(legacy.validate(part).ok).toBe(false);
    expect(provider.validate(legacy.createEmptyProject()).ok).toBe(false);
  });

  it.each([
    { schemaVersion: 5 },
    { schemaVersion: 3 },
    { documentId: '' },
    { kind: 'text' },
    { units: 'inch' },
    { origin: { planes: ['XY'] } },
    { title: 'a\0b' },
    { metadata: { nested: [Number.POSITIVE_INFINITY] } },
    { variables: { width: '42' } },
    { sketches: [null] },
    { features: [{}] },
    { stableReferences: [{}] },
    { constraints: [{}] },
    { dimensions: [{}] },
    { linkedDocuments: [null] },
    {
      bodies: [
        { id: 'b', name: 'b', visible: true },
        { id: 'b', name: 'b', visible: true },
      ],
    },
  ])('rejects incompatible or malformed data %o', (patch) => {
    expect(provider.validate({ ...part, ...patch })).toMatchObject({
      ok: false,
      diagnostics: [{ code: 'cad_document_invalid', severity: 'error' }],
    });
  });

  it('accepts linked edge operations and refuses broken features before the writer runs', async () => {
    const sketch = {
      id: 'sketch_1',
      name: 'Эскиз',
      support: 'XY',
      constraintIds: [],
      dimensionIds: [],
      entities: [{ id: 'circle_1', type: 'circle', data: { center: [0, 0], diameter: 20 } }],
    };
    const base = {
      id: 'feature_1',
      name: 'Основание',
      type: 'extrude',
      suppressed: false,
      parameters: { sketchId: sketch.id, distance: 10 },
      inputReferences: [],
    };
    const edge = {
      id: 'ref_1',
      ownerFeatureId: base.id,
      semanticRole: 'fillet-edge',
      locator: { kind: 'edge' },
    };
    const rounded = {
      id: 'feature_2',
      name: 'Скругление',
      type: 'fillet',
      suppressed: false,
      parameters: { radius: 1 },
      inputReferences: [edge.id],
    };
    const good = {
      ...part,
      sketches: [sketch],
      features: [base, rounded],
      stableReferences: [edge],
    };
    expect(provider.validate(good).ok).toBe(true);
    const save = vi.fn();
    const repository = {
      prepareDraftSave: async () => ({ moduleKey: 'cad', save }),
    } as unknown as ProjectRepositoryPort;
    const usecase = new SaveDraftUseCase(repository, {
      get: () => ({
        moduleKey: 'cad',
        defaultProjectTitlePrefix: 'Деталь',
        describePreview: () => null,
        validateDocument: (value) => validationMessage(registry.require('cad'), value),
      }),
      getCreatable: () => null,
    });
    for (const patch of [
      { parameters: { radius: 0 }, inputReferences: [] },
      { parameters: { radius: -1 } },
      { inputReferences: [] },
      { inputReferences: ['ref_missing'] },
      { inputReferences: [edge.id, edge.id] },
      { type: 'unknown' },
      { type: 'shell', parameters: { thickness: 1 } },
      { type: 'full-fillet' },
      { type: 'chamfer', parameters: { distance: 0 } },
      { type: 'draft', parameters: { angle: 95, plane: 'XY' } },
      { type: 'extrude', parameters: { distance: 24, sketchId: 'missing' } },
      { type: 'revolve', parameters: { angle: 400, axis: 'horizontal', sketchId: sketch.id } },
    ]) {
      const result = await usecase.execute({
        actor: { principalId: 'principal', userId: 'user' },
        tenantId: 'tenant',
        projectId: 'project',
        document: { ...good, features: [base, { ...rounded, ...patch }] },
        baseRevision: 1,
        mutationId: '00000000-0000-4000-8000-000000000001',
      });
      expect(result).toMatchObject({
        ok: false,
        code: 'validation_error',
        reasonCode: 'cad_document_invalid',
      });
    }
    expect(save).not.toHaveBeenCalled();
  });
});

describe('Shared CAD feature history', () => {
  const base = {
    id: 'plate',
    name: 'Пластина',
    type: 'extrude',
    suppressed: false,
    inputReferences: [],
    parameters: { sketchId: 's1', distance: 12 },
  };
  const sketch = {
    id: 's1',
    name: 'Профиль',
    support: 'XY',
    entities: [{ id: 'circle', type: 'circle', data: { center: [0, 0], diameter: 20 } }],
    constraintIds: [],
    dimensionIds: [],
  };
  const mesh = (count: number) => ({
    format: 'obj',
    vertices: [0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1],
    indices: Array(count).fill([0, 1, 2]).flat(),
  });
  const block = (source: unknown, id = 'added') => ({
    id,
    name: 'Импорт',
    color: '#4433aa',
    z: 12,
    planeSupport: base.id,
    shape: {
      kind: 'imported',
      source,
      cut: false,
      width: 1,
      length: 1,
      height: 1,
      wall: 1,
      angle: 0,
      x: 0,
      y: 0,
    },
  });
  const objects = (source: unknown, excluded: unknown[] = []) => ({
    ...base,
    id: 'objects',
    type: 'objects',
    parameters: { objects: [block(source)], excluded },
  });
  const accept = (...features: unknown[]) =>
    provider.validate({ ...part, sketches: [sketch], features }).ok;
  it('keeps the first extrusion, one editable tree and a single budget for excluded objects', () => {
    const tree = objects(mesh(10000));
    expect(accept(base, tree)).toBe(true);
    expect(accept(tree, base)).toBe(true);
    expect(accept(base, tree, { ...tree, id: 'again' })).toBe(false);
    expect(accept(base, objects(mesh(16384)))).toBe(true);
    expect(accept(base, objects(mesh(16385)))).toBe(false);
    expect(accept(base, objects(mesh(10000), [block(mesh(6385), 'hidden')]))).toBe(false);
    expect(accept(base, objects(mesh(4), [block(mesh(4))]))).toBe(false);
    const step = (size: number) => ({
      format: 'step',
      text: 'ISO-10303-21;' + ' '.repeat(size) + 'END-ISO-10303-21;',
      shell: { ids: ['left', 'right'] },
    });
    expect(accept(base, objects(step(3 * 1024 * 1024)))).toBe(true);
    expect(accept(base, objects(step(4 * 1024 * 1024)))).toBe(false);
  });
  it('validates upstream faces, split axes and replace cardinality', () => {
    const stableReferences = ['a', 'b'].map((id) => ({
      id,
      ownerFeatureId: base.id,
      semanticRole: 'face',
      locator: { kind: 'face', surf: 'plane' },
    }));
    const supported = (operation: string, inputReferences: string[], axis = 0, offset = 0) =>
      provider.validate({
        ...part,
        sketches: [sketch],
        stableReferences,
        features: [
          base,
          {
            ...base,
            id: 'edit',
            type: 'edit-faces',
            inputReferences,
            parameters: { operation, axis, offset },
          },
        ],
      }).ok;
    expect(supported('replace', ['a', 'b'])).toBe(true);
    expect(supported('remove', ['b'])).toBe(true);
    expect(supported('split', ['a'], 2, 5)).toBe(true);
    expect(supported('silhouette', ['a'])).toBe(true);
    expect(supported('replace', ['a'])).toBe(false);
    expect(supported('split', ['a'], 3)).toBe(false);
    expect(supported('silhouette', ['a'], 1, 4)).toBe(false);
    stableReferences[1]!.locator.surf = 'cylinder';
    expect(supported('replace', ['a', 'b'])).toBe(true);
    expect(supported('replace', ['b', 'a'])).toBe(false);
    stableReferences[0]!.ownerFeatureId = 'edit';
    expect(supported('replace', ['a', 'b'])).toBe(false);
  });
});

describe('Large CAD envelopes', () => {
  it('confines extended parsing to the draft writer and enforces exact byte limits', async () => {
    const app = Fastify();
    registerCadDraftTransport(app);
    const url = '/api/projects/123/draft';
    app.put('/api/projects/:projectId/draft', async (request) => ({
      cad: isCadDraftTransport(request),
    }));
    app.put('/api/elsewhere', async () => ({ ok: true }));
    const write = (bytes: number, type = CAD_DRAFT_MEDIA_TYPE, path = url) =>
      app.inject({
        method: 'PUT',
        url: path,
        headers: { 'content-type': type },
        payload: '"' + 'x'.repeat(bytes - 2) + '"',
      });
    try {
      expect((await write(100, 'application/json')).json()).toEqual({ cad: false });
      expect((await write(1024 * 1024 + 1, 'application/json')).statusCode).toBe(413);
      expect((await write(CAD_DRAFT_BODY_LIMIT)).json()).toEqual({ cad: true });
      expect((await write(CAD_DRAFT_BODY_LIMIT + 1)).statusCode).toBe(413);
      expect((await write(100, CAD_DRAFT_MEDIA_TYPE, '/api/elsewhere')).statusCode).toBe(415);
      expect(
        (
          await app.inject({
            method: 'PUT',
            url,
            headers: { 'content-type': CAD_DRAFT_MEDIA_TYPE },
            payload: '{"__proto__":{"bad":true}}',
          })
        ).statusCode,
      ).toBe(400);
    } finally {
      await app.close();
    }
  });
});
