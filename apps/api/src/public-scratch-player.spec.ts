import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { BlocksBlobStorePort, BlocksBlobReadable } from './blocks-asset-storage.js';
import { describe, it, expect, vi } from 'vitest';
import type pg from 'pg';
import {
  PublicScratchPlayerService,
  publicScratchDocument,
  studentScratchDocument,
} from './public-scratch-player.js';
import { BlocksRuntimeCapabilityService } from './blocks-runtime-capability.js';
import { publicScratchFixture } from './testing/fixtures/public-scratch';
const ORIGIN = 'http://127.0.0.1:4612';
const env = {
  ASA_BLOCKS_RUNTIME_ORIGIN: ORIGIN,
  ASA_BLOCKS_RUNTIME_SIGNING_KEY: '0123456789abcdef'.repeat(4),
};
function fixture() {
  const input = publicScratchFixture();
  let visible = true;
  const query = vi.fn(async (sql: string, args: string[]) => ({
    rows: !visible
      ? []
      : sql.includes('player_source')
        ? [{ document_json: input.document }]
        : args[2] === input.ref.assetId && args[3] === input.ref.dataFormat
          ? [
              {
                tenant_id: randomUUID(),
                asset_id: input.ref.assetId,
                data_format: 'svg',
                sha256: input.ref.sha256,
                size_bytes: String(input.bytes.length),
              },
            ]
          : [],
  }));
  const open = vi.fn<BlocksBlobStorePort['open']>(async () =>
    (async function* () {
      yield input.bytes;
    })(),
  );
  let now = 1000000;
  const service = new PublicScratchPlayerService({ query } as unknown as pg.Pool, env, {
    blobs: { open } as never,
    now: () => now,
  });
  const binding = { publicationId: randomUUID(), revisionId: randomUUID() };
  return {
    input,
    query,
    open,
    service,
    binding,
    hide: () => {
      visible = false;
    },
    expire: () => {
      now += 601000;
    },
  };
}
describe('public Scratch player authority', () => {
  it('projects a richer publication DTO to only public capability bindings', async () => {
    const f = fixture();
    const publication = {
      ...f.binding,
      title: 'Published Scratch',
      projectId: randomUUID(),
      tenantId: randomUUID(),
    };
    const bootstrap = await f.service.issue(publication);
    const { decodeJwt } = await import('jose');
    const payload = decodeJwt(bootstrap.runtimeToken);
    expect(Object.keys(payload).sort()).toEqual(
      [
        'iss',
        'aud',
        'iat',
        'nbf',
        'exp',
        'jti',
        'publicationId',
        'revisionId',
        'mode',
        'runtimeOrigin',
      ].sort(),
    );
    const asset = await f.service.asset(
      f.binding,
      bootstrap.runtimeToken,
      ORIGIN,
      f.input.ref.assetId,
      'svg',
    );
    try {
      for await (const bytes of asset.body) expect(bytes).toEqual(f.input.bytes);
    } finally {
      asset.release();
    }
  });

  it('cancels unresolved object opens and admits fresh work after client abort', async () => {
    const f = fixture();
    const grant = await f.service.issue(f.binding);
    const clients = Array.from({ length: 4 }, () => new AbortController());
    let cancelled = 0;
    f.open.mockImplementation(
      async (_input, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => {
              cancelled++;
              reject(new Error('SDK aborted'));
            },
            { once: true },
          );
        }),
    );
    const settled = Promise.allSettled(
      clients.map((c) =>
        f.service.asset(
          f.binding,
          grant.runtimeToken,
          ORIGIN,
          f.input.ref.assetId,
          'svg',
          c.signal,
        ),
      ),
    );
    await vi.waitFor(() => expect(f.open).toHaveBeenCalledTimes(4));
    clients.forEach((c) => c.abort());
    expect((await settled).every((r) => r.status === 'rejected')).toBe(true);
    expect(cancelled).toBe(4);
    f.open.mockImplementation(async () => Readable.from([f.input.bytes]));
    const fresh = await f.service.asset(
      f.binding,
      grant.runtimeToken,
      ORIGIN,
      f.input.ref.assetId,
      'svg',
    );
    try {
      for await (const bytes of fresh.body) expect(bytes).toEqual(f.input.bytes);
    } finally {
      fresh.release();
    }
  });
  it('bounds hung object opening, aborts SDK signals, closes late bodies and frees admission', async () => {
    const f = fixture();
    const grant = await f.service.issue(f.binding);
    const late: { resolve: (body: BlocksBlobReadable | null) => void; signal: AbortSignal }[] = [];
    f.open.mockImplementation(
      async (_input, options) =>
        new Promise((resolve) => late.push({ resolve, signal: options!.signal! })),
    );
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const settled = Promise.allSettled(
        Array.from({ length: 4 }, () =>
          f.service.asset(f.binding, grant.runtimeToken, ORIGIN, f.input.ref.assetId, 'svg'),
        ),
      );
      await vi.waitFor(() => expect(late).toHaveLength(4));
      await vi.advanceTimersByTimeAsync(30001);
      expect((await settled).every((r) => r.status === 'rejected')).toBe(true);
      expect(late.every((r) => r.signal.aborted)).toBe(true);
      const bodies = late.map(() => Readable.from([f.input.bytes]));
      late.forEach((r, i) => r.resolve(bodies[i]!));
      await Promise.resolve();
      await Promise.resolve();
      expect(bodies.every((b) => b.destroyed)).toBe(true);
      f.open.mockImplementation(async () => Readable.from([f.input.bytes]));
      const fresh = await f.service.asset(
        f.binding,
        grant.runtimeToken,
        ORIGIN,
        f.input.ref.assetId,
        'svg',
      );
      try {
        for await (const bytes of fresh.body) expect(bytes).toEqual(f.input.bytes);
      } finally {
        fresh.release();
      }
    } finally {
      vi.useRealTimers();
    }
  });
  it('queues fifteen pupils with four parallel assets each and drains with bounded work', async () => {
    const f = fixture();
    const b = await f.service.issue(f.binding);
    let active = 0,
      peak = 0;
    f.open.mockImplementation(async () =>
      (async function* () {
        active++;
        peak = Math.max(peak, active);
        try {
          await new Promise((resolve) => setTimeout(resolve, 2));
          yield f.input.bytes;
        } finally {
          active--;
        }
      })(),
    );
    await Promise.all(
      Array.from({ length: 60 }, async () => {
        const item = await f.service.asset(
          f.binding,
          b.runtimeToken,
          ORIGIN,
          f.input.ref.assetId,
          'svg',
        );
        try {
          for await (const chunk of item.body) expect(chunk).toEqual(f.input.bytes);
        } finally {
          item.release();
        }
      }),
    );
    expect(peak).toBeLessThanOrEqual(4);
    expect(peak).toBeGreaterThan(1);
    expect(f.open).toHaveBeenCalledTimes(60);
  });
  it('aborts a waiting request and releases never-consumed output on client close without leaking a slot', async () => {
    const f = fixture();
    const b = await f.service.issue(f.binding);
    const clients = Array.from({ length: 4 }, () => new AbortController());
    const held = await Promise.all(
      clients.map((client) =>
        f.service.asset(
          f.binding,
          b.runtimeToken,
          ORIGIN,
          f.input.ref.assetId,
          'svg',
          client.signal,
        ),
      ),
    );
    const controller = new AbortController();
    const pending = f.service.asset(
      f.binding,
      b.runtimeToken,
      ORIGIN,
      f.input.ref.assetId,
      'svg',
      controller.signal,
    );
    const rejected = expect(pending).rejects.toMatchObject({ status: 503 });
    controller.abort();
    await rejected;
    clients.forEach((client) => client.abort());
    expect((await f.service.issue(f.binding)).projectJson).toEqual(f.input.document.projectJson);
    held.forEach((item) => {
      item.release();
      item.release();
    });
  });
  it('times out the bounded FIFO, then expires never-consumed outputs and admits new work', async () => {
    const f = fixture();
    const b = await f.service.issue(f.binding);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const held = await Promise.all(
        Array.from({ length: 4 }, () =>
          f.service.asset(f.binding, b.runtimeToken, ORIGIN, f.input.ref.assetId, 'svg'),
        ),
      );
      const rejected = expect(
        f.service.asset(f.binding, b.runtimeToken, ORIGIN, f.input.ref.assetId, 'svg'),
      ).rejects.toMatchObject({ status: 503 });
      // JWT verification is asynchronous: advance only after the FIFO deadline is actually armed.
      await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(4));
      await vi.advanceTimersByTimeAsync(5001);
      await rejected;
      await vi.advanceTimersByTimeAsync(30000);
      expect((await f.service.issue(f.binding)).projectJson).toEqual(f.input.document.projectJson);
      held.forEach((item) => item.release());
    } finally {
      vi.useRealTimers();
    }
  });
  it('never returns bytes when the object body has incorrect size or digest', async () => {
    const f = fixture();
    const b = await f.service.issue(f.binding);
    for (const bad of [Buffer.from('short'), Buffer.alloc(f.input.bytes.length, 0)]) {
      f.open.mockImplementation(async () =>
        (async function* () {
          yield bad;
        })(),
      );
      await expect(
        f.service.asset(f.binding, b.runtimeToken, ORIGIN, f.input.ref.assetId, 'svg'),
      ).rejects.toMatchObject({ status: 503 });
    }
    f.open.mockImplementation(async () =>
      (async function* () {
        yield Buffer.concat([f.input.bytes, Buffer.from('overflow')]);
      })(),
    );
    await expect(
      f.service.asset(f.binding, b.runtimeToken, ORIGIN, f.input.ref.assetId, 'svg'),
    ).rejects.toBeTruthy();
  });
  it('issues only public claims and independently validates real canonical Scratch structure', async () => {
    const f = fixture();
    const bootstrap = await f.service.issue(f.binding);
    expect(bootstrap.projectJson).toEqual(f.input.document.projectJson);
    const payload = JSON.parse(
      Buffer.from(bootstrap.runtimeToken.split('.')[1]!, 'base64url').toString(),
    );
    expect(payload).toMatchObject({
      ...f.binding,
      mode: 'public-player',
      aud: 'asa-public-scratch-player',
    });
    for (const key of ['tenantId', 'principalId', 'projectId', 'versionId', 'sub', 'permissions'])
      expect(payload).not.toHaveProperty(key);
    expect(bootstrap).not.toHaveProperty('objectKey');
    expect((await f.service.verify(f.binding, bootstrap.runtimeToken, ORIGIN)).jti).toBeTruthy();
  });
  it('rechecks visibility before cached bootstrap and asset bytes', async () => {
    const f = fixture();
    const b = await f.service.issue(f.binding);
    f.hide();
    await expect(f.service.issue(f.binding)).rejects.toMatchObject({ status: 404 });
    await expect(
      f.service.asset(f.binding, b.runtimeToken, ORIGIN, f.input.ref.assetId, 'svg'),
    ).rejects.toMatchObject({ status: 404 });
    expect(f.open).not.toHaveBeenCalled();
  });
  it('streams only an exact authorized asset without exposing storage identity', async () => {
    const f = fixture();
    const b = await f.service.issue(f.binding);
    const asset = await f.service.asset(
      f.binding,
      b.runtimeToken,
      ORIGIN,
      f.input.ref.assetId,
      'svg',
    );
    const buffers = [];
    for await (const bytes of asset.body) buffers.push(bytes);
    asset.release();
    expect(Buffer.concat(buffers)).toEqual(f.input.bytes);
    expect(asset).not.toHaveProperty('tenant_id');
    await expect(
      f.service.asset(f.binding, b.runtimeToken, ORIGIN, f.input.ref.assetId, 'png'),
    ).rejects.toMatchObject({ status: 404 });
  });
  it('rejects cross publication/revision/origin, tampering and expiry', async () => {
    const f = fixture();
    const b = await f.service.issue(f.binding);
    await expect(
      f.service.verify({ ...f.binding, revisionId: randomUUID() }, b.runtimeToken, ORIGIN),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      f.service.verify({ ...f.binding, publicationId: randomUUID() }, b.runtimeToken, ORIGIN),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      f.service.verify(f.binding, b.runtimeToken, 'http://evil.test'),
    ).rejects.toMatchObject({ status: 404 });
    await expect(f.service.verify(f.binding, b.runtimeToken + 'x', ORIGIN)).rejects.toMatchObject({
      status: 404,
    });
    f.expire();
    await expect(f.service.verify(f.binding, b.runtimeToken, ORIGIN)).rejects.toMatchObject({
      status: 404,
    });
  });
  it('does not accept editor capabilities and public capabilities cannot authorize editor writes', async () => {
    const f = fixture();
    const b = await f.service.issue(f.binding);
    const editor = new BlocksRuntimeCapabilityService({
      key: Buffer.from(env.ASA_BLOCKS_RUNTIME_SIGNING_KEY, 'hex'),
      runtimeOrigin: ORIGIN,
      authority: { allows: async () => true },
    });
    const binding = {
      tenantId: randomUUID(),
      principalId: randomUUID(),
      projectId: randomUUID(),
      versionId: null,
      mode: 'editor' as const,
    };
    const issued = await editor.issue(binding);
    if (!issued.ok) throw Error();
    await expect(f.service.verify(f.binding, issued.value.token, ORIGIN)).rejects.toMatchObject({
      status: 404,
    });
    for (const permission of [
      'asset:write',
      'draft:write',
      'snapshot:write',
      'asset:read',
    ] as const)
      expect(
        await editor.verify({ token: b.runtimeToken, origin: ORIGIN, binding, permission }),
      ).toMatchObject({ ok: false });
  });
  it.each([false, true])(
    'pins private CRM assets to the subject and selected Scratch revision (saved=%s)',
    async (saved) => {
      const f = fixture(),
        scope = {
          actor: randomUUID(),
          kind: 'account' as const,
          target: randomUUID(),
          classroom: null,
          project: randomUUID(),
          version: saved ? randomUUID() : null,
          revision: 7,
        };
      const binding = { publicationId: scope.project, revisionId: scope.version ?? scope.project };
      let allowed = true;
      const query = vi.fn(async (sql: string, params: unknown[]) => {
        expect(sql).toContain('crm_scratch_asset');
        expect(params).toEqual([
          scope.actor,
          scope.kind,
          scope.target,
          null,
          scope.project,
          scope.version,
          7,
          f.input.ref.assetId,
          'svg',
        ]);
        return {
          rows: allowed
            ? [
                {
                  tenant_id: randomUUID(),
                  asset_id: f.input.ref.assetId,
                  data_format: 'svg',
                  sha256: f.input.ref.sha256,
                  size_bytes: String(f.input.bytes.length),
                },
              ]
            : [],
        };
      });
      const service = new PublicScratchPlayerService({ query } as unknown as pg.Pool, env, {
        blobs: { open: f.open },
        now: () => 1000000,
      });
      const bootstrap = await service.issueCrmReview(scope, f.input.document);
      expect(bootstrap).toMatchObject({ ...binding, sourceRevision: 7 });
      await expect(service.verify(binding, bootstrap.runtimeToken, ORIGIN)).rejects.toMatchObject({
        status: 404,
      });
      const read = (revisionId = binding.revisionId, origin = ORIGIN) =>
        service.asset(
          { ...binding, revisionId },
          bootstrap.runtimeToken,
          origin,
          f.input.ref.assetId,
          'svg',
        );
      await expect(read(randomUUID())).rejects.toMatchObject({ status: 404 });
      await expect(read(undefined, 'https://other.invalid')).rejects.toMatchObject({ status: 404 });
      expect(query).not.toHaveBeenCalled();
      const asset = await read();
      try {
        for await (const part of asset.body) expect(part).toEqual(f.input.bytes);
      } finally {
        asset.release();
      }
      allowed = false;
      await expect(read()).rejects.toMatchObject({ status: 404 });
      expect(f.open).toHaveBeenCalledTimes(1);
    },
  );

  it('binds private review JWS to its pending role, exact source and asset without any public/editor authority', async () => {
    const f = fixture();
    const requestId = randomUUID();
    const reviewer = { role: 'teacher' as const, actor: randomUUID(), classroomId: randomUUID() };
    const roleArgs = [reviewer.actor, reviewer.role, reviewer.classroomId, requestId];
    const binding = { publicationId: requestId, revisionId: requestId };
    let pending = true;
    const query = vi.fn(async (sql: string, values: unknown[]) => {
      if (!pending) return { rows: [] };
      if (
        sql.includes('student_scratch_source') &&
        JSON.stringify(values) === JSON.stringify(roleArgs)
      )
        return { rows: [{ document_json: f.input.document, source_revision: 7 }] };
      if (
        sql.includes('student_scratch_asset') &&
        JSON.stringify(values) === JSON.stringify([...roleArgs, 7, f.input.ref.assetId, 'svg'])
      )
        return {
          rows: [
            {
              tenant_id: randomUUID(),
              asset_id: f.input.ref.assetId,
              data_format: 'svg',
              sha256: f.input.ref.sha256,
              size_bytes: String(f.input.bytes.length),
            },
          ],
        };
      return { rows: [] };
    });
    const service = new PublicScratchPlayerService({ query } as unknown as pg.Pool, env, {
      blobs: { open: f.open },
      now: () => 1000000,
    });
    const bootstrap = await service.issueStudentReview(reviewer, requestId);
    expect(bootstrap).toMatchObject({ reviewRequestId: requestId, sourceRevision: 7 });
    expect(bootstrap.runtimeToken.split('.')).toHaveLength(3);
    const { decodeJwt, decodeProtectedHeader } = await import('jose');
    expect(decodeProtectedHeader(bootstrap.runtimeToken).typ).toBe(
      'asa-student-scratch-review+jwt',
    );
    expect(decodeJwt(bootstrap.runtimeToken)).toMatchObject({
      mode: 'student-review-player',
      aud: 'asa-student-scratch-review',
      reviewer: reviewer.actor,
      role: reviewer.role,
      requestId,
      sourceRevision: 7,
    });
    await expect(service.verify(binding, bootstrap.runtimeToken, ORIGIN)).rejects.toMatchObject({
      status: 404,
    });
    const editor = new BlocksRuntimeCapabilityService({
      key: Buffer.from(env.ASA_BLOCKS_RUNTIME_SIGNING_KEY, 'hex'),
      runtimeOrigin: ORIGIN,
      authority: { allows: async () => true },
    });
    expect(
      await editor.verify({
        token: bootstrap.runtimeToken,
        origin: ORIGIN,
        binding: {
          tenantId: randomUUID(),
          principalId: reviewer.actor,
          projectId: requestId,
          versionId: null,
          mode: 'editor',
        },
        permission: 'draft:write',
      }),
    ).toMatchObject({ ok: false });
    await expect(
      service.asset(
        { ...binding, revisionId: randomUUID() },
        bootstrap.runtimeToken,
        ORIGIN,
        f.input.ref.assetId,
        'svg',
      ),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.asset(binding, bootstrap.runtimeToken, ORIGIN, 'f'.repeat(32), 'svg'),
    ).rejects.toMatchObject({ status: 404 });
    const asset = await service.asset(
      binding,
      bootstrap.runtimeToken,
      ORIGIN,
      f.input.ref.assetId,
      'svg',
    );
    try {
      for await (const bytes of asset.body) expect(bytes).toEqual(f.input.bytes);
    } finally {
      asset.release();
    }
    pending = false;
    await expect(
      service.asset(binding, bootstrap.runtimeToken, ORIGIN, f.input.ref.assetId, 'svg'),
    ).rejects.toMatchObject({ status: 404 });
    expect(f.open).toHaveBeenCalledTimes(1);
  });

  it('preserves official builtins and rejects custom URL extensions, extension metadata and oversize JSON', async () => {
    const f = publicScratchFixture();
    for (const extension of ['https://evil.test/extension.js', 'custom-extension']) {
      const d = structuredClone(f.document);
      (d.projectJson.extensions as unknown[]).push(extension);
      await expect(publicScratchDocument(d)).rejects.toBeTruthy();
    }
    // The VM can infer an extension from opcode families even when extensions[] is empty.
    for (const opcode of ['https://evil.test/extension.js_run', 'customextension_run']) {
      const hidden = structuredClone(f.document);
      hidden.projectJson.targets[0]!.blocks.start.opcode = opcode;
      expect(hidden.projectJson.extensions).toEqual([]);
      await expect(publicScratchDocument(hidden)).rejects.toBeTruthy();
    }
    const native = structuredClone(f.document);
    (native.projectJson.extensions as unknown[]).push('microbit', 'videoSensing', 'translate');
    expect((await publicScratchDocument(native)).projectJson!.extensions).toEqual([
      'microbit',
      'videoSensing',
      'translate',
    ]);
    const d = structuredClone(f.document);
    Object.assign(d.projectJson, { extensionURLs: { pen: 'https://evil.test' } });
    await expect(publicScratchDocument(d)).rejects.toBeTruthy();
    await expect(
      publicScratchDocument({ ...f.document, unknown: 'x'.repeat(5 * 1024 * 1024) }),
    ).rejects.toBeTruthy();
    await expect(publicScratchDocument({ ...f.document, assets: [] })).rejects.toBeTruthy();
  });

  it('removes private Scratch metadata but retains native program, sprites, monitors and sound inputs', async () => {
    const fixture = publicScratchFixture();
    const privateLink = 'https://classroom.test/private/source-note';
    const original = fixture.document.projectJson;
    const stage = original.targets[0]!;
    const audio = {
      assetId: '1'.repeat(32),
      dataFormat: 'wav',
      sha256: '2'.repeat(64),
      sizeBytes: 48,
    };
    const sound = {
      name: 'Play tone',
      assetId: audio.assetId,
      dataFormat: 'wav',
      md5ext: audio.assetId + '.wav',
      format: '',
      rate: 8000,
      sampleCount: 2,
    };
    const sprite = {
      ...stage,
      isStage: false,
      name: 'Native sprite',
      layerOrder: 1,
      visible: true,
      x: 12,
      y: -24,
      direction: 90,
      size: 100,
      draggable: false,
      rotationStyle: 'all around',
      tempo: { href: privateLink },
      blocks: {},
      sounds: [{ ...sound, privateOwnerNote: privateLink }],
      costumes: stage.costumes.map((costume) => ({ ...costume, asset: { url: privateLink } })),
      privateShare: privateLink,
    };
    const dirty = {
      ...fixture.document,
      assets: [fixture.ref, audio],
      projectJson: {
        ...original,
        meta: { ...original.meta, origin: privateLink, agent: privateLink },
        targets: [{ ...stage, privateTeacherHint: privateLink }, sprite],
        monitors: original.monitors.map((monitor) => ({
          ...monitor,
          privateMonitorSource: privateLink,
        })),
        ignoredSourceLink: privateLink,
      },
    };
    expect(JSON.stringify(await publicScratchDocument(dirty))).toContain(privateLink);
    const projected = await studentScratchDocument(dirty);
    expect(JSON.stringify(projected)).not.toContain(privateLink);
    expect(projected.projectJson?.['meta']).toEqual({ semver: '3.0.0' });
    expect(projected.projectJson?.['targets']).toMatchObject([
      { blocks: stage.blocks, variables: stage.variables },
      { name: 'Native sprite', x: 12, y: -24, costumes: stage.costumes, sounds: [sound] },
    ]);
    expect(projected.projectJson?.['monitors']).toEqual(original.monitors);
    expect(projected.assets).toEqual(expect.arrayContaining([fixture.ref, audio]));
    expect(await studentScratchDocument(projected)).toEqual(projected);
    expect(dirty.projectJson.meta.origin).toBe(privateLink);
  });

  it('retains native procedure arguments and scalar values while dropping nested metadata', async () => {
    const { document } = publicScratchFixture();
    const stage = document.projectJson.targets[0]!;
    const privateLink = 'https://classroom.test/private/nested-metadata';
    const privateData = { provenance: [privateLink] };
    const argument = 'author-visible built-in argument';
    const procedure = {
      tagName: 'mutation',
      children: [],
      proccode: 'update %s',
      argumentids: '["word"]',
      argumentnames: '["word"]',
      argumentdefaults: JSON.stringify([argument]),
      warp: 'true',
      hasnext: 'false',
    };
    const call = {
      tagName: 'mutation',
      children: [],
      proccode: procedure.proccode,
      argumentids: procedure.argumentids,
      warp: 'true',
    };
    const counter = document.projectJson.monitors[0]!;
    const listMonitor = {
      id: 'notes',
      mode: 'list',
      opcode: 'data_listcontents',
      params: { LIST: 'Notes' },
      value: [argument, false, 12],
    };
    stage.blocks.start.next = 'call';
    const dirty = {
      ...document,
      projectJson: {
        ...document.projectJson,
        targets: [
          {
            ...stage,
            textToSpeechLanguage: privateData,
            rotationStyle: privateData,
            lists: { notes: ['Notes', listMonitor.value] },
            blocks: {
              ...stage.blocks,
              definition: {
                opcode: 'procedures_definition',
                next: 'change',
                parent: null,
                inputs: { custom_block: [1, 'prototype'] },
                fields: {},
                topLevel: true,
              },
              prototype: {
                opcode: 'procedures_prototype',
                parent: 'definition',
                inputs: { word: [1, 'word'] },
                mutation: { ...procedure, children: [privateData], extensionState: privateData },
              },
              word: {
                opcode: 'argument_reporter_string_number',
                parent: 'prototype',
                fields: { VALUE: ['word', privateData] },
              },
              call: {
                opcode: 'procedures_call',
                parent: 'start',
                inputs: { word: [3, 'reporter', [10, argument], privateLink] },
                mutation: { ...call, privateState: privateData },
              },
              reporter: {
                opcode: 'data_variable',
                parent: 'call',
                fields: { VARIABLE: ['counter', 'counter', privateData] },
                mutation: { tagName: 'mutation', proccode: privateLink },
              },
              topLevelReporter: [12, 'counter', 'counter', 16, 20],
            },
          },
        ],
        monitors: [
          counter,
          {
            ...listMonitor,
            params: { ...listMonitor.params, raw: privateData },
            value: [...listMonitor.value, privateData, [privateLink]],
            x: privateData,
          },
        ],
      },
    };
    expect(JSON.stringify(await publicScratchDocument(dirty))).toContain(privateLink);
    const projected = await studentScratchDocument(dirty);
    expect(JSON.stringify(projected)).not.toContain(privateLink);
    expect(projected.projectJson?.['targets']).toMatchObject([
      {
        variables: stage.variables,
        lists: { notes: ['Notes', listMonitor.value] },
        blocks: {
          definition: { inputs: { custom_block: [1, 'prototype'] } },
          prototype: { mutation: procedure },
          word: { fields: { VALUE: ['word'] } },
          call: { mutation: call, inputs: { word: [3, 'reporter', [10, argument]] } },
          reporter: { fields: { VARIABLE: ['counter', 'counter'] } },
          topLevelReporter: [12, 'counter', 'counter', 16, 20],
        },
      },
    ]);
    expect(projected.projectJson?.['monitors']).toEqual([counter, listMonitor]);
    expect(await studentScratchDocument(projected)).toEqual(projected);

    // The VM parses this attribute as an array. An object in an active slot cannot be retained.
    dirty.projectJson.targets[0]!.blocks.prototype.mutation.argumentdefaults = JSON.stringify([
      privateData,
    ]);
    await expect(studentScratchDocument(dirty)).rejects.toMatchObject({ status: 422 });
  });
});
