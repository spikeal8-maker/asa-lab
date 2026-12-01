import {
  AI_IMAGE_PRESETS,
  AI_IMAGE_LEGACY_RECIPES,
  isAiImageSize,
  type AiImageProfileCatalog,
  type AiImageRecipe,
} from '@asa-lab/contracts';
import { useEffect, useRef, useState } from 'react';
import type { AiImageGenerationAdminConfig, AiImageSize } from '@asa-lab/contracts';
import { call } from './admin-api';
import { newClientId } from '../client-id';

export function isImageRecipe(value: unknown): value is AiImageRecipe {
  return (
    typeof value === 'string' &&
    (AI_IMAGE_LEGACY_RECIPES.some((recipe) => recipe === value) ||
      /^[a-z][a-z0-9.-]{1,47}@[1-9][0-9]{0,5}$/.test(value))
  );
}

export function isImageProfileCatalog(value: unknown): value is AiImageProfileCatalog {
  if (!value || typeof value !== 'object') return false;
  const c = value as AiImageProfileCatalog;
  const strings = (items: unknown): items is string[] =>
    Array.isArray(items) && items.every((item) => typeof item === 'string');
  const sizes = (items: unknown) =>
    Array.isArray(items) &&
    items.length <= 6 &&
    items.every(isAiImageSize) &&
    new Set(items).size === items.length;
  const object = (item: unknown): item is Record<string, unknown> =>
    !!item && typeof item === 'object' && !Array.isArray(item);
  const finiteNumber = (item: unknown): item is number =>
    typeof item === 'number' && Number.isFinite(item);
  return (
    Number.isSafeInteger(c.registryVersion) &&
    c.registryVersion > 0 &&
    Number.isSafeInteger(c.endpointRevision) &&
    c.endpointRevision > 0 &&
    typeof c.endpointFingerprint === 'string' &&
    /^[a-f0-9]{64}$/.test(c.endpointFingerprint) &&
    isImageRecipe(c.activeRecipe) &&
    Number.isSafeInteger(c.probeDailyLimit) &&
    Number.isSafeInteger(c.probeRemainingToday) &&
    c.probeDailyLimit > 0 &&
    c.probeDailyLimit <= 100 &&
    c.probeRemainingToday >= 0 &&
    c.probeRemainingToday <= c.probeDailyLimit &&
    Array.isArray(c.profiles) &&
    c.profiles.length <= 100 &&
    c.profiles.every(
      (p) =>
        p &&
        isImageRecipe(p.recipe) &&
        typeof p.name === 'string' &&
        typeof p.architecture === 'string' &&
        typeof p.digest === 'string' &&
        /^[a-f0-9]{64}$/.test(p.digest) &&
        typeof p.ready === 'boolean' &&
        (p.reason === null || typeof p.reason === 'string') &&
        typeof p.availableToUsers === 'boolean' &&
        typeof p.legacyEnabled === 'boolean' &&
        sizes(p.sizes) &&
        p.sizes.length > 0 &&
        sizes(p.approvedSizes) &&
        sizes(p.publishedSizes) &&
        Array.isArray(p.issues) &&
        p.issues.every(
          (issue: unknown) =>
            object(issue) &&
            typeof issue.code === 'string' &&
            typeof issue.message === 'string' &&
            typeof issue.remedy === 'string',
        ) &&
        Array.isArray(p.parameters) &&
        p.parameters.every(
          (parameter: unknown) =>
            object(parameter) &&
            (parameter.kind === 'enum'
              ? (parameter.key === 'sampler' || parameter.key === 'scheduler') &&
                strings(parameter.values) &&
                typeof parameter.value === 'string'
              : parameter.kind === 'text'
                ? parameter.key === 'negativePrompt' &&
                  typeof parameter.value === 'string' &&
                  typeof parameter.maxLength === 'number' &&
                  Number.isSafeInteger(parameter.maxLength) &&
                  parameter.maxLength > 0
                : (parameter.kind === 'integer' || parameter.kind === 'number') &&
                  (parameter.key === 'steps' || parameter.key === 'cfg') &&
                  finiteNumber(parameter.value) &&
                  finiteNumber(parameter.min) &&
                  finiteNumber(parameter.max) &&
                  parameter.min <= parameter.max &&
                  finiteNumber(parameter.step) &&
                  parameter.step > 0),
        ) &&
        p.manifest &&
        typeof p.manifest.id === 'string' &&
        Number.isSafeInteger(p.manifest.version) &&
        p.manifest.schemaVersion === 1 &&
        typeof p.manifest.outputNode === 'string' &&
        object(p.manifest.defaults) &&
        object(p.manifest.slots) &&
        object(p.manifest.workflow) &&
        sizes(p.manifest.sizes) &&
        Array.isArray(p.manifest.models) &&
        p.manifest.models.every(
          (model: unknown) =>
            object(model) &&
            typeof model.nodeId === 'string' &&
            typeof model.input === 'string' &&
            typeof model.filename === 'string' &&
            typeof model.role === 'string' &&
            ['checkpoint', 'diffusion', 'text_encoder', 'vae'].includes(model.role),
        ),
    ) &&
    !!c.discovery &&
    typeof c.discovery.connected === 'boolean' &&
    (c.discovery.version === null || typeof c.discovery.version === 'string') &&
    (c.discovery.reason === null || typeof c.discovery.reason === 'string') &&
    [
      c.discovery.diffusionModels,
      c.discovery.textEncoders,
      c.discovery.vaeModels,
      c.discovery.checkpoints,
      c.discovery.nodes,
    ].every(strings)
  );
}

function validConfig(value: unknown): value is AiImageGenerationAdminConfig {
  const c = value as AiImageGenerationAdminConfig | null;
  return (
    !!c &&
    isImageRecipe(c.recipe) &&
    Number.isSafeInteger(c.configurationVersion) &&
    c.configurationVersion > 0 &&
    typeof c.enabled === 'boolean' &&
    typeof c.ready === 'boolean' &&
    Number.isSafeInteger(c.dailyLimit) &&
    c.dailyLimit >= 1 &&
    c.dailyLimit <= 100 &&
    Number.isSafeInteger(c.globalConcurrency) &&
    c.globalConcurrency > 0 &&
    Array.isArray(c.sizes) &&
    c.sizes.every(isAiImageSize)
  );
}

function lostAdminAccess(status: number, code: string): boolean {
  return (
    status === 401 || (status === 403 && (code === 'ai_admin_denied' || code === 'ai_image_denied'))
  );
}

export function AdminAiImages({
  onAccessDenied,
  onConfigChange,
  onDirtyChange,
  refreshToken = 0,
  catalog: providedCatalog,
}: {
  onAccessDenied: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onConfigChange?: (config: AiImageGenerationAdminConfig | null) => void;
  refreshToken?: number;
  catalog?: AiImageProfileCatalog | null;
}) {
  const [config, setConfig] = useState<AiImageGenerationAdminConfig | null>(null);
  const [recipe, setRecipe] = useState<AiImageRecipe>('flux2-klein-4b-v1');
  const [enabled, setEnabled] = useState(false);
  const [limit, setLimit] = useState(10);
  const [sizes, setSizes] = useState<readonly AiImageSize[]>([1024]);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [ownCatalog, setOwnCatalog] = useState<AiImageProfileCatalog | null>(null);
  const attempt = useRef<{ signature: string; id: string } | null>(null);
  const lock = useRef(false);
  const dirtyRef = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const catalog = providedCatalog === undefined ? ownCatalog : providedCatalog;

  function apply(data: AiImageGenerationAdminConfig) {
    setConfig(data);
    setEnabled(data.enabled);
    setRecipe(data.recipe);
    setLimit(data.dailyLimit);
    setSizes(data.sizes);
    onConfigChange?.(data);
  }

  useEffect(() => {
    if (dirtyRef.current || lock.current) {
      setNotice('Данные обновились. Несохранённые настройки сохранены в форме.');
      return;
    }
    let live = true;
    setConfig(null);
    onConfigChange?.(null);
    void call<AiImageGenerationAdminConfig>('/api/admin/v1/ai/images')
      .then((result) => {
        if (!live) return;
        if (result.ok && validConfig(result.data)) {
          apply(result.data);
          setNotice('');
          attempt.current = null;
        } else {
          if (!result.ok && lostAdminAccess(result.status, result.error.code)) onAccessDenied();
          setNotice('Настройки изображений недоступны. Проверьте обновление API.');
        }
      })
      .catch(() => {
        if (live) setNotice('Не удалось загрузить настройки изображений.');
      });
    return () => {
      live = false;
    };
    // Config-change callback is notification only, not a trigger to refetch.
  }, [onAccessDenied, reload, refreshToken]);

  useEffect(() => {
    if (providedCatalog !== undefined) return;
    let live = true;
    void call<AiImageProfileCatalog>('/api/admin/v1/ai/images/catalog')
      .then((reply) => {
        if (!live) return;
        if (reply.ok && isImageProfileCatalog(reply.data)) setOwnCatalog(reply.data);
        else {
          setOwnCatalog(null);
          if (!reply.ok && lostAdminAccess(reply.status, reply.error.code)) onAccessDenied();
        }
      })
      .catch(() => {
        if (live) setOwnCatalog(null);
      });
    return () => {
      live = false;
    };
  }, [providedCatalog, onAccessDenied, reload, refreshToken]);

  const dirty =
    !!config &&
    (config.recipe !== recipe ||
      config.enabled !== enabled ||
      config.dailyLimit !== limit ||
      sizes.length !== config.sizes.length ||
      sizes.some((size) => !config.sizes.includes(size)));
  dirtyRef.current = dirty;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  const choices = catalog?.profiles.filter(
    (profile) => profile.availableToUsers && profile.publishedSizes.length > 0,
  );
  const selected = catalog?.profiles.find((profile) => profile.recipe === recipe);
  const offeredSizes = catalog
    ? selected?.availableToUsers
      ? selected.publishedSizes.filter((size) => selected.sizes.includes(size))
      : []
    : AI_IMAGE_PRESETS.map((preset) => preset.id);
  const unavailableSizes = sizes.filter((size) => !offeredSizes.includes(size));
  const valid =
    !!sizes.length &&
    (!enabled || !unavailableSizes.length) &&
    Number.isInteger(limit) &&
    limit >= 1 &&
    limit <= 100;

  async function save() {
    if (!config || lock.current || !valid) return;
    lock.current = true;
    setBusy(true);
    setNotice('');
    const update = {
      configurationVersion: config.configurationVersion,
      enabled,
      recipe,
      dailyLimit: limit,
      globalConcurrency: config.globalConcurrency,
      sizes,
    };
    const signature = JSON.stringify(update);
    if (attempt.current?.signature !== signature)
      attempt.current = { signature, id: newClientId() };
    try {
      const result = await call<AiImageGenerationAdminConfig>('/api/admin/v1/ai/images', {
        method: 'PUT',
        body: JSON.stringify({ ...update, requestId: attempt.current.id }),
      });
      if (!alive.current) return;
      if (result.ok && validConfig(result.data)) {
        apply(result.data);
        attempt.current = null;
        setNotice('Настройки сохранены. Генерация не запускалась.');
      } else if (!result.ok) {
        if (lostAdminAccess(result.status, result.error.code)) onAccessDenied();
        setNotice(
          result.status === 409
            ? 'Настройки изменились. Загрузите актуальную версию перед сохранением.'
            : result.error.message,
        );
      } else setNotice('Ответ сохранения не подтверждён. Обновите настройки.');
    } catch {
      if (alive.current)
        setNotice('Результат сохранения неизвестен. Сохранён тот же идентификатор операции.');
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }

  return (
    <section className="asa-image-settings-panel" aria-label="Настройки изображений">
      <header className="asa-image-panel-heading">
        <h3>Настройки генерации</h3>
      </header>

      {config ? (
        <form
          className="asa-image-settings-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="asa-image-settings-fields">
            <label className="asa-image-profile-field">
              <span>Профиль по умолчанию</span>
              <select
                value={recipe}
                disabled={busy}
                aria-label="Профиль по умолчанию"
                onChange={(event) => {
                  const value = event.target.value as AiImageRecipe;
                  setRecipe(value);
                  const allowed = catalog?.profiles.find(
                    (profile) => profile.recipe === value,
                  )?.publishedSizes;
                  if (allowed?.length)
                    setSizes((previous) => {
                      const retained = previous.filter((size) => allowed.includes(size));
                      return retained.length ? retained : [allowed[0]!];
                    });
                }}
              >
                {choices ? (
                  <>
                    {!choices.some((profile) => profile.recipe === recipe) ? (
                      <option value={recipe}>
                        {selected?.name || 'Сохранённый профиль'} · недоступен для нового выбора
                      </option>
                    ) : null}
                    {choices.map((profile) => (
                      <option key={profile.recipe} value={profile.recipe}>
                        {profile.name} · v{profile.manifest.version}
                      </option>
                    ))}
                  </>
                ) : (
                  <>
                    <option value="flux2-klein-4b-v1">FLUX.2 Klein 4B · исходный FP4</option>
                    <option value="flux2-klein-4b-fp8-izo-v1">
                      FLUX.2 Klein 4B · профиль ИЗО FP8
                    </option>
                    {!AI_IMAGE_LEGACY_RECIPES.some((value) => value === recipe) ? (
                      <option value={recipe}>{recipe}</option>
                    ) : null}
                  </>
                )}
              </select>
            </label>
            <label className="asa-image-enabled-field">
              <input
                type="checkbox"
                checked={enabled}
                disabled={busy}
                onChange={(event) => setEnabled(event.target.checked)}
              />
              Разрешить создание изображений
            </label>
          </div>

          {dirty || !config.ready || !config.enabled ? (
            <p className="asa-image-profile-status" role="status">
              {dirty
                ? 'Сохраните изменения для проверки.'
                : config.reason === 'disabled' || (!config.enabled && config.ready)
                  ? 'Генерация выключена.'
                  : 'Генерация не готова: ' +
                    (config.reason || 'проверьте подключение и файлы модели')}
            </p>
          ) : null}
          <p className="asa-image-muted">
            Профили и их проверенные размеры предоставляются пользователям отдельно в каталоге
            изображений.
          </p>

          <div className="asa-image-settings-details">
            <strong className="asa-image-details-heading">Размеры и лимиты</strong>
            <div className="asa-image-detail-fields">
              <label>
                Изображений в день на пользователя
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={limit}
                  disabled={busy}
                  onChange={(event) => setLimit(Number(event.target.value))}
                />
              </label>
              <span className="asa-image-muted">
                Одновременных заданий: {config.globalConcurrency}
              </span>
            </div>
            <fieldset disabled={busy} className="asa-image-presets">
              <legend>Разрешённые размеры</legend>
              <div className="asa-image-preset-grid">
                {AI_IMAGE_PRESETS.filter(
                  (preset) => offeredSizes.includes(preset.id) || sizes.includes(preset.id),
                ).map(({ id: value, label, width, height }) => (
                  <label key={value} title={label}>
                    <input
                      type="checkbox"
                      aria-label={label}
                      checked={sizes.includes(value)}
                      onChange={(event) =>
                        setSizes((previous) =>
                          event.target.checked
                            ? AI_IMAGE_PRESETS.filter(
                                (preset) => preset.id === value || previous.includes(preset.id),
                              ).map((preset) => preset.id)
                            : previous.filter((size) => size !== value),
                        )
                      }
                    />
                    <span>
                      {width} × {height}
                      {!offeredSizes.includes(value) ? ' · недоступен' : ''}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            {unavailableSizes.length ? (
              <p className="asa-image-profile-status" role="status">
                Часть выбранных размеров больше не доступна для этого профиля.{' '}
                {enabled
                  ? 'Чтобы сохранить включённую генерацию, снимите отметки «недоступен» или выберите другой опубликованный профиль. Остальные настройки сохранены в форме.'
                  : 'Можно сохранить выключение генерации и квоту с выбранными размерами. Перед включением выберите опубликованный профиль и доступные размеры.'}
              </p>
            ) : null}
          </div>
          <footer className="asa-image-form-actions">
            <button type="submit" disabled={busy || !valid}>
              {busy ? 'Сохраняем…' : 'Сохранить настройки'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (
                  dirty &&
                  !window.confirm('Изменения не сохранены. Загрузить настройки и отменить их?')
                )
                  return;
                dirtyRef.current = false;
                setConfig(null);
                setReload((n) => n + 1);
              }}
            >
              Обновить настройки
            </button>
            {dirty ? <span className="asa-image-unsaved">Есть несохранённые изменения</span> : null}
          </footer>
        </form>
      ) : (
        <p role="status">Загружаем настройки генерации…</p>
      )}
      {notice ? (
        <p role="status" className="asa-image-action-message">
          {notice}
        </p>
      ) : null}
    </section>
  );
}
