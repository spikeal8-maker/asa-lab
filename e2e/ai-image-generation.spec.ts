import {
  AI_IMAGE_PRESETS,
  type AiImageGenerationJob,
  type AiImageJobState,
  type AiImageGenerationAdminConfig,
  type AiImageProfileAdminEntry,
  type AiImageProfileCatalog,
  type AiImageProfileManifest,
  type AiImageProfileParameter,
  type AiImageProfileProbe,
  type AiImageRecipe,
  type AiImageSize,
} from '../packages/contracts/src/ai-image-generation';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { AI_IMAGE_UNAVAILABLE } from '../packages/contracts/src/ai-chat-feedback';
import { AI_TOOL_IDS, AI_TOOL_LABELS } from '../packages/contracts/src/ai-tools';
import {
  profileDefinitionDigest,
  validateImportedManifest,
} from '../apps/api/src/ai-image-profiles';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { aiAdminFixture } from '../apps/web/src/admin/testing/ai-admin-config.fixture';
import { generationPolicyFixture } from '../apps/web/src/admin/testing/ai-generation-policy.fixture';

function profileFixture(
  manifest: AiImageProfileManifest,
  recipe: AiImageRecipe,
  digest: string,
  legacyEnabled = false,
): AiImageProfileAdminEntry {
  const parameters: AiImageProfileParameter[] = [];
  if (manifest.slots.steps)
    parameters.push({
      key: 'steps',
      kind: 'integer',
      min: 1,
      max: 100,
      step: 1,
      value: manifest.defaults.steps ?? 4,
    });
  if (manifest.slots.cfg)
    parameters.push({
      key: 'cfg',
      kind: 'number',
      min: 0,
      max: 20,
      step: 0.1,
      value: manifest.defaults.cfg ?? 1,
    });
  if (manifest.slots.sampler)
    parameters.push({
      key: 'sampler',
      kind: 'enum',
      values: ['euler', 'er_sde'],
      value: manifest.defaults.sampler ?? 'euler',
    });
  if (manifest.slots.scheduler)
    parameters.push({
      key: 'scheduler',
      kind: 'enum',
      values: ['normal', 'simple'],
      value: manifest.defaults.scheduler ?? 'normal',
    });
  if (manifest.slots.negativePrompt)
    parameters.push({
      key: 'negativePrompt',
      kind: 'text',
      maxLength: 3000,
      value: manifest.defaults.negativePrompt ?? '',
    });
  return {
    recipe,
    digest,
    manifest,
    name: manifest.name,
    architecture: manifest.architecture,
    sizes: manifest.sizes,
    ready: true,
    reason: null,
    issues: [],
    parameters,
    availableToUsers: legacyEnabled,
    publishedSizes: legacyEnabled ? manifest.sizes : [],
    approvedSizes: [],
    legacyEnabled,
  };
}

/** Real immutable seed data; discovery/probes below are browser fixtures, never a GPU test. */
function seededProfileFixtures(): AiImageProfileAdminEntry[] {
  const migration = readFileSync('migrations/0341_ai_image_profiles.sql', 'utf8');
  const definitions = [...migration.matchAll(/\$asa_profile\$(.*?)\$asa_profile\$/gs)];
  if (definitions.length !== 3) throw new Error('Expected the three immutable profile seeds');
  return definitions.map((definition, index) => {
    const canonical = definition[1]!;
    const manifest = JSON.parse(canonical) as AiImageProfileManifest;
    const recipe: AiImageRecipe =
      index === 0
        ? 'flux2-klein-4b-v1'
        : index === 1
          ? 'flux2-klein-4b-fp8-izo-v1'
          : `${manifest.id}@${manifest.version}`;
    return profileFixture(
      manifest,
      recipe,
      createHash('sha256').update(canonical).digest('hex'),
      index < 2,
    );
  });
}

async function imageFixture(page: Page) {
  let policy = generationPolicyFixture();
  let search = {
    schemaVersion: 1,
    provider: 'searxng',
    enabled: true,
    configured: true,
    weatherConfigured: true,
    weatherEnabled: true,
    operationsPerHour: 100,
    configurationVersion: 2,
    allowedDomains: [] as string[],
    blockedDomains: [] as string[],
    searchInstructions: '',
  };
  let conflict = false;
  const writes: Record<string, unknown>[] = [];
  const errors: string[] = [];
  const imagePosts: Record<string, unknown>[] = [];
  const imageReads: string[] = [];
  const imageCancels: { method: string; path: string }[] = [];
  const imports: Record<string, unknown>[] = [];
  const checks: Record<string, unknown>[] = [];
  const publications: Record<string, unknown>[] = [];
  const probePosts: Record<string, unknown>[] = [];
  const probeReads: string[] = [];
  const probeCancels: string[] = [];
  let catalogReads = 0;
  let catalogUnavailable = false;
  let uncertainProbe = false;
  let probeMissing = false;
  let deniedProbe: { status: number; code: string } | null = null;
  const threadId = '70000000-0000-4000-8000-000000000001';
  let requestId = '';
  let state: AiImageJobState = 'admitted';
  let acceptedPrompt = 'Птица на дереве';
  let acceptedRecipe: AiImageRecipe | undefined;
  let acceptedProfileName: string | undefined;
  let queuePaused = false;
  let uncertain = false;
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMfoAAAAASUVORK5CYII=',
    'base64',
  );
  const image = () => ({
    requestId,
    width: 512,
    height: 512,
    mimeType: 'image/png' as const,
    sizeBytes: png.length,
    downloadUrl: '/ignore/untrusted-url',
    ...(acceptedRecipe ? { recipe: acceptedRecipe } : {}),
    ...(acceptedProfileName ? { profileName: acceptedProfileName } : {}),
  });
  let imageConfig: AiImageGenerationAdminConfig = {
    configurationVersion: 1,
    enabled: true,
    dailyLimit: 10,
    globalConcurrency: 1,
    sizes: AI_IMAGE_PRESETS.map((p) => p.id),
    ready: true,
    reason: null,
    recipe: 'flux2-klein-4b-v1',
  };
  let catalog: AiImageProfileCatalog = {
    registryVersion: 3,
    endpointRevision: 2,
    endpointFingerprint: 'a'.repeat(64),
    activeRecipe: imageConfig.recipe,
    probeDailyLimit: 10,
    probeRemainingToday: 10,
    profiles: seededProfileFixtures(),
    discovery: {
      connected: true,
      version: '0.46.0',
      reason: null,
      diffusionModels: ['flux-2-klein-4b-fp8.safetensors'],
      textEncoders: ['qwen_3_4b.safetensors', 'qwen_3_4b_fp4_flux2.safetensors'],
      vaeModels: ['flux2-vae.safetensors'],
      checkpoints: ['sd_xl_base_1.0.safetensors'],
      nodes: [
        'SaveImage',
        'KSampler',
        'CheckpointLoaderSimple',
        'CLIPTextEncode',
        'EmptyLatentImage',
        'VAEDecode',
      ],
    },
  };
  const probes = new Map<string, AiImageProfileProbe>();
  const publicStatus = () => {
    const active = catalog.profiles.find((entry) => entry.recipe === imageConfig.recipe);
    return {
      ...imageConfig,
      ready: active?.ready ?? false,
      sizes: active?.ready ? active.publishedSizes : [],
      remainingToday: 10,
      profiles: catalog.profiles
        .filter((entry) => entry.availableToUsers)
        .map((entry) => ({
          recipe: entry.recipe,
          name: entry.name,
          architecture: entry.architecture,
          ready: entry.ready && entry.publishedSizes.length > 0,
          reason: entry.reason,
          sizes: entry.ready ? entry.publishedSizes : [],
        })),
    };
  };
  const receipt = (): AiImageGenerationJob => ({
    threadId,
    requestId,
    state,
    prompt: acceptedPrompt,
    createdAt: '2026-10-26T00:00:00Z',
    cancelRequested: state === 'cancelled',
    queuePaused: state === 'admitted' && queuePaused,
    errorCode: null,
    image: state === 'complete' ? image() : null,
    ...(acceptedRecipe ? { recipe: acceptedRecipe } : {}),
    ...(acceptedProfileName ? { profileName: acceptedProfileName } : {}),
  });

  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (data: unknown, status = 200) => route.fulfill({ json: data, status });
    if (path === '/api/auth/me')
      return json({
        authenticated: true,
        account: {
          id: '20000000-0000-4000-8000-000000000001',
          displayName: 'Администратор',
          email: 'admin@example.test',
        },
        user: {
          id: '20000000-0000-4000-8000-000000000001',
          displayName: 'Администратор',
          email: 'admin@example.test',
        },
        capabilities: [{ capability: 'platform_admin', state: 'verified' }],
        workspaces: [
          {
            workspaceId: '10000000-0000-4000-8000-000000000001',
            kind: 'personal',
            title: 'Личное',
            role: 'owner',
          },
        ],
        activeWorkspace: { workspaceId: '10000000-0000-4000-8000-000000000001', kind: 'personal' },
        navigation: { classes: false, classroomManagement: false, contentAuthoring: false },
        timeZone: 'Europe/Moscow',
      });
    if (path === '/api/admin/v1/me')
      return json({
        administrator: true,
        principalId: '30000000-0000-4000-8000-000000000001',
        accountId: '20000000-0000-4000-8000-000000000001',
        displayName: 'Администратор',
        activeWorkspaceId: '10000000-0000-4000-8000-000000000001',
        scopes: [
          {
            kind: 'platform',
            id: null,
            title: 'ASA Lab',
            role: 'platform_admin',
            permissions: ['administration.open', 'administration.operations.read'],
          },
        ],
      });
    if (path === '/api/account/presentation')
      return json({ motion: 'system', sidebar: 'expanded', revision: 0 });
    if (path === '/api/account/avatar') return json({ avatarDataUrl: null });
    if (path === '/api/class-join/me') return json({ authenticated: false });
    if (path === '/api/auth/max/status')
      return json({
        linked: false,
        verifiedAt: null,
        firstAuthenticatedAt: null,
        promptDue: false,
        promptDismissedUntil: null,
        available: false,
      });
    if (path === '/api/auth/max/config') return json({ enabled: false, launchUrl: null });
    if (path === '/api/admin/v1/ai') return json(aiAdminFixture());
    if (path === '/api/admin/v1/ai/tool-policy')
      return json({
        schemaVersion: 1,
        configurationVersion: 1,
        tools: AI_TOOL_IDS.map((id) => ({
          id,
          label: AI_TOOL_LABELS[id],
          enabled: true,
          instructions: '',
          available: true,
          reason: null,
          parameters: [],
          resultDescription: 'Результат инструмента',
          hardLimits: ['Сохраняется только собственный результат'],
        })),
      });
    if (path === '/api/admin/v1/ai/ollama')
      return json({
        enabled: false,
        model: 'gemma4:12b',
        baseUrl: 'http://127.0.0.1:11434',
        revision: 1,
        updatedAt: null,
      });
    if (path === '/api/admin/v1/ai/comfyui/settings')
      return json({
        configurationVersion: 2,
        baseUrl: 'http://192.168.1.112:8188',
        source: 'saved',
      });
    if (path === '/api/admin/v1/ai/comfyui/status')
      return json({
        connected: true,
        baseUrl: 'http://192.168.1.112:8188',
        version: '0.19.3',
        diffusionModels: ['flux-2-klein-4b-fp8.safetensors'],
        textEncoders: ['qwen_3_4b_fp4_flux2.safetensors'],
        vaeModels: ['flux2-vae.safetensors'],
        fluxKlein4bFound: true,
        recipe: 'flux2-klein-4b-v1',
        recipeReady: true,
        recipeReason: null,
        devices: [{ name: 'cuda:0 NVIDIA GeForce RTX 3060', vramTotalBytes: 12 * 1024 ** 3 }],
        checkedAt: '2026-10-26T09:00:00Z',
      });
    if (path === '/api/admin/v1/ai/generation-policy') {
      if (request.method() === 'PUT') {
        const body = request.postDataJSON();
        writes.push(body);
        if (conflict)
          return json({ error: { code: 'changed', message: 'private server detail' } }, 409);
        policy = {
          ...policy,
          systemPrompt: body.systemPrompt,
          defaultModel: body.defaultModel,
          allowedModels: body.allowedModels,
          configurationVersion: policy.configurationVersion + 1,
        };
      }
      return json(policy);
    }
    if (path === '/api/admin/v1/ai/web-search') {
      if (request.method() === 'PUT') {
        const body = request.postDataJSON();
        writes.push(body);
        search = { ...search, ...body, configurationVersion: search.configurationVersion + 1 };
      }
      return json(search);
    }

    if (path === '/api/admin/v1/ai/images/catalog') {
      catalogReads += 1;
      return catalogUnavailable
        ? json(
            {
              error: {
                code: 'unavailable',
                message: 'Каталог временно недоступен. Повторите обновление.',
              },
            },
            503,
          )
        : json(catalog);
    }
    if (path === '/api/admin/v1/ai/images/profiles/import') {
      const body = request.postDataJSON() as Record<string, unknown>;
      imports.push(body);
      const definition = { ...body };
      delete definition['requestId'];
      delete definition['registryVersion'];
      const submitted = definition as unknown as AiImageProfileManifest;
      if (Object.values(submitted.workflow).some((node) => node.class_type === 'ExecutePython'))
        return json(
          {
            error: {
              code: 'ai_image_profile_invalid',
              message: 'Workflow содержит неподдерживаемый узел.',
              issues: [
                {
                  code: 'profile_node_unsupported',
                  nodeId: 'unsafe',
                  message: 'ExecutePython не разрешён.',
                  remedy: 'Удалите исполняемый код и используйте проверенные native-узлы.',
                },
              ],
            },
          },
          400,
        );
      if (body['registryVersion'] !== catalog.registryVersion)
        return json(
          {
            error: {
              code: 'ai_image_registry_changed',
              message: 'Каталог изменился. Обновите каталог.',
            },
          },
          409,
        );
      // The API binds defaults to slots before persisting the immutable definition.
      // Raw template values are not the saved workflow or its digest.
      const manifest = validateImportedManifest(submitted);
      const entry = profileFixture(
        manifest,
        `${manifest.id}@${manifest.version}`,
        profileDefinitionDigest(manifest),
      );
      catalog = {
        ...catalog,
        registryVersion: catalog.registryVersion + 1,
        profiles: [...catalog.profiles, entry],
      };
      return json(catalog, 201);
    }
    const profileAction = path.match(
      /^\/api\/admin\/v1\/ai\/images\/profiles\/([^/]+)\/(check|probes|publication)$/u,
    );
    if (profileAction) {
      const recipe = decodeURIComponent(profileAction[1]!) as AiImageRecipe;
      const entry = catalog.profiles.find((profile) => profile.recipe === recipe);
      if (!entry) return json({ error: { code: 'not_found', message: 'Профиль не найден.' } }, 404);
      const body = request.postDataJSON() as Record<string, unknown>;
      const identity = {
        recipe,
        profileDigest: entry.digest,
        endpointRevision: catalog.endpointRevision,
        endpointFingerprint: catalog.endpointFingerprint,
      };
      if (profileAction[2] === 'check') {
        checks.push({ ...body, recipe });
        return json({
          ...identity,
          ready: entry.ready,
          reason: entry.reason,
          issues: entry.issues,
          parameters: entry.parameters,
          checkedSizes: entry.sizes,
        });
      }
      if (profileAction[2] === 'publication') {
        publications.push({ ...body, recipe });
        const sizes = body['sizes'] as AiImageSize[];
        if (body['availableToUsers'] && sizes.some((size) => !entry.approvedSizes.includes(size)))
          return json(
            {
              error: {
                code: 'ai_image_profile_test_required',
                message: 'Сначала завершите пробную генерацию выбранного размера.',
              },
            },
            409,
          );
        if (
          body['registryVersion'] !== catalog.registryVersion ||
          body['profileDigest'] !== entry.digest
        )
          return json(
            { error: { code: 'ai_image_registry_changed', message: 'Каталог изменился.' } },
            409,
          );
        catalog = {
          ...catalog,
          registryVersion: catalog.registryVersion + 1,
          profiles: catalog.profiles.map((profile) =>
            profile.recipe === recipe
              ? {
                  ...profile,
                  availableToUsers: body['availableToUsers'] === true,
                  publishedSizes: sizes,
                  legacyEnabled: false,
                }
              : profile,
          ),
        };
        return json(catalog);
      }
      probePosts.push({ ...body, recipe });
      if (deniedProbe)
        return json(
          { error: { code: deniedProbe.code, message: 'Проба не принята.' } },
          deniedProbe.status,
        );
      const id = String(body['requestId']);
      const probe: AiImageProfileProbe = {
        ...identity,
        size: body['size'] as AiImageSize,
        elapsedMs: null,
        imageSha256: null,
        job: {
          requestId: id,
          threadId: '70000000-0000-4000-8000-000000000099',
          recipe,
          profileName: entry.name,
          purpose: 'profile_test',
          size: body['size'] as AiImageSize,
          prompt: String(body['prompt']),
          state: 'admitted',
          createdAt: '2026-12-01T00:00:00Z',
          cancelRequested: false,
          errorCode: null,
          image: null,
        },
      };
      probes.set(id, probe);
      return uncertainProbe ? route.abort() : json(probe, 201);
    }
    const probeAction = path.match(
      /^\/api\/admin\/v1\/ai\/images\/profile-probes\/([^/]+)(\/cancel)?$/u,
    );
    if (probeAction) {
      const id = probeAction[1]!;
      if (request.method() === 'GET') probeReads.push(id);
      const probe = probes.get(id);
      if (!probe || probeMissing)
        return json(
          { error: { code: 'ai_image_not_found', message: 'Результат ещё неизвестен.' } },
          404,
        );
      if (probeAction[2]) {
        probeCancels.push(id);
        const cancelled = {
          ...probe,
          job: { ...probe.job, state: 'cancelled' as const, cancelRequested: true },
        };
        probes.set(id, cancelled);
        return json(cancelled);
      }
      return json(probe);
    }

    if (path === '/api/admin/v1/ai/images') {
      if (request.method() === 'PUT') {
        writes.push(request.postDataJSON());
        imageConfig = {
          ...imageConfig,
          ...request.postDataJSON(),
          configurationVersion: imageConfig.configurationVersion + 1,
        };
        catalog = { ...catalog, activeRecipe: imageConfig.recipe };
      }
      return json(imageConfig);
    }
    if (path === '/api/ai/scopes') return json({ personal: true, items: [] });
    if (path === '/api/ai/status')
      return json({
        enabled: false,
        model: '',
        availableModels: [],
        reason: 'ai_provider_unconfigured',
      });
    if (path === '/api/ai/image-generation/status') return json(publicStatus());
    if (path === '/api/ai/threads')
      return request.method() === 'POST'
        ? json({ id: threadId })
        : json({
            items: [
              { id: threadId, title: 'Локальные изображения', updatedAt: '2026-10-26T00:00:00Z' },
            ],
          });
    if (path.endsWith('/messages'))
      return json({
        items:
          state === 'complete'
            ? [
                {
                  id: 'u1',
                  role: 'user',
                  content: 'Птица на дереве',
                  createdAt: '2026-10-26T00:00:00Z',
                  requestId,
                  generationKind: 'image',
                },
                {
                  id: 'a1',
                  role: 'assistant',
                  content: 'Изображение создано.',
                  createdAt: '2026-10-26T00:00:01Z',
                  requestId,
                  generationKind: 'image',
                  generatedImages: [image()],
                },
              ]
            : [],
      });
    if (path.endsWith('/image-generations') && request.method() === 'POST') {
      const body = request.postDataJSON();
      imagePosts.push(body);
      requestId = body.requestId;
      acceptedPrompt = body.prompt;
      acceptedRecipe = body.recipe ?? imageConfig.recipe;
      acceptedProfileName = catalog.profiles.find((entry) => entry.recipe === acceptedRecipe)?.name;
      if (uncertain) return route.abort();
      return json(receipt());
    }
    if (path.includes('/image-generations/')) {
      if (request.method() === 'GET') imageReads.push(path);
      if (path.endsWith('/image')) return route.fulfill({ contentType: 'image/png', body: png });
      const profileProbe = [...probes.values()].find((probe) =>
        path.includes('/image-generations/' + probe.job.requestId),
      );
      if (profileProbe) return json(profileProbe.job);
      if (path.endsWith('/cancel')) {
        imageCancels.push({ method: request.method(), path });
        state = 'cancelled';
      }
      return json(receipt());
    }
    return json({ items: [], meta: { total: 0 } });
  });
  return {
    writes,
    errors,
    imagePosts,
    imageReads,
    imageCancels,
    imports,
    checks,
    publications,
    probePosts,
    probeReads,
    probeCancels,
    catalog: () => catalog,
    catalogReads: () => catalogReads,
    catalogUnavailable: (value = true) => {
      catalogUnavailable = value;
    },
    updateProfiles: (
      update: (
        profiles: readonly AiImageProfileAdminEntry[],
      ) => readonly AiImageProfileAdminEntry[],
    ) => {
      catalog = { ...catalog, profiles: update(catalog.profiles) };
    },
    discoverCheckpoint: (filename: string) => {
      catalog = {
        ...catalog,
        discovery: {
          ...catalog.discovery,
          checkpoints: [...catalog.discovery.checkpoints, filename],
        },
      };
    },
    disableGeneration: () => {
      imageConfig = { ...imageConfig, enabled: false };
    },
    setAllowedSizes: (sizes: readonly AiImageSize[]) => {
      imageConfig = { ...imageConfig, sizes };
    },
    uncertainProbe: (missing = false) => {
      uncertainProbe = true;
      probeMissing = missing;
    },
    denyProbe: (status: number, code: string) => {
      deniedProbe = { status, code };
    },
    seedLegacyJob: (id: string) => {
      requestId = id;
      acceptedRecipe = imageConfig.recipe;
      acceptedProfileName = catalog.profiles.find((entry) => entry.recipe === acceptedRecipe)?.name;
    },
    completeProbe: () => {
      for (const [id, probe] of probes) {
        const preset = AI_IMAGE_PRESETS.find((entry) => entry.id === probe.size)!;
        probes.set(id, {
          ...probe,
          elapsedMs: 12600,
          imageSha256: 'b'.repeat(64),
          job: {
            ...probe.job,
            state: 'complete',
            image: {
              requestId: id,
              recipe: probe.recipe,
              profileName: probe.job.profileName!,
              width: preset.width,
              height: preset.height,
              mimeType: 'image/png',
              sizeBytes: png.length,
              downloadUrl: '/ignored-untrusted-probe-url',
            },
          },
        });
        catalog = {
          ...catalog,
          profiles: catalog.profiles.map((entry) =>
            entry.recipe === probe.recipe
              ? { ...entry, approvedSizes: [...new Set([...entry.approvedSizes, probe.size])] }
              : entry,
          ),
        };
      }
    },
    complete: () => {
      state = 'complete';
    },
    fail: () => {
      state = 'failed';
    },
    uncertain: () => {
      uncertain = true;
    },
    pauseQueue: (paused = true) => {
      queuePaused = paused;
    },
    threadId,
    conflict: () => {
      conflict = true;
    },
  };
}

const QUEUED = 'В очереди. Изображение начнёт создаваться, когда освободится видеокарта.';
async function expectQueued(page: Page) {
  const notice = page.getByRole('status').filter({ hasText: QUEUED });
  await expect(notice).toBeVisible();
  await expect(notice).toHaveText(QUEUED);
  await expect(page.getByRole('button', { name: 'Отменить задание', exact: true })).toBeEnabled();
  await expect(page.getByRole('img', { name: 'Созданное изображение' })).toHaveCount(0);
}

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    ),
  ).toBe(true);
}

async function imageCardLayout(card: Locator) {
  await expect(card.getByRole('img', { name: 'Созданное изображение' })).toBeVisible();
  const layout = await card.evaluate((figure) => {
    const image = figure.querySelector('img')!;
    const footer = figure.querySelector('figcaption')!;
    const actions = footer.querySelector('.ai-generated-image-actions')!;
    const copy = actions.querySelector('button')!.getBoundingClientRect();
    const download = actions.querySelector('a')!.getBoundingClientRect();
    return {
      padding: Number.parseFloat(getComputedStyle(figure).paddingInlineStart),
      wrap: getComputedStyle(figure).overflowWrap,
      imageDisplay: getComputedStyle(image).display,
      imageFooterGap: Number.parseFloat(getComputedStyle(image).marginBottom),
      imageWidth: image.getBoundingClientRect().width,
      cardWidth: figure.clientWidth,
      footerDisplay: getComputedStyle(footer).display,
      actionsDisplay: getComputedStyle(actions).display,
      actionCenters: [copy.top + copy.height / 2, download.top + download.height / 2],
    };
  });
  // A freshly opened admin card needs its own spacing, long-label wrapping and aligned actions.
  expect(layout.padding).toBeGreaterThan(0);
  expect(layout.wrap).toBe('anywhere');
  expect(layout.imageDisplay).toBe('block');
  expect(layout.imageFooterGap).toBeGreaterThan(0);
  expect(layout.imageWidth).toBeGreaterThan(0);
  expect(layout.imageWidth).toBeLessThanOrEqual(layout.cardWidth);
  expect(['flex', 'inline-flex', 'grid', 'inline-grid']).toContain(layout.footerDisplay);
  expect(['flex', 'inline-flex', 'grid', 'inline-grid']).toContain(layout.actionsDisplay);
  expect(Math.abs(layout.actionCenters[0]! - layout.actionCenters[1]!)).toBeLessThanOrEqual(2);
}

async function readablePrimaryAction(button: Locator) {
  await expect(button).toBeVisible();
  await expect(button).toBeEnabled();
  const colors = await button.evaluate((element) => {
    const backgrounds: string[] = [];
    for (let parent: Element | null = element; parent; parent = parent.parentElement)
      backgrounds.push(getComputedStyle(parent).backgroundColor);
    return { foreground: getComputedStyle(element).color, backgrounds: backgrounds.reverse() };
  });
  const rgba = (value: string): [number, number, number, number] => {
    const channels = value.match(/[\d.]+/g)?.map(Number) ?? [];
    if (!/^rgba?\(/.test(value) || (channels.length !== 3 && channels.length !== 4))
      throw new Error('Unsupported computed color: ' + value);
    return [channels[0]!, channels[1]!, channels[2]!, channels[3] ?? 1];
  };
  const over = (front: readonly number[], back: readonly number[]) =>
    front.slice(0, 3).map((value, index) => value * front[3]! + back[index]! * (1 - front[3]!));
  let background: number[] = [255, 255, 255];
  for (const color of colors.backgrounds) background = over(rgba(color), background);
  const foreground = over(rgba(colors.foreground), background);
  const luminance = (rgb: readonly number[]) =>
    rgb.reduce((sum, channel, index) => {
      const value = channel / 255;
      return (
        sum +
        [0.2126, 0.7152, 0.0722][index]! *
          (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
      );
    }, 0);
  const levels = [luminance(foreground), luminance(background)].sort((a, b) => a - b);
  const contrast = (levels[1]! + 0.05) / (levels[0]! + 0.05);
  // Composite transparent ancestors; treating a transparent button as black would hide this regression.
  expect(contrast, JSON.stringify({ ...colors, background, contrast })).toBeGreaterThanOrEqual(4.5);
}
test('image tab never widens the mobile viewport during keyboard navigation', async ({ page }) => {
  await imageFixture(page);
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto('/#/admin/ai?section=overview');
  await page.getByRole('tab', { name: 'Обзор', exact: true }).focus();
  await page.keyboard.press('End');
  await expect(page.getByRole('tab', { name: 'Транскрибация', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.keyboard.press('ArrowLeft'); // Звук
  await page.keyboard.press('ArrowLeft'); // 3D-модели
  await page.keyboard.press('ArrowLeft'); // Видео
  await page.keyboard.press('ArrowLeft'); // Изображения
  await expect(page.getByRole('tab', { name: 'Изображения', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const layout = await page.evaluate(() => ({
    viewport: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    offending: Array.from(document.querySelectorAll('body *'))
      .filter((element) => {
        const bounds = element.getBoundingClientRect();
        return bounds.width > 1 && bounds.left < innerWidth && bounds.right > innerWidth + 1;
      })
      .slice(0, 12)
      .map((element) => ({
        tag: element.tagName,
        className: typeof element.className === 'string' ? element.className : '',
        right: Math.round(element.getBoundingClientRect().right),
        width: Math.round(element.getBoundingClientRect().width),
      })),
  }));
  expect(layout.scrollWidth, JSON.stringify(layout.offending)).toBeLessThanOrEqual(layout.viewport);
});

test('image workbench: responsive settings and an explicit preview', async ({ page }) => {
  const fixture = await imageFixture(page);
  await page.goto('/#/admin/ai?section=comfyui');

  const local = page.getByRole('tab', { name: 'ComfyUI', exact: true });
  const api = page.getByRole('tab', { name: 'API-провайдеры' });
  await expect(local).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'Пробная генерация' })).toBeVisible();
  await expect(page.getByLabel('Состояние локальной генерации')).toContainText('RTX 3060');

  for (const width of [3840, 1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 850 });
    await expect(page.getByRole('heading', { name: 'Настройки генерации' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Адрес ComfyUI' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Разрешённые размеры' })).toBeVisible();
    const technicalDetails = page.locator('.asa-image-diagnostics');
    await expect(technicalDetails).toHaveCount(1);
    await expect(technicalDetails).not.toHaveAttribute('open');
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await noOverflow(page);
      await page.screenshot({
        path: test.info().outputPath('image-workbench-' + width + '-os-' + scheme + '.png'),
        fullPage: true,
      });
    }
  }

  await api.click();
  await expect(api).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'Polza AI', exact: true })).toBeVisible();
  await expect(page.getByText('Не подключён')).toBeVisible();
  expect(fixture.imagePosts).toHaveLength(0);

  await local.click();
  await page
    .getByRole('textbox', { name: 'Описание тестового изображения' })
    .fill('Школьный робот на светлом фоне');
  await page.getByRole('button', { name: 'Сгенерировать' }).click();
  await expect.poll(() => fixture.probePosts.length).toBe(1);
  expect(fixture.probePosts[0]).toMatchObject({
    prompt: 'Школьный робот на светлом фоне',
    size: 768,
  });
  expect(fixture.imagePosts).toHaveLength(0);
  fixture.completeProbe();
  await expect(page.getByRole('img', { name: 'Созданное изображение' })).toBeVisible({
    timeout: 18000,
  });
  await imageCardLayout(page.locator('.asa-image-preview-result .ai-generated-image'));
  await noOverflow(page);
  await page.screenshot({
    path: test.info().outputPath('image-workbench-result.png'),
    fullPage: true,
  });
});

test('image intent is a removable token in the same input and preserves the draft', async ({
  page,
}) => {
  const fixture = await imageFixture(page);
  await page.goto('/#/ai');
  const input = page.getByRole('textbox', { name: 'Сообщение ИИ' });
  await input.fill('Робот на белом фоне');
  const originalInput = await input.elementHandle();
  await page.getByLabel('Инструменты чата').click();
  await page.getByRole('button', { name: 'Изображение', exact: true }).click();
  await expect(input).toHaveValue('Робот на белом фоне');
  expect(await originalInput!.evaluate((node) => node.isConnected)).toBe(true);
  await page.getByRole('combobox', { name: 'Размер изображения' }).selectOption('1024');
  await page.getByRole('button', { name: 'Убрать изображение из запроса' }).click();
  await expect(input).toHaveValue('Робот на белом фоне');
  await expect(page.getByRole('combobox', { name: 'Размер изображения' })).toHaveCount(0);
  await page.getByLabel('Инструменты чата').click();
  await page.getByRole('button', { name: 'Изображение', exact: true }).click();
  await input.press('Control+Home');
  await input.press('Backspace');
  await expect(input).toHaveValue('Робот на белом фоне');
  await expect(page.getByRole('combobox', { name: 'Размер изображения' })).toHaveCount(0);
  expect(await originalInput!.evaluate((node) => node.isConnected)).toBe(true);
  expect(fixture.imagePosts).toHaveLength(0);
});

test('explicit image mode routes one GPU job without a text-model request', async ({ page }) => {
  const fixture = await imageFixture(page);
  const textPosts: string[] = [];
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      /\/messages(?:\/stream)?$/.test(new URL(request.url()).pathname)
    )
      textPosts.push(request.url());
  });
  await page.goto('/#/ai');
  await page.getByLabel('Инструменты чата').click();
  await page.getByRole('button', { name: 'Изображение', exact: true }).click();
  await page.getByRole('textbox', { name: 'Сообщение ИИ' }).fill('Нарисуй кота на белом фоне');
  await page
    .getByRole('region', { name: 'Создать изображение' })
    .getByRole('button', { name: 'Создать изображение', exact: true })
    .click();
  await expect.poll(() => fixture.imagePosts.length).toBe(1);
  expect(fixture.imagePosts[0]?.prompt).toBe('Нарисуй кота на белом фоне');
  expect(textPosts).toEqual([]);
  await expect(page.getByRole('button', { name: 'Отменить задание', exact: true })).toBeVisible();
  fixture.complete();
  await expect(page.getByRole('img', { name: 'Созданное изображение' })).toBeVisible({
    timeout: 18000,
  });
  expect(fixture.imagePosts).toHaveLength(1);
  expect(textPosts).toEqual([]);
});

test('a published SDXL profile works while the default profile has no compatible sizes', async ({
  page,
}) => {
  const fixture = await imageFixture(page);
  fixture.updateProfiles((profiles) =>
    profiles.map((entry) =>
      entry.recipe === 'sdxl-base-1.0@1'
        ? { ...entry, availableToUsers: true, publishedSizes: [768], approvedSizes: [768] }
        : {
            ...entry,
            ready: false,
            reason: 'Энкодер этого профиля не установлен.',
            issues: [
              {
                code: 'model_missing',
                message: 'Энкодер не установлен.',
                remedy: 'Выберите другой проверенный профиль.',
              },
            ],
          },
    ),
  );
  await page.goto('/#/ai');
  await page.getByLabel('Инструменты чата').click();
  await expect(page.getByRole('button', { name: 'Изображение', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Изображение', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Модель изображения', exact: true })).toContainText(
    'SDXL Base 1.0',
  );
  await expect(page.getByRole('combobox', { name: 'Размер изображения', exact: true })).toHaveValue(
    '768',
  );
  await page.getByRole('textbox', { name: 'Сообщение ИИ' }).fill('Учебный робот SDXL');
  await page.getByRole('button', { name: 'Создать изображение', exact: true }).click();
  await expect.poll(() => fixture.imagePosts.length).toBe(1);
  expect(fixture.imagePosts[0]).toMatchObject({ recipe: 'sdxl-base-1.0@1', size: 768 });
  fixture.complete();
  await expect(page.getByRole('img', { name: 'Созданное изображение' })).toBeVisible();
  fixture.updateProfiles((profiles) =>
    profiles.map((entry) => ({ ...entry, name: 'Новое имя в каталоге' })),
  );
  await page.reload();
  await page.getByRole('button', { name: 'Локальные изображения', exact: true }).click();
  await expect(page.locator('.ai-image-prompt-heading strong')).toContainText('SDXL Base 1.0');
  await expect(page.locator('.ai-image-prompt-heading strong')).not.toContainText(
    'Новое имя в каталоге',
  );
  expect(fixture.imagePosts).toHaveLength(1);
  expect(fixture.probePosts).toHaveLength(0);
});

test('refreshing profile choices keeps a removed selected version and disables its submission', async ({
  page,
}) => {
  const fixture = await imageFixture(page);
  fixture.updateProfiles((profiles) =>
    profiles.map((entry) =>
      entry.recipe === 'sdxl-base-1.0@1'
        ? { ...entry, availableToUsers: true, publishedSizes: [768], approvedSizes: [768] }
        : entry,
    ),
  );
  await page.goto('/#/ai');
  await page.getByLabel('Инструменты чата').click();
  await page.getByRole('button', { name: 'Генерация изображений', exact: true }).click();
  await page.getByRole('option', { name: 'SDXL Base 1.0', exact: true }).click();
  await page.getByRole('textbox', { name: 'Сообщение ИИ' }).fill('Не заменять выбранный профиль');
  fixture.updateProfiles((profiles) =>
    profiles.map((entry) =>
      entry.recipe === 'sdxl-base-1.0@1'
        ? { ...entry, availableToUsers: false, publishedSizes: [] }
        : entry,
    ),
  );
  await page.getByRole('button', { name: 'Модель изображения', exact: true }).click();
  await expect(
    page.getByRole('option', { name: 'Выбранный профиль недоступен', exact: true }),
  ).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Модель изображения', exact: true })).toContainText(
    'Выбранный профиль недоступен',
  );
  await expect(
    page.getByRole('button', { name: 'Создать изображение', exact: true }),
  ).toBeDisabled();
  await page.getByRole('textbox', { name: 'Сообщение ИИ' }).press('Enter');
  await expect(page.getByRole('textbox', { name: 'Сообщение ИИ' })).toHaveValue(
    'Не заменять выбранный профиль',
  );
  expect(fixture.imagePosts).toHaveLength(0);
});

async function fillProfileEditor(page: Page, manifest: AiImageProfileManifest) {
  const editor = page.getByRole('region', { name: 'Редактор профиля', exact: true });
  await editor.getByLabel('Название профиля', { exact: true }).fill(manifest.name);
  await editor.getByLabel('Идентификатор профиля', { exact: true }).fill(manifest.id);
  await editor.getByLabel('Версия профиля', { exact: true }).fill(String(manifest.version));
  await editor.getByLabel('Архитектура', { exact: true }).fill(manifest.architecture);
  await editor.getByLabel('Выходной узел SaveImage', { exact: true }).fill(manifest.outputNode);
  const workflow = editor.getByLabel('Workflow JSON', { exact: true });
  if (!(await workflow.isVisible()))
    await editor.getByText('Workflow и явные привязки JSON', { exact: true }).click();
  await workflow.fill(JSON.stringify(manifest.workflow, null, 2));
  await editor
    .getByLabel('Привязки входов JSON', { exact: true })
    .fill(JSON.stringify(manifest.slots, null, 2));
  await editor
    .getByLabel('Привязки моделей JSON', { exact: true })
    .fill(JSON.stringify(manifest.models, null, 2));
  await editor
    .getByLabel('Параметры по умолчанию JSON', { exact: true })
    .fill(JSON.stringify(manifest.defaults, null, 2));
  return editor;
}

test('data-only profile import requires an explicit check, owned probe and separate publication', async ({
  page,
}, testInfo) => {
  test.setTimeout(60000);
  const fixture = await imageFixture(page);
  const source = fixture.catalog().profiles.find((entry) => entry.recipe === 'sdxl-base-1.0@1')!;
  const manifest: AiImageProfileManifest = {
    ...source.manifest,
    id: 'sdxl-classroom-import',
    version: 1,
    name: 'SDXL — импортированный профиль урока',
    sizes: [768],
  };
  await page.goto('/#/admin/ai?section=comfyui');
  await page.getByRole('button', { name: 'Добавить профиль', exact: true }).click();
  const editor = await fillProfileEditor(page, manifest);
  await editor.getByRole('button', { name: 'Сохранить профиль', exact: true }).click();
  await expect.poll(() => fixture.imports.length).toBe(1);
  expect(fixture.imports[0]).toMatchObject({
    ...manifest,
    registryVersion: 3,
    requestId: expect.any(String),
  });
  await expect(page.getByLabel('Профиль для настройки', { exact: true })).toHaveValue(
    'sdxl-classroom-import@1',
  );
  expect(fixture.probePosts).toHaveLength(0);
  expect(fixture.imagePosts).toHaveLength(0);
  await page.getByRole('button', { name: 'Проверить совместимость', exact: true }).click();
  await expect.poll(() => fixture.checks.length).toBe(1);
  expect(fixture.checks[0]).toMatchObject({
    recipe: 'sdxl-classroom-import@1',
    profileDigest: fixture.catalog().profiles.at(-1)!.digest,
    endpointRevision: 2,
    endpointFingerprint: 'a'.repeat(64),
  });
  const publication = page.getByRole('region', { name: 'Доступность профиля', exact: true });
  await expect(
    publication.getByLabel('Предоставить размер 768 × 768', { exact: true }),
  ).toBeDisabled();
  expect(fixture.publications).toHaveLength(0);
  await page
    .getByLabel('Описание тестового изображения', { exact: true })
    .fill('Проба собственного профиля');
  await page.getByRole('button', { name: 'Сгенерировать', exact: true }).click();
  await expect.poll(() => fixture.probePosts.length).toBe(1);
  expect(fixture.probePosts[0]).toMatchObject({
    recipe: 'sdxl-classroom-import@1',
    size: 768,
    profileDigest: fixture.catalog().profiles.at(-1)!.digest,
    endpointRevision: 2,
  });
  fixture.completeProbe();
  await expect(page.getByRole('img', { name: 'Созданное изображение' })).toBeVisible({
    timeout: 18000,
  });
  await expect(
    publication.getByLabel('Предоставить размер 768 × 768', { exact: true }),
  ).toBeEnabled();
  expect(fixture.publications).toHaveLength(0);
  await publication.getByLabel('Доступен пользователям', { exact: true }).check();
  await publication.getByLabel('Предоставить размер 768 × 768', { exact: true }).check();
  await publication.getByRole('button', { name: 'Сохранить доступность', exact: true }).click();
  await expect.poll(() => fixture.publications.length).toBe(1);
  expect(fixture.publications[0]).toMatchObject({
    recipe: 'sdxl-classroom-import@1',
    availableToUsers: true,
    sizes: [768],
    registryVersion: 4,
  });
  await expect(
    publication.getByText('Доступность профиля сохранена. Генерация не запускалась.', {
      exact: true,
    }),
  ).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: /^Скачать изображение ·/u }).click();
  expect((await download).suggestedFilename()).toContain(
    String(fixture.probePosts[0]!['requestId']),
  );
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 950 });
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await noOverflow(page);
      await page.screenshot({
        path: testInfo.outputPath(`profile-import-probe-publication-${width}-${scheme}.png`),
        fullPage: true,
      });
    }
  }
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.goto('/#/ai');
  await page.getByLabel('Инструменты чата').click();
  await page.getByRole('button', { name: 'Генерация изображений', exact: true }).click();
  await page.getByRole('option', { name: manifest.name, exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Сообщение ИИ' })
    .fill('Пользовательский рисунок новым профилем');
  await page.getByRole('button', { name: 'Создать изображение', exact: true }).click();
  await expect.poll(() => fixture.imagePosts.length).toBe(1);
  expect(fixture.imagePosts[0]).toMatchObject({ recipe: 'sdxl-classroom-import@1', size: 768 });
  expect(fixture.probePosts).toHaveLength(1);
  expect(fixture.errors).toEqual([]);
});

test('an unsafe imported workflow shows the server remedy without a probe or publication', async ({
  page,
}) => {
  const fixture = await imageFixture(page);
  const source = fixture.catalog().profiles.find((entry) => entry.recipe === 'sdxl-base-1.0@1')!;
  const manifest: AiImageProfileManifest = {
    ...source.manifest,
    id: 'unsafe-import',
    name: 'Неподдерживаемый workflow',
    sizes: [768],
    workflow: {
      ...source.manifest.workflow,
      unsafe: { class_type: 'ExecutePython', inputs: { code: 'return 7' } },
    },
  };
  await page.goto('/#/admin/ai?section=comfyui');
  await page.getByRole('button', { name: 'Добавить профиль', exact: true }).click();
  const editor = await fillProfileEditor(page, manifest);
  await editor.getByRole('button', { name: 'Сохранить профиль', exact: true }).click();
  await expect(editor.getByRole('alert')).toContainText('ExecutePython не разрешён');
  await expect(editor.getByRole('alert')).toContainText('Удалите исполняемый код');
  expect(fixture.imports).toHaveLength(1);
  expect(fixture.catalog().profiles).toHaveLength(3);
  expect(fixture.probePosts).toHaveLength(0);
  expect(fixture.imagePosts).toHaveLength(0);
  expect(fixture.publications).toHaveLength(0);
});

test('architecture controls create a new version and catalog refresh preserves its unsaved draft', async ({
  page,
}) => {
  const fixture = await imageFixture(page);
  await page.goto('/#/admin/ai?section=comfyui');
  await page.getByRole('button', { name: 'Создать новую версию', exact: true }).click();
  const editor = page.getByRole('region', { name: 'Редактор профиля', exact: true });
  await expect(editor.getByLabel('Количество шагов', { exact: true })).toHaveValue('4');
  await expect(editor.getByLabel('CFG', { exact: true })).toHaveCount(0);
  await expect(editor.getByLabel('Scheduler', { exact: true })).toHaveCount(0);
  await editor
    .getByLabel('Название профиля', { exact: true })
    .fill('FLUX — неизменяемый профиль следующего урока');
  await editor.getByLabel('Количество шагов', { exact: true }).fill('8');
  const reads = fixture.catalogReads();
  await page.getByRole('button', { name: 'Обновить каталог', exact: true }).click();
  await expect.poll(() => fixture.catalogReads()).toBeGreaterThan(reads);
  await expect(editor.getByLabel('Название профиля', { exact: true })).toHaveValue(
    'FLUX — неизменяемый профиль следующего урока',
  );
  await expect(editor.getByLabel('Количество шагов', { exact: true })).toHaveValue('8');
  let confirmations = 0;
  page.once('dialog', async (dialog) => {
    confirmations += 1;
    await dialog.dismiss();
  });
  await page.getByRole('tab', { name: 'Инструменты', exact: true }).click();
  await expect(editor).toBeVisible();
  expect(confirmations).toBe(1);
  await editor.getByRole('button', { name: 'Сохранить профиль', exact: true }).click();
  await expect.poll(() => fixture.imports.length).toBe(1);
  expect(fixture.imports[0]).toMatchObject({
    version: 2,
    defaults: { steps: 8 },
  });
  const original = fixture.catalog().profiles[0]!;
  const savedRecipe = `${original.manifest.id}@2`;
  const saved = fixture.catalog().profiles.find((profile) => profile.recipe === savedRecipe)!;
  expect(saved.manifest).toMatchObject({
    version: 2,
    defaults: { steps: 8 },
    workflow: { '8': { inputs: { steps: 8 } } },
  });
  expect(saved.digest).not.toBe(original.digest);
  expect(original.manifest).toMatchObject({
    version: 1,
    defaults: { steps: 4 },
    workflow: { '8': { inputs: { steps: 4 } } },
  });
  await page.reload();
  await page.getByLabel('Профиль для настройки', { exact: true }).selectOption(savedRecipe);
  await page.getByRole('button', { name: 'Создать новую версию', exact: true }).click();
  await expect(editor.getByLabel('Количество шагов', { exact: true })).toHaveValue('8');
  await editor.getByText('Workflow и явные привязки JSON', { exact: true }).click();
  expect(
    JSON.parse(await editor.getByLabel('Workflow JSON', { exact: true }).inputValue()),
  ).toMatchObject({ '8': { inputs: { steps: 8 } } });
  expect(fixture.imports).toHaveLength(1);
  expect(fixture.probePosts).toHaveLength(0);
  expect(fixture.publications).toHaveLength(0);
});

for (const consumer of ['main', 'compact'] as const) {
  test(`a withdrawn selected size stays visible and correctable in ${consumer} settings at 320px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 900 });
    const fixture = await imageFixture(page);
    fixture.setAllowedSizes([768, 1024]);
    const publishSizes = (sizes: readonly AiImageSize[]) =>
      fixture.updateProfiles((profiles) =>
        profiles.map((profile) =>
          profile.recipe === 'flux2-klein-4b-v1' ? { ...profile, publishedSizes: sizes } : profile,
        ),
      );
    publishSizes([768, 1024]);
    await page.goto(
      consumer === 'main'
        ? '/#/admin/ai?section=comfyui'
        : '/#/admin/ai?section=tools&tool=generate_image',
    );
    const settings = page.getByRole('region', { name: 'Настройки изображений', exact: true });
    const sizes = settings.getByRole('group', { name: 'Разрешённые размеры', exact: true });
    const withdrawn = sizes.getByLabel(
      AI_IMAGE_PRESETS.find((preset) => preset.id === 1024)!.label,
      {
        exact: true,
      },
    );
    const quota = settings.getByLabel('Изображений в день на пользователя', { exact: true });
    const save = settings.getByRole('button', { name: 'Сохранить настройки', exact: true });
    await expect(withdrawn).toBeChecked();
    if (consumer === 'main') await quota.fill('17');
    publishSizes([768]);
    if (consumer === 'main') {
      await page.getByRole('button', { name: 'Обновить каталог', exact: true }).click();
      await expect(quota).toHaveValue('17');
    } else {
      // This consumer explicitly reloads saved settings; it has no catalog-only refresh.
      await settings.getByRole('button', { name: 'Обновить настройки', exact: true }).click();
    }
    const warning = settings
      .getByRole('status')
      .filter({ hasText: 'Часть выбранных размеров больше не доступна' });
    await expect(warning).toBeVisible();
    await expect(withdrawn).toBeChecked();
    await expect(withdrawn).toBeEnabled();
    await expect(sizes.getByText('1024 × 1024 · недоступен', { exact: true })).toBeVisible();
    if (consumer === 'compact') await quota.fill('17');
    await expect(save).toBeDisabled();
    expect(fixture.writes).toHaveLength(0);
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await withdrawn.focus();
      await expect(withdrawn).toBeFocused();
      await expect(withdrawn).toBeInViewport();
      await noOverflow(page);
      await page.screenshot({
        path: testInfo.outputPath(`image-unavailable-size-${consumer}-320-${scheme}.png`),
        fullPage: true,
      });
    }
    await page.keyboard.press('Space');
    await expect(withdrawn).toHaveCount(0);
    await expect(quota).toHaveValue('17');
    await expect(warning).toHaveCount(0);
    await expect(save).toBeEnabled();
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await readablePrimaryAction(save);
    }
    await save.focus();
    await expect(save).toBeFocused();
    await expect(save).toBeInViewport();
    await noOverflow(page);
    await save.click();
    await expect(
      settings.getByText('Настройки сохранены. Генерация не запускалась.'),
    ).toBeVisible();
    expect(fixture.writes).toHaveLength(1);
    expect(fixture.writes[0]).toMatchObject({
      configurationVersion: 1,
      enabled: true,
      recipe: 'flux2-klein-4b-v1',
      sizes: [768],
      dailyLimit: 17,
    });
    fixture.updateProfiles((profiles) =>
      profiles.map((profile) => ({
        ...profile,
        availableToUsers: false,
        publishedSizes: [],
        legacyEnabled: false,
      })),
    );
    if (consumer === 'main')
      await page.getByRole('button', { name: 'Обновить каталог', exact: true }).click();
    else await settings.getByRole('button', { name: 'Обновить настройки', exact: true }).click();
    const enabled = settings.getByLabel('Разрешить создание изображений', { exact: true });
    const defaultProfile = settings.getByLabel('Профиль по умолчанию', { exact: true });
    await expect(defaultProfile).toHaveValue('flux2-klein-4b-v1');
    await expect(defaultProfile.locator('option')).toHaveCount(1);
    await expect(sizes.getByRole('checkbox')).toHaveCount(1);
    await expect(sizes.getByRole('checkbox')).toBeChecked();
    await expect(sizes.getByText('768 × 768 · недоступен', { exact: true })).toBeVisible();
    await expect(warning).toBeVisible();
    await expect(enabled).toBeChecked();
    await expect(save).toBeDisabled();
    await enabled.uncheck();
    await expect(warning).toContainText('Можно сохранить выключение генерации и квоту');
    await expect(quota).toHaveValue('17');
    await expect(save).toBeEnabled();
    await noOverflow(page);
    await save.click();
    await expect.poll(() => fixture.writes.length).toBe(2);
    await expect(
      settings.getByText('Настройки сохранены. Генерация не запускалась.'),
    ).toBeVisible();
    expect(fixture.writes[1]).toMatchObject({
      configurationVersion: 2,
      enabled: false,
      recipe: 'flux2-klein-4b-v1',
      sizes: [768],
      dailyLimit: 17,
      globalConcurrency: 1,
    });
    await enabled.check();
    await expect(save).toBeDisabled();
    expect(fixture.writes).toHaveLength(2);
    expect(fixture.imagePosts).toHaveLength(0);
    expect(fixture.probePosts).toHaveLength(0);
    expect(fixture.publications).toHaveLength(0);
    expect(fixture.errors).toEqual([]);
  });
}

test('a lost admin probe POST and GET404 retain the same receipt across reload and profile changes', async ({
  page,
}) => {
  const fixture = await imageFixture(page);
  fixture.uncertainProbe(true);
  await page.goto('/#/admin/ai?section=comfyui');
  await page
    .getByLabel('Описание тестового изображения', { exact: true })
    .fill('Не повторять неизвестную пробу');
  await page.getByRole('button', { name: 'Сгенерировать', exact: true }).click();
  await expect.poll(() => fixture.probePosts.length).toBe(1);
  const id = String(fixture.probePosts[0]!['requestId']);
  await expect.poll(() => fixture.probeReads.includes(id)).toBe(true);
  page.once('dialog', (dialog) => dialog.accept());
  await page.reload();
  await page.getByLabel('Профиль для настройки', { exact: true }).selectOption('sdxl-base-1.0@1');
  await page.getByRole('button', { name: 'Обновить каталог', exact: true }).click();
  await page.getByRole('button', { name: 'Проверить статус пробы', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Сгенерировать', exact: true })).toBeDisabled();
  await expect
    .poll(() => fixture.probeReads.filter((value) => value === id).length)
    .toBeGreaterThan(1);
  expect(fixture.probePosts).toHaveLength(1);
  expect(fixture.imagePosts).toHaveLength(0);
  expect(fixture.probeCancels).toHaveLength(0);
  expect(
    await page.evaluate(
      (request) => Object.values(sessionStorage).some((value) => value.includes(request)),
      id,
    ),
  ).toBe(true);
});

test('a legacy admin preview UUID is recovered before allowing any new profile probe', async ({
  page,
}) => {
  const fixture = await imageFixture(page);
  const requestId = '20000000-0000-4000-8000-000000000088';
  fixture.seedLegacyJob(requestId);
  await page.addInitScript(
    ({ thread, request }) => {
      sessionStorage.setItem(
        'asa-ai-image-admin-preview:30000000-0000-4000-8000-000000000001',
        thread,
      );
      sessionStorage.setItem('asa-ai-image:personal:' + thread, request);
    },
    { thread: fixture.threadId, request: requestId },
  );
  await page.route('**/api/ai/threads/*/image-generations/' + requestId, (route) =>
    route.fulfill({
      status: 404,
      json: { error: { code: 'ai_image_not_found', message: 'Исход не подтверждён.' } },
    }),
  );
  await page.goto('/#/admin/ai?section=comfyui');
  await expect(
    page.getByRole('status').filter({ hasText: 'Восстанавливаем прежнее задание' }),
  ).toBeVisible();
  await page.getByLabel('Профиль для настройки', { exact: true }).selectOption('sdxl-base-1.0@1');
  await expect(page.getByRole('button', { name: 'Сгенерировать', exact: true })).toBeDisabled();
  expect(
    await page.evaluate(
      (thread) => sessionStorage.getItem('asa-ai-image:personal:' + thread),
      fixture.threadId,
    ),
  ).toBe(requestId);
  expect(fixture.imagePosts).toHaveLength(0);
  expect(fixture.probePosts).toHaveLength(0);
});

test('catalog errors and empty discovery leave drafts reviewable and never dispatch generation', async ({
  page,
}, testInfo) => {
  const fixture = await imageFixture(page);
  await page.goto('/#/admin/ai?section=comfyui');
  await page.getByRole('button', { name: 'Создать новую версию', exact: true }).click();
  const editor = page.getByRole('region', { name: 'Редактор профиля', exact: true });
  await editor
    .getByLabel('Название профиля', { exact: true })
    .fill('Черновик сохраняется при ошибке каталога');
  fixture.catalogUnavailable();
  await page.getByRole('button', { name: 'Обновить каталог', exact: true }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Каталог временно недоступен' }),
  ).toBeVisible();
  await expect(editor.getByLabel('Название профиля', { exact: true })).toHaveValue(
    'Черновик сохраняется при ошибке каталога',
  );
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 950 });
    await noOverflow(page);
    await page.screenshot({
      path: testInfo.outputPath(`profile-catalog-error-${width}.png`),
      fullPage: true,
    });
  }
  fixture.catalogUnavailable(false);
  fixture.updateProfiles(() => []);
  await page.getByRole('button', { name: 'Обновить каталог', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Профилей пока нет' })).toBeVisible();
  await expect(editor.getByLabel('Название профиля', { exact: true })).toHaveValue(
    'Черновик сохраняется при ошибке каталога',
  );
  expect(fixture.probePosts).toHaveLength(0);
  expect(fixture.imports).toHaveLength(0);
  expect(fixture.imagePosts).toHaveLength(0);
});

test('profile editor supports long names, discovered model paths, keyboard actions and four viewport widths', async ({
  page,
}, testInfo) => {
  test.setTimeout(60000);
  const fixture = await imageFixture(page);
  const filename =
    'classroom/' + 'длинное-название-проверенной-модели-'.repeat(4) + 'sdxl.safetensors';
  fixture.discoverCheckpoint(filename);
  await page.goto('/#/admin/ai?section=comfyui');
  await page.getByLabel('Профиль для настройки', { exact: true }).selectOption('sdxl-base-1.0@1');
  await page.getByRole('button', { name: 'Создать новую версию', exact: true }).click();
  const editor = page.getByRole('region', { name: 'Редактор профиля', exact: true });
  const name =
    'SDXL — профиль для учебной иллюстрации с длинным русским названием и подробным обозначением неизменяемой версии';
  await editor.getByLabel('Название профиля', { exact: true }).fill(name);
  const modelFile = editor.getByLabel('Файл модели checkpoint.ckpt_name', { exact: true });
  await modelFile.selectOption(filename);
  await expect(modelFile).toHaveValue(filename);
  await expect(editor.getByLabel('Количество шагов', { exact: true })).toHaveValue('20');
  await expect(editor.getByLabel('CFG', { exact: true })).toHaveValue('7');
  await expect(editor.getByLabel('Scheduler', { exact: true })).toHaveValue('normal');
  await editor.getByText('Workflow и явные привязки JSON', { exact: true }).click();
  expect(
    JSON.parse(await editor.getByLabel('Workflow JSON', { exact: true }).inputValue()),
  ).toMatchObject({ checkpoint: { inputs: { ckpt_name: filename } } });
  expect(
    JSON.parse(await editor.getByLabel('Привязки моделей JSON', { exact: true }).inputValue()),
  ).toContainEqual(expect.objectContaining({ filename, role: 'checkpoint' }));
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 950 });
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const save = editor.getByRole('button', { name: 'Сохранить профиль', exact: true });
      await save.scrollIntoViewIfNeeded();
      await save.focus();
      await expect(save).toBeFocused();
      await expect(save).toBeInViewport();
      await expect(save).toHaveText('Сохранить профиль');
      await noOverflow(page);
      await page.screenshot({
        path: testInfo.outputPath(`profile-editor-${width}-${scheme}.png`),
        fullPage: true,
      });
    }
  }
  expect(fixture.imports).toHaveLength(0);
  expect(fixture.probePosts).toHaveLength(0);
  expect(fixture.imagePosts).toHaveLength(0);
  expect(fixture.errors).toEqual([]);
});

test('catalog loading keeps generation disabled and exposes one loading state', async ({
  page,
}, testInfo) => {
  const fixture = await imageFixture(page);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/admin/v1/ai/images/catalog', async (route) => {
    await held;
    await route.fallback();
  });
  try {
    await page.goto('/#/admin/ai?section=comfyui');
    await expect(
      page.getByRole('status').filter({ hasText: 'Обновляем каталог и совместимость профилей' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Сгенерировать', exact: true })).toBeDisabled();
    for (const width of [1440, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: 950 });
      await noOverflow(page);
      await page.screenshot({
        path: testInfo.outputPath(`profile-catalog-loading-${width}.png`),
        fullPage: true,
      });
    }
  } finally {
    release();
  }
  await expect(page.getByLabel('Профиль для настройки', { exact: true })).toBeVisible();
  expect(fixture.probePosts).toHaveLength(0);
});

test('an administrator may probe an unpublished profile with public generation disabled and cancel only that probe', async ({
  page,
}) => {
  const fixture = await imageFixture(page);
  fixture.disableGeneration();
  await page.goto('/#/admin/ai?section=comfyui');
  await page.getByLabel('Профиль для настройки', { exact: true }).selectOption('sdxl-base-1.0@1');
  await page
    .getByLabel('Описание тестового изображения', { exact: true })
    .fill('Только собственная административная проба');
  await expect(page.getByRole('button', { name: 'Сгенерировать', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Сгенерировать', exact: true }).click();
  await expect.poll(() => fixture.probePosts.length).toBe(1);
  await page.getByRole('button', { name: 'Отменить пробу', exact: true }).click();
  await expect.poll(() => fixture.probeCancels.length).toBe(1);
  expect(fixture.probeCancels).toEqual([fixture.probePosts[0]!['requestId']]);
  expect(fixture.imagePosts).toHaveLength(0);
  expect(fixture.imageCancels).toHaveLength(0);
  expect(fixture.publications).toHaveLength(0);
});

test('compact tool settings and a recovered native tool image retain their shared layout and immutable label', async ({
  page,
}, testInfo) => {
  test.setTimeout(60000);
  const fixture = await imageFixture(page);
  const requestId = '20000000-0000-4000-8000-000000000066';
  const profileName = 'SDXL — сохранённая проверка инструмента с длинным русским названием профиля';
  fixture.seedLegacyJob(requestId);
  fixture.complete();
  await page.addInitScript(
    ({ thread, request }) => {
      sessionStorage.setItem(
        'asa-ai-tool-probe:v1:30000000-0000-4000-8000-000000000001',
        JSON.stringify({ thread, request, tool: 'generate_image' }),
      );
    },
    { thread: fixture.threadId, request: requestId },
  );
  const job: AiImageGenerationJob = {
    threadId: fixture.threadId,
    requestId,
    recipe: 'sdxl-base-1.0@1',
    profileName,
    prompt: 'Сохранённая проба инструмента',
    state: 'complete',
    createdAt: '2026-12-01T00:00:00Z',
    cancelRequested: false,
    errorCode: null,
    image: {
      requestId,
      recipe: 'sdxl-base-1.0@1',
      profileName,
      width: 512,
      height: 512,
      mimeType: 'image/png',
      sizeBytes: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMfoAAAAASUVORK5CYII=',
        'base64',
      ).length,
      downloadUrl: '/ignored-tool-preview',
    },
  };
  await page.route('**/api/ai/threads/*/requests/*/image-generation', (route) =>
    route.fulfill({ json: job }),
  );
  await page.route('**/api/ai/threads/*/image-generations/' + requestId, (route) =>
    route.fulfill({ json: job }),
  );
  await page.goto('/#/admin/ai?section=tools&tool=generate_image');
  await page.getByRole('button', { name: 'Проверить результат', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Созданное изображение' })).toBeVisible();
  await expect(page.locator('.ai-image-prompt-heading strong')).toContainText(profileName);
  await expect(page.getByLabel('Профиль по умолчанию', { exact: true })).toBeVisible();
  const settingsSave = page
    .getByRole('region', { name: 'Настройки изображений', exact: true })
    .getByRole('button', { name: 'Сохранить настройки', exact: true });
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 950 });
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await imageCardLayout(page.locator('.asa-ai-probe-result .ai-generated-image'));
      await readablePrimaryAction(settingsSave);
      await noOverflow(page);
      await page.screenshot({
        path: testInfo.outputPath(`profile-tools-consumer-${width}-${scheme}.png`),
        fullPage: true,
      });
    }
  }
  expect(fixture.imagePosts).toHaveLength(0);
  expect(fixture.probePosts).toHaveLength(0);
  expect(fixture.errors).toEqual([]);
});

test('image Auto sends a native image-tool allowance from plain chat without opening tools', async ({
  page,
}) => {
  const fixture = await imageFixture(page);
  const requests: Record<string, unknown>[] = [];
  await page.route('**/api/ai/status', (route) =>
    route.fulfill({
      json: {
        enabled: true,
        provider: 'ollama',
        model: 'ollama-local',
        availableModels: ['ollama-local'],
        nativeImageTools: ['ollama-local'],
      },
    }),
  );
  await page.route('**/api/ai/threads/*/messages/stream', (route) => {
    requests.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({
      contentType: 'text/event-stream; charset=utf-8',
      body: 'event: done\ndata: {"messages":[],"replayed":false,"stopped":false}\n\n',
    });
  });
  await page.goto('/#/ai');
  await page.getByRole('textbox', { name: 'Сообщение ИИ' }).fill('Нарисуй кота на белом фоне');
  await page.getByRole('button', { name: 'Отправить сообщение', exact: true }).click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toMatchObject({
    message: 'Нарисуй кота на белом фоне',
    model: 'ollama-local',
    nativeImage: { mode: 'auto', size: 1024 },
  });
  expect(fixture.imagePosts).toHaveLength(0);
});

for (const width of [1440, 1024, 390, 320]) {
  for (const theme of ['light', 'dark']) {
    test(`local image generation and settings at ${width} ${theme}`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript((value) => localStorage.setItem('asa-ai-chat-theme', value), theme);
      const fixture = await imageFixture(page);
      const longName =
        'FLUX.2 Klein 4B — сохранённый учебный профиль с длинным русским названием и дополнительным описанием версии';
      fixture.updateProfiles((profiles) =>
        profiles.map((profile, index) =>
          index === 0
            ? { ...profile, name: longName, manifest: { ...profile.manifest, name: longName } }
            : profile,
        ),
      );
      await page.goto('/#/ai');
      await page.getByLabel('Инструменты чата').click();
      await page.getByRole('button', { name: 'Изображение', exact: true }).click();
      const mode = page.getByRole('region', { name: 'Создать изображение' });
      await page.getByRole('button', { name: 'Модель изображения', exact: true }).click();
      await expect(page.getByRole('option', { name: longName, exact: true })).toBeVisible();
      await noOverflow(page);
      await page.screenshot({
        path: testInfo.outputPath(`image-profile-picker-${width}-${theme}.png`),
      });
      await page.keyboard.press('Escape');
      await page
        .getByRole('textbox', { name: 'Сообщение ИИ' })
        .fill(
          'Птица на дереве. Подробное русское описание с длинным текстом для проверки формы изображения.',
        );
      await noOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`image-mode-${width}-${theme}.png`) });
      await mode.getByRole('button', { name: 'Создать изображение', exact: true }).click();
      await expectQueued(page);
      expect(fixture.imagePosts).toHaveLength(1);
      fixture.complete();
      await expect(page.getByRole('img', { name: 'Созданное изображение' })).toBeVisible({
        timeout: 18000,
      });
      await expect(page.locator('.ai-image-prompt-heading strong')).toContainText(longName);
      await expect(page.getByRole('button', { name: 'Новый вариант ответа' })).toHaveCount(0);
      const download = page.waitForEvent('download');
      await page.getByRole('link', { name: /^Скачать изображение ·/u }).click();
      expect((await download).suggestedFilename()).toMatch(/^asa-image-.*\.png$/);
      await mode.getByRole('button', { name: 'Убрать изображение из запроса' }).click();
      await noOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`image-complete-${width}-${theme}.png`) });
      await page.goto('/#/admin/ai');
      await page.getByRole('tab', { name: 'Изображения', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Изображения', exact: true })).toBeVisible();
      await page.getByRole('checkbox', { name: 'Разрешить создание изображений' }).uncheck();
      await page.getByRole('button', { name: 'Сохранить настройки', exact: true }).click();
      await expect(page.getByText('Настройки сохранены. Генерация не запускалась.')).toBeVisible();
      expect(fixture.imagePosts).toHaveLength(1);
      await noOverflow(page);
      await page.evaluate(() => {
        (document.activeElement as HTMLElement | null)?.blur();
        window.scrollTo(0, 0);
      });
      await page.screenshot({
        path: testInfo.outputPath(`image-admin-${width}-${theme}.png`),
        fullPage: true,
      });
      expect(fixture.errors).toEqual([]);
    });
  }
}
test('unknown image POST resumes with GET only after reload', async ({ page }) => {
  const fixture = await imageFixture(page);
  fixture.uncertain();
  await page.goto('/#/ai');
  await page.getByLabel('Инструменты чата').click();
  await page.getByRole('button', { name: 'Изображение', exact: true }).click();
  await page.getByRole('textbox', { name: 'Сообщение ИИ' }).fill('Птица на дереве');
  await page
    .getByRole('region', { name: 'Создать изображение' })
    .getByRole('button', { name: 'Создать изображение', exact: true })
    .click();
  await expect.poll(() => fixture.imagePosts.length).toBe(1);
  await page.reload();
  if (await page.getByRole('button', { name: 'Открыть историю' }).isVisible())
    await page.getByRole('button', { name: 'Открыть историю' }).click();
  await page.getByRole('button', { name: 'Локальные изображения', exact: true }).click();
  await expectQueued(page);
  expect(fixture.imagePosts).toHaveLength(1);
  expect(fixture.imageReads.length).toBeGreaterThan(0);
  expect(fixture.imageCancels).toHaveLength(0);
});
test('an older image API leaves text tools intact and generation disabled', async ({ page }) => {
  await imageFixture(page);
  await page.route('**/api/ai/image-generation/status', (route) =>
    route.fulfill({ status: 404, json: { error: { code: 'not_found', message: 'missing' } } }),
  );
  await page.goto('/#/ai');
  await page.getByLabel('Инструменты чата').click();
  await expect(page.getByRole('button', { name: 'Изображение', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Фото и файлы', exact: true })).toBeEnabled();
});
test('a cancelled image job is never labelled complete', async ({ page }) => {
  const fixture = await imageFixture(page);
  await page.goto('/#/ai');
  await page.getByLabel('Инструменты чата').click();
  await page.getByRole('button', { name: 'Изображение', exact: true }).click();
  await page.getByRole('textbox', { name: 'Сообщение ИИ' }).fill('Птица на дереве');
  const mode = page.getByRole('region', { name: 'Создать изображение' });
  await mode.getByRole('button', { name: 'Создать изображение', exact: true }).click();
  await expectQueued(page);
  await mode.getByRole('button', { name: 'Отменить задание', exact: true }).click();
  await expect(page.getByText('Задание отменено.')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Созданное изображение' })).toHaveCount(0);
  expect(fixture.imagePosts).toHaveLength(1);
});

test('a queued image clears its pause notice by GET and stays cancellable on mobile', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 850 });
  const fixture = await imageFixture(page);
  fixture.pauseQueue();
  await page.goto('/#/ai');
  await page.getByLabel('Инструменты чата').click();
  await page.getByRole('button', { name: 'Изображение', exact: true }).click();
  await page.getByRole('textbox', { name: 'Сообщение ИИ' }).fill('Птица на дереве');
  const mode = page.getByRole('region', { name: 'Создать изображение' });
  await mode.getByRole('button', { name: 'Создать изображение', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Очередь приостановлена' })).toHaveText(
    'Очередь приостановлена: проверяем неопределённый результат генерации. Задание можно отменить.',
  );
  await expect(mode.getByRole('button', { name: 'Отменить задание', exact: true })).toBeEnabled();
  await expect(page.getByRole('img', { name: 'Созданное изображение' })).toHaveCount(0);
  await noOverflow(page);
  expect(fixture.imagePosts).toHaveLength(1);
  expect(fixture.imageCancels).toHaveLength(0);
  const reads = fixture.imageReads.length;
  fixture.pauseQueue(false);
  await expectQueued(page);
  expect(fixture.imageReads.length).toBeGreaterThan(reads);
  expect(fixture.imagePosts).toHaveLength(1);
  await mode.getByRole('button', { name: 'Отменить задание', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Задание отменено.' })).toHaveText(
    'Задание отменено.',
  );
  expect(fixture.imageCancels).toEqual([
    {
      method: 'POST',
      path: `/api/ai/threads/${fixture.threadId}/image-generations/${fixture.imagePosts[0]!.requestId}/cancel`,
    },
  ]);
  expect(fixture.imagePosts).toHaveLength(1);
  await expect(page.getByRole('img', { name: 'Созданное изображение' })).toHaveCount(0);
  expect(fixture.errors).toEqual([]);
});
test('a confirmed rejected first image POST permits an explicit corrected request with a new UUID', async ({
  page,
}) => {
  const fixture = await imageFixture(page);
  const attempted: Record<string, unknown>[] = [];
  await page.route('**/api/ai/threads/*/image-generations', async (route) => {
    const input = route.request().postDataJSON();
    attempted.push(input);
    if (attempted.length === 1)
      return route.fulfill({
        status: 400,
        json: { error: { code: 'ai_image_not_admitted', message: 'Размер больше не разрешён.' } },
      });
    return route.fallback();
  });
  await page.goto('/#/ai');
  await page.getByLabel('Инструменты чата').click();
  await page.getByRole('button', { name: 'Изображение', exact: true }).click();
  const mode = page.getByRole('region', { name: 'Создать изображение' });
  await page.getByRole('textbox', { name: 'Сообщение ИИ' }).fill('Птица на дереве');
  await mode.getByRole('button', { name: 'Создать изображение', exact: true }).click();
  await expect(mode.getByText(AI_IMAGE_UNAVAILABLE, { exact: true })).toBeVisible();
  await expect(page.getByText('Размер больше не разрешён.', { exact: true })).toHaveCount(0);
  await expect(
    mode.getByRole('button', { name: 'Создать изображение', exact: true }),
  ).toBeEnabled();
  expect(fixture.imagePosts).toHaveLength(0);
  await mode.getByRole('button', { name: 'Создать изображение', exact: true }).click();
  await expectQueued(page);
  expect(attempted).toHaveLength(2);
  expect(attempted[1]!.requestId).not.toBe(attempted[0]!.requestId);
  expect(fixture.imagePosts).toHaveLength(1);
});
test('two saved image cards retain native previews and downloads after history reload', async ({
  page,
}) => {
  const fixture = await imageFixture(page);
  const requests = ['20000000-0000-4000-8000-000000000011', '20000000-0000-4000-8000-000000000012'];
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMfoAAAAASUVORK5CYII=',
    'base64',
  );
  await page.route('**/api/ai/threads/*/messages', (route) =>
    route.fulfill({
      json: {
        items: requests.map((requestId, index) => ({
          id: 'saved-' + index,
          role: 'assistant',
          content: 'Изображение создано.',
          createdAt: '2026-10-26T00:00:01Z',
          requestId,
          generationKind: 'image',
          generatedImages: [
            {
              requestId,
              width: 512,
              height: 512,
              mimeType: 'image/png',
              sizeBytes: png.length,
              downloadUrl: 'https://untrusted.invalid/image',
            },
          ],
        })),
      },
    }),
  );
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let active = 0,
    maximum = 0,
    reads = 0,
    busyResponses = 0;
  await page.route('**/api/ai/threads/*/image-generations/*/image', async (route) => {
    reads += 1;
    if (active) {
      busyResponses += 1;
      return route.fulfill({
        status: 429,
        json: { error: { code: 'ai_image_busy', message: 'busy' } },
      });
    }
    active += 1;
    maximum = Math.max(maximum, active);
    try {
      if (reads === 1) await held;
      await route.fulfill({ contentType: 'image/png', body: png });
    } finally {
      active -= 1;
    }
  });
  try {
    await page.goto('/#/ai');
    await page.getByRole('button', { name: 'Локальные изображения', exact: true }).click();
    await expect.poll(() => reads).toBe(1);
    release();
    await expect(page.getByRole('link', { name: /^Скачать изображение ·/u })).toHaveCount(2);
    await expect(page.getByRole('img', { name: 'Созданное изображение' })).toHaveCount(2);
    expect(maximum).toBe(1);
    expect(busyResponses).toBe(0);
    await page.reload();
    await page.getByRole('button', { name: 'Локальные изображения', exact: true }).click();
    await expect(page.getByRole('link', { name: /^Скачать изображение ·/u })).toHaveCount(2);
    for (let index = 0; index < 2; index += 1) {
      const download = page.waitForEvent('download');
      await page
        .getByRole('link', { name: /^Скачать изображение ·/u })
        .nth(index)
        .click();
      expect((await download).suggestedFilename()).toBe('asa-image-' + requests[index] + '.png');
    }
    expect(reads).toBe(4);
    expect(busyResponses).toBe(0);
    expect(maximum).toBe(1);
    expect(fixture.imagePosts).toHaveLength(0);
    expect(fixture.errors).toEqual([]);
  } finally {
    release();
  }
});
