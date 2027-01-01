import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { CAPACITY_ASSET, CAPACITY_PNG, edit } from '../../../tests/capacity/documents.ts';

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const title = (ctx) => `C3000 ${ctx.module} ${ctx.id}`;

export async function createProject(ctx) {
  const result = await ctx.request('write.project-create', '/api/projects', {
    method: 'POST',
    headers: { 'idempotency-key': randomUUID() },
    body: { module: ctx.module, scope: 'personal', title: title(ctx) },
    status: 201,
  });
  if (!result?.created || !UUID.test(result.project?.id)) throw Error('project-create');
  return result.project.id;
}

// Reuse the repository's fixtures. Add a source and close the resistor chain
// so Electronics actually performs circuit analysis on both save and reopen.
function circuit(value, scale) {
  const doc = edit('electronics', value);
  const resistor = doc.components[0];
  doc.components = Array.from({ length: 5 * scale }, (_, i) => ({
    ...resistor,
    id: 'r' + i,
    name: 'R' + i,
    position: { x: 100 + (i % 20) * 55, y: 100 + Math.floor(i / 20) * 80 },
  }));
  Object.assign(doc.components[0], {
    kind: 'source',
    electricalModelId: 'ideal-dc-source',
    modelProfileId: 'legacy-source',
    name: 'V1',
    value: 5,
  });
  doc.connections = doc.components.map(({ id }, i) => ({
    id: 'w' + i,
    from: { componentId: id, terminal: 'b' },
    to: { componentId: doc.components[(i + 1) % doc.components.length].id, terminal: 'a' },
  }));
  doc.viewport.x = 0;
  return doc;
}

function change(module, initial, nodeFactory, id, revision, scale) {
  const value = revision * 3000 + id;
  if (module === 'electronics') return circuit(value, scale);
  if (module === 'blocks') {
    const doc = edit('blocks', value);
    const stage = doc.projectJson.targets[0];
    for (let i = 1; i < scale; i++) stage.variables['v' + i] = ['v' + i, value + i];
    return doc;
  }
  if (module === 'three-d') {
    const nodes = Array.from({ length: scale }, (_, i) => {
      const node = nodeFactory('box', `cube-${id}-${i}`);
      node.transform.position.x = -88 + (i % 8) * 24 + (revision % 4);
      node.transform.position.z = -88 + Math.floor(i / 8) * 24;
      node.name = `Box ${value}.${i}`;
      return node;
    });
    return { ...initial, nodes };
  }
  if (module !== 'robotics' || !initial.studioDrive?.active) throw Error('project-template');
  const source = Array.from({ length: scale }, (_, i) => `step_${i} = ${value + i}`).join('\n');
  return {
    ...initial,
    title: `C3000 ${value}`,
    studioDrive: { ...initial.studioDrive, mode: 'python', pythonEdited: true, source },
  };
}

async function scratch(ctx, projectPath, projectId, initialRevision) {
  const runtime = '/api/blocks/runtime/projects/' + projectId;
  const assetPath = runtime + '/assets/' + CAPACITY_ASSET.assetId + '.png';
  let session;
  async function headers(revision) {
    if (!session || session.expiresAt * 1000 <= Date.now() + 30000) {
      session = await ctx.request('read.scratch-session', projectPath + '/blocks/runtime-session', {
        method: 'POST',
        body: {},
      });
      if (
        !session?.runtimeToken ||
        !Number.isSafeInteger(session.expiresAt) ||
        session.draftRevision !== revision
      )
        throw Error('scratch-session');
    }
    return { authorization: 'Bearer ' + session.runtimeToken };
  }
  const upload = await ctx.request('write.scratch-asset', assetPath, {
    method: 'PUT',
    headers: { ...(await headers(initialRevision)), 'content-type': 'image/png' },
    body: CAPACITY_PNG,
  });
  if (upload?.status !== 'ok' || upload.asset?.sha256 !== CAPACITY_ASSET.sha256)
    throw Error('scratch-upload');
  return {
    async save(body) {
      const response = await ctx.request('write.scratch-draft', runtime + '/draft', {
        method: 'PUT',
        headers: {
          ...(await headers(body.baseRevision)),
          'content-type': 'application/vnd.asa.blocks-draft+json',
        },
        body,
      });
      if (response?.status !== 'ok') throw Error('scratch-save');
      return response.revision;
    },
    async verify(revision) {
      const bytes = await ctx.request('read.scratch-asset', assetPath, {
        headers: await headers(revision),
        binary: true,
      });
      if (!CAPACITY_PNG.equals(bytes)) throw Error('scratch-asset-mismatch');
    },
  };
}

export async function projects(ctx) {
  const { request, fixture, module } = ctx;
  const scale = fixture.editorScale ?? 1;
  if (!Number.isInteger(scale) || scale < 1 || scale > 60) throw Error('editor-scale');
  const nodeFactory =
    module === 'three-d'
      ? (await import('../../../contexts/three-d/domain/document.ts')).createThreeDNode
      : null;
  const id = fixture.projectId ?? (await createProject(ctx));
  if (!UUID.test(id)) throw Error('project-id');
  const path = '/api/projects/' + id;
  async function open() {
    const { project, draft } = await request('read.project', path);
    if (
      project?.id !== id ||
      project.moduleKey !== module ||
      project.scope !== 'personal' ||
      project.title !== title(ctx) ||
      project.status !== 'active' ||
      draft?.projectId !== id ||
      !draft.document ||
      !Number.isSafeInteger(draft.revision) ||
      draft.revision < 0
    )
      throw Error('project-identity');
    return draft;
  }
  const initial = await open();
  const runtime = module === 'blocks' ? await scratch(ctx, path, id, initial.revision) : null;
  let revision = initial.revision;
  let expected;
  async function save(body) {
    if (runtime) return runtime.save(body);
    const { draft, result } = await request('write.project-draft', path + '/draft', {
      method: 'PUT',
      body,
    });
    if (draft?.projectId !== id) throw Error('project-save-identity');
    if (module === 'electronics' && result?.solved !== true) throw Error('project-circuit');
    // Robotics normalises the assembly and world on import. Compare the edited
    // fields here and the entire normalised receipt against the next GET.
    if (module === 'robotics') {
      if (
        draft.document?.title !== body.document.title ||
        draft.document?.studioDrive?.source !== body.document.studioDrive.source
      )
        throw Error('robotics-program');
      expected = draft.document;
    }
    return draft.revision;
  }
  async function verify() {
    const draft = await open();
    if (draft.revision !== revision || !isDeepStrictEqual(draft.document, expected))
      throw Error('project-roundtrip');
  }
  return {
    async tick(round) {
      expected = change(module, initial.document, nodeFactory, ctx.id, revision + 1, scale);
      const body = { document: expected, baseRevision: revision, mutationId: randomUUID() };
      const saved = await save(body);
      if (saved !== revision + 1) throw Error('project-revision');
      revision = saved;
      if (round === 0 && fixture.replay === true && (await save(body)) !== revision)
        throw Error('project-replay');
      await verify();
      if (runtime && round === 0) await runtime.verify(revision);
    },
    async finish() {
      if (revision === initial.revision) throw Error('project-not-saved');
      if (fixture.checkpoint === true) {
        const { version } = await request('checkpoint.project', path + '/checkpoints', {
          method: 'POST',
          body: { label: 'C3000 ' + revision },
          status: 201,
        });
        if (version?.projectId !== id || !UUID.test(version.id)) throw Error('project-checkpoint');
      }
      await verify();
    },
  };
}
