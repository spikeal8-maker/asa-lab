import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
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
