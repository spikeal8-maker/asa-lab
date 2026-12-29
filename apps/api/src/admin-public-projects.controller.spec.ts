import { describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ActiveContextUseCase } from '@asa-lab/identity';
import type { AdminControlPlaneService } from './admin-control-plane.service.js';
import { AdminPublicProjectsController } from './admin-public-projects.controller.js';
import { SESSION_COOKIE } from './tokens.js';
import { type SeatContextUseCase, STUDENT_SESSION_COOKIE } from './seat-context.js';
import { PublicationCommentsController } from './publication-comments.controller.js';

const ID = '10000000-0000-4000-8000-000000000001';
const request = (cookies: Record<string, string> = {}) =>
  ({ cookies, id: 'request-1' }) as FastifyRequest;
function fixture(auth: 'admin' | 'school' | 'pending' | 'anonymous' = 'admin') {
  const resolve = vi.fn(async () => (auth === 'anonymous' ? null : { principalId: ID }));
  const resolveAccess = vi.fn(async () => ({
    subject: {
      capabilities:
        auth === 'school'
          ? []
          : [{ capability: 'platform_admin', state: auth === 'pending' ? 'pending' : 'verified' }],
    },
    scopes: [{ kind: auth === 'school' ? 'organization' : 'platform', role: 'moderator' }],
  }));
  const query = vi.fn().mockResolvedValue({ rows: [{ result: { items: [], nextOffset: null } }] });
  const controller = new AdminPublicProjectsController(
    { resolve } as unknown as ActiveContextUseCase,
    { resolveAccess } as unknown as AdminControlPlaneService,
    { query } as unknown as pg.Pool,
  );
  return { controller, query, resolve };
}

describe('administrative publication transport', () => {
  it.each(['anonymous', 'school', 'pending'] as const)(
    'denies %s on every endpoint before SQL',
    async (auth) => {
      const { controller, query } = fixture(auth);
      const status = auth === 'anonymous' ? 401 : 403;
      for (const call of [
        () => controller.acquisition(request()),
        () =>
          controller.setAcquisition(request(), {
            enabled: true,
            expectedVersion: 0,
            reason: 'Enable',
          }),
        () => controller.list(request()),
        () => controller.card(request(), ID, {}),
        () => controller.remove(request(), ID, {}),
        () =>
          controller.reactions(request(), ID, {
            enabled: false,
            reason: 'Safety',
            expectedVersion: 0,
            expectedRevisionId: ID,
          }),
        () => controller.image(request(), ID, {} as FastifyReply),
        () =>
          controller.hide(request(), ID, {
            reason: 'Safety',
            expectedVersion: 0,
            expectedRevisionId: ID,
          }),
        () =>
          controller.restore(request(), ID, {
            reason: 'Reviewed',
            expectedVersion: 0,
            expectedRevisionId: ID,
          }),
        () =>
          controller.featured(request(), ID, {
            featured: true,
            expectedVersion: 0,
            expectedModerationVersion: 0,
            expectedRevisionId: ID,
          }),
        () =>
          controller.pin(request(), ID, {
            pinned: true,
            expectedVersion: 0,
            expectedModerationVersion: 0,
            expectedRevisionId: ID,
            expectedLifecycleVersion: 0,
          }),
      ])
        await expect(call()).rejects.toMatchObject({ status });
      expect(query).not.toHaveBeenCalled();
    },
  );

  it('never falls back from a selected StudentSeat to an admin account', async () => {
    const { controller, query, resolve } = fixture();
    const req = request({ [SESSION_COOKIE]: 'valid-admin', [STUDENT_SESSION_COOKIE]: '' });
    for (const call of [
      () => controller.list(req),
      () => controller.card(req, ID, {}),
      () => controller.remove(req, ID, {}),
      () => controller.image(req, ID, {} as FastifyReply),
      () => controller.hide(req, ID, { reason: 'x', expectedVersion: 0, expectedRevisionId: ID }),
      () =>
        controller.restore(req, ID, { reason: 'x', expectedVersion: 0, expectedRevisionId: ID }),
      () =>
        controller.featured(req, ID, {
          featured: true,
          expectedVersion: 0,
          expectedModerationVersion: 0,
          expectedRevisionId: ID,
        }),
      () =>
        controller.pin(req, ID, {
          pinned: true,
          expectedVersion: 0,
          expectedModerationVersion: 0,
          expectedRevisionId: ID,
          expectedLifecycleVersion: 0,
        }),
    ])
      await expect(call()).rejects.toMatchObject({ status: 403 });
    expect(resolve).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    ['-1', '25'],
    ['0', '0'],
    ['0', '51'],
    ['1e2', '25'],
    ['1000001', '25'],
  ])('rejects invalid pagination %s/%s', async (offset, limit) => {
    const { controller, query } = fixture();
    await expect(controller.list(request(), offset, limit)).rejects.toMatchObject({ status: 400 });
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    null,
    [],
    {},
    { reason: '', expectedVersion: 0, expectedRevisionId: ID },
    { reason: '  ', expectedVersion: 0, expectedRevisionId: ID },
    { reason: 1, expectedVersion: 0, expectedRevisionId: ID },
    { reason: 'x'.repeat(501), expectedVersion: 0, expectedRevisionId: ID },
    { reason: 'valid', title: 'rewrite', expectedVersion: 0, expectedRevisionId: ID },
    { reason: 'valid' },
    { reason: 'valid', expectedVersion: -1, expectedRevisionId: ID },
    { reason: 'valid', expectedVersion: 1.5, expectedRevisionId: ID },
    { reason: 'valid', expectedVersion: '0', expectedRevisionId: ID },
    { reason: 'valid', expectedVersion: 0 },
    { reason: 'valid', expectedVersion: 0, expectedRevisionId: '' },
    { reason: 'valid', expectedVersion: 0, expectedRevisionId: 'bad-id' },
  ])('rejects malformed action %j', async (body) => {
    const { controller, query } = fixture();
    await expect(controller.hide(request(), ID, body)).rejects.toMatchObject({ status: 400 });
    await expect(controller.restore(request(), ID, body)).rejects.toMatchObject({ status: 400 });
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { featured: true, expectedVersion: 0, expectedRevisionId: ID },
    { featured: 'true', expectedVersion: 0, expectedModerationVersion: 0, expectedRevisionId: ID },
    { featured: true, expectedVersion: -1, expectedModerationVersion: 0, expectedRevisionId: ID },
    { featured: true, expectedVersion: 0, expectedModerationVersion: '0', expectedRevisionId: ID },
    { featured: true, expectedVersion: 0, expectedModerationVersion: 0, expectedRevisionId: 'bad' },
    {
      featured: true,
      expectedVersion: 0,
      expectedModerationVersion: 0,
      expectedRevisionId: ID,
      expectedLifecycleVersion: '0',
    },
    {
      featured: true,
      expectedVersion: 0,
      expectedModerationVersion: 0,
      expectedRevisionId: ID,
      actorId: ID,
    },
  ])('rejects malformed editorial actions %j', async (body) => {
    const { controller, query } = fixture();
    await expect(controller.featured(request(), ID, body)).rejects.toMatchObject({ status: 400 });
    expect(query).not.toHaveBeenCalled();
  });

  it('uses authenticated actor, immutable revision and both CAS versions for editorial actions', async () => {
    const { controller, query } = fixture();
    await controller.featured(request(), ID, {
      featured: true,
      expectedVersion: 0,
      expectedRevisionId: ID,
      expectedModerationVersion: 0,
      expectedLifecycleVersion: 0,
    });
    expect(query).toHaveBeenLastCalledWith(
      'SELECT public.admin_publication_feature_set($1,$2,$3,$4,$5,$6,$7,$8) AS result',
      [ID, ID, true, 'request-1', 0, ID, 0, 0],
    );
  });

  it.each([
    ['hide', true, 'Публикация скрыта администратором'],
    ['restore', false, 'Публикация восстановлена администратором'],
  ] as const)('records %s without a manual reason', async (action, hidden, audit) => {
    const { controller, query } = fixture();
    await controller[action](request(), ID, { expectedVersion: 3, expectedRevisionId: ID });
    expect(query).toHaveBeenLastCalledWith(
      expect.stringContaining('public.admin_publication_transition('),
      [ID, ID, hidden, audit, 'request-1', 3, ID],
    );
  });

  it.each([
    [true, 'Реакции разрешены', 'Получение публичных проектов разрешено'],
    [false, 'Реакции запрещены', 'Получение публичных проектов запрещено'],
  ] as const)(
    'records reaction and acquisition switches set to %s',
    async (enabled, reactions, acquisition) => {
      const { controller, query } = fixture();
      const settings = { enabled, expectedVersion: 2 };
      await controller.reactions(request(), ID, { ...settings, expectedRevisionId: ID });
      expect(query).toHaveBeenLastCalledWith(
        expect.stringContaining('public.admin_publication_reactions_write('),
        [ID, ID, enabled, 2, ID, reactions, 'request-1'],
      );
      await controller.setAcquisition(request(), settings);
      expect(query).toHaveBeenLastCalledWith(
        expect.stringContaining('admin_publication_acquisition_write('),
        [ID, enabled, 2, acquisition, 'request-1'],
      );
    },
  );

  it.each([null, ' ', 1, 'x'.repeat(501), 'invalid\0text'])(
    'rejects invalid explicit settings reasons %j',
    async (reason) => {
      const { controller, query } = fixture();
      const settings = { enabled: true, expectedVersion: 0, reason };
      await expect(
        controller.reactions(request(), ID, { ...settings, expectedRevisionId: ID }),
      ).rejects.toMatchObject({ status: 400 });
      await expect(controller.setAcquisition(request(), settings)).rejects.toMatchObject({
        status: 400,
      });
      expect(query).not.toHaveBeenCalled();
    },
  );

  it('uses bounded defaults, bound SQL parameters and authenticated actor identity', async () => {
    const { controller, query } = fixture();
    await expect(controller.list(request())).resolves.toEqual({ items: [], nextOffset: null });
    expect(query).toHaveBeenLastCalledWith(expect.any(String), [ID, 0, 25]);
    await controller.hide(request(), ID, {
      reason: ' Safety review ',
      expectedVersion: 0,
      expectedRevisionId: ID,
    });
    expect(query).toHaveBeenLastCalledWith(expect.any(String), [
      ID,
      ID,
      true,
      'Safety review',
      'request-1',
      0,
      ID,
    ]);
    await controller.restore(request(), ID, {
      reason: 'Reviewed',
      expectedVersion: 0,
      expectedRevisionId: ID,
    });
    expect(query).toHaveBeenLastCalledWith(expect.any(String), [
      ID,
      ID,
      false,
      'Reviewed',
      'request-1',
      0,
      ID,
    ]);
  });

  it('rejects invalid identifiers and maps absent images to 404', async () => {
    const { controller, query } = fixture();
    await expect(
      controller.hide(request(), 'bad', {
        reason: 'x',
        expectedVersion: 0,
        expectedRevisionId: ID,
      }),
    ).rejects.toMatchObject({
      status: 400,
    });
    expect(query).not.toHaveBeenCalled();
    query.mockResolvedValue({ rows: [] });
    await expect(controller.image(request(), ID, {} as FastifyReply)).rejects.toMatchObject({
      status: 404,
    });
  });

  it('returns frozen bytes with no-store and nosniff', async () => {
    const { controller, query } = fixture();
    const image = Buffer.alloc(64, 17);
    query.mockResolvedValue({ rows: [{ image, content_type: 'image/png' }] });
    const reply = {
      header: vi.fn().mockReturnThis(),
      type: vi.fn().mockReturnThis(),
      send: vi.fn(),
    };
    await controller.image(request(), ID, reply as unknown as FastifyReply);
    expect(reply.header).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(reply.header).toHaveBeenCalledWith('X-Content-Type-Options', 'nosniff');
    expect(reply.type).toHaveBeenCalledWith('image/png');
    expect(reply.send).toHaveBeenCalledWith(image);
  });

  it.each([
    ['42501', 403],
    ['22023', 400],
    ['P5P04', 404],
    ['P5M09', 409],
  ])('maps SQL %s without leaking its message', async (code, status) => {
    const { controller, query } = fixture();
    query.mockRejectedValue(Object.assign(new Error('private SQL detail'), { code }));
    await expect(
      controller.hide(request(), ID, { reason: 'x', expectedVersion: 0, expectedRevisionId: ID }),
    ).rejects.toMatchObject({ status });
    try {
      await controller.hide(request(), ID, {
        reason: 'x',
        expectedVersion: 0,
        expectedRevisionId: ID,
      });
    } catch (error) {
      expect(String(error)).not.toContain('private SQL detail');
    }
  });

  it.each([
    {},
    { pinned: true, expectedVersion: 0, expectedRevisionId: ID },
    { pinned: 'true', expectedVersion: 0, expectedModerationVersion: 0, expectedRevisionId: ID },
    { pinned: true, expectedVersion: -1, expectedModerationVersion: 0, expectedRevisionId: ID },
    { pinned: true, expectedVersion: 0, expectedModerationVersion: -1, expectedRevisionId: ID },
    { pinned: true, expectedVersion: 0, expectedModerationVersion: 0, expectedRevisionId: 'bad' },
    {
      pinned: true,
      expectedVersion: 0,
      expectedModerationVersion: 0,
      expectedRevisionId: ID,
      expectedLifecycleVersion: '0',
    },
    {
      pinned: true,
      expectedVersion: 0,
      expectedModerationVersion: 0,
      expectedRevisionId: ID,
      expectedLifecycleVersion: 0,
      ownerId: ID,
    },
  ])('rejects malformed pinned actions %j', async (body) => {
    const { controller, query } = fixture();
    await expect(controller.pin(request(), ID, body)).rejects.toMatchObject({ status: 400 });
    expect(query).not.toHaveBeenCalled();
  });

  it('binds pinned writes to verified actor, immutable revision and independent CAS', async () => {
    const { controller, query } = fixture();
    await controller.pin(request(), ID, {
      pinned: true,
      expectedVersion: 2,
      expectedRevisionId: ID,
      expectedModerationVersion: 3,
      expectedLifecycleVersion: 4,
    });
    expect(query).toHaveBeenLastCalledWith(
      'SELECT public.admin_publication_pin_set($1,$2,$3,$4,$5,$6,$7,$8) AS result',
      [ID, ID, true, 'request-1', 2, ID, 3, 4],
    );
  });
});

describe('global publication acquisition transport', () => {
  it('uses verified actor, bounded CAS, reason and request id', async () => {
    const { controller, query } = fixture();
    await controller.setAcquisition(request(), {
      enabled: true,
      expectedVersion: 0,
      reason: ' Explicit enable ',
    });
    expect(query).toHaveBeenLastCalledWith(
      'SELECT admin_publication_acquisition_write($1,$2,$3,$4,$5) AS result',
      [ID, true, 0, 'Explicit enable', 'request-1'],
    );
  });
  it.each([
    { enabled: true, expectedVersion: 0, reason: '' },
    { enabled: 'true', expectedVersion: 0, reason: 'Enable' },
    { enabled: true, expectedVersion: 2147483647, reason: 'Enable' },
    { enabled: true, expectedVersion: 0, reason: 'Enable', actorId: ID },
  ])('rejects malformed settings %j', async (body) => {
    const { controller, query } = fixture();
    await expect(controller.setAcquisition(request(), body)).rejects.toMatchObject({ status: 400 });
    expect(query).not.toHaveBeenCalled();
  });
});

describe('administer publication cards independently from private projects', () => {
  const publication = '10000000-0000-4000-8000-000000000002';
  const revision = '10000000-0000-4000-8000-000000000003';
  const command = {
    expectedRevisionId: revision,
    expectedModerationVersion: 3,
    reason: ' Неверное описание ',
  };
  const metadata = { title: 'Маяк', description: 'Схема', tags: ['свет'], license: 'reserved' };
  it('binds query, visibility filter, and pagination to the verified administrator', async () => {
    const { controller, query } = fixture();
    for (const filter of ['all', 'visible', 'hidden', 'unavailable', 'removed']) {
      await controller.list(request(), '50', '10', '  Дата  ', filter);
      expect(query).toHaveBeenLastCalledWith(
        expect.stringContaining('public.admin_publications_filtered('),
        [ID, 50, 10, 'Дата', filter],
      );
    }
    await controller.list(request(), undefined, undefined, 'Автор');
    expect(query).toHaveBeenLastCalledWith(expect.any(String), [ID, 0, 25, 'Автор', 'all']);
    await controller.list(request(), undefined, undefined, undefined, 'hidden');
    expect(query).toHaveBeenLastCalledWith(expect.any(String), [ID, 0, 25, '', 'hidden']);
    await expect(controller.list(request(), '0', '20', 'x'.repeat(121))).rejects.toMatchObject({
      status: 400,
    });
    await expect(controller.list(request(), '0', '20', '', 'unknown')).rejects.toMatchObject({
      status: 400,
    });
    expect(query).toHaveBeenCalledTimes(7);
  });

  it('audits a card change or removal with exact revision, moderation version, server request and reason', async () => {
    const { controller, query } = fixture();
    query.mockResolvedValueOnce({ rows: [{ result: { revisionId: revision } }] });
    expect(await controller.card(request(), publication, { ...command, ...metadata })).toEqual({
      revisionId: revision,
    });
    expect(query).toHaveBeenLastCalledWith(
      expect.stringContaining('public.project_publication_card_edit('),
      [
        ID,
        publication,
        revision,
        3,
        JSON.stringify(metadata),
        true,
        'Неверное описание',
        'request-1',
      ],
    );
    query.mockResolvedValueOnce({ rows: [{ result: { removed: true } }] });
    expect(await controller.remove(request(), publication, command)).toEqual({ removed: true });
    expect(query).toHaveBeenLastCalledWith(
      expect.stringContaining('public.admin_publication_remove('),
      [ID, publication, revision, 3, 'Неверное описание', 'request-1'],
    );
  });
  it.each([
    { reason: '' },
    { reason: 'x'.repeat(501) },
    { expectedRevisionId: 'invalid' },
    { expectedModerationVersion: -1 },
    { expectedModerationVersion: '0' },
    { actor: publication },
    { admin: true },
  ])('rejects invalid admin input %j before SQL', async (change) => {
    const { controller, query } = fixture();
    await expect(
      controller.card(request(), publication, { ...metadata, ...command, ...change }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      controller.remove(request(), publication, { ...command, ...change }),
    ).rejects.toMatchObject({ status: 400 });
    expect(query).not.toHaveBeenCalled();
  });
  it('records card edits and removal without a manual reason', async () => {
    const { controller, query } = fixture();
    const version = { expectedRevisionId: revision, expectedModerationVersion: 3 };
    await controller.card(request(), publication, { ...version, ...metadata });
    expect(query).toHaveBeenLastCalledWith(
      expect.stringContaining('public.project_publication_card_edit('),
      [
        ID,
        publication,
        revision,
        3,
        JSON.stringify(metadata),
        true,
        'Карточка публикации изменена администратором',
        'request-1',
      ],
    );
    await controller.remove(request(), publication, version);
    expect(query).toHaveBeenLastCalledWith(
      expect.stringContaining('public.admin_publication_remove('),
      [ID, publication, revision, 3, 'Публикация удалена администратором', 'request-1'],
    );
  });
  it('still requires a strict action-specific body', async () => {
    const { controller, query } = fixture();
    await expect(
      controller.remove(request(), publication, { ...command, ...metadata }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(controller.card(request(), publication, command)).rejects.toMatchObject({
      status: 400,
    });
    expect(query).not.toHaveBeenCalled();
  });
  it.each([
    ['40001', 409],
    ['42501', 403],
    ['22023', 400],
    [null, 404],
  ] as const)('maps %s without disclosure', async (code, status) => {
    const { controller, query } = fixture();
    if (code === null) query.mockResolvedValue({ rows: [{ result: null }] });
    else query.mockRejectedValue({ code, message: 'private sql' });
    for (const action of [
      () => controller.card(request(), publication, { ...metadata, ...command }),
      () => controller.remove(request(), publication, command),
    ]) {
      await expect(action()).rejects.toMatchObject({
        status,
        message: expect.not.stringContaining('private sql'),
      });
    }
  });
});

describe('publication comment moderation audit', () => {
  const account = request({ [SESSION_COOKIE]: 'valid-admin' });
  function commentsFixture() {
    const { query, resolve } = fixture();
    const comments = new PublicationCommentsController(
      { query } as unknown as pg.Pool,
      { resolve } as unknown as ActiveContextUseCase,
      {} as SeatContextUseCase,
    );
    return { comments, query };
  }

  it.each([
    ['hide', { commentId: ID }, 'Комментарий скрыт администратором'],
    ['restore', { commentId: ID }, 'Комментарий восстановлен администратором'],
    ['resolve', { commentId: ID }, 'Жалобы на комментарий рассмотрены'],
    ['settings', { enabled: true }, 'Комментарии разрешены'],
    ['settings', { enabled: false }, 'Комментарии запрещены'],
    ['hide', { commentId: ID, reason: 'Проверено' }, 'Проверено'],
  ] as const)(
    'records %s with a server description or the supplied explanation',
    async (action, input, reason) => {
      const { comments, query } = commentsFixture();
      await comments.adminWrite(account, ID, { action, ...input, expectedVersion: 5 });
      expect(query).toHaveBeenCalledWith(
        expect.stringContaining('public.admin_publication_comment_write('),
        [ID, expect.any(String), ID, action, expect.any(String), 'request-1'],
      );
      expect(JSON.parse(query.mock.calls[0]![1][4])).toEqual({
        ...input,
        expectedVersion: 5,
        reason,
      });
    },
  );

  it.each([null, ' ', 1, 'x'.repeat(501), 'invalid\0text'])(
    'rejects invalid supplied reasons %j',
    async (reason) => {
      const { comments, query } = commentsFixture();
      await expect(
        comments.adminWrite(account, ID, {
          action: 'hide',
          commentId: ID,
          expectedVersion: 5,
          reason,
        }),
      ).rejects.toMatchObject({ status: 400 });
      expect(query).not.toHaveBeenCalled();
    },
  );

  it('keeps the complaint mandatory for users and the version mandatory for moderators', async () => {
    const { comments, query } = commentsFixture();
    await expect(
      comments.write(account, ID, { action: 'report', commentId: ID }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      comments.adminWrite(account, ID, { action: 'hide', commentId: ID }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      comments.adminWrite(account, ID, { action: 'report', commentId: ID, expectedVersion: 0 }),
    ).rejects.toMatchObject({ status: 400 });
    expect(query).not.toHaveBeenCalled();
  });
});
