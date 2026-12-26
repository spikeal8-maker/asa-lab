import type {} from '@fastify/cookie';
import { describe, expect, it, vi } from 'vitest';
import type { FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { ProjectsController } from './projects.controller.js';
import { SESSION_COOKIE } from './tokens.js';
import { STUDENT_SESSION_COOKIE } from './seat-context.js';
import * as applicationLog from './application-log-store.js';
import {
  ELECTRONICS_MODULE,
  EMPTY_DOCUMENT,
  ELECTRONICS_DOCUMENT_VALIDATION_REASONS,
} from '@asa-lab/electronics';
import { SaveDraftUseCase, type ProjectRepositoryPort } from '@asa-lab/projects';
import { validationMessage } from './validation.js';
import {
  recordServerFailure,
  requestValidationReasons,
  safeValidationReason,
} from './server-diagnostics.js';

describe('Electronics parser, provider, Project Core and API validation reasons', () => {
  it('API exposure policy admits every canonical Electronics reason', () => {
    for (const reason of ELECTRONICS_DOCUMENT_VALIDATION_REASONS)
      expect(safeValidationReason(reason)).toBe(reason);
  });
  const dangling = {
    ...EMPTY_DOCUMENT,
    components: [
      {
        id: 'resistor',
        kind: 'resistor',
        position: { x: 0, y: 0 },
        value: 1000,
        holeBindings: { a: { breadboardComponentId: 'deleted-board', holeId: 'H1' } },
      },
    ],
  };
  function fixture() {
    let draft = {
      projectId: 'p1',
      document: EMPTY_DOCUMENT as unknown,
      revision: 1,
      updatedAt: 'now',
    };
    const loaded = () => ({
      project: { id: 'p1', moduleKey: 'electronics' },
      draft,
      versions: [],
      result: null,
    });
    const write = vi.fn(async (input) => {
      draft = { ...draft, document: input.document, revision: draft.revision + 1 };
      return draft;
    });
    const repository = {
      load: async () => loaded(),
      saveDraft: write,
    } as unknown as ProjectRepositoryPort;
    const save = new SaveDraftUseCase(repository, {
      get: () => ({
        moduleKey: 'electronics',
        defaultProjectTitlePrefix: 'Схема',
        validateDocument: (value) => validationMessage(ELECTRONICS_MODULE, value),
        describePreview: () => null,
      }),
      getCreatable: () => null,
    });
    const controller = Object.create(ProjectsController.prototype) as ProjectsController;
    Object.assign(controller, {
      activeContext: { resolve: async () => ({ tenantId: 't1', principalId: 'u1', userId: 'u1' }) },
      saveUseCase: save,
      openUseCase: { execute: async () => ({ ok: true, value: loaded() }) },
      seatContext: {
        resolve: async () => ({
          tenantId: 't1',
          principalId: 'learner',
          seatId: 'seat1',
          classroomId: 'room1',
        }),
      },
      moduleRegistry: { get: () => ELECTRONICS_MODULE },
    });
    const request = {
      id: randomUUID(),
      cookies: { [SESSION_COOKIE]: 'synthetic' },
      method: 'PUT',
      raw: { url: '/api/projects/p1/draft' },
      headers: {},
    } as unknown as FastifyRequest;
    return { controller, request, write, draft: () => draft };
  }
  it.each([
    [
      { ...EMPTY_DOCUMENT, schemaVersion: 5, annotations: [{ text: 'private-student-data' }] },
      'electronics_annotations',
    ],
    [{ ...EMPTY_DOCUMENT, annotations: [] }, 'electronics_annotation_version'],
    [{ ...EMPTY_DOCUMENT, schemaVersion: 99 }, 'electronics_schema_version'],
    [dangling, 'electronics_hole_binding_reference'],
    [{ ...EMPTY_DOCUMENT, components: 'private-student-data' }, 'electronics_document_arrays'],
  ])(
    'rejects malformed document with reason %s and leaves the existing draft intact',
    async (document, reasonCode) => {
      const f = fixture();
      const before = structuredClone(document);
      try {
        await f.controller.saveDraft(f.request, 'p1', {
          document,
          baseRevision: 1,
          mutationId: randomUUID(),
        });
        expect.fail('invalid document was accepted');
      } catch (error) {
        expect(error).toMatchObject({
          status: 400,
          response: { error: { code: 'validation_error', reasonCode } },
        });
        recordServerFailure(error, f.request, 400, null, null);
        expect(requestValidationReasons.get(f.request)).toBe(reasonCode);
      }
      expect(f.write).not.toHaveBeenCalled();
      expect(f.draft().revision).toBe(1);
      expect(document).toEqual(before);
    },
  );
  const board = (args: string) => ({
    schemaVersion: 4,
    components: [
      {
        id: 'uno',
        kind: 'visual',
        value: 5,
        position: { x: 0, y: 0 },
        componentTypeId: 'arduino-uno',
        pinIds: ['d13', 'power-3v3', 'power-5v', 'power-gnd-1'],
        stateProperties: {
          arduinoSource:
            'void drive(int a){digitalWrite(13,a);}\nvoid setup(){pinMode(13,OUTPUT);}\nvoid loop(){drive(' +
            args +
            ');}',
        },
      },
    ],
    connections: [],
  });
  it.each(['account', 'seat'])(
    'acknowledges, reopens and repairs an unfinished %s sketch with the real analyser',
    async (actor) => {
      const f = fixture();
      if (actor === 'seat') f.request.cookies[STUDENT_SESSION_COOKIE] = 'learner';
      const document = board('1,');
      const expected = {
        draft: { revision: 2, document },
        result: {
          status: 'invalid',
          diagnostics: expect.arrayContaining([
            expect.objectContaining({
              code: 'arduino_program_compile_error',
              message: expect.stringMatching(/строке 3\. .*аргумент.*drive/i),
            }),
          ]),
        },
      };
      const response = await f.controller.saveDraft(f.request, 'p1', {
        document,
        baseRevision: 1,
        mutationId: randomUUID(),
      });
      expect(response).toMatchObject(expected);
      const read = { ...f.request, id: randomUUID(), method: 'GET' } as FastifyRequest;
      expect(await f.controller.open(read, 'p1')).toMatchObject(expected);
      expect(await f.controller.savedPreview(read, 'p1')).toMatchObject({ revision: 2, document });
      expect(f.write).toHaveBeenCalledTimes(1);
      expect(f.write.mock.calls[0]?.[0].actor.principalId).toBe(
        actor === 'seat' ? 'learner' : 'u1',
      );
      const corrected = board('1');
      await expect(
        f.controller.saveDraft(f.request, 'p1', {
          document: corrected,
          baseRevision: 2,
          mutationId: randomUUID(),
        }),
      ).resolves.toMatchObject({
        draft: { revision: 3, document: corrected },
        result: { status: 'solved' },
      });
      expect(await f.controller.open(read, 'p1')).toMatchObject({
        draft: { revision: 3, document: corrected },
        result: { status: 'solved' },
      });
    },
  );
  it('preserves the receipt and can read an existing draft even after a separate analysis failure', async () => {
    const f = fixture();
    const document = board('1');
    const failure = vi.fn(() => {
      throw new Error('private-student-data');
    });
    const log = vi.spyOn(applicationLog, 'emitApplicationLog').mockReturnValue(true);
    Object.assign(f.controller, {
      moduleRegistry: {
        get: () => ({ provider: { ...ELECTRONICS_MODULE.provider, analyse: failure } }),
      },
    });
    try {
      const expected = { draft: { revision: 2, document }, result: null };
      await expect(
        f.controller.saveDraft(f.request, 'p1', {
          document,
          baseRevision: 1,
          mutationId: randomUUID(),
        }),
      ).resolves.toMatchObject(expected);
      await expect(f.controller.open(f.request, 'p1')).resolves.toMatchObject(expected);
      expect(f.write).toHaveBeenCalledTimes(1);
      expect(failure).toHaveBeenCalledTimes(2);
      expect(log).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(log.mock.calls)).toContain('electronics_analysis_failed');
      expect(JSON.stringify(log.mock.calls)).not.toMatch(
        /private-student-data|arduinoSource|digitalWrite/,
      );
    } finally {
      log.mockRestore();
    }
  });
  it('saves and reopens a valid circuit after deleted-board bindings are cleared', async () => {
    const f = fixture();
    const document = {
      ...dangling,
      components: dangling.components.map((item) => ({ ...item, holeBindings: {} })),
    };
    const response = await f.controller.saveDraft(f.request, 'p1', {
      document,
      baseRevision: 1,
      mutationId: randomUUID(),
    });
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(response.draft).toMatchObject({
      revision: 2,
      document: { components: [{ id: 'resistor', holeBindings: {} }] },
    });
    expect(validationMessage(ELECTRONICS_MODULE, f.draft().document).ok).toBe(true);
  });
  it.each([
    [null, 'draft_body_invalid'],
    [
      { document: EMPTY_DOCUMENT, baseRevision: -1, mutationId: randomUUID() },
      'draft_base_revision_invalid',
    ],
    [
      { document: EMPTY_DOCUMENT, baseRevision: 1, mutationId: 'invalid' },
      'draft_mutation_id_invalid',
    ],
  ])('identifies invalid request envelope: %s', async (body, reasonCode) => {
    const f = fixture();
    await expect(f.controller.saveDraft(f.request, 'p1', body)).rejects.toMatchObject({
      status: 400,
      response: { error: { reasonCode } },
    });
    expect(f.write).not.toHaveBeenCalled();
  });
});
