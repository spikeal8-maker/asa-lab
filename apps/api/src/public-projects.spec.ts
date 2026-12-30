import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { AccountDirectoryPort, ActiveContextUseCase } from '@asa-lab/identity';
import {
  ProjectPublicationController,
  PublicProjectsController,
} from './public-projects.controller.js';
import { hashSessionToken } from '@asa-lab/identity';
import type { SeatContextUseCase } from './seat-context.js';
import { SESSION_COOKIE } from './tokens.js';
import { createApiModuleRegistry } from './module-registry.js';
import { STUDENT_SESSION_COOKIE } from './seat-context.js';
import { GalleryController } from './gallery.controller.js';

const PUBLICATION = '123e4567-e89b-42d3-a456-426614174001';
const REVISION = '123e4567-e89b-42d3-a456-426614174002';
const PROJECT = '123e4567-e89b-42d3-a456-426614174003';
const PRINCIPAL = '123e4567-e89b-42d3-a456-426614174004';
const row = {
  publication_id: PUBLICATION,
  revision_id: REVISION,
  revision_no: 3,
  version_no: 2,
  title: 'Светофор',
  summary: 'Версия для показа',
  description: 'Версия для показа',
  tags: ['электроника'],
  license: 'reserved',
  module_key: 'electronics',
  author_label: 'Автор проекта',
  published_at: new Date('2026-10-18T12:00:00Z'),
  preview_content_type: 'image/png',
  preview_width: 640,
  preview_height: 360,
};
const ownerStatus = {
  publication: {
    publicationId: PUBLICATION,
    revisionId: REVISION,
    revisionNo: 3,
    versionNo: 2,
    state: 'public',
    publishedAt: '2026-10-18T12:00:00Z',
    publicPath: '#/public-projects/' + PUBLICATION,
  },
  canPublish: true,
  reasonCode: null,
};

function request(cookies: Record<string, string> = {}): FastifyRequest {
  return { cookies, id: 'request-1' } as unknown as FastifyRequest;
}

function setup(rows: unknown[] = [], signedIn = true, copyDocuments: unknown[] = []) {
  const query = vi.fn(async (sql: string) => ({
    rows: sql.includes('public_project_copy_documents') ? copyDocuments : rows,
  }));
  const resolve = vi.fn(async () =>
    signedIn ? { principalId: PRINCIPAL, accountId: 'private-account' } : null,
  );
  const pool = { query } as unknown as pg.Pool;
  return {
    query,
    resolve,
    publicApi: new PublicProjectsController(
      pool,
      { resolve } as unknown as ActiveContextUseCase,
      createApiModuleRegistry(),
    ),
    owner: new ProjectPublicationController({ resolve } as unknown as ActiveContextUseCase, pool),
  };
}

function reply() {
  const headers = new Map<string, unknown>();
  const value = {
    header: vi.fn((name: string, content: unknown) => {
      headers.set(name.toLowerCase(), content);
      return value;
    }),
    send: vi.fn((body: unknown) => body),
  };
  return { headers, value: value as unknown as FastifyReply };
}

describe('Public Projects anonymous projection', () => {
  it('projects only the real numeric successful-copy aggregate on list and detail', async () => {
    const { publicApi, query } = setup([
      { ...row, copy_count: '12', private_destination_id: 'secret-copy' },
    ]);
    const list = await publicApi.list();
    const detail = await publicApi.detail(PUBLICATION);
    expect(list.items[0].copyCount).toBe(12);
    expect(detail.publication.copyCount).toBe(12);
    expect(JSON.stringify([list, detail])).not.toContain('secret-copy');
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('public.publication_copy_count(entry.publication_id)'),
      expect.any(Array),
    );
  });

  it.each([true, false])(
    'checks the Seat before advertising a copy on list and detail (allowed %s)',
    async (allowed) => {
      const publication = { ...row, license: 'public-domain' };
      const documents = [
        {
          ...publication,
          document_json: createApiModuleRegistry()
            .get('electronics')!
            .provider!.createEmptyProject(),
        },
      ];
      const { publicApi, query } = setup([publication], true, documents);
      query.mockImplementation(async (sql: string) => ({
        rows: sql.includes('classroom_public_copy_allowed')
          ? [{ allowed }]
          : sql.includes('public_project_copy_documents')
            ? documents
            : [publication],
      }));
      const current = request({
        [STUDENT_SESSION_COOKIE]: 'seat-token',
        [SESSION_COOKIE]: 'adult-token',
      });
      expect((await publicApi.detail(PUBLICATION, current)).publication.capabilities.canCopy).toBe(
        allowed,
      );
      expect(
        (
          await publicApi.list(
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            current,
          )
        ).items[0]?.capabilities.canCopy,
      ).toBe(allowed);
      expect(query).toHaveBeenCalledWith(expect.stringContaining('classroom_public_copy_allowed'), [
        hashSessionToken('seat-token'),
      ]);
      expect(
        query.mock.calls.filter(([sql]) => sql.includes('public_project_copy_documents')),
      ).toHaveLength(allowed ? 2 : 0);
    },
  );

  it.each(['electronics', 'three-d'])(
    'advertises copy for public-domain %s only',
    async (moduleKey) => {
      const document = createApiModuleRegistry().get(moduleKey)!.provider!.createEmptyProject();
      const publication = { ...row, module_key: moduleKey, license: 'public-domain' };
      const { publicApi } = setup([publication], true, [
        { ...publication, document_json: document },
      ]);
      const result = await publicApi.detail(PUBLICATION);
      expect(result.publication.capabilities).toEqual({
        viewer: 'static',
        canCopy: true,
        downloadFormats: [],
      });
    },
  );
  it.each(['detail', 'list'] as const)(
    'refuses extension-bearing 3D copy admission in %s',
    async (surface) => {
      const document = createApiModuleRegistry().get('three-d')!.provider!.createEmptyProject();
      const publication = { ...row, module_key: 'three-d', license: 'public-domain' };
      const { publicApi } = setup([publication], true, [
        {
          ...publication,
          document_json: { ...(document as object), assetId: 'private-asset' },
        },
      ]);
      const result =
        surface === 'detail'
          ? (await publicApi.detail(PUBLICATION)).publication
          : (await publicApi.list()).items[0];
      expect(result?.capabilities.canCopy).toBe(false);
      expect(JSON.stringify(result)).not.toContain('private-asset');
    },
  );

  it('refuses legacy documents requiring parser normalization', async () => {
    const publication = { ...row, license: 'public-domain' };
    const { publicApi } = setup([publication], true, [
      {
        ...publication,
        document_json: { schemaVersion: 1, components: [], connections: [] },
      },
    ]);
    expect((await publicApi.detail(PUBLICATION)).publication.capabilities.canCopy).toBe(false);
  });

  it('fails closed when the exact document is missing, revoked or superseded between reads', async () => {
    const publication = { ...row, license: 'public-domain' };
    const { publicApi, query } = setup([publication], true, []);
    expect((await publicApi.detail(PUBLICATION)).publication.capabilities.canCopy).toBe(false);
    expect(query).toHaveBeenNthCalledWith(
      2,
      'SELECT * FROM public_project_copy_documents($1::uuid[],$2::uuid[])',
      [[PUBLICATION], [REVISION]],
    );
    expect(query).not.toHaveBeenCalledWith(
      expect.stringContaining('public_project_copy_source('),
      expect.anything(),
    );
  });

  it('never substitutes a successor revision returned by a reader', async () => {
    const publication = { ...row, license: 'public-domain' };
    const document = createApiModuleRegistry().get('electronics')!.provider!.createEmptyProject();
    const { publicApi } = setup([publication], true, [
      {
        ...publication,
        revision_id: PROJECT,
        document_json: document,
      },
    ]);
    expect((await publicApi.detail(PUBLICATION)).publication.capabilities.canCopy).toBe(false);
  });

  it('keeps raw documents and private IDs out of a successful copy capability DTO', async () => {
    const publication = { ...row, license: 'public-domain' };
    const document = createApiModuleRegistry().get('electronics')!.provider!.createEmptyProject();
    const { publicApi } = setup([publication], true, [
      {
        ...publication,
        document_json: document,
        source_project_id: 'source-private-id',
        tenant_id: 'source-private-tenant',
      },
    ]);
    const result = await publicApi.detail(PUBLICATION);
    expect(result.publication.capabilities.canCopy).toBe(true);
    for (const secret of [
      'document_json',
      'schemaVersion',
      'source-private-id',
      'source-private-tenant',
    ]) {
      expect(JSON.stringify(result)).not.toContain(secret);
    }
  });

  it('batches only the visible page and retains pagination with a supported sentinel', async () => {
    const publications = Array.from({ length: 49 }, (_, index) => ({
      ...row,
      license: 'public-domain',
      publication_id: `123e4567-e89b-42d3-a456-${String(index).padStart(12, '0')}`,
    }));
    const document = createApiModuleRegistry().get('electronics')!.provider!.createEmptyProject();
    const { publicApi, query } = setup(
      publications,
      true,
      publications.slice(0, 48).map((publication) => ({ ...publication, document_json: document })),
    );
    const result = await publicApi.list(undefined, undefined, '0', '48');
    expect(result.items).toHaveLength(48);
    expect(result.nextOffset).toBe(48);
    expect(result.items.every((item) => item.capabilities.canCopy)).toBe(true);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenNthCalledWith(
      2,
      'SELECT * FROM public_project_copy_documents($1::uuid[],$2::uuid[])',
      [
        publications.slice(0, 48).map((publication) => publication.publication_id),
        Array.from({ length: 48 }, () => REVISION),
      ],
    );
  });

  it('keeps the retired Gallery detail closed even if old storage could return a document', async () => {
    const query = vi.fn(async () => ({ rows: [{ document_json: { privateDraft: 'secret' } }] }));
    const legacy = new GalleryController(
      {
        resolve: async () => ({ principalId: PRINCIPAL, accountId: 'account' }),
      } as unknown as ActiveContextUseCase,
      {} as AccountDirectoryPort,
      { query } as unknown as pg.Pool,
    );
    await expect(legacy.work(request(), PROJECT)).rejects.toMatchObject({
      status: 404,
      response: { error: { code: 'not_available' } },
    });
    expect(query).not.toHaveBeenCalled();
  });

  it('allows anonymous discovery and drops private fields even if a query row gains them', async () => {
    const { publicApi, resolve, query } = setup([
      {
        ...row,
        project_id: PROJECT,
        tenant_id: 'private-tenant',
        owner_principal_id: PRINCIPAL,
        email: 'private@example.test',
        document_json: { token: 'draft-secret' },
      },
    ]);
    const result = await publicApi.list(' светофор ', 'electronics', '0', '24');
    expect(resolve).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledWith(expect.any(String), [
      null,
      'светофор',
      'electronics',
      25,
      0,
    ]);
    expect(result.items[0]).toMatchObject({
      publicationId: PUBLICATION,
      revisionId: REVISION,
      versionNo: 2,
      capabilities: { canCopy: false, viewer: 'static', downloadFormats: [] },
      preview: {
        url: '/api/public-projects/' + PUBLICATION + '/image?revision=' + REVISION,
      },
    });
    const payload = JSON.stringify(result);
    for (const secret of [
      PROJECT,
      PRINCIPAL,
      'private-tenant',
      'private@example.test',
      'draft-secret',
    ]) {
      expect(payload).not.toContain(secret);
    }
  });

  it('uses a bounded extra row for real pagination', async () => {
    const { publicApi } = setup(Array.from({ length: 3 }, () => row));
    expect(await publicApi.list(undefined, undefined, '2', '2')).toMatchObject({
      items: [expect.any(Object), expect.any(Object)],
      nextOffset: 4,
    });
  });

  it.each([
    ['x'.repeat(121), undefined, undefined, undefined],
    [undefined, 'electronics;drop', undefined, undefined],
    [undefined, undefined, '-1', undefined],
    [undefined, undefined, '0;SELECT', undefined],
    [undefined, undefined, undefined, '9999'],
  ])('rejects invalid filters before querying', async (q, module, offset, limit) => {
    const { publicApi, query } = setup();
    await expect(publicApi.list(q, module, offset, limit)).rejects.toMatchObject({ status: 400 });
    expect(query).not.toHaveBeenCalled();
  });

  it('returns the same unavailable response for any inaccessible direct publication', async () => {
    const { publicApi, query } = setup();
    await expect(publicApi.detail(PUBLICATION)).rejects.toMatchObject({
      status: 404,
      response: { error: { code: 'not_available' } },
    });
    expect(query).toHaveBeenCalledWith(expect.any(String), [PUBLICATION, null, null, 1, 0]);
    await expect(publicApi.detail('../projects/private')).rejects.toMatchObject({ status: 400 });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('serves only freshly authorized immutable raster bytes and disables caching', async () => {
    const bytes = Buffer.from('frozen-preview');
    const { publicApi, query } = setup([{ image: bytes, content_type: 'image/png' }]);
    const response = reply();
    expect(await publicApi.image(PUBLICATION, REVISION, response.value)).toBe(bytes);
    expect(query).toHaveBeenCalledWith(expect.any(String), [PUBLICATION, REVISION]);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
  });

  it('keeps the no-store response when a revoked or superseded image is refused', async () => {
    const { publicApi, query } = setup();
    const response = reply();
    await expect(publicApi.image(PUBLICATION, REVISION, response.value)).rejects.toMatchObject({
      status: 404,
    });
    expect(query).toHaveBeenCalledTimes(1);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('Public Projects owner commands', () => {
  it('refuses an anonymous mutation without querying the database', async () => {
    const { owner, query } = setup([], false);
    await expect(owner.publish(request(), PROJECT, {})).rejects.toMatchObject({ status: 401 });
    expect(query).not.toHaveBeenCalled();
  });

  it('refuses unresolved StudentSeat status, publish and revoke without Account fallback', async () => {
    const { owner, query } = setup([], false);
    const seat = request({ [STUDENT_SESSION_COOKIE]: 'seat-session' });
    await expect(owner.status(seat, PROJECT)).rejects.toMatchObject({ status: 401 });
    await expect(owner.publish(seat, PROJECT, {})).rejects.toMatchObject({ status: 401 });
    await expect(owner.revoke(seat, PROJECT)).rejects.toMatchObject({ status: 401 });
    expect(query).not.toHaveBeenCalled();
  });

  it('takes the actor only from the existing session and validates metadata', async () => {
    const { owner, query, resolve } = setup([{ result: ownerStatus }]);
    const req = request({ [SESSION_COOKIE]: 'account-session' });
    await expect(owner.publish(req, PROJECT, { tenantId: 'forged-tenant' })).rejects.toMatchObject({
      status: 400,
    });
    expect(query).not.toHaveBeenCalled();
    expect(
      await owner.publish(req, PROJECT, {
        title: ' Публикация ',
        description: null,
        tags: ['Робот', 'робот'],
        license: 'cc-by',
      }),
    ).toEqual(ownerStatus);
    expect(resolve).toHaveBeenCalledWith('account-session');
    expect(query).toHaveBeenCalledWith(expect.any(String), [
      PRINCIPAL,
      PROJECT,
      JSON.stringify({ title: 'Публикация', description: null, tags: ['робот'], license: 'cc-by' }),
    ]);
  });

  it.each([
    { title: '' },
    { title: 'x'.repeat(256) },
    { description: 'x'.repeat(2001) },
    { tags: [''] },
    { tags: ['x'.repeat(33)] },
    { tags: Array(11).fill('tag') },
    { license: 'invented' },
    { ownerPrincipalId: PRINCIPAL },
  ])('rejects unsupported publication input', async (body) => {
    const { owner, query } = setup();
    await expect(owner.publish(request(), PROJECT, body)).rejects.toMatchObject({ status: 400 });
    expect(query).not.toHaveBeenCalled();
  });

  it('reports an inaccessible project as unavailable without leaking owner status', async () => {
    const { owner } = setup([{ result: null }]);
    await expect(owner.status(request(), PROJECT)).rejects.toMatchObject({ status: 404 });
  });

  it.each([
    ['P5L01', 403, 'learning_work_protected'],
    ['P5P01', 403, 'publication_forbidden'],
    ['P5P02', 409, 'preview_required'],
    ['P5P03', 400, 'validation_error'],
    ['P5P04', 404, 'not_available'],
  ])('maps SQL policy refusals into the agreed API errors', async (code, status, errorCode) => {
    const { owner, query } = setup();
    query.mockRejectedValueOnce({ code });
    await expect(owner.publish(request(), PROJECT, {})).rejects.toMatchObject({
      status,
      response: { error: { code: errorCode } },
    });
  });

  it('acknowledges revoke only after the authorized database operation succeeds', async () => {
    const { owner, query } = setup();
    const revoked = {
      ...ownerStatus,
      publication: { ...ownerStatus.publication, state: 'revoked', publicPath: null },
    };
    query.mockResolvedValueOnce({ rows: [{ ok: true }] });
    query.mockResolvedValueOnce({ rows: [{ result: revoked }] });
    expect(await owner.revoke(request(), PROJECT)).toEqual(revoked);
    expect(query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('project_publication_revoke'),
      [PRINCIPAL, PROJECT],
    );
    expect(query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('project_publication_status'),
      [PRINCIPAL, PROJECT],
    );
  });
});

describe('owner-only publication editor target', () => {
  it('does not fall back to an account when an invalid student session is present', async () => {
    const s = setup();
    await expect(
      s.publicApi.editor(
        request({ [STUDENT_SESSION_COOKIE]: 'expired', [SESSION_COOKIE]: 'valid-account' }),
        PUBLICATION,
      ),
    ).rejects.toMatchObject({ status: 401 });
    expect(s.query).not.toHaveBeenCalled();
    expect(s.resolve).not.toHaveBeenCalled();
  });
  it('requires a valid session before reading a private source', async () => {
    const s = setup([], false);
    await expect(s.publicApi.editor(request(), PUBLICATION)).rejects.toMatchObject({ status: 401 });
    expect(s.query).not.toHaveBeenCalled();
  });
  it('returns only the protected owner resolver result with the server principal', async () => {
    const editor = {
      projectId: PROJECT,
      moduleKey: 'electronics',
      canEdit: true,
      moderationVersion: 3,
      sourceStatus: 'trashed',
    };
    const s = setup([{ editor }]);
    expect(await s.publicApi.editor(request({ [SESSION_COOKIE]: 'token' }), PUBLICATION)).toEqual({
      editor,
    });
    expect(s.query).toHaveBeenCalledWith(
      'SELECT public.project_publication_owner_editor($1, $2) AS editor',
      [PRINCIPAL, PUBLICATION],
    );
  });
  it('does not expose a source to a different principal', async () => {
    const s = setup([{ editor: null }]);
    expect(await s.publicApi.editor(request({ [SESSION_COOKIE]: 'token' }), PUBLICATION)).toEqual({
      editor: null,
    });
  });
});

describe('publication management by the publishing principal', () => {
  const account = request({ [SESSION_COOKIE]: 'account-session' });
  const metadata = { title: 'Переход', description: null, tags: ['город'], license: 'reserved' };
  const card = { ...metadata, expectedRevisionId: REVISION, expectedModerationVersion: 2 };

  it('lists only the authenticated principal with bounded private pagination', async () => {
    const page = {
      items: [{ publicationId: PUBLICATION, sourceStatus: 'trashed' }],
      hasMore: false,
    };
    const s = setup([{ result: page }]);
    expect(await s.publicApi.mine(account)).toEqual(page);
    expect(s.query).toHaveBeenCalledWith(
      expect.stringContaining('public.project_publication_mine('),
      [PRINCIPAL, 0, 25],
    );
    await s.publicApi.mine(account, '27', '15');
    expect(s.query).toHaveBeenLastCalledWith(expect.any(String), [PRINCIPAL, 27, 15]);
    await expect(s.publicApi.mine(account, '-1', '50')).rejects.toMatchObject({ status: 400 });
    await expect(s.publicApi.mine(account, '0', '51')).rejects.toMatchObject({ status: 400 });
    expect(s.query).toHaveBeenCalledTimes(2);
  });

  it('never sends caller-supplied privileges and edits metadata against both version checks', async () => {
    const s = setup([{ result: { revisionId: PROJECT } }]);
    expect(
      await s.publicApi.card(account, PUBLICATION, {
        ...card,
        title: ' Переход ',
        tags: ['Город', 'город'],
      }),
    ).toEqual({ revisionId: PROJECT });
    expect(s.query).toHaveBeenCalledWith(
      expect.stringContaining('public.project_publication_card_edit('),
      [PRINCIPAL, PUBLICATION, REVISION, 2, JSON.stringify(metadata), false, null, 'request-1'],
    );
    await expect(
      setup([{ result: null }]).publicApi.card(account, PUBLICATION, card),
    ).rejects.toMatchObject({ status: 404 });
  });

  it.each([
    { actor: PRINCIPAL },
    { admin: true },
    { reason: 'try' },
    { expectedRevisionId: null },
    { expectedModerationVersion: 1.2 },
    { expectedModerationVersion: -1 },
    { title: ' ' },
    { tags: ['  '] },
    { license: 'unknown' },
    { description: 'x'.repeat(2001) },
  ])('rejects invalid metadata or forged context %j', async (change) => {
    const s = setup();
    await expect(
      s.publicApi.card(account, PUBLICATION, { ...card, ...change }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      s.publicApi.card(account, PUBLICATION, {
        expectedRevisionId: REVISION,
        expectedModerationVersion: 0,
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(s.query).not.toHaveBeenCalled();
  });

  it('blocks anonymous and expired Seat sessions without account fallback', async () => {
    const s = setup([], false);
    await expect(s.publicApi.mine(request())).rejects.toMatchObject({ status: 401 });
    await expect(s.publicApi.card(account, PUBLICATION, card)).rejects.toMatchObject({
      status: 401,
    });
    const both = request({ [STUDENT_SESSION_COOKIE]: 'expired', [SESSION_COOKIE]: 'account' });
    s.resolve.mockClear();
    await expect(s.publicApi.mine(both)).rejects.toMatchObject({ status: 401 });
    await expect(s.publicApi.card(both, PUBLICATION, card)).rejects.toMatchObject({ status: 403 });
    expect(s.resolve).not.toHaveBeenCalled();
    expect(s.query).not.toHaveBeenCalled();
  });

  it('supports create-only null, checked republish and revoke without passing revision metadata', async () => {
    const s = setup([{ result: ownerStatus }]);
    for (const revision of [null, REVISION]) {
      await s.owner.publish(account, PROJECT, { ...metadata, expectedRevisionId: revision });
      expect(s.query).toHaveBeenLastCalledWith(
        expect.stringContaining('public.project_publication_publish_checked('),
        [PRINCIPAL, PROJECT, JSON.stringify(metadata), revision, null],
      );
    }
    await expect(
      s.owner.publish(account, PROJECT, { expectedRevisionId: 'bad' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(s.owner.revoke(account, PROJECT, '')).rejects.toMatchObject({ status: 400 });
    expect(s.query).toHaveBeenCalledTimes(2);
    s.query.mockResolvedValueOnce({ rows: [{ ok: true }] });
    await s.owner.revoke(account, PROJECT, REVISION);
    expect(s.query).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('public.project_publication_revoke_checked('),
      [PRINCIPAL, PROJECT, REVISION, null],
    );
    await expect(s.owner.revoke(account, PROJECT, REVISION)).rejects.toMatchObject({ status: 404 });
  });

  it('uses the selected Seat principal for mine and preserves the Seat hash for approval and revocation', async () => {
    const s = setup([{ result: ownerStatus }]);
    const pool = { query: s.query } as unknown as pg.Pool;
    const context = { resolve: s.resolve } as unknown as ActiveContextUseCase;
    const seats = {
      resolveExisting: vi.fn(async () => ({ principalId: REVISION })),
    } as unknown as SeatContextUseCase;
    const mine = new PublicProjectsController(pool, context, createApiModuleRegistry(), seats);
    const owner = new ProjectPublicationController(context, pool, seats);
    const req = request({ [STUDENT_SESSION_COOKIE]: 'seat-token', [SESSION_COOKIE]: 'account' });
    const hash = hashSessionToken('seat-token');
    await mine.mine(req);
    expect(s.query).toHaveBeenCalledWith(expect.any(String), [REVISION, 0, 25]);
    await expect(mine.card(req, PUBLICATION, card)).rejects.toMatchObject({ status: 403 });
    expect(await owner.publish(req, PROJECT, { expectedRevisionId: null })).toMatchObject({
      requiresApproval: true,
    });
    expect(s.query).toHaveBeenLastCalledWith(expect.stringContaining('publish_checked('), [
      REVISION,
      PROJECT,
      '{}',
      null,
      hash,
    ]);
    s.query.mockResolvedValueOnce({ rows: [{ ok: true }] });
    await owner.revoke(req, PROJECT, REVISION);
    expect(s.query).toHaveBeenNthCalledWith(3, expect.stringContaining('revoke_checked('), [
      REVISION,
      PROJECT,
      REVISION,
      hash,
    ]);
    expect(s.resolve).not.toHaveBeenCalled();
  });

  it.each([
    ['40001', 409],
    ['42501', 403],
    ['22023', 400],
  ] as const)('maps %s without leaking database messages', async (code, status) => {
    const s = setup();
    s.query.mockRejectedValue({ code, message: 'private sql' });
    for (const command of [
      () => s.publicApi.card(account, PUBLICATION, card),
      () => s.publicApi.mine(account),
      () => s.owner.revoke(account, PROJECT, REVISION),
      () => s.owner.publish(account, PROJECT, { expectedRevisionId: REVISION }),
    ]) {
      await expect(command()).rejects.toMatchObject({
        status,
        response: { error: { message: expect.not.stringContaining('private sql') } },
      });
    }
  });
});
