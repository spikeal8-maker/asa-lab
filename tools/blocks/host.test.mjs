import assert from 'node:assert/strict';
import fs from 'node:fs';
import { URL } from 'node:url';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { createHash, webcrypto } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { TextEncoder, TextDecoder } from 'node:util';
import test from 'node:test';

test('public player namespace derives one fixed read-only asset path and never an editor URL', async () => {
  const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
  const reference = runtimeReference(bytes);
  const calls = [];
  const api = loadHost('storage', {
    crypto: webcrypto,
    fetch: async (url, init) => {
      calls.push({ url, init });
      return new globalThis.Response(bytes, { headers: { 'content-type': 'image/svg+xml' } });
    },
  }).AsaBlocksStorage;
  const revision = '22222222-2222-4222-8222-222222222222';
  const storage = api.createReadOnlyStorage(standaloneFixture(), {
    projectId: PROJECT_ID,
    publicationRevisionId: revision,
    canSave: false,
    projectJson: { targets: [], monitors: [], extensions: [] },
    assets: [reference],
    apiOrigin: API_ORIGIN,
    getRuntimeToken: () => RUNTIME_TOKEN,
  });
  await storage.prepareProjectAssets();
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    `${API_ORIGIN}/api/blocks/runtime/publications/${PROJECT_ID}/revisions/${revision}/assets/${reference.assetId}.svg`,
  );
  assert.equal(calls[0].init.credentials, 'omit');
  assert.equal(calls[0].init.headers.authorization, `Bearer ${RUNTIME_TOKEN}`);
  assert.throws(() =>
    storage.scratchStorage.webStore.create({
      assetId: reference.assetId,
      dataFormat: 'svg',
      assetType: storage.scratchStorage.AssetType.ImageVector,
    }),
  );
  storage.dispose();
  assert.throws(() =>
    api.createReadOnlyStorage(standaloneFixture(), {
      publicationRevisionId: 'https://evil.test',
      canSave: false,
    }),
  );
  assert.throws(() =>
    api.createReadOnlyStorage(standaloneFixture(), {
      publicationRevisionId: revision,
      canSave: true,
    }),
  );
});

test('public asset namespace is accepted only for a bound player, never editor', () => {
  const f = protocolHarness();
  const message = {
    ...validInitMessage(),
    mode: 'player',
    versionId: '22222222-2222-4222-8222-222222222222',
    assetScope: 'publication',
  };
  f.handlers.get('message')({ source: f.parent, origin: API_ORIGIN, data: message });
  assert.equal(f.calls[0][0].assetScope, 'publication');
  assert.equal(f.calls[0][0].projectId, PROJECT_ID);
  f.protocol.dispose();
  for (const change of [
    { mode: 'editor' },
    { assetScope: 'https://evil.test' },
    { versionId: null },
  ]) {
    const denied = protocolHarness();
    denied.handlers.get('message')({
      source: denied.parent,
      origin: API_ORIGIN,
      data: { ...message, ...change },
    });
    assert.equal(denied.calls.length, 0);
    denied.protocol.dispose();
  }
});

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const API_ORIGIN = 'https://asa.example';
const RUNTIME_TOKEN = 'header.payload.signature';

function loadHost(name, globals = {}) {
  const context = vm.createContext({ TextEncoder, TextDecoder, ...globals });
  vm.runInContext(
    fs.readFileSync(new URL(`../../infra/scratch-editor/host/${name}.js`, import.meta.url), 'utf8'),
    context,
  );
  return context;
}

class Storage {
  AssetType = {
    Project: { name: 'Project' },
    ImageVector: { name: 'ImageVector' },
    ImageBitmap: { name: 'ImageBitmap' },
    Sound: { name: 'Sound' },
  };
  DataFormat = {
    JSON: 'json',
    SVG: 'svg',
    PNG: 'png',
    JPG: 'jpg',
    WAV: 'wav',
    MP3: 'mp3',
  };
  createAsset(assetType, dataFormat, data, assetId) {
    return {
      assetType,
      dataFormat,
      data,
      assetId,
      clean: true,
      encodeDataURI: () => `data:${dataFormat};base64,fixture`,
    };
  }
  addHelper(helper) {
    this.helper = helper;
  }
  addWebStore(types, get, create, update) {
    this.webStore = { types, get, create, update };
  }
  async store() {
    throw new Error('fixture_store_not_configured');
  }
}

function standaloneFixture() {
  return {
    ScratchStorage: Storage,
    buildDefaultProject: () => [
      {
        assetType: 'Project',
        dataFormat: 'JSON',
        id: 0,
        data: JSON.stringify({ targets: [], monitors: [], extensions: [] }),
      },
      {
        assetType: 'ImageVector',
        dataFormat: 'SVG',
        id: 'b'.repeat(32),
        data: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      },
    ],
  };
}

function runtimeReference(bytes, overrides = {}) {
  return {
    assetId: 'a'.repeat(32),
    dataFormat: 'svg',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    sizeBytes: bytes.byteLength,
    ...overrides,
  };
}

function runtimeProject(reference) {
  return {
    targets: [
      {
        isStage: true,
        name: 'Stage',
        costumes: [
          {
            assetId: reference.assetId,
            name: 'Server Costume',
            bitmapResolution: 1,
            md5ext: `${reference.assetId}.${reference.dataFormat}`,
            dataFormat: reference.dataFormat,
            rotationCenterX: 50,
            rotationCenterY: 50,
          },
        ],
        sounds: [],
      },
    ],
    monitors: [],
    extensions: [],
  };
}

function createRuntimeStorage({
  status = 200,
  contentType = 'image/svg+xml',
  bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'),
  responseBytes = bytes,
  referenceOverrides = {},
  token = RUNTIME_TOKEN,
} = {}) {
  const calls = [];
  const reference = runtimeReference(bytes, referenceOverrides);
  const fetchMock = async (url, init) => {
    calls.push({ url, init });
    return new globalThis.Response(responseBytes, {
      status,
      headers: { 'content-type': contentType },
    });
  };
  const api = loadHost('storage', {
    fetch: fetchMock,
    crypto: webcrypto,
    AbortController: globalThis.AbortController,
  }).AsaBlocksStorage;
  const storage = api.createReadOnlyStorage(standaloneFixture(), {
    projectId: PROJECT_ID,
    projectJson: runtimeProject(reference),
    assets: [reference],
    apiOrigin: API_ORIGIN,
    getRuntimeToken: () => token,
  });
  return { storage, calls, reference };
}

test('new project storage binds the default project to the ASA UUID', async () => {
  const calls = [];
  const api = loadHost('storage', {
    fetch: async (url) => {
      calls.push(url);
      return new globalThis.Response(null, { status: 404 });
    },
  }).AsaBlocksStorage;
  const storage = api.createReadOnlyStorage(standaloneFixture(), {
    projectId: PROJECT_ID,
    projectJson: null,
    assets: [],
    apiOrigin: API_ORIGIN,
    getRuntimeToken: () => RUNTIME_TOKEN,
  });
  const readProject = (id) =>
    storage.scratchStorage.helper.load(
      storage.scratchStorage.AssetType.Project,
      id,
      storage.scratchStorage.DataFormat.JSON,
    );

  assert.ok(await readProject('0'));
  assert.ok(await readProject(PROJECT_ID));
  assert.equal(storage.getLibraryAssetUrl('b'.repeat(32), 'svg'), 'data:svg;base64,fixture');
  assert.throws(() => storage.getLibraryAssetUrl('unknown', 'svg'), /runtime_asset_unavailable/);
  await assert.rejects(
    storage.saveProject('00000000-0000-4000-8000-000000000000', '{}'),
    /project_identity_mismatch/,
  );
  assert.equal(storage.cloudVariables, undefined);
  assert.equal(storage.backpackStorage, undefined);
  assert.deepEqual(calls, []);
});

test('declared runtime asset GET uses current Bearer without cookies or URL capability and preserves bytes', async () => {
  const bytes = new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
  );
  const { storage, calls, reference } = createRuntimeStorage({ bytes });
  await storage.prepareProjectAssets();

  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    `${API_ORIGIN}/api/blocks/runtime/projects/${PROJECT_ID}/assets/${reference.assetId}.svg`,
  );
  assert.equal(calls[0].init.credentials, 'omit');
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(calls[0].init.headers.authorization, `Bearer ${RUNTIME_TOKEN}`);
  assert.equal(calls[0].url.includes(RUNTIME_TOKEN), false);
  assert.equal('cookie' in calls[0].init.headers, false);

  const loaded = await storage.scratchStorage.helper.load(
    storage.scratchStorage.AssetType.ImageVector,
    reference.assetId,
    'svg',
  );
  assert.deepEqual(Buffer.from(loaded.data), Buffer.from(bytes));
  assert.equal(loaded.clean, true);
  assert.equal(calls.length, 1, 'verified runtime bytes are cached without a second GET');
});

test('project-open confirmed asset GETs are bounded to four concurrent requests', async () => {
  for (const count of [1, 5, 20]) {
    let active = 0;
    let maxActive = 0;
    let getCount = 0;
    const assets = Array.from({ length: count }, (_, index) =>
      snapshotAsset(
        (index + 1).toString(16).padStart(32, '0'),
        'png',
        Uint8Array.from([index + 1, index + 2, index + 3]),
      ),
    );
    const bytesById = new Map(assets.map((value) => [value.assetId, value.bytes]));
    const fetchMock = async (url) => {
      const match = /\/assets\/([a-f0-9]{32})\.png$/.exec(String(url));
      assert.ok(match);
      const bytes = bytesById.get(match[1]);
      assert.ok(bytes);
      getCount += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => globalThis.setTimeout(resolve, 5));
      active -= 1;
      return new globalThis.Response(bytes, {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    };
    const api = loadHost('storage', {
      fetch: fetchMock,
      crypto: webcrypto,
      AbortController: globalThis.AbortController,
    }).AsaBlocksStorage;
    const storage = api.createReadOnlyStorage(standaloneFixture(), {
      projectId: PROJECT_ID,
      projectJson: projectWithAssets('Open bounded', assets),
      assets,
      draftRevision: 7,
      apiOrigin: API_ORIGIN,
      getRuntimeToken: () => RUNTIME_TOKEN,
    });

    await storage.prepareProjectAssets();

    assert.equal(getCount, count);
    assert.equal(maxActive, Math.min(count, 4), `${count} assets must respect the GET limit`);
  }
});

test('confirmed stock/default identity with missing durable object fails closed without stock fallback', async () => {
  const stockId = 'b'.repeat(32);
  const { storage, calls } = createRuntimeStorage({
    status: 404,
    referenceOverrides: { assetId: stockId },
  });
  assert.throws(() => storage.getLibraryAssetUrl(stockId, 'svg'), /runtime_asset_unavailable/);
  await assert.rejects(storage.prepareProjectAssets(), /runtime_asset_unavailable/);
  assert.equal(calls.length, 1, 'confirmed stock identity must still perform runtime GET');
  assert.throws(() => storage.getLibraryAssetUrl(stockId, 'svg'), /runtime_asset_unavailable/);
});

test('confirmed stock/default identity with corrupt same-size runtime bytes fails SHA verification closed', async () => {
  const stockId = 'b'.repeat(32);
  const bytes = new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg"><rect width="9" height="9"/></svg>',
  );
  const corrupt = Uint8Array.from(bytes);
  corrupt[corrupt.length - 2] ^= 1;
  const { storage, calls } = createRuntimeStorage({
    bytes,
    responseBytes: corrupt,
    referenceOverrides: { assetId: stockId },
  });
  await assert.rejects(storage.prepareProjectAssets(), /runtime_asset_unavailable/);
  assert.equal(calls.length, 1);
  assert.throws(() => storage.getLibraryAssetUrl(stockId, 'svg'), /runtime_asset_unavailable/);
});

test('confirmed stock/default identity verifies runtime bytes once then reuses only verified runtime cache', async () => {
  const stockId = 'b'.repeat(32);
  const bytes = new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg"><circle cx="7" cy="7" r="3"/></svg>',
  );
  const { storage, calls } = createRuntimeStorage({
    bytes,
    referenceOverrides: { assetId: stockId },
  });
  assert.throws(() => storage.getLibraryAssetUrl(stockId, 'svg'), /runtime_asset_unavailable/);
  await storage.prepareProjectAssets();
  assert.equal(calls.length, 1, 'fresh confirmed asset must be verified through runtime GET');

  const loaded = await storage.scratchStorage.helper.load(
    storage.scratchStorage.AssetType.ImageVector,
    stockId,
    'svg',
  );
  assert.deepEqual(Buffer.from(loaded.data), Buffer.from(bytes));
  assert.equal(calls.length, 1, 'verified runtime asset may be reused inside the same session');
  assert.equal(storage.getLibraryAssetUrl(stockId, 'svg'), 'data:svg;base64,fixture');
});

for (const status of [401, 403, 404, 503]) {
  test(`runtime asset HTTP ${status} fails project preparation closed`, async () => {
    const { storage } = createRuntimeStorage({ status });
    await assert.rejects(storage.prepareProjectAssets(), /runtime_asset_unavailable/);
  });
}

for (const [name, options] of [
  ['sha mismatch', { referenceOverrides: { sha256: '0'.repeat(64) } }],
  ['size mismatch', { referenceOverrides: { sizeBytes: 1 } }],
  ['content-type mismatch', { contentType: 'text/html' }],
]) {
  test(`runtime asset ${name} fails project preparation closed`, async () => {
    const { storage } = createRuntimeStorage(options);
    await assert.rejects(storage.prepareProjectAssets(), /runtime_asset_unavailable/);
  });
}

test('non-declared asset never receives a runtime asset URL and may only use the local stock path', async () => {
  const calls = [];
  const api = loadHost('storage', {
    fetch: async (url, init) => {
      calls.push({ url, init });
      return new globalThis.Response(null, { status: 404 });
    },
  }).AsaBlocksStorage;
  const storage = api.createReadOnlyStorage(standaloneFixture(), {
    projectId: PROJECT_ID,
    projectJson: null,
    assets: [],
    apiOrigin: API_ORIGIN,
    getRuntimeToken: () => RUNTIME_TOKEN,
  });
  const unknown = 'c'.repeat(32);
  const loaded = await storage.scratchStorage.helper.load(
    storage.scratchStorage.AssetType.ImageVector,
    unknown,
    'svg',
  );
  assert.equal(loaded, null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `./library-assets/${unknown}.svg`);
  assert.equal(String(calls[0].url).startsWith(API_ORIGIN), false);
  assert.equal(calls[0].init.credentials, 'omit');
  assert.equal(calls[0].init.headers, undefined);
});

async function editorFixture(hasProjectJson = false, mode = 'editor', options = {}) {
  const machine = new EventEmitter();
  let stops = 0;
  let quits = 0;
  let unmounts = 0;
  let ready = 0;
  let prepared = 0;
  let disposedStorage = 0;
  const dirtyGenerations = [];
  let homeRequests = 0;
  let props;
  let params;
  let requestedId;
  const localCheckpoints = [];
  const storage = {
    async prepareProjectAssets() {
      prepared++;
      await options.prepareProjectAssets?.();
    },
    dispose() {
      disposedStorage++;
    },
  };
  machine.stopAll = () => {
    stops++;
  };
  machine.quit = () => {
    quits++;
  };
  const standalone = {
    EditorState: class {
      constructor(options, factory) {
        params = options;
        assert.equal(factory().storage, storage);
      }
      dispatch(action) {
        requestedId = action.projectId;
      }
    },
    setProjectId: (projectId) => ({ projectId }),
    setAppElement() {},
    createStandaloneRoot: () => ({
      render(value) {
        props = value;
        value.onVmInit(machine);
      },
      unmount() {
        unmounts++;
      },
    }),
  };
  const shell = options.shell ?? { dataset: {} };
  const api = loadHost('editor', {
    ...options.hostGlobals,
    ...(options.crypto ? { crypto: options.crypto } : {}),
    AsaBlocksStorage: {
      createReadOnlyStorage: () => storage,
    },
  }).AsaBlocksEditor;
  const bootstrap = {
    apiOrigin: API_ORIGIN,
    draftRevision: 7,
    projectJson: hasProjectJson
      ? { targets: [], monitors: [], extensions: options.extensions ?? [] }
      : null,
    hasProjectJson,
    assets: [],
    ...(options.trackRecovery
      ? { recoveryPrincipalKey: '33333333-3333-4333-8333-333333333333' }
      : {}),
  };
  const editor = api.mountEditor({
    standalone,
    container: {},
    shell,
    session: {
      mode,
      projectId: PROJECT_ID,
      ...(options.publicPublication
        ? { assetScope: 'publication', versionId: '22222222-2222-4222-8222-222222222222' }
        : {}),
    },
    bootstrap,
    ...(options.trackRecovery
      ? {
          recoveryApi: {
            createRecoveryStore: () => ({ close() {} }),
            selectRecovery: async () => ({ kind: 'none' }),
            createRecoveryController: () => ({
              schedule: (generation) => localCheckpoints.push(generation),
              dispose() {},
            }),
          },
        }
      : {}),
    getRuntimeToken: () => RUNTIME_TOKEN,
    onReady() {
      ready++;
    },
    onDirty(generation) {
      dirtyGenerations.push(generation);
    },
    onHomeRequest() {
      homeRequests += 1;
    },
  });
  if (options.awaitStartup !== false) await editor.startup;
  return {
    machine,
    shell,
    editor,
    get props() {
      return props;
    },
    get params() {
      return params;
    },
    get requestedId() {
      return requestedId;
    },
    dirtyGenerations,
    localCheckpoints,
    homeRequests: () => homeRequests,
    counts: () => ({ stops, quits, unmounts, ready, prepared, disposedStorage }),
  };
}

test('public publication uses the pinned official embedded preset without save, cloud, dirty or recovery authority', async () => {
  const f = await editorFixture(true, 'player', { publicPublication: true, trackRecovery: true });
  assert.equal(f.params.isPlayerOnly, true);
  assert.equal(f.params.isEmbedded, true);
  assert.equal(f.props.canSave, false);
  assert.equal(f.props.canCreateNew, false);
  assert.equal(f.props.cloudHost, null);
  assert.equal(f.props.hasCloudPermission, false);
  f.props.onProjectLoaded();
  f.machine.emit('PROJECT_CHANGED');
  f.props.onUpdateProjectThumbnail(PROJECT_ID, null);
  assert.deepEqual(f.dirtyGenerations, []);
  assert.deepEqual(f.localCheckpoints, []);
  await f.editor.dispose();
  assert.equal(f.counts().quits, 1);
});

test('green flag runs once on load only for a bound player with offline extensions', async () => {
  for (const [mode, publicPublication, extensions, auto] of [
    ['player', true, [], true],
    ['player', true, ['pen', 'music'], true],
    ['player', true, ['videoSensing'], false],
    ['player', true, ['translate'], false],
    ['player', false, [], false],
    ['editor', false, [], false],
  ]) {
    const f = await editorFixture(true, mode, { publicPublication, extensions });
    const calls = [];
    f.machine.start = () => calls.push('start');
    f.machine.greenFlag = () => {
      calls.push('flag');
      f.machine.emit('PROJECT_RUN_START');
    };
    assert.deepEqual(calls, []);
    f.props.onProjectLoaded();
    f.props.onProjectLoaded();
    assert.deepEqual(calls, auto ? ['start', 'flag'] : []);
    assert.equal(f.shell.dataset.projectRunning, String(auto));
    assert.deepEqual(f.dirtyGenerations, []);
    assert.equal(f.counts().ready, 1);
    await f.editor.dispose();
    assert.equal(f.counts().quits, 1);
  }
});

test('publication fit CSS matches pinned native stage and header inline sizing', () => {
  const css = fs.readFileSync(
    new URL('../../infra/scratch-editor/host/host.css', import.meta.url),
    'utf8',
  );
  // Actual class families from pinned 82c5fea6 native browser DOM, not invented wrappers.
  for (const family of [
    'stage-wrapper_stage-wrapper_',
    'stage-header_stage-menu-wrapper_',
    'stage_stage_',
    'monitor-list_monitor-list_',
    'stage_stage-bottom-wrapper_',
    'stage_frame-wrapper_',
    'monitor-list_monitor-list-scaler_',
  ]) {
    assert.ok(css.includes(`[data-public-player='true'] [class*='${family}']`));
  }
  assert.match(
    css,
    /stage-header_stage-menu-wrapper_'\] \{\s*width: var\(--asa-player-width\) !important;/,
  );
  assert.equal(css.includes('stage-wrapper_stage-menu-wrapper_'), false);
  assert.match(
    css,
    /stage-header_stage-menu-wrapper_'\] \{[^}]*box-sizing: border-box;[^}]*padding-inline-end: 44px;/,
  );
});

test('only publication players fit native 4:3 coordinates on resize and disconnect on teardown', async () => {
  const values = new Map(),
    listeners = new Map();
  let callback,
    observed,
    disconnects = 0,
    resizeEvents = 0;
  const shell = {
    dataset: {},
    clientWidth: 390,
    clientHeight: 360,
    style: { setProperty: (key, value) => values.set(key, value) },
  };
  const hostGlobals = {
    Event: class {
      constructor(type) {
        this.type = type;
      }
    },
    ResizeObserver: class {
      constructor(fn) {
        callback = fn;
      }
      observe(element) {
        observed = element;
      }
      disconnect() {
        disconnects++;
      }
    },
    window: {
      dispatchEvent(event) {
        resizeEvents++;
        listeners.get(event.type)?.();
      },
      addEventListener: (type, fn) => listeners.set(type, fn),
      removeEventListener: (type, fn) => {
        if (listeners.get(type) === fn) listeners.delete(type);
      },
    },
  };
  const f = await editorFixture(true, 'player', { publicPublication: true, shell, hostGlobals });
  assert.equal(observed, shell);
  assert.equal(shell.dataset.publicPlayer, 'true');
  assert.equal(
    Number.parseFloat(values.get('--asa-player-width')) /
      Number.parseFloat(values.get('--asa-player-height')),
    4 / 3,
  );
  assert.ok(Number.parseFloat(values.get('--asa-player-width')) <= 390);
  shell.clientWidth = 320;
  callback();
  assert.ok(Number.parseFloat(values.get('--asa-player-width')) <= 320);
  assert.equal(
    Number(values.get('--asa-player-scale')),
    Number.parseFloat(values.get('--asa-player-width')) / 480,
  );
  assert.equal(resizeEvents, 2);
  callback();
  assert.equal(resizeEvents, 2, 'unchanged observer notifications do not loop');
  await f.editor.dispose();
  assert.equal(disconnects, 1);
  assert.equal(listeners.has('resize'), false);
  assert.equal(shell.dataset.publicPlayer, undefined);
  observed = undefined;
  const editor = await editorFixture(true, 'editor', { shell, hostGlobals });
  assert.equal(observed, undefined);
  assert.equal(shell.dataset.publicPlayer, undefined);
  await editor.editor.dispose();
});

test('new project mount uses Scratch default project and preserves native editor events', async () => {
  const fixture = await editorFixture();
  assert.equal(fixture.props.projectId, PROJECT_ID);
  assert.equal(fixture.props.canSave, true);
  assert.equal(fixture.props.canCreateNew, true);
  assert.equal(fixture.props.showSaveNow, false);
  assert.ok(fixture.props.autoSaveIntervalSecs >= 55 && fixture.props.autoSaveIntervalSecs <= 65);
  assert.equal(fixture.props.logo, './asa-lab-scratch-wordmark.svg');
  assert.equal(typeof fixture.props.onClickLogo, 'function');
  fixture.props.onClickLogo();
  assert.equal(fixture.homeRequests(), 1);
  assert.equal(fixture.requestedId, undefined);
  assert.equal(fixture.shell.dataset.projectSource, 'new-default');
  assert.equal(fixture.shell.dataset.draftRevision, '7');
  assert.equal(fixture.params.isEmbedded, undefined);
  assert.equal(fixture.params.locale, undefined);
  fixture.machine.emit('PROJECT_CHANGED');
  assert.equal(fixture.shell.dataset.projectChanges, '0');
  fixture.props.onProjectLoaded();
  fixture.machine.emit('PROJECT_CHANGED');
  assert.equal(fixture.shell.dataset.projectChanges, '1');
  fixture.machine.emit('PROJECT_CHANGED');
  assert.equal(fixture.shell.dataset.projectChanges, '2');
  assert.deepEqual(fixture.dirtyGenerations, [1, 2]);
  fixture.machine.emit('PROJECT_RUN_START');
  assert.equal(fixture.shell.dataset.projectRunning, 'true');
  fixture.machine.emit('PROJECT_RUN_STOP');
  assert.equal(fixture.shell.dataset.projectRunning, 'false');
  assert.equal(fixture.counts().prepared, 0);
});

test('minute remote interval stays fixed while every edit reaches fast local recovery', async () => {
  let randomCalls = 0;
  const fixture = await editorFixture(false, 'editor', {
    trackRecovery: true,
    crypto: {
      getRandomValues(bytes) {
        randomCalls += 1;
        bytes[0] = 10;
        return bytes;
      },
    },
  });
  fixture.props.onProjectLoaded();
  assert.equal(fixture.props.autoSaveIntervalSecs, 65);
  for (let generation = 1; generation <= 12; generation += 1) {
    fixture.machine.emit('PROJECT_CHANGED');
    assert.equal(fixture.localCheckpoints.at(-1), generation);
    assert.equal(fixture.props.autoSaveIntervalSecs, 65);
  }
  assert.deepEqual(
    fixture.dirtyGenerations,
    Array.from({ length: 12 }, (_, i) => i + 1),
  );
  assert.equal(randomCalls, 1, 'later edits cannot select a new remote phase');
  fixture.editor.dispose();
});

test('existing project cannot mount or report ready before confirmed asset preparation completes', async () => {
  let releasePreparation;
  const preparationGate = new Promise((resolve) => {
    releasePreparation = resolve;
  });
  const fixture = await editorFixture(true, 'editor', {
    awaitStartup: false,
    prepareProjectAssets: () => preparationGate,
  });

  await Promise.resolve();
  assert.equal(
    fixture.props,
    undefined,
    'editor must not mount while confirmed assets are loading',
  );
  assert.equal(fixture.counts().ready, 0);

  releasePreparation();
  await fixture.editor.startup;
  assert.ok(fixture.props, 'editor may mount only after confirmed asset preparation succeeds');
  assert.equal(fixture.counts().ready, 0, 'editor-ready still waits for upstream project load');
  fixture.props.onProjectLoaded();
  await Promise.resolve();
  assert.equal(fixture.counts().ready, 1);
});

test('confirmed asset preparation failure blocks editor startup and editor-ready', async () => {
  const fixture = await editorFixture(true, 'editor', {
    awaitStartup: false,
    prepareProjectAssets: async () => {
      throw Object.assign(new Error('runtime_asset_unavailable'), {
        code: 'runtime_asset_unavailable',
      });
    },
  });

  await assert.rejects(fixture.editor.startup, /runtime_asset_unavailable/);
  assert.equal(fixture.props, undefined);
  assert.equal(fixture.counts().ready, 0);
  assert.equal(fixture.shell.dataset.editorState, 'disposed');
});

test('existing project mount preloads runtime assets and uses the real ASA projectId, never a fixture ID', async () => {
  const fixture = await editorFixture(true, 'player');
  assert.equal(fixture.props.projectId, PROJECT_ID);
  assert.equal(fixture.props.canSave, false);
  assert.equal(fixture.params.isPlayerOnly, true);
  assert.equal(fixture.shell.dataset.projectSource, 'runtime-session');
  assert.equal(fixture.counts().prepared, 1);
  await fixture.editor.dispose();
  await fixture.editor.dispose();
  fixture.props.onProjectLoaded();
  fixture.machine.emit('PROJECT_CHANGED');
  assert.equal(fixture.shell.dataset.editorState, 'disposed');
  assert.equal(fixture.shell.dataset.projectChanges, '0');
  assert.equal(fixture.machine.listenerCount('PROJECT_CHANGED'), 0);
  assert.deepEqual(fixture.counts(), {
    stops: 2,
    quits: 2,
    unmounts: 1,
    ready: 0,
    prepared: 1,
    disposedStorage: 1,
  });
});

function snapshotAsset(assetId, dataFormat, bytes) {
  return {
    assetId,
    dataFormat,
    bytes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    sizeBytes: bytes.byteLength,
  };
}

function createPersistenceStorage({
  bootstrapAssets = [],
  assetStatus = 200,
  draftStatus = 200,
  assetPayload,
  draftPayload,
  assetNetworkFailure = false,
  draftNetworkFailure = false,
} = {}) {
  const calls = [];
  const fetchMock = async (url, init) => {
    const href = String(url);
    if (href.endsWith('/draft')) {
      calls.push({ kind: 'draft', url: href, init, body: JSON.parse(init.body) });
      if (draftNetworkFailure) throw new TypeError('draft network');
      const responseBody =
        typeof draftPayload === 'function'
          ? draftPayload(calls.at(-1))
          : (draftPayload ?? { status: 'ok', revision: 8 });
      return new globalThis.Response(JSON.stringify(responseBody), {
        status: draftStatus,
        headers: { 'content-type': 'application/json' },
      });
    }
    calls.push({ kind: 'asset', url: href, init });
    if (assetNetworkFailure) throw new TypeError('asset network');
    const match = /\/assets\/([a-f0-9]{32})\.(svg|png|jpg|wav|mp3)$/.exec(href);
    const bytes = new Uint8Array(init.body);
    const reference = {
      assetId: match?.[1],
      dataFormat: match?.[2],
      sha256: createHash('sha256').update(bytes).digest('hex'),
      sizeBytes: bytes.byteLength,
    };
    const responseBody =
      typeof assetPayload === 'function'
        ? assetPayload(reference)
        : (assetPayload ?? { status: 'ok', asset: reference });
    return new globalThis.Response(JSON.stringify(responseBody), {
      status: assetStatus,
      headers: { 'content-type': 'application/json' },
    });
  };
  class PersistenceStorage extends Storage {
    async store(assetType, dataFormat, data, assetId) {
      const format = dataFormat || assetType?.runtimeFormat;
      const created = this.createAsset(assetType, format, data, assetId);
      const request = this.webStore?.update?.(created);
      if (!request) throw new Error('fixture_store_not_configured');
      const response = await fetchMock(request.url, { ...request, body: data });
      if (!response.ok || response.redirected) throw new Error('asset_write_failed');
      return response.json();
    }
  }

  const api = loadHost('storage', {
    fetch: fetchMock,
    crypto: webcrypto,
    AbortController: globalThis.AbortController,
  }).AsaBlocksStorage;
  const storage = api.createReadOnlyStorage(
    {
      ScratchStorage: PersistenceStorage,
      buildDefaultProject: standaloneFixture().buildDefaultProject,
    },
    {
      projectId: PROJECT_ID,
      projectJson: null,
      assets: bootstrapAssets,
      draftRevision: 7,
      apiOrigin: API_ORIGIN,
      getRuntimeToken: () => RUNTIME_TOKEN,
      canSave: true,
    },
  );
  return { storage, calls };
}

function assetTypeFor(storage, dataFormat) {
  if (dataFormat === 'svg') return storage.scratchStorage.AssetType.ImageVector;
  if (dataFormat === 'png' || dataFormat === 'jpg') {
    return storage.scratchStorage.AssetType.ImageBitmap;
  }
  return storage.scratchStorage.AssetType.Sound;
}

async function storeCanonicalAsset(storage, value) {
  return storage.scratchStorage.store(
    assetTypeFor(storage, value.dataFormat),
    value.dataFormat,
    value.bytes,
    value.assetId,
  );
}

function projectWithAssets(name, assets) {
  return {
    targets: [
      {
        name,
        costumes: assets
          .filter((value) => ['svg', 'png', 'jpg'].includes(value.dataFormat))
          .map((value) => ({ assetId: value.assetId, dataFormat: value.dataFormat })),
        sounds: assets
          .filter((value) => ['wav', 'mp3'].includes(value.dataFormat))
          .map((value) => ({ assetId: value.assetId, dataFormat: value.dataFormat })),
      },
    ],
    monitors: [],
    extensions: [],
  };
}

test('recovery capture embeds only referenced assets absent from confirmed server draft', async () => {
  const confirmedBytes = Uint8Array.from([1, 2, 3]);
  const localBytes = Uint8Array.from([9, 8, 7, 6]);
  const confirmed = snapshotAsset('a'.repeat(32), 'png', confirmedBytes);
  const { storage } = createPersistenceStorage({
    bootstrapAssets: [
      {
        assetId: confirmed.assetId,
        dataFormat: confirmed.dataFormat,
        sha256: confirmed.sha256,
        sizeBytes: confirmed.sizeBytes,
      },
    ],
  });
  const localId = 'b'.repeat(32);
  const projectJson = {
    targets: [
      {
        name: 'Stage',
        costumes: [
          { assetId: confirmed.assetId, dataFormat: 'png' },
          { assetId: localId, dataFormat: 'png' },
        ],
        sounds: [],
      },
    ],
    monitors: [],
    extensions: [],
  };
  const liveAssets = [
    {
      assetId: confirmed.assetId,
      dataFormat: 'png',
      assetType: storage.scratchStorage.AssetType.ImageBitmap,
      data: confirmedBytes,
    },
    {
      assetId: localId,
      dataFormat: 'png',
      assetType: storage.scratchStorage.AssetType.ImageBitmap,
      data: localBytes,
    },
  ];

  const captured = await storage.captureRecoveryAssets(projectJson, liveAssets);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].assetId, localId);
  assert.equal(captured[0].dataFormat, 'png');
  assert.equal(captured[0].sizeBytes, localBytes.byteLength);
  assert.equal(captured[0].sha256, createHash('sha256').update(localBytes).digest('hex'));
  assert.deepEqual([...captured[0].bytes], [...localBytes]);
});

test('installed recovery asset loads locally as dirty and cannot override confirmed authority', async () => {
  const confirmedBytes = Uint8Array.from([1, 2, 3]);
  const confirmed = snapshotAsset('a'.repeat(32), 'png', confirmedBytes);
  const { storage } = createPersistenceStorage({
    bootstrapAssets: [
      {
        assetId: confirmed.assetId,
        dataFormat: confirmed.dataFormat,
        sha256: confirmed.sha256,
        sizeBytes: confirmed.sizeBytes,
      },
    ],
  });
  const localBytes = Uint8Array.from([4, 5, 6, 7]);
  const local = snapshotAsset('b'.repeat(32), 'png', localBytes);

  assert.equal(await storage.installRecoveryAssets([local]), 1);
  const recovered = await storage.scratchStorage.helper.load(
    storage.scratchStorage.AssetType.ImageBitmap,
    local.assetId,
    local.dataFormat,
  );
  assert.ok(recovered);
  assert.equal(recovered.clean, false);
  assert.deepEqual([...recovered.data], [...localBytes]);

  await assert.rejects(
    storage.installRecoveryAssets([
      {
        ...confirmed,
        sha256: 'f'.repeat(64),
        bytes: confirmedBytes,
      },
    ]),
    /recovery_asset_invalid|recovery_asset_conflicts_confirmed/,
  );
});

test('recovery capture remains based on confirmedAssets after transient asset durability', async () => {
  const localBytes = Uint8Array.from([7, 7, 7, 7]);
  const local = snapshotAsset('c'.repeat(32), 'png', localBytes);
  const { storage, calls } = createPersistenceStorage({ draftStatus: 503 });
  const projectJson = {
    targets: [
      {
        name: 'Stage',
        costumes: [{ assetId: local.assetId, dataFormat: 'png' }],
        sounds: [],
      },
    ],
    monitors: [],
    extensions: [],
  };

  await storeCanonicalAsset(storage, local);
  await assert.rejects(
    storage.saveProject(PROJECT_ID, JSON.stringify(projectJson)),
    /draft_write_failed/,
  );
  assert.deepEqual(
    calls.map((call) => call.kind),
    ['asset', 'draft'],
  );

  const captured = await storage.captureRecoveryAssets(projectJson, [
    {
      assetId: local.assetId,
      dataFormat: 'png',
      assetType: storage.scratchStorage.AssetType.ImageBitmap,
      data: localBytes,
    },
  ]);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].assetId, local.assetId);
  assert.deepEqual([...captured[0].bytes], [...localBytes]);
});

test('upstream create transition persists native New into the same managed ASA UUID', async () => {
  const { storage, calls } = createPersistenceStorage();
  const projectJson = { targets: [], monitors: [], extensions: [] };

  const response = await storage.saveProject(null, JSON.stringify(projectJson));

  assert.equal(response.id, PROJECT_ID);
  assert.equal(storage.getConfirmedRevision(), 8);
  assert.deepEqual(
    calls.map((call) => call.kind),
    ['draft'],
  );
  assert.match(calls[0].url, new RegExp(`/projects/${PROJECT_ID}/draft$`));
});

test('canonical upstream persistence uploads only changed assets before draft and confirms revision', async () => {
  const unchangedBytes = Uint8Array.from([1, 2, 3]);
  const newBytes = Uint8Array.from([4, 5, 6, 7]);
  const staleBytes = Uint8Array.from([8, 9]);
  const unchanged = snapshotAsset('a'.repeat(32), 'png', unchangedBytes);
  const added = snapshotAsset('b'.repeat(32), 'wav', newBytes);
  const stale = snapshotAsset('c'.repeat(32), 'svg', staleBytes);
  const { storage, calls } = createPersistenceStorage({
    bootstrapAssets: [
      {
        assetId: unchanged.assetId,
        dataFormat: unchanged.dataFormat,
        sha256: unchanged.sha256,
        sizeBytes: unchanged.sizeBytes,
      },
      {
        assetId: stale.assetId,
        dataFormat: stale.dataFormat,
        sha256: stale.sha256,
        sizeBytes: stale.sizeBytes,
      },
    ],
  });
  const projectJson = projectWithAssets('Live VM', [unchanged, added]);

  await storeCanonicalAsset(storage, added);
  const result = await storage.saveProject(PROJECT_ID, JSON.stringify(projectJson));

  assert.equal(result.id, PROJECT_ID);
  assert.equal(storage.getConfirmedRevision(), 8);
  assert.deepEqual(
    calls.map((call) => call.kind),
    ['asset', 'draft'],
    'all required assets must be durable before draft PUT',
  );
  const assetCall = calls[0];
  assert.match(assetCall.url, new RegExp(`/${added.assetId}\\.wav$`));
  assert.equal(assetCall.init.credentials, 'omit');
  assert.equal(assetCall.init.redirect, 'error');
  assert.equal(assetCall.init.headers.authorization, `Bearer ${RUNTIME_TOKEN}`);
  assert.equal(assetCall.init.headers['content-type'], 'audio/wav');
  assert.equal(assetCall.url.includes(RUNTIME_TOKEN), false);
  assert.equal('cookie' in assetCall.init.headers, false);
  assert.deepEqual(Buffer.from(assetCall.init.body), Buffer.from(newBytes));

  const draftCall = calls[1];
  assert.equal(draftCall.init.credentials, 'omit');
  assert.equal(draftCall.init.redirect, 'error');
  assert.equal(draftCall.init.headers.authorization, `Bearer ${RUNTIME_TOKEN}`);
  assert.equal(draftCall.init.headers['content-type'], 'application/vnd.asa.blocks-draft+json');
  assert.equal(draftCall.url.includes(RUNTIME_TOKEN), false);
  assert.equal(draftCall.body.baseRevision, 7);
  assert.match(draftCall.body.mutationId, /^[0-9a-f-]{36}$/i);
  assert.deepEqual(draftCall.body.document.projectJson, projectJson);
  assert.deepEqual(draftCall.body.document.assets, [
    {
      assetId: unchanged.assetId,
      dataFormat: unchanged.dataFormat,
      sha256: unchanged.sha256,
      sizeBytes: unchanged.sizeBytes,
    },
    {
      assetId: added.assetId,
      dataFormat: added.dataFormat,
      sha256: added.sha256,
      sizeBytes: added.sizeBytes,
    },
  ]);
  assert.equal(
    draftCall.body.document.assets.some((reference) => reference.assetId === stale.assetId),
    false,
    'bootstrap assets no longer referenced by live JSON must not survive the draft',
  );
});

test('upstream saver fan-out is bounded to four concurrent asset writes', async () => {
  for (const count of [1, 5, 20]) {
    let active = 0;
    let maxActive = 0;

    class UpstreamStorage extends Storage {
      async store(assetType, dataFormat, data, assetId) {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => globalThis.setTimeout(resolve, 5));
        active -= 1;
        const bytes = new Uint8Array(data);
        return {
          id: assetId,
          status: 'ok',
          asset: {
            assetId: String(assetId),
            dataFormat,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            sizeBytes: bytes.byteLength,
          },
        };
      }
    }

    const api = loadHost('storage', {
      crypto: webcrypto,
      AbortController: globalThis.AbortController,
      ArrayBuffer,
      Uint8Array,
    }).AsaBlocksStorage;
    const storage = api.createReadOnlyStorage(
      {
        ScratchStorage: UpstreamStorage,
        buildDefaultProject: standaloneFixture().buildDefaultProject,
      },
      {
        projectId: PROJECT_ID,
        projectJson: null,
        assets: [],
        draftRevision: 7,
        apiOrigin: API_ORIGIN,
        getRuntimeToken: () => RUNTIME_TOKEN,
        canSave: true,
      },
    );

    const stores = Array.from({ length: count }, (_, index) => {
      const assetId = (index + 1).toString(16).padStart(32, '0');
      return storage.scratchStorage.store(
        storage.scratchStorage.AssetType.ImageVector,
        'svg',
        new TextEncoder().encode(
          `<svg xmlns="http://www.w3.org/2000/svg"><text>${index + 1}</text></svg>`,
        ),
        assetId,
      );
    });

    const results = await Promise.all(stores);
    assert.equal(results.length, count);
    assert.equal(maxActive, Math.min(count, 4), `${count} assets must respect the limit`);
  }
});

test('draft PUT starts only after all required bounded asset writes finish', async () => {
  const events = [];

  class UpstreamStorage extends Storage {
    async store(assetType, dataFormat, data, assetId) {
      events.push(`asset-start:${assetId}`);
      await new Promise((resolve) => globalThis.setTimeout(resolve, 5));
      const bytes = new Uint8Array(data);
      events.push(`asset-finish:${assetId}`);
      return {
        id: assetId,
        status: 'ok',
        asset: {
          assetId: String(assetId),
          dataFormat,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          sizeBytes: bytes.byteLength,
        },
      };
    }
  }

  const api = loadHost('storage', {
    fetch: async (url) => {
      assert.match(String(url), /\/draft$/);
      events.push('draft-start');
      return new globalThis.Response(JSON.stringify({ status: 'ok', revision: 8 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    crypto: webcrypto,
    AbortController: globalThis.AbortController,
    ArrayBuffer,
    Uint8Array,
  }).AsaBlocksStorage;
  const storage = api.createReadOnlyStorage(
    {
      ScratchStorage: UpstreamStorage,
      buildDefaultProject: standaloneFixture().buildDefaultProject,
    },
    {
      projectId: PROJECT_ID,
      projectJson: null,
      assets: [],
      draftRevision: 7,
      apiOrigin: API_ORIGIN,
      getRuntimeToken: () => RUNTIME_TOKEN,
      canSave: true,
    },
  );

  const assets = Array.from({ length: 5 }, (_, index) =>
    snapshotAsset(
      (index + 1).toString(16).padStart(32, '0'),
      'png',
      Uint8Array.from([index + 1, index + 2, index + 3]),
    ),
  );
  await Promise.all(assets.map((value) => storeCanonicalAsset(storage, value)));
  await storage.saveProject(PROJECT_ID, JSON.stringify(projectWithAssets('Bounded queue', assets)));

  const draftIndex = events.indexOf('draft-start');
  assert.ok(draftIndex > -1);
  assert.equal(events.filter((event) => event.startsWith('asset-finish:')).length, assets.length);
  assert.ok(
    events
      .map((event, index) => ({ event, index }))
      .filter(({ event }) => event.startsWith('asset-finish:'))
      .every(({ index }) => index < draftIndex),
    'draft PUT must start after every required asset PUT finishes',
  );
});

test('one failed bounded asset write prevents draft PUT', async () => {
  const failedId = '3'.padStart(32, '0');
  let draftPuts = 0;

  class UpstreamStorage extends Storage {
    async store(assetType, dataFormat, data, assetId) {
      await new Promise((resolve) => globalThis.setTimeout(resolve, 5));
      if (assetId === failedId) throw new Error('asset_write_failed');
      const bytes = new Uint8Array(data);
      return {
        id: assetId,
        status: 'ok',
        asset: {
          assetId: String(assetId),
          dataFormat,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          sizeBytes: bytes.byteLength,
        },
      };
    }
  }

  const api = loadHost('storage', {
    fetch: async () => {
      draftPuts += 1;
      return new globalThis.Response(JSON.stringify({ status: 'ok', revision: 8 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    crypto: webcrypto,
    AbortController: globalThis.AbortController,
    ArrayBuffer,
    Uint8Array,
  }).AsaBlocksStorage;
  const storage = api.createReadOnlyStorage(
    {
      ScratchStorage: UpstreamStorage,
      buildDefaultProject: standaloneFixture().buildDefaultProject,
    },
    {
      projectId: PROJECT_ID,
      projectJson: null,
      assets: [],
      draftRevision: 7,
      apiOrigin: API_ORIGIN,
      getRuntimeToken: () => RUNTIME_TOKEN,
      canSave: true,
    },
  );

  const assets = Array.from({ length: 5 }, (_, index) =>
    snapshotAsset(
      (index + 1).toString(16).padStart(32, '0'),
      'png',
      Uint8Array.from([index + 10, index + 11, index + 12]),
    ),
  );
  const settled = await Promise.allSettled(
    assets.map((value) => storeCanonicalAsset(storage, value)),
  );
  assert.equal(settled.filter((result) => result.status === 'rejected').length, 1);
  await assert.rejects(
    storage.saveProject(PROJECT_ID, JSON.stringify(projectWithAssets('Failed asset', assets))),
    /asset_reference_missing/,
  );
  assert.equal(draftPuts, 0);
});

test('upstream asset-store latency cannot hide an edit made after VM serialization', async () => {
  let generation = 5;
  let releaseStore;
  const storeGate = new Promise((resolve) => {
    releaseStore = resolve;
  });
  const stale = [];
  const draftCalls = [];

  class UpstreamStorage extends Storage {
    async store(assetType, dataFormat, data, assetId) {
      await storeGate;
      const bytes = new Uint8Array(data);
      return {
        id: assetId,
        status: 'ok',
        asset: {
          assetId: String(assetId),
          dataFormat,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          sizeBytes: bytes.byteLength,
        },
      };
    }
  }

  const api = loadHost('storage', {
    fetch: async (url, init) => {
      assert.match(String(url), /\/draft$/);
      draftCalls.push(JSON.parse(init.body));
      return new globalThis.Response(JSON.stringify({ status: 'ok', revision: 8 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    crypto: webcrypto,
    AbortController: globalThis.AbortController,
    ArrayBuffer,
    Uint8Array,
  }).AsaBlocksStorage;

  const standalone = {
    ScratchStorage: UpstreamStorage,
    buildDefaultProject: standaloneFixture().buildDefaultProject,
  };
  const storage = api.createReadOnlyStorage(standalone, {
    projectId: PROJECT_ID,
    projectJson: null,
    assets: [],
    draftRevision: 7,
    apiOrigin: API_ORIGIN,
    getRuntimeToken: () => RUNTIME_TOKEN,
    canSave: true,
    getProjectGeneration: () => generation,
    onSaveCompletedStale: (value) => stale.push(value),
  });

  const assetId = '9'.repeat(32);
  const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
  const storePromise = storage.scratchStorage.store(
    storage.scratchStorage.AssetType.ImageVector,
    'svg',
    bytes,
    assetId,
  );

  generation = 6;
  releaseStore();
  await storePromise;

  const projectJson = {
    targets: [
      {
        name: 'Saved A',
        costumes: [{ assetId, dataFormat: 'svg' }],
        sounds: [],
      },
    ],
    monitors: [],
    extensions: [],
  };
  const result = await storage.saveProject(PROJECT_ID, JSON.stringify(projectJson), {});

  assert.equal(result.id, PROJECT_ID);
  assert.equal(draftCalls.length, 1);
  assert.equal(stale.length, 1);
  assert.equal(stale[0].savedGeneration, 5);
  assert.equal(stale[0].latestGeneration, 6);
  assert.equal(stale[0].revision, 8);
});

for (const status of [400, 401, 403, 409, 429, 503]) {
  test(`asset PUT HTTP ${status} fails closed before draft PUT`, async () => {
    const asset = snapshotAsset('d'.repeat(32), 'png', Uint8Array.from([10, 11, 12]));
    const { storage, calls } = createPersistenceStorage({ assetStatus: status });
    await assert.rejects(storeCanonicalAsset(storage, asset), /asset_write_failed/);
    assert.equal(calls.filter((call) => call.kind === 'draft').length, 0);
    assert.equal(storage.getConfirmedRevision(), 7);
  });
}

test('asset PUT network and canonical-reference mismatch fail closed before draft PUT', async () => {
  const asset = snapshotAsset('e'.repeat(32), 'svg', new TextEncoder().encode('<svg/>'));
  for (const [options, expected] of [
    [{ assetNetworkFailure: true }, /asset network/],
    [
      {
        assetPayload: (reference) => ({
          status: 'ok',
          asset: { ...reference, sha256: '0'.repeat(64) },
        }),
      },
      /asset_reference_mismatch/,
    ],
    [{ assetPayload: { status: 'ok' } }, /asset_reference_mismatch/],
  ]) {
    const { storage, calls } = createPersistenceStorage(options);
    await assert.rejects(storeCanonicalAsset(storage, asset), expected);
    assert.equal(calls.filter((call) => call.kind === 'draft').length, 0);
    assert.equal(storage.getConfirmedRevision(), 7);
  }
});

for (const status of [400, 401, 403, 409, 429, 503]) {
  test(`draft PUT HTTP ${status} never advances confirmed revision`, async () => {
    const asset = snapshotAsset('f'.repeat(32), 'png', Uint8Array.from([13, 14, 15]));
    const { storage, calls } = createPersistenceStorage({ draftStatus: status });
    await storeCanonicalAsset(storage, asset);
    await assert.rejects(
      storage.saveProject(PROJECT_ID, JSON.stringify(projectWithAssets('Draft failure', [asset]))),
      /draft_write_failed/,
    );
    assert.equal(calls.filter((call) => call.kind === 'asset').length, 1);
    assert.equal(calls.filter((call) => call.kind === 'draft').length, 1);
    assert.equal(storage.getConfirmedRevision(), 7);
  });
}

test('draft network and malformed success never advance confirmed revision', async () => {
  const asset = snapshotAsset('1'.repeat(32), 'png', Uint8Array.from([16, 17, 18]));
  for (const options of [
    { draftNetworkFailure: true },
    { draftPayload: { status: 'ok' } },
    { draftPayload: { status: 'ok', revision: 7 } },
    { draftPayload: { status: 'nope', revision: 8 } },
  ]) {
    const { storage } = createPersistenceStorage(options);
    await storeCanonicalAsset(storage, asset);
    await assert.rejects(
      storage.saveProject(
        PROJECT_ID,
        JSON.stringify(projectWithAssets('Draft malformed', [asset])),
      ),
      /draft_write_failed|draft_revision_invalid/,
    );
    assert.equal(storage.getConfirmedRevision(), 7);
  }
});

test('status reporter sends bounded dirty generation and native thumbnail revision', () => {
  const calls = [];
  const reporter = loadHost('status').AsaBlocksStatus.createStatusReporter({
    parentWindow: {
      postMessage(message, targetOrigin) {
        calls.push({ message, targetOrigin });
      },
    },
    targetOrigin: API_ORIGIN,
    getBinding: () => ({
      protocolVersion: 1,
      projectId: PROJECT_ID,
      sessionNonce: 'nonce',
    }),
  });
  reporter.projectDirty(3);
  reporter.thumbnailReady(8, 'data:image/png;base64,AAAA');
  reporter.homeRequest();
  assert.equal(calls[0].targetOrigin, API_ORIGIN);
  assert.equal(calls[0].message.protocolVersion, 1);
  assert.equal(calls[0].message.projectId, PROJECT_ID);
  assert.equal(calls[0].message.sessionNonce, 'nonce');
  assert.equal(calls[0].message.messageType, 'ASA_BLOCKS_STATUS');
  assert.equal(calls[0].message.status, 'project-dirty');
  assert.equal(calls[0].message.generation, 3);
  assert.equal(calls[1].message.messageType, 'ASA_BLOCKS_THUMBNAIL_READY');
  assert.equal(calls[1].message.sourceRevision, 8);
  assert.equal(calls[1].message.imageDataUrl, 'data:image/png;base64,AAAA');
  assert.deepEqual(JSON.parse(JSON.stringify(calls[2].message)), {
    protocolVersion: 1,
    projectId: PROJECT_ID,
    sessionNonce: 'nonce',
    messageType: 'ASA_BLOCKS_HOME_REQUEST',
  });
});

function protocolHarness(
  timers = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout },
) {
  const handlers = new Map();
  const requests = [];
  const parent = { postMessage: (message, origin) => requests.push({ message, origin }) };
  const calls = [];
  const rejections = [];
  const api = loadHost('protocol', {
    URL,
    ...timers,
    window: {
      addEventListener: (event, handler) => handlers.set(event, handler),
      removeEventListener: (event) => handlers.delete(event),
    },
  }).AsaBlocksProtocol;
  const protocol = api.createChildProtocol({
    parentWindow: parent,
    expectedParentOrigin: API_ORIGIN,
    onInit: (...args) => calls.push(args),
    onRejected: (reason) => rejections.push(reason),
  });
  protocol.start();
  return { handlers, parent, calls, rejections, protocol, requests };
}

test('expired concurrent requests wait for one bound token update, rejecting forged updates', async () => {
  const f = protocolHarness();
  const emit = (data, source = f.parent, origin = API_ORIGIN) =>
    f.handlers.get('message')({ source, origin, data });
  emit(validInitMessage());
  const first = f.protocol.requestRuntimeTokenRefresh(RUNTIME_TOKEN);
  assert.equal(first, f.protocol.requestRuntimeTokenRefresh(RUNTIME_TOKEN));
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].origin, API_ORIGIN);
  assert.equal(f.requests[0].message.messageType, 'ASA_BLOCKS_TOKEN_REFRESH_REQUIRED');
  let finished = false;
  first.then(() => {
    finished = true;
  });
  const update = {
    ...validInitMessage(),
    messageType: 'ASA_BLOCKS_TOKEN_UPDATE',
    runtimeToken: 'fresh.payload.signature',
  };
  emit(update, {});
  emit(update, f.parent, 'https://untrusted.example');
  emit({ ...update, sessionNonce: 'other' });
  emit({ ...update, runtimeToken: RUNTIME_TOKEN });
  await Promise.resolve();
  assert.equal(finished, false);
  emit(update);
  assert.equal(await first, true);
  assert.equal(f.protocol.getRuntimeToken(), 'fresh.payload.signature');
  assert.equal(await f.protocol.requestRuntimeTokenRefresh(RUNTIME_TOKEN), true);
  assert.equal(f.requests.length, 1);
  f.protocol.dispose();
});

test('token refresh has a deadline and disposal settles pending saves without accepting authority', async () => {
  const timers = new Map();
  const f = protocolHarness({
    setTimeout: (fn, delay) => {
      assert.equal(delay, 15_000);
      timers.set(1, fn);
      return 1;
    },
    clearTimeout: (id) => timers.delete(id),
  });
  f.handlers.get('message')({ source: f.parent, origin: API_ORIGIN, data: validInitMessage() });
  const timeout = f.protocol.requestRuntimeTokenRefresh(RUNTIME_TOKEN);
  timers.get(1)();
  assert.equal(await timeout, false);
  const stopped = f.protocol.requestRuntimeTokenRefresh(RUNTIME_TOKEN);
  f.protocol.dispose();
  assert.equal(await stopped, false);
  assert.equal(timers.size, 0);
  assert.equal(await f.protocol.requestRuntimeTokenRefresh(RUNTIME_TOKEN), false);
});

function validInitMessage(overrides = {}) {
  return {
    messageType: 'ASA_BLOCKS_INIT',
    protocolVersion: 1,
    mode: 'editor',
    projectId: PROJECT_ID,
    sessionNonce: 'nonce',
    runtimeToken: RUNTIME_TOKEN,
    draftRevision: 4,
    projectJson: {
      targets: [{ costumes: [], sounds: [] }],
      monitors: [],
      extensions: [],
    },
    hasProjectJson: true,
    assets: [],
    apiOrigin: API_ORIGIN,
    recoveryPrincipalKey: '33333333-3333-4333-8333-333333333333',
    ...overrides,
  };
}

test('accepted child INIT exposes validated bootstrap but keeps capability protocol-owned memory only', () => {
  const { handlers, parent, calls, protocol } = protocolHarness();
  const message = validInitMessage();
  handlers.get('message')({ source: {}, origin: API_ORIGIN, data: message });
  assert.equal(calls.length, 0);
  handlers.get('message')({ source: parent, origin: API_ORIGIN, data: message });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0].runtimeToken, undefined);
  assert.equal(calls[0][1].apiOrigin, API_ORIGIN);
  assert.equal(calls[0][1].draftRevision, 4);
  assert.equal(calls[0][1].hasProjectJson, true);
  assert.equal(JSON.stringify(calls[0]).includes(RUNTIME_TOKEN), false);
  assert.equal(protocol.getRuntimeToken(), RUNTIME_TOKEN);

  handlers.get('message')({
    source: parent,
    origin: API_ORIGIN,
    data: {
      messageType: 'ASA_BLOCKS_TOKEN_UPDATE',
      protocolVersion: 1,
      projectId: PROJECT_ID,
      sessionNonce: 'nonce',
      runtimeToken: 'rotated.payload.signature',
    },
  });
  assert.equal(protocol.getRuntimeToken(), 'rotated.payload.signature');
  protocol.dispose();
  assert.equal(protocol.getRuntimeToken(), null);
});

test('child INIT accepts canonical Scratch media without md5ext when assets are declared', () => {
  const assetId = 'd'.repeat(32);
  const soundId = 'f'.repeat(32);
  const { handlers, parent, calls, rejections } = protocolHarness();
  handlers.get('message')({
    source: parent,
    origin: API_ORIGIN,
    data: validInitMessage({
      projectJson: {
        targets: [
          {
            costumes: [{ assetId, dataFormat: 'svg' }],
            sounds: [{ assetId: soundId, dataFormat: 'wav' }],
          },
        ],
        monitors: [],
        extensions: [],
      },
      assets: [
        { assetId, dataFormat: 'svg', sha256: 'e'.repeat(64), sizeBytes: 1 },
        { assetId: soundId, dataFormat: 'wav', sha256: 'a'.repeat(64), sizeBytes: 1 },
      ],
    }),
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(rejections, []);
});

test('child INIT rejects an incorrect declared sound md5ext', () => {
  const assetId = 'f'.repeat(32);
  const { handlers, parent, calls, rejections } = protocolHarness();
  handlers.get('message')({
    source: parent,
    origin: API_ORIGIN,
    data: validInitMessage({
      projectJson: {
        targets: [
          {
            costumes: [],
            sounds: [{ assetId, dataFormat: 'wav', md5ext: `${'e'.repeat(32)}.wav` }],
          },
        ],
        monitors: [],
        extensions: [],
      },
      assets: [{ assetId, dataFormat: 'wav', sha256: 'a'.repeat(64), sizeBytes: 1 }],
    }),
  });
  assert.equal(calls.length, 0);
  assert.ok(rejections.includes('bootstrap'));
});

for (const [name, override] of [
  ['untrusted api origin', { apiOrigin: 'https://evil.example' }],
  ['hasProjectJson mismatch', { projectJson: null, hasProjectJson: true }],
  ['malformed assets', { assets: [{ assetId: 'bad' }] }],
  [
    'undeclared project media',
    {
      projectJson: {
        targets: [
          {
            costumes: [
              {
                assetId: 'd'.repeat(32),
                dataFormat: 'svg',
                md5ext: `${'d'.repeat(32)}.svg`,
              },
            ],
            sounds: [],
          },
        ],
        monitors: [],
        extensions: [],
      },
      assets: [],
    },
  ],
]) {
  test(`child INIT rejects ${name} fail closed`, () => {
    const { handlers, parent, calls, rejections } = protocolHarness();
    handlers.get('message')({
      source: parent,
      origin: API_ORIGIN,
      data: validInitMessage(override),
    });
    assert.equal(calls.length, 0);
    assert.ok(rejections.includes('bootstrap'));
  });
}

for (const [query, mode, delegated] of [
  ['?asaStatus=parent', 'editor', true],
  ['', 'editor', false],
  ['?asaStatus=unknown', 'editor', false],
  ['?asaStatus=parent', 'player', false],
]) {
  test(`status delegation is opt-in after trusted INIT: ${query} / ${mode}`, async () => {
    const shell = { dataset: {} };
    const status = { hidden: false, textContent: '' };
    let handlers;
    const intervals = new Map();
    const reported = [];
    const root = {};
    loadHost('main', {
      URL,
      window: {
        parent: {},
        location: { href: `https://scratch.example/${query}` },
        addEventListener() {},
        setInterval(callback, milliseconds) {
          assert.equal(milliseconds, 15_000);
          intervals.set(1, callback);
          return 1;
        },
        clearInterval(id) {
          intervals.delete(id);
        },
      },
      document: {
        addEventListener() {},
        querySelector: (selector) =>
          selector === '[data-asa-host-shell]' ? shell : { getAttribute: () => API_ORIGIN },
        getElementById: (id) => (id === 'runtime-status' ? status : root),
      },
      GUI: Object.fromEntries(
        [
          'EditorState',
          'createStandaloneRoot',
          'setAppElement',
          'ScratchStorage',
          'buildDefaultProject',
          'setProjectId',
        ].map((name) => [name, () => {}]),
      ),
      AsaBlocksProtocol: {
        createChildProtocol: (options) => {
          handlers = options;
          return {
            start() {},
            getBinding() {
              return {};
            },
            getRuntimeToken() {
              return RUNTIME_TOKEN;
            },
          };
        },
      },
      AsaBlocksStatus: {
        createStatusReporter: () => ({
          status(value) {
            reported.push(value);
          },
          fatal(code) {
            assert.fail('Unexpected initialization failure: ' + code);
          },
        }),
      },
      AsaBlocksRecovery: {},
      AsaBlocksEditor: {
        mountEditor: ({ onReady }) => {
          onReady();
          return { dispose: async () => {}, startup: Promise.resolve() };
        },
      },
    });
    assert.equal(status.hidden, false, 'URL alone must not hide setup/error messages');
    handlers.onInit(
      { mode },
      {
        apiOrigin: API_ORIGIN,
        draftRevision: 0,
        projectJson: null,
        hasProjectJson: false,
        assets: [],
        recoveryPrincipalKey: '33333333-3333-4333-8333-333333333333',
      },
    );
    await Promise.resolve();
    assert.equal(status.hidden, delegated);
    assert.match(status.textContent, /Учебный проект готов/);
    assert.equal(intervals.size, 1, 'ready mounts exactly one health heartbeat');
    intervals.get(1)();
    assert.deepEqual(reported, ['init-accepted', 'editor-ready', 'runtime-heartbeat']);
    assert.equal(
      handlers.onTokenUpdate,
      undefined,
      'token rotation must have no user-visible status',
    );
    handlers.onStop();
    await Promise.resolve();
    assert.equal(intervals.size, 0, 'stop removes the existing heartbeat');
    assert.equal(reported.at(-1), 'stopped');
  });
}
