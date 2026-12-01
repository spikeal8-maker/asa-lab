import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AI_IMAGE_PRESETS,
  type AiImageProfileAdminEntry,
  type AiImageProfileCatalog,
  type AiImageProfileCheckResult,
  type AiImageProfileManifest,
  type AiImageProfileModelBinding,
  type AiImageProfileParameter,
  type AiImageRecipe,
  type AiImageSize,
} from '@asa-lab/contracts';
import { AdminAiImages, isImageProfileCatalog } from './AdminAiImages';
import { AdminComfyImageTest } from './AdminComfyImageTest';
import { AdminPolzaCatalog } from './AdminPolzaCatalog';
import { call } from './admin-api';
import { newClientId } from '../client-id';
import './ai-image-workbench.css';

const ROOT = '/api/admin/v1/ai/images';
interface ConnectionConfig {
  configurationVersion: number;
  baseUrl: string;
  source: string;
}
interface ComfyUiStatus {
  connected: true;
  baseUrl: string;
  version: string;
  devices?: readonly { name: string; vramTotalBytes: number | null }[];
}
function validStatus(value: unknown): value is ComfyUiStatus {
  const p = value as ComfyUiStatus | null;
  return (
    !!p &&
    p.connected === true &&
    typeof p.baseUrl === 'string' &&
    typeof p.version === 'string' &&
    (p.devices === undefined ||
      (Array.isArray(p.devices) &&
        p.devices.every(
          (device) =>
            device &&
            typeof device.name === 'string' &&
            (device.vramTotalBytes === null ||
              (typeof device.vramTotalBytes === 'number' &&
                Number.isFinite(device.vramTotalBytes) &&
                device.vramTotalBytes >= 0)),
        )))
  );
}
function failure(error: { message: string }): string {
  const issues = (error as { issues?: unknown }).issues;
  return Array.isArray(issues) && issues.length
    ? issues
        .filter(
          (issue) => issue && typeof issue.message === 'string' && typeof issue.remedy === 'string',
        )
        .map((issue: { message: string; remedy: string }) => issue.message + ' ' + issue.remedy)
        .join(' ') || error.message
    : error.message;
}
function parseJson(text: string, label: string): unknown {
  if (new Blob([text]).size > 256 * 1024) throw new Error(label + ': превышен предел 256 КиБ.');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(label + ': неверный JSON.');
  }
  const queue: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  let count = 0;
  while (queue.length) {
    const item = queue.pop()!;
    if (++count > 20000 || item.depth > 24) throw new Error(label + ': слишком сложная структура.');
    if (typeof item.value === 'number' && !Number.isFinite(item.value))
      throw new Error(label + ': число вне допустимого диапазона.');
    if (item.value && typeof item.value === 'object') {
      for (const [key, child] of Object.entries(item.value)) {
        if (['__proto__', 'constructor', 'prototype'].includes(key))
          throw new Error(label + ': недопустимое имя поля.');
        queue.push({ value: child, depth: item.depth + 1 });
      }
    }
  }
  return value;
}
function recordJson(text: string, label: string): Record<string, unknown> {
  const value = parseJson(text, label);
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(label + ': нужен JSON-объект.');
  return value as Record<string, unknown>;
}
interface EditorSeed {
  manifest: AiImageProfileManifest;
  parameters: readonly AiImageProfileParameter[];
  registryVersion: number;
  key: string;
}
const json = (value: unknown) => JSON.stringify(value, null, 2);
const parameterNames = {
  steps: 'Количество шагов',
  cfg: 'CFG',
  sampler: 'Sampler',
  scheduler: 'Scheduler',
  negativePrompt: 'Негативный промпт',
};
function ProfileEditor({
  seed,
  catalog,
  onSaved,
  onClose,
  onAccessDenied,
}: {
  seed: EditorSeed;
  catalog: AiImageProfileCatalog;
  onSaved: (catalog: AiImageProfileCatalog, recipe: AiImageRecipe) => void;
  onClose: () => void;
  onAccessDenied: () => void;
}) {
  const [id, setId] = useState(seed.manifest.id);
  const [version, setVersion] = useState(seed.manifest.version);
  const [name, setName] = useState(seed.manifest.name);
  const [architecture, setArchitecture] = useState(seed.manifest.architecture);
  const [outputNode, setOutputNode] = useState(seed.manifest.outputNode);
  const [sizes, setSizes] = useState<readonly AiImageSize[]>(seed.manifest.sizes);
  const [workflow, setWorkflow] = useState(json(seed.manifest.workflow));
  const [slots, setSlots] = useState(json(seed.manifest.slots));
  const [models, setModels] = useState(json(seed.manifest.models));
  const [defaults, setDefaults] = useState(json(seed.manifest.defaults));
  const [revision, setRevision] = useState(seed.registryVersion);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef<{ signature: string; id: string } | null>(null);
  const flight = useRef(false);
  const mounted = useRef(true);
  const fileEpoch = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      fileEpoch.current++;
    };
  }, []);
  let bindings: AiImageProfileModelBinding[] = [];
  let values: Record<string, unknown> = {};
  try {
    const parsed = parseJson(models, 'Привязки моделей');
    if (
      Array.isArray(parsed) &&
      parsed.every(
        (item) =>
          !!item &&
          typeof item.nodeId === 'string' &&
          typeof item.input === 'string' &&
          typeof item.filename === 'string' &&
          ['checkpoint', 'diffusion', 'text_encoder', 'vae'].includes(item.role),
      )
    )
      bindings = parsed as AiImageProfileModelBinding[];
    values = recordJson(defaults, 'Параметры');
  } catch {
    /* Raw fields retain invalid drafts until the administrator corrects them. */
  }
  function editWorkflow(value: string) {
    fileEpoch.current++;
    setWorkflow(value);
  }
  function setParameter(key: string, value: string | number) {
    try {
      setDefaults(json({ ...recordJson(defaults, 'Параметры'), [key]: value }));
      setError('');
    } catch (problem) {
      setError((problem as Error).message);
    }
  }
  function setModel(index: number, filename: string) {
    try {
      const next = parseJson(models, 'Привязки моделей');
      if (!Array.isArray(next)) throw new Error('Привязки моделей: нужен массив.');
      const binding = next[index] as AiImageProfileModelBinding;
      const graph = recordJson(workflow, 'Workflow');
      if (!binding || !Object.hasOwn(graph, binding.nodeId))
        throw new Error('В workflow нет узла выбранной модели.');
      const node = graph[binding.nodeId] as { class_type: string; inputs: Record<string, unknown> };
      if (!node.inputs || !Object.hasOwn(node.inputs, binding.input))
        throw new Error('В workflow нет входа выбранной модели.');
      graph[binding.nodeId] = { ...node, inputs: { ...node.inputs, [binding.input]: filename } };
      next[index] = { ...binding, filename };
      editWorkflow(json(graph));
      setModels(json(next));
      setError('');
    } catch (problem) {
      setError((problem as Error).message);
    }
  }
  async function save() {
    if (flight.current) return;
    setError('');
    let payload: Record<string, unknown>;
    try {
      const graph = recordJson(workflow, 'Workflow');
      if (
        'nodes' in graph ||
        'links' in graph ||
        !Object.keys(graph).length ||
        Object.keys(graph).length > 64
      )
        throw new Error(
          'Нужен API workflow с 1–64 узлами. JSON редактора ComfyUI с nodes/links не подходит.',
        );
      const modelBindings = parseJson(models, 'Привязки моделей');
      if (!Array.isArray(modelBindings)) throw new Error('Привязки моделей: нужен массив.');
      if (
        !/^[a-z][a-z0-9.-]{1,47}$/.test(id) ||
        !Number.isSafeInteger(version) ||
        version < 1 ||
        version > 999999
      )
        throw new Error('Укажите id латиницей от 2 до 48 символов и целую версию от 1 до 999999.');
      if (!name.trim() || !architecture.trim() || !outputNode.trim() || !sizes.length)
        throw new Error('Заполните название, архитектуру, выходной узел и размеры.');
      payload = {
        schemaVersion: 1,
        id,
        version,
        name: name.trim(),
        architecture: architecture.trim(),
        workflow: graph,
        slots: recordJson(slots, 'Привязки входов'),
        models: modelBindings,
        defaults: recordJson(defaults, 'Параметры'),
        sizes,
        outputNode: outputNode.trim(),
        registryVersion: revision,
      };
      if (new Blob([JSON.stringify(payload)]).size > 256 * 1024)
        throw new Error('Импорт превышает 256 КиБ.');
    } catch (problem) {
      setError((problem as Error).message);
      return;
    }
    const signature = JSON.stringify(payload);
    if (attempt.current?.signature !== signature)
      attempt.current = { signature, id: newClientId() };
    flight.current = true;
    setBusy(true);
    try {
      const reply = await call<AiImageProfileCatalog>(ROOT + '/profiles/import', {
        method: 'POST',
        body: JSON.stringify({ ...payload, requestId: attempt.current.id }),
      });
      if (!mounted.current) return;
      if (reply.ok && isImageProfileCatalog(reply.data)) {
        const recipe = (id + '@' + version) as AiImageRecipe;
        if (reply.data.profiles.some((entry) => entry.recipe === recipe))
          onSaved(reply.data, recipe);
        else
          setError('В ответе нет сохранённой версии. Черновик и идентификатор операции сохранены.');
      } else if (!reply.ok) {
        if ([401, 403].includes(reply.status)) onAccessDenied();
        setError(failure(reply.error));
      } else
        setError(
          'Результат сохранения не подтверждён. Повторное сохранение использует тот же идентификатор.',
        );
    } catch {
      if (mounted.current)
        setError('Результат сохранения неизвестен. Черновик и идентификатор операции сохранены.');
    } finally {
      flight.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  return (
    <section className="asa-image-profile-editor" aria-label="Редактор профиля">
      <header className="asa-image-panel-heading">
        <h3>Новая версия профиля</h3>
      </header>
      <p className="asa-image-muted">
        Сохраняется отдельная версия. Текущие задания и доступ пользователей сохраняют прежний
        профиль.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <fieldset disabled={busy} className="asa-image-editor-fields">
          <label>
            Название профиля
            <input
              aria-label="Название профиля"
              maxLength={120}
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
          </label>
          <label>
            Идентификатор профиля
            <input
              aria-label="Идентификатор профиля"
              maxLength={48}
              value={id}
              onChange={(event) => setId(event.target.value)}
              required
            />
          </label>
          <label>
            Версия профиля
            <input
              aria-label="Версия профиля"
              type="number"
              min={1}
              max={999999}
              value={version}
              onChange={(event) => setVersion(Number(event.target.value))}
              required
            />
          </label>
          <label>
            Архитектура
            <input
              aria-label="Архитектура"
              maxLength={60}
              value={architecture}
              onChange={(event) => setArchitecture(event.target.value)}
              required
            />
          </label>
          <label>
            Выходной узел SaveImage
            <input
              aria-label="Выходной узел SaveImage"
              maxLength={40}
              value={outputNode}
              onChange={(event) => setOutputNode(event.target.value)}
              required
            />
          </label>
        </fieldset>
        {bindings.length ? (
          <fieldset disabled={busy} className="asa-image-model-bindings">
            <legend>Веса модели</legend>
            {bindings.map((binding, index) => {
              const options =
                binding.role === 'checkpoint'
                  ? catalog.discovery.checkpoints
                  : binding.role === 'diffusion'
                    ? catalog.discovery.diffusionModels
                    : binding.role === 'text_encoder'
                      ? catalog.discovery.textEncoders
                      : catalog.discovery.vaeModels;
              return (
                <label key={binding.nodeId + ':' + binding.input}>
                  <span>
                    {binding.role} · {binding.nodeId}.{binding.input}
                  </span>
                  <select
                    aria-label={'Файл модели ' + binding.nodeId + '.' + binding.input}
                    value={binding.filename}
                    onChange={(event) => setModel(index, event.target.value)}
                  >
                    {!options.includes(binding.filename) ? (
                      <option value={binding.filename}>{binding.filename} · не обнаружен</option>
                    ) : null}
                    {options.map((filename) => (
                      <option key={filename} value={filename}>
                        {filename}
                      </option>
                    ))}
                  </select>
                </label>
              );
            })}
          </fieldset>
        ) : null}
        {seed.parameters.length ? (
          <fieldset disabled={busy} className="asa-image-parameter-fields">
            <legend>Параметры workflow</legend>
            {seed.parameters.map((parameter) => (
              <label key={parameter.key}>
                <span>{parameterNames[parameter.key]}</span>
                {parameter.kind === 'enum' ? (
                  <select
                    aria-label={parameterNames[parameter.key]}
                    value={String(values[parameter.key] ?? parameter.value)}
                    onChange={(event) => setParameter(parameter.key, event.target.value)}
                  >
                    {parameter.values.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </select>
                ) : parameter.kind === 'text' ? (
                  <textarea
                    aria-label={parameterNames[parameter.key]}
                    maxLength={parameter.maxLength}
                    value={String(values[parameter.key] ?? parameter.value)}
                    onChange={(event) => setParameter(parameter.key, event.target.value)}
                  />
                ) : (
                  <input
                    aria-label={parameterNames[parameter.key]}
                    type="number"
                    min={parameter.min}
                    max={parameter.max}
                    step={parameter.step}
                    value={
                      typeof values[parameter.key] === 'number'
                        ? Number(values[parameter.key])
                        : parameter.value
                    }
                    onChange={(event) => setParameter(parameter.key, Number(event.target.value))}
                  />
                )}
              </label>
            ))}
          </fieldset>
        ) : (
          <p className="asa-image-muted">
            Для нового workflow задайте явные привязки и параметры в JSON. Сервер проверит их при
            сохранении и проверке совместимости.
          </p>
        )}
        <fieldset disabled={busy} className="asa-image-presets">
          <legend>Размеры новой версии</legend>
          <div className="asa-image-preset-grid">
            {AI_IMAGE_PRESETS.map((preset) => (
              <label key={preset.id}>
                <input
                  type="checkbox"
                  aria-label={'Размер профиля ' + preset.width + ' × ' + preset.height}
                  checked={sizes.includes(preset.id)}
                  onChange={(event) =>
                    setSizes(
                      event.target.checked
                        ? [...sizes, preset.id]
                        : sizes.filter((size) => size !== preset.id),
                    )
                  }
                />
                {preset.width} × {preset.height}
              </label>
            ))}
          </div>
        </fieldset>
        <details className="asa-image-more" open={!seed.manifest.id}>
          <summary>Workflow и явные привязки JSON</summary>
          <div className="asa-image-json-fields">
            <label>
              Загрузить API workflow
              <input
                type="file"
                accept=".json,application/json"
                aria-label="Загрузить API workflow"
                disabled={busy}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  const request = ++fileEpoch.current;
                  event.target.value = '';
                  if (!file) return;
                  if (file.size > 256 * 1024) {
                    setError('Workflow превышает 256 КиБ.');
                    return;
                  }
                  void file
                    .text()
                    .then((text) => {
                      if (!mounted.current || request !== fileEpoch.current) return;
                      try {
                        recordJson(text, 'Workflow');
                        editWorkflow(text);
                        setError('');
                      } catch (problem) {
                        setError((problem as Error).message);
                      }
                    })
                    .catch(() => {
                      if (mounted.current && request === fileEpoch.current)
                        setError('Не удалось прочитать файл workflow.');
                    });
                }}
              />
            </label>
            <label>
              Workflow JSON
              <textarea
                aria-label="Workflow JSON"
                maxLength={256 * 1024}
                spellCheck={false}
                value={workflow}
                disabled={busy}
                onChange={(event) => editWorkflow(event.target.value)}
              />
            </label>
            <label>
              Привязки входов JSON
              <textarea
                aria-label="Привязки входов JSON"
                maxLength={256 * 1024}
                spellCheck={false}
                value={slots}
                disabled={busy}
                onChange={(event) => setSlots(event.target.value)}
              />
            </label>
            <p className="asa-image-muted">
              Обязательны prompt, seed, width, height, filenamePrefix: массивы привязок с nodeId и
              input. Дополнительные параметры привязываются только при наличии соответствующего
              входа.
            </p>
            <label>
              Привязки моделей JSON
              <textarea
                aria-label="Привязки моделей JSON"
                maxLength={256 * 1024}
                spellCheck={false}
                value={models}
                disabled={busy}
                onChange={(event) => setModels(event.target.value)}
              />
            </label>
            <label>
              Параметры по умолчанию JSON
              <textarea
                aria-label="Параметры по умолчанию JSON"
                maxLength={256 * 1024}
                spellCheck={false}
                value={defaults}
                disabled={busy}
                onChange={(event) => setDefaults(event.target.value)}
              />
            </label>
            <p className="asa-image-muted">
              Импорт: до 256 КиБ, сохранённое определение: до 64 КиБ, до 64 проверенных
              native-узлов. Произвольный код и custom nodes не допускаются.
            </p>
          </div>
        </details>
        {revision !== catalog.registryVersion ? (
          <p role="status">
            Каталог изменился. Черновик сохранён.{' '}
            <button
              type="button"
              disabled={busy}
              onClick={() => setRevision(catalog.registryVersion)}
            >
              Использовать актуальную версию каталога
            </button>
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="asa-image-error">
            {error}
          </p>
        ) : null}
        <footer className="asa-image-form-actions">
          <button type="submit" disabled={busy}>
            {busy ? 'Сохраняем…' : 'Сохранить профиль'}
          </button>
          <button type="button" disabled={busy} onClick={onClose}>
            Отменить редактирование
          </button>
        </footer>
      </form>
    </section>
  );
}

function Publication({
  profile,
  catalog,
  disabled,
  onSaved,
  onDirtyChange,
  onAccessDenied,
}: {
  profile: AiImageProfileAdminEntry;
  catalog: AiImageProfileCatalog;
  disabled: boolean;
  onSaved: (catalog: AiImageProfileCatalog) => void;
  onDirtyChange: (dirty: boolean) => void;
  onAccessDenied: () => void;
}) {
  const capture = () => ({
    profile,
    registryVersion: catalog.registryVersion,
    endpointRevision: catalog.endpointRevision,
    endpointFingerprint: catalog.endpointFingerprint,
  });
  const [base, setBase] = useState(capture);
  const [available, setAvailable] = useState(profile.availableToUsers);
  const [sizes, setSizes] = useState<readonly AiImageSize[]>(profile.publishedSizes);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const attempt = useRef<{ signature: string; id: string } | null>(null);
  const lock = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const dirty =
    available !== base.profile.availableToUsers ||
    sizes.length !== base.profile.publishedSizes.length ||
    sizes.some((size) => !base.profile.publishedSizes.includes(size));
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (dirty || busy) return;
    setBase(capture());
    setAvailable(profile.availableToUsers);
    setSizes(profile.publishedSizes);
  }, [
    profile,
    catalog.registryVersion,
    catalog.endpointRevision,
    catalog.endpointFingerprint,
    dirty,
    busy,
  ]);
  const stale =
    base.registryVersion !== catalog.registryVersion ||
    base.endpointRevision !== catalog.endpointRevision ||
    base.endpointFingerprint !== catalog.endpointFingerprint;
  const valid =
    !available ||
    (sizes.length > 0 &&
      sizes.every((size) => profile.approvedSizes.includes(size)) &&
      profile.ready);
  async function save() {
    if (lock.current || disabled || !valid || stale) return;
    const update = {
      profileDigest: base.profile.digest,
      endpointRevision: base.endpointRevision,
      endpointFingerprint: base.endpointFingerprint,
      registryVersion: base.registryVersion,
      availableToUsers: available,
      sizes: available ? sizes : [],
    };
    const signature = JSON.stringify(update);
    if (attempt.current?.signature !== signature)
      attempt.current = { signature, id: newClientId() };
    lock.current = true;
    setBusy(true);
    setNotice('');
    try {
      const reply = await call<AiImageProfileCatalog>(
        ROOT + '/profiles/' + encodeURIComponent(profile.recipe) + '/publication',
        {
          method: 'PUT',
          body: JSON.stringify({ ...update, requestId: attempt.current.id }),
        },
      );
      if (!alive.current) return;
      if (reply.ok && isImageProfileCatalog(reply.data)) {
        const saved = reply.data.profiles.find((entry) => entry.recipe === profile.recipe);
        if (!saved) {
          setNotice('Ответ не содержит профиль. Результат сохранения не подтверждён.');
          return;
        }
        setBase({
          profile: saved,
          registryVersion: reply.data.registryVersion,
          endpointRevision: reply.data.endpointRevision,
          endpointFingerprint: reply.data.endpointFingerprint,
        });
        setAvailable(saved.availableToUsers);
        setSizes(saved.publishedSizes);
        attempt.current = null;
        onSaved(reply.data);
        setNotice('Доступность профиля сохранена. Генерация не запускалась.');
      } else if (!reply.ok) {
        if ([401, 403].includes(reply.status)) onAccessDenied();
        setNotice(failure(reply.error));
      } else
        setNotice('Результат сохранения не подтверждён. Сохранён тот же идентификатор операции.');
    } catch {
      if (alive.current)
        setNotice('Результат сохранения неизвестен. Сохранён тот же идентификатор операции.');
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  return (
    <section className="asa-image-publication" aria-label="Доступность профиля">
      <h3>Доступ пользователям</h3>
      <p className="asa-image-muted">
        Публикация требует вашей успешной пробы для каждого размера на текущем подключении.
      </p>
      {profile.legacyEnabled ? (
        <p role="status">
          Сохранена прежняя доступность. Это не подтверждение новой пробной генерации.
        </p>
      ) : null}
      <label className="asa-image-enabled-field">
        <input
          type="checkbox"
          aria-label="Доступен пользователям"
          checked={available}
          disabled={busy || disabled}
          onChange={(event) => setAvailable(event.target.checked)}
        />
        Доступен пользователям
      </label>
      <fieldset disabled={busy || disabled} className="asa-image-presets">
        <legend>Размеры для пользователей</legend>
        <div className="asa-image-preset-grid">
          {profile.sizes.map((value) => {
            const preset = AI_IMAGE_PRESETS.find((entry) => entry.id === value)!;
            const approved = profile.approvedSizes.includes(value);
            return (
              <label key={value}>
                <input
                  type="checkbox"
                  aria-label={'Предоставить размер ' + preset.width + ' × ' + preset.height}
                  checked={sizes.includes(value)}
                  disabled={!approved && !sizes.includes(value)}
                  onChange={(event) =>
                    setSizes(
                      event.target.checked
                        ? [...sizes, value]
                        : sizes.filter((size) => size !== value),
                    )
                  }
                />
                <span>
                  {preset.width} × {preset.height}
                  <small>
                    {approved
                      ? 'Ваша проба пройдена'
                      : profile.publishedSizes.includes(value)
                        ? 'Ранее опубликован; нужна ваша проба для изменения'
                        : 'Нужна пробная генерация'}
                  </small>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      {stale && dirty ? (
        <p role="status">
          Каталог или подключение изменились. Выбранные размеры сохранены в форме.
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setBase(capture());
              setNotice('Проверьте выбранные размеры на текущем подключении.');
            }}
          >
            Обновить условия публикации
          </button>
        </p>
      ) : null}
      <footer className="asa-image-form-actions">
        <button
          type="button"
          disabled={busy || disabled || !valid || stale}
          onClick={() => void save()}
        >
          Сохранить доступность
        </button>
        {dirty ? <span className="asa-image-unsaved">Есть несохранённые изменения</span> : null}
      </footer>
      {notice ? <p role="status">{notice}</p> : null}
    </section>
  );
}

export function AdminComfyUiPage({
  onAccessDenied,
  principalId,
  polzaConnected = false,
  initialTab = 'local',
  onDirtyChange,
}: {
  onAccessDenied: () => void;
  principalId?: string;
  polzaConnected?: boolean;
  initialTab?: 'local' | 'api';
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [tab, setTab] = useState(initialTab);
  const [config, setConfig] = useState<ConnectionConfig | null>(null);
  const [url, setUrl] = useState('');
  const [details, setDetails] = useState<ComfyUiStatus | null>(null);
  const [connectionVerified, setConnectionVerified] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [catalog, setCatalog] = useState<AiImageProfileCatalog | null>(null);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [catalogError, setCatalogError] = useState('');
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [selectedRecipe, setSelectedRecipe] = useState<AiImageRecipe | null>(null);
  const [editor, setEditor] = useState<EditorSeed | null>(null);
  const [checkBusy, setCheckBusy] = useState(false);
  const [checkNotice, setCheckNotice] = useState('');
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [publicationDirty, setPublicationDirty] = useState(false);
  const [probeDirty, setProbeDirty] = useState(false);
  const attempt = useRef<{ signature: string; id: string } | null>(null);
  const flight = useRef(false);
  const generation = useRef(0);
  const catalogueGeneration = useRef(0);
  const checkGeneration = useRef(0);
  const latestCatalog = useRef(catalog);
  latestCatalog.current = catalog;
  const selectedRef = useRef(selectedRecipe);
  selectedRef.current = selectedRecipe;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current++;
      catalogueGeneration.current++;
      checkGeneration.current++;
    };
  }, []);
  const dirty =
    settingsDirty ||
    publicationDirty ||
    probeDirty ||
    !!editor ||
    (!!config && url !== config.baseUrl);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  const refreshCatalog = useCallback(() => setCatalogRevision((value) => value + 1), []);

  useEffect(() => {
    let live = true;
    void call<ConnectionConfig>('/api/admin/v1/ai/comfyui/settings')
      .then((reply) => {
        if (!live) return;
        if (
          reply.ok &&
          typeof reply.data?.baseUrl === 'string' &&
          Number.isSafeInteger(reply.data.configurationVersion)
        ) {
          setConfig(reply.data);
          setUrl(reply.data.baseUrl);
        } else {
          if (!reply.ok && [401, 403].includes(reply.status)) onAccessDenied();
          setError(reply.ok ? 'Несовместимый ответ настроек ComfyUI.' : reply.error.message);
        }
      })
      .catch(() => {
        if (live) setError('Не удалось загрузить настройки подключения.');
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [onAccessDenied]);

  useEffect(() => {
    if (!config) return;
    const request = ++generation.current;
    let live = true;
    setDetails(null);
    setConnectionVerified(false);
    setError('');
    void call<ComfyUiStatus>('/api/admin/v1/ai/comfyui/status')
      .then((reply) => {
        if (!live || request !== generation.current) return;
        if (reply.ok && validStatus(reply.data) && reply.data.baseUrl === config.baseUrl) {
          setDetails(reply.data);
          setConnectionVerified(true);
        } else {
          if (!reply.ok && [401, 403].includes(reply.status)) onAccessDenied();
          setError(reply.ok ? 'Ответ ComfyUI устарел или несовместим.' : reply.error.message);
        }
      })
      .catch(() => {
        if (live && request === generation.current)
          setError('Не удалось проверить состояние ComfyUI.');
      });
    return () => {
      live = false;
    };
  }, [config?.baseUrl, catalogRevision]);

  useEffect(() => {
    if (!config) return;
    const request = ++catalogueGeneration.current;
    let live = true;
    setCatalogBusy(true);
    setCatalogError('');
    checkGeneration.current++;
    setCheckBusy(false);
    void call<AiImageProfileCatalog>(ROOT + '/catalog')
      .then((reply) => {
        if (!live || request !== catalogueGeneration.current) return;
        if (reply.ok && isImageProfileCatalog(reply.data)) {
          setCatalog(reply.data);
          setSelectedRecipe((previous) =>
            previous && reply.data.profiles.some((entry) => entry.recipe === previous)
              ? previous
              : reply.data.profiles.some((entry) => entry.recipe === reply.data.activeRecipe)
                ? reply.data.activeRecipe
                : (reply.data.profiles[0]?.recipe ?? null),
          );
        } else {
          if (!reply.ok && [401, 403].includes(reply.status)) onAccessDenied();
          setCatalogError(
            reply.ok
              ? 'API вернул несовместимый каталог профилей. Проверьте обновление приложения.'
              : reply.error.message,
          );
        }
      })
      .catch(() => {
        if (live && request === catalogueGeneration.current)
          setCatalogError('Не удалось обновить каталог. Повторите обновление.');
      })
      .finally(() => {
        if (live && request === catalogueGeneration.current) setCatalogBusy(false);
      });
    return () => {
      live = false;
    };
  }, [config?.baseUrl, catalogRevision]);

  async function connect(save: boolean) {
    if (!config || flight.current) return;
    flight.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    const request = ++generation.current;
    checkGeneration.current++;
    setCheckBusy(false);
    setDetails(null);
    setConnectionVerified(false);
    const signature = JSON.stringify({
      baseUrl: url,
      configurationVersion: config.configurationVersion,
    });
    if (save && attempt.current?.signature !== signature)
      attempt.current = { signature, id: newClientId() };
    try {
      const reply = await call<ComfyUiStatus | { config: ConnectionConfig; status: ComfyUiStatus }>(
        '/api/admin/v1/ai/comfyui/' + (save ? 'settings' : 'probe'),
        {
          method: save ? 'PUT' : 'POST',
          body: JSON.stringify({
            baseUrl: url,
            ...(save
              ? {
                  configurationVersion: config.configurationVersion,
                  requestId: attempt.current!.id,
                }
              : {}),
          }),
        },
      );
      if (!alive.current || request !== generation.current) return;
      if (!reply.ok) {
        if ([401, 403].includes(reply.status)) onAccessDenied();
        setError(reply.error.message);
        return;
      }
      const next = reply.data;
      const status = next && 'status' in next ? next.status : next;
      if (!validStatus(status)) {
        setError('Несовместимый ответ ComfyUI.');
        return;
      }
      if (
        'config' in next &&
        (!next.config ||
          typeof next.config.baseUrl !== 'string' ||
          !Number.isSafeInteger(next.config.configurationVersion))
      ) {
        setError('Сохранение адреса не подтверждено.');
        return;
      }
      setDetails(status);
      setConnectionVerified(status.baseUrl === config.baseUrl || 'config' in next);
      if ('config' in next) {
        attempt.current = null;
        setConfig(next.config);
        setUrl(next.config.baseUrl);
        setSettingsRevision((value) => value + 1);
        refreshCatalog();
        setNotice('Адрес сохранён. Совместимость и пробы проверяются для этого подключения.');
      } else
        setNotice(
          status.baseUrl === config.baseUrl
            ? 'Связь проверена · генерация не запускалась'
            : 'Адрес проверен · ещё не сохранён',
        );
    } catch {
      if (alive.current && request === generation.current)
        setError(
          save
            ? 'Результат сохранения адреса неизвестен. Повторное сохранение использует тот же идентификатор.'
            : 'Нет связи с ComfyUI. Проверьте адрес и доступность сервера.',
        );
    } finally {
      flight.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const selected = catalog?.profiles.find((profile) => profile.recipe === selectedRecipe) ?? null;
  const fresh =
    !!catalog &&
    !catalogBusy &&
    !catalogError &&
    connectionVerified &&
    config?.baseUrl === url &&
    !busy;
  const receiveCatalog = useCallback((next: AiImageProfileCatalog) => {
    catalogueGeneration.current++;
    checkGeneration.current++;
    setCheckBusy(false);
    setCatalogBusy(false);
    setCatalogError('');
    setCatalog(next);
    setSettingsRevision((value) => value + 1);
  }, []);
  async function check() {
    if (!fresh || !catalog || !selected || checkBusy) return;
    const profile = selected,
      saved = catalog,
      request = ++checkGeneration.current;
    setCheckBusy(true);
    setCheckNotice('');
    const invalidate = (message: string) => {
      setCatalog((current) =>
        current
          ? {
              ...current,
              profiles: current.profiles.map((entry) =>
                entry.recipe === profile.recipe
                  ? {
                      ...entry,
                      ready: false,
                      reason: message,
                      issues: [
                        {
                          code: 'verification_failed',
                          message,
                          remedy: 'Обновите каталог или повторите проверку совместимости.',
                        },
                      ],
                    }
                  : entry,
              ),
            }
          : current,
      );
      setCheckNotice(message);
    };
    try {
      const reply = await call<AiImageProfileCheckResult>(
        ROOT + '/profiles/' + encodeURIComponent(profile.recipe) + '/check',
        {
          method: 'POST',
          body: JSON.stringify({
            profileDigest: profile.digest,
            endpointRevision: saved.endpointRevision,
            endpointFingerprint: saved.endpointFingerprint,
          }),
        },
      );
      if (
        !alive.current ||
        request !== checkGeneration.current ||
        selectedRef.current !== profile.recipe
      )
        return;
      const current = latestCatalog.current;
      if (
        !current ||
        current.endpointRevision !== saved.endpointRevision ||
        current.endpointFingerprint !== saved.endpointFingerprint
      )
        return;
      if (
        reply.ok &&
        reply.data?.recipe === profile.recipe &&
        reply.data.profileDigest === profile.digest &&
        reply.data.endpointRevision === saved.endpointRevision &&
        reply.data.endpointFingerprint === saved.endpointFingerprint &&
        typeof reply.data.ready === 'boolean' &&
        Array.isArray(reply.data.issues) &&
        Array.isArray(reply.data.parameters)
      ) {
        const updated = {
          ...current,
          profiles: current.profiles.map((entry) =>
            entry.recipe === profile.recipe
              ? {
                  ...entry,
                  ready: reply.data.ready,
                  reason: reply.data.reason,
                  issues: reply.data.issues,
                  parameters: reply.data.parameters,
                }
              : entry,
          ),
        };
        if (!isImageProfileCatalog(updated)) {
          invalidate('Несовместимый ответ проверки.');
          return;
        }
        setCatalog(updated);
        setCheckNotice(
          reply.data.ready
            ? 'Workflow совместим. Для публикации выполните пробу каждого размера.'
            : reply.data.reason || 'Workflow требует исправления.',
        );
      } else {
        if (!reply.ok && [401, 403].includes(reply.status)) onAccessDenied();
        invalidate(reply.ok ? 'Ответ проверки устарел или несовместим.' : failure(reply.error));
      }
    } catch {
      if (
        alive.current &&
        request === checkGeneration.current &&
        selectedRef.current === profile.recipe
      )
        invalidate('Не удалось подтвердить совместимость профиля.');
    } finally {
      if (alive.current && request === checkGeneration.current) setCheckBusy(false);
    }
  }
  function openEditor(source: AiImageProfileAdminEntry | null) {
    if (!catalog || (editor && !window.confirm('Отменить несохранённый черновик профиля?'))) return;
    const manifest: AiImageProfileManifest = source
      ? {
          ...source.manifest,
          version:
            Math.max(
              ...catalog.profiles
                .filter((entry) => entry.manifest.id === source.manifest.id)
                .map((entry) => entry.manifest.version),
            ) + 1,
        }
      : {
          schemaVersion: 1,
          id: '',
          version: 1,
          name: '',
          architecture: '',
          workflow: {},
          slots: { prompt: [], seed: [], width: [], height: [], filenamePrefix: [] },
          models: [],
          defaults: {},
          sizes: [768],
          outputNode: '',
        };
    setEditor({
      manifest,
      parameters: source?.parameters ?? [],
      registryVersion: catalog.registryVersion,
      key: newClientId(),
    });
  }
  const gpu = details?.devices?.length
    ? details.devices
        .map(
          (device) =>
            device.name.replace(/^cuda:\d+\s*/, '') +
            (device.vramTotalBytes
              ? ' · ' + (device.vramTotalBytes / 1024 ** 3).toFixed(1) + ' ГБ VRAM'
              : ''),
        )
        .join('; ')
    : 'GPU не определён';

  return (
    <section className="asa-image-workbench" aria-label="Управление генерацией изображений">
      <header className="asa-image-workbench-heading">
        <h2>Изображения</h2>
      </header>
      <div className="asa-image-subtabs" role="tablist" aria-label="Источник генерации">
        {(['local', 'api'] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            aria-controls={'asa-image-tab-' + value}
            id={'asa-image-tab-' + value + '-button'}
            onClick={() => setTab(value)}
          >
            {value === 'local' ? 'ComfyUI' : 'API-провайдеры'}
          </button>
        ))}
      </div>
      <div
        id="asa-image-tab-local"
        role="tabpanel"
        aria-labelledby="asa-image-tab-local-button"
        hidden={tab !== 'local'}
      >
        <section className="asa-image-connection" aria-label="Подключение ComfyUI">
          <div className="asa-image-connection-fields">
            <label>
              Адрес ComfyUI
              <input
                aria-label="Адрес ComfyUI"
                type="url"
                value={url}
                maxLength={256}
                disabled={loading || busy || !config}
                onChange={(event) => {
                  generation.current++;
                  checkGeneration.current++;
                  setCheckBusy(false);
                  setUrl(event.target.value);
                  setDetails(null);
                  setConnectionVerified(false);
                  setError('');
                  setNotice('');
                }}
              />
            </label>
            <div className="asa-image-connection-actions">
              <button
                type="button"
                disabled={loading || busy || !url || !config}
                onClick={() => void connect(false)}
              >
                Проверить адрес
              </button>
              <button
                type="button"
                disabled={loading || busy || !url || !config || url === config.baseUrl}
                onClick={() => void connect(true)}
              >
                Сохранить адрес
              </button>
              <button
                type="button"
                className="asa-image-refresh"
                aria-label="Проверить состояние"
                title="Проверить состояние"
                disabled={loading || busy}
                onClick={() => {
                  generation.current++;
                  setDetails(null);
                  setConnectionVerified(false);
                  refreshCatalog();
                }}
              >
                ↻
              </button>
            </div>
            <p className="asa-image-connection-status" aria-label="Состояние локальной генерации">
              {details && connectionVerified
                ? 'ComfyUI подключён · v' + details.version + ' · ' + gpu
                : details
                  ? 'Адрес проверен, ещё не сохранён · ' + gpu
                  : error
                    ? 'Нет связи с ComfyUI'
                    : 'Проверяем ComfyUI…'}
            </p>
            {error ? (
              <p role="alert" className="asa-image-error">
                {error}
              </p>
            ) : null}
            {notice ? <p role="status">{notice}</p> : null}
          </div>
        </section>
        <section className="asa-image-catalog" aria-label="Каталог профилей">
          <header className="asa-image-panel-heading">
            <h3>Каталог профилей</h3>
            <div className="asa-image-form-actions">
              <button
                type="button"
                disabled={catalogBusy || busy || !config}
                onClick={refreshCatalog}
              >
                Обновить каталог
              </button>
              <button type="button" disabled={!catalog || busy} onClick={() => openEditor(null)}>
                Добавить профиль
              </button>
            </div>
          </header>
          {catalogBusy ? <p role="status">Обновляем каталог и совместимость профилей…</p> : null}
          {catalogError ? <p role="alert">{catalogError}</p> : null}
          {catalog?.profiles.length ? (
            <>
              <label className="asa-image-profile-picker">
                Профиль для настройки
                <select
                  aria-label="Профиль для настройки"
                  value={selectedRecipe ?? ''}
                  disabled={checkBusy}
                  onChange={(event) => {
                    if (
                      (editor || publicationDirty) &&
                      !window.confirm('Изменения профиля не сохранены. Перейти и отменить их?')
                    )
                      return;
                    checkGeneration.current++;
                    setEditor(null);
                    setPublicationDirty(false);
                    setSelectedRecipe(event.target.value as AiImageRecipe);
                    setCheckNotice('');
                  }}
                >
                  {catalog.profiles.map((profile) => (
                    <option key={profile.recipe} value={profile.recipe}>
                      {profile.name} · v{profile.manifest.version} ·{' '}
                      {profile.ready ? 'совместим' : 'нужна проверка'}
                    </option>
                  ))}
                </select>
              </label>
              <ul className="asa-image-profile-list" aria-label="Состояние профилей">
                {catalog.profiles.map((profile) => (
                  <li key={profile.recipe}>
                    <strong>
                      {profile.name} · v{profile.manifest.version}
                    </strong>
                    <span>{profile.architecture}</span>
                    <span>
                      {profile.ready
                        ? 'Workflow совместим'
                        : 'Несовместим: ' + (profile.reason || 'проверьте требования')}
                    </span>
                    <span>
                      {profile.availableToUsers && profile.publishedSizes.length
                        ? 'Доступен пользователям: ' + profile.publishedSizes.length + ' размеров'
                        : 'Пользователям не предоставлен'}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : !catalogBusy && !catalogError ? (
            <p role="status">Профилей пока нет. Добавьте проверенный API workflow.</p>
          ) : null}
          {selected ? (
            <div className="asa-image-profile-detail" aria-label="Выбранный профиль">
              <h3>{selected.name}</h3>
              <p className="asa-image-muted">
                {selected.architecture} · версия {selected.manifest.version}
              </p>
              {selected.issues.length ? (
                <ul className="asa-image-issues">
                  {selected.issues.map((issue, index) => (
                    <li key={index}>
                      <strong>{issue.message}</strong>
                      <span>{issue.remedy}</span>
                    </li>
                  ))}
                </ul>
              ) : selected.ready ? (
                <p>Требования workflow выполнены. Реальная генерация проверяется отдельно.</p>
              ) : (
                <p>{selected.reason || 'Проверьте совместимость профиля перед генерацией.'}</p>
              )}
              <dl className="asa-image-model-requirements">
                {selected.manifest.models.map((model) => (
                  <div key={model.nodeId + ':' + model.input}>
                    <dt>{model.role}</dt>
                    <dd>{model.filename}</dd>
                  </div>
                ))}
              </dl>
              <div className="asa-image-form-actions">
                <button type="button" disabled={!fresh || checkBusy} onClick={() => void check()}>
                  Проверить совместимость
                </button>
                <button
                  type="button"
                  disabled={!catalog || busy}
                  onClick={() => openEditor(selected)}
                >
                  Создать новую версию
                </button>
              </div>
              {checkNotice ? <p role="status">{checkNotice}</p> : null}
            </div>
          ) : null}
        </section>
        {editor && catalog ? (
          <ProfileEditor
            key={editor.key}
            seed={editor}
            catalog={catalog}
            onAccessDenied={onAccessDenied}
            onClose={() => {
              if (window.confirm('Отменить несохранённый черновик профиля?')) setEditor(null);
            }}
            onSaved={(next, recipe) => {
              receiveCatalog(next);
              if (!publicationDirty) setSelectedRecipe(recipe);
              setEditor(null);
              setCheckNotice(
                publicationDirty
                  ? 'Новая версия сохранена в каталоге. Черновик доступности текущего профиля сохранён.'
                  : 'Версия сохранена. Выполните проверку и пробную генерацию перед публикацией.',
              );
            }}
          />
        ) : null}
        <div className="asa-image-workbench-grid">
          <div className="asa-image-settings-stack">
            <AdminAiImages
              onAccessDenied={onAccessDenied}
              catalog={catalog}
              refreshToken={settingsRevision}
              onDirtyChange={setSettingsDirty}
            />
            {selected && catalog ? (
              <Publication
                key={selected.recipe}
                profile={selected}
                catalog={catalog}
                disabled={!fresh || !!editor}
                onSaved={receiveCatalog}
                onDirtyChange={setPublicationDirty}
                onAccessDenied={onAccessDenied}
              />
            ) : null}
          </div>
          {principalId ? (
            <AdminComfyImageTest
              principalId={principalId}
              catalog={catalog}
              profile={selected}
              disabled={!fresh || !!editor || checkBusy}
              onSettled={refreshCatalog}
              onDirtyChange={setProbeDirty}
              onAccessDenied={onAccessDenied}
            />
          ) : null}
        </div>
        <details className="asa-image-connection-detail asa-image-diagnostics">
          <summary>Технические сведения и обнаруженные модели</summary>
          <div className="asa-image-diagnostic-body">
            {catalog?.discovery.reason ? <p>{catalog.discovery.reason}</p> : null}
            <p>
              Наличие файла не подтверждает совместимость. Для новых весов создайте версию профиля и
              выполните пробу.
            </p>
            <div className="asa-image-file-grid">
              {(
                [
                  ['Диффузия', catalog?.discovery.diffusionModels],
                  ['Энкодеры', catalog?.discovery.textEncoders],
                  ['VAE', catalog?.discovery.vaeModels],
                  ['Checkpoints', catalog?.discovery.checkpoints],
                ] as const
              ).map(([title, names]) => (
                <div key={title}>
                  <span>{title}</span>
                  {names?.length ? (
                    <ul>
                      {names.map((name) => (
                        <li key={name}>{name}</li>
                      ))}
                    </ul>
                  ) : (
                    <strong>Не обнаружены</strong>
                  )}
                </div>
              ))}
            </div>
            <p>
              Доступных узлов: {catalog?.discovery.nodes.length ?? 0}. SHA-256 и тип весов по имени
              файла не подтверждаются.
            </p>
            <a
              href="https://github.com/spikeal8-maker/asa-lab/blob/main/docs/deployment/COMFYUI_LOCAL_IMAGES.md"
              target="_blank"
              rel="noopener noreferrer"
            >
              Инструкция: модели, запуск, видеокарта, сеть и перенос
            </a>
          </div>
        </details>
      </div>
      <section
        id="asa-image-tab-api"
        role="tabpanel"
        aria-labelledby="asa-image-tab-api-button"
        className="asa-image-api-panel"
        hidden={tab !== 'api'}
      >
        <div className="asa-image-panel-heading">
          <div>
            <h3>Polza AI</h3>
            <p>API-провайдер генерации изображений</p>
          </div>
          <span className="asa-image-state is-warning">Не подключён</span>
        </div>
        <p>Запуск генерации изображений через Polza AI из ASA Lab пока недоступен.</p>
        {tab === 'api' ? (
          <AdminPolzaCatalog
            kind="image"
            connected={polzaConnected}
            onAccessDenied={onAccessDenied}
          />
        ) : null}
      </section>
    </section>
  );
}
