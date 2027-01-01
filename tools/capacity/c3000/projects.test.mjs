import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { CAPACITY_ASSET, CAPACITY_PNG } from '../../../tests/capacity/documents.ts';
import {
  createEmptyThreeDDocument,
  parseThreeDDocument,
} from '../../../contexts/three-d/domain/document.ts';
import { createProject, projects } from './projects.mjs';

function actor(module, fixture = {}) {
  const id = randomUUID();
  const project = { id, moduleKey: module, status: 'active' };
  const draft = {
    projectId: id,
    revision: 1,
    document:
      module === 'three-d' ? createEmptyThreeDDocument() : { studioDrive: { active: true } },
  };
  const calls = [];
  let previous;
  let token = 0;
  async function request(op, path, { method = 'GET', body, headers, binary } = {}) {
    calls.push(op);
    if (path === '/api/projects') {
      assert.equal(method, 'POST');
      assert.ok(headers['idempotency-key']);
      assert.equal(body.module, module);
      Object.assign(project, body);
      return { created: true, project };
    }
    const base = '/api/projects/' + id;
    if (path === base) return structuredClone({ project, draft });
    if (path === base + '/checkpoints') {
      assert.equal(method, 'POST');
      return { version: { projectId: id, id: randomUUID() } };
    }
    if (path === base + '/blocks/runtime-session') {
      assert.equal(method, 'POST');
      token++;
      return {
        runtimeToken: String(token),
        draftRevision: draft.revision,
        expiresAt: Math.floor(Date.now() / 1000) + (token === 1 ? 15 : 600),
      };
    }
    const runtime = '/api/blocks/runtime/projects/' + id;
    if (module === 'blocks') {
      assert.equal(headers.authorization, 'Bearer ' + token);
      if (path === runtime + '/assets/' + CAPACITY_ASSET.assetId + '.png') {
        if (method === 'PUT') {
          assert.equal(headers['content-type'], 'image/png');
          assert.deepEqual(body, CAPACITY_PNG);
          return { status: 'ok', asset: CAPACITY_ASSET };
        }
        assert.equal(binary, true);
        return CAPACITY_PNG;
      }
      assert.equal(headers['content-type'], 'application/vnd.asa.blocks-draft+json');
    }
    assert.equal(method, 'PUT');
    assert.equal(path, (module === 'blocks' ? runtime : base) + '/draft');
    assert.match(body.mutationId, /^[-a-f0-9]{36}$/);
    if (previous?.mutationId === body.mutationId) assert.deepEqual(body, previous);
    else {
      assert.equal(body.baseRevision, draft.revision);
      previous = structuredClone(body);
      draft.revision++;
      draft.document = structuredClone(body.document);
      if (module === 'three-d') {
        const parsed = parseThreeDDocument(draft.document);
        assert.equal(parsed.ok, true);
        draft.document = parsed.value;
      }
    }
    return module === 'blocks'
      ? { status: 'ok', revision: draft.revision }
      : { draft: structuredClone(draft), result: { solved: true } };
  }
  return { module, fixture, request, project, draft, calls, id: 21 };
}

for (const module of ['blocks', 'electronics', 'three-d', 'robotics']) {
  test(module + ' saves, replays a receipt, verifies both revisions and reopens', async () => {
    const ctx = actor(module, { replay: true, checkpoint: true, editorScale: 3 });
    const job = await projects(ctx);
    await job.tick(0);
    const first = ctx.draft.document;
    await job.tick(1);
    await job.finish();
    assert.equal(ctx.draft.revision, 3);
    assert.notDeepEqual(first, ctx.draft.document);
    assert.equal(ctx.calls.at(-2), 'checkpoint.project');
    assert.equal(ctx.calls.at(-1), 'read.project');
    if (module === 'blocks') {
      assert.equal(ctx.calls.filter((op) => op === 'read.scratch-session').length, 2);
      assert.equal(ctx.calls.filter((op) => op === 'read.scratch-asset').length, 1);
    }
    if (module === 'electronics') assert.equal(first.connections.length, 15);
  });
}

test('existing fixture requires a matching synthetic title even on a readable project', async () => {
  const ctx = actor('three-d');
  ctx.fixture.projectId = await createProject(ctx);
  const job = await projects(ctx);
  await job.tick(0);
  assert.equal(ctx.calls.filter((op) => op === 'write.project-create').length, 1);
  ctx.project.title = 'other work';
  await assert.rejects(projects(ctx), /project-identity/);
});

test('rejects a stale read even when the save response was successful', async () => {
  const ctx = actor('blocks');
  const job = await projects(ctx);
  await job.tick(0);
  ctx.draft.document.projectJson = null;
  await assert.rejects(job.finish(), /project-roundtrip/);
});

test('rejects oversized editor workloads before creating a project', async () => {
  const ctx = actor('electronics', { editorScale: 61 });
  await assert.rejects(projects(ctx), /editor-scale/);
  assert.deepEqual(ctx.calls, []);
});
