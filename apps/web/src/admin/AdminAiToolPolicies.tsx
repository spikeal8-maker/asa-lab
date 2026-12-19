import { InfoHint } from '../components/InfoHint';
import { AI_TOOL_IDS, AI_TOOL_LABELS, type AiToolId } from '@asa-lab/contracts';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { call } from './admin-api';
import './ai-tool-policies.css';

const TOOL_LABELS = AI_TOOL_LABELS;
type ToolId = AiToolId;
const TOOL_IDS = AI_TOOL_IDS;
const ENDPOINT = '/api/admin/v1/ai/tool-policy';

export interface ToolPolicy {
  readonly id: ToolId;
  readonly outputTokens?: number;
  readonly label: string;
  readonly enabled: boolean;
  readonly instructions: string;
  readonly available: boolean;
  readonly reason: string | null;
  readonly usageDescription?: string;
  readonly parameters: readonly string[];
  readonly resultDescription: string;
  readonly hardLimits: readonly string[];
}

export interface ToolPolicyConfiguration {
  readonly schemaVersion: 1;
  readonly configurationVersion: number;
  readonly tools: readonly ToolPolicy[];
}

interface ToolEdit {
  id: ToolId;
  outputTokens?: number;
  enabled: boolean;
  instructions: string;
}

function isConfiguration(value: unknown): value is ToolPolicyConfiguration {
  if (!value || typeof value !== 'object') return false;
  const data = value as Partial<ToolPolicyConfiguration>;
  if (
    data.schemaVersion !== 1 ||
    !Number.isSafeInteger(data.configurationVersion) ||
    (data.configurationVersion ?? -1) < 0 ||
    !Array.isArray(data.tools) ||
    data.tools.length !== TOOL_IDS.length
  )
    return false;
  const ids = new Set<string>();
  for (const tool of data.tools) {
    if (!tool || !TOOL_IDS.includes(tool.id) || ids.has(tool.id)) return false;
    ids.add(tool.id);
    if (
      typeof tool.label !== 'string' ||
      typeof tool.enabled !== 'boolean' ||
      (tool.outputTokens !== undefined &&
        ![2048, 4096, 8192, 16384, 32768].includes(tool.outputTokens)) ||
      typeof tool.instructions !== 'string' ||
      typeof tool.available !== 'boolean' ||
      (tool.reason !== null && typeof tool.reason !== 'string') ||
      (tool.usageDescription !== undefined && typeof tool.usageDescription !== 'string') ||
      !Array.isArray(tool.parameters) ||
      !tool.parameters.every((item: unknown) => typeof item === 'string') ||
      typeof tool.resultDescription !== 'string' ||
      !Array.isArray(tool.hardLimits) ||
      !tool.hardLimits.every((item: unknown) => typeof item === 'string')
    )
      return false;
  }
  return true;
}

function editable(configuration: ToolPolicyConfiguration): ToolEdit[] {
  return TOOL_IDS.map((id) => {
    const tool = configuration.tools.find((item) => item.id === id)!;
    return {
      id,
      enabled: tool.enabled,
      instructions: tool.instructions,
      ...(tool.outputTokens ? { outputTokens: tool.outputTokens } : {}),
    };
  });
}

function sameEdits(left: readonly ToolEdit[], right: readonly ToolEdit[]): boolean {
  return TOOL_IDS.every((id) => {
    const a = left.find((tool) => tool.id === id);
    const b = right.find((tool) => tool.id === id);
    return (
      a?.outputTokens === b?.outputTokens &&
      a?.enabled === b?.enabled &&
      a?.instructions === b?.instructions
    );
  });
}

export function AdminAiToolPolicies({
  onAccessDenied,
  selectedTool,
  onDirtyChange,
  presentation = 'all',
  onConfigurationChange,
}: {
  readonly onAccessDenied: () => void;
  readonly selectedTool?: AiToolId;
  readonly presentation?: 'all' | 'switches' | 'detail';
  readonly onConfigurationChange?: (configuration: ToolPolicyConfiguration | null) => void;
  readonly onDirtyChange?: (dirty: boolean) => void;
}) {
  const [configuration, setConfiguration] = useState<ToolPolicyConfiguration | null>(null);
  const [edits, setEdits] = useState<ToolEdit[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(false);
  const [reload, setReload] = useState(0);
  const inFlight = useRef(false);
  const attempt = useRef<{ signature: string; id: string } | null>(null);
  const draftBeforeReload = useRef<{
    configuration: ToolPolicyConfiguration;
    edits: ToolEdit[];
  } | null>(null);

  function reloadCurrent() {
    if (configuration) draftBeforeReload.current = { configuration, edits };
    setConfiguration(null);
    setNotice('');
    setReload((value) => value + 1);
  }

  useEffect(() => {
    let live = true;
    setLoading(true);
    void call<unknown>(ENDPOINT)
      .then((reply) => {
        if (!live) return;
        if (!reply.ok) {
          setConfiguration(null);
          if (reply.status === 401 || reply.status === 403) onAccessDenied();
          setError(
            reply.status === 404
              ? 'API настроек инструментов ещё недоступен. Текущее состояние неизвестно.'
              : 'Не удалось загрузить состояние инструментов.',
          );
        } else if (isConfiguration(reply.data)) {
          const previous = draftBeforeReload.current;
          const hasDraft = previous && !sameEdits(previous.edits, editable(previous.configuration));
          setConfiguration(reply.data);
          setEdits(hasDraft ? previous.edits : editable(reply.data));
          const changedOnServer = Boolean(
            hasDraft &&
            previous.configuration.configurationVersion !== reply.data.configurationVersion,
          );
          setConflict(changedOnServer);
          setError(
            changedOnServer
              ? 'Настройки изменились на сервере. Ваш черновик сохранён в форме; сбросьте его после проверки актуальных значений.'
              : '',
          );
          setNotice('');
          if (!hasDraft) attempt.current = null;
          draftBeforeReload.current = null;
        } else {
          setConfiguration(null);
          setError('Сервер вернул несовместимые настройки инструментов.');
        }
      })
      .catch(() => {
        if (live) {
          setConfiguration(null);
          setError('Не удалось загрузить состояние инструментов.');
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [onAccessDenied, reload]);

  const invalid = edits.some((tool) => tool.instructions.length > 3000);
  const changed = configuration !== null && !sameEdits(edits, editable(configuration));
  const writable = configuration !== null && configuration.configurationVersion > 0;

  function update(
    id: ToolId,
    field: 'enabled' | 'instructions' | 'outputTokens',
    value: boolean | string | number | undefined,
  ) {
    setEdits((previous) =>
      previous.map((tool) => (tool.id === id ? { ...tool, [field]: value } : tool)),
    );
    setNotice('');
  }

  async function reconcile(expectedVersion: number, submitted: readonly ToolEdit[]) {
    try {
      const reply = await call<unknown>(ENDPOINT);
      if (reply.status === 401 || reply.status === 403) onAccessDenied();
      if (reply.ok && isConfiguration(reply.data)) {
        if (
          reply.data.configurationVersion > expectedVersion &&
          sameEdits(editable(reply.data), submitted)
        ) {
          setConfiguration(reply.data);
          setNotice(
            'Сервер показывает выбранные настройки. Подтверждение исходного запроса не получено.',
          );
          setError('');
          return;
        }
        if (reply.data.configurationVersion !== expectedVersion) {
          setConfiguration(reply.data);
          setConflict(true);
          setError(
            'Настройки изменились на сервере. Загрузите актуальную версию перед сохранением. Ваши правки пока остаются в форме.',
          );
          return;
        }
      }
    } catch {
      /* The original request can still be retried with the same requestId. */
    }
    if (configuration) draftBeforeReload.current = { configuration, edits };
    setConfiguration(null);
    setError(
      'Нет подтверждения сохранения или актуального состояния. Загрузите настройки; ваш черновик сохранён в форме.',
    );
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!configuration || inFlight.current || invalid || !changed || conflict) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    const submitted = edits.map((tool) => ({ ...tool }));
    const fields = {
      schemaVersion: 1 as const,
      expectedConfigurationVersion: configuration.configurationVersion,
      tools: submitted,
    };
    const signature = JSON.stringify(fields);
    if (attempt.current?.signature !== signature)
      attempt.current = { signature, id: crypto.randomUUID() };
    try {
      const reply = await call<unknown>(ENDPOINT, {
        method: 'PUT',
        body: JSON.stringify({ ...fields, requestId: attempt.current.id }),
      });
      if (!reply.ok) {
        if (reply.status === 401 || reply.status === 403) onAccessDenied();
        if (reply.status === 409) {
          setConflict(true);
          setError(
            'Настройки изменились на сервере. Загрузите актуальную версию перед сохранением. Ваши правки пока остаются в форме.',
          );
        } else if (reply.status === 401 || reply.status === 403) {
          setError('Доступ к настройкам инструментов запрещён.');
        } else {
          await reconcile(configuration.configurationVersion, submitted);
        }
      } else if (
        isConfiguration(reply.data) &&
        reply.data.configurationVersion > configuration.configurationVersion &&
        sameEdits(editable(reply.data), submitted)
      ) {
        setConfiguration(reply.data);
        setEdits(editable(reply.data));
        attempt.current = null;
        setNotice('Настройки инструментов сохранены.');
      } else {
        await reconcile(configuration.configurationVersion, submitted);
      }
    } catch {
      await reconcile(configuration.configurationVersion, submitted);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    onDirtyChange?.(changed);
  }, [changed, onDirtyChange]);

  useEffect(() => {
    onConfigurationChange?.(configuration);
  }, [configuration, onConfigurationChange]);
  const selected = configuration?.tools.find((tool) => tool.id === selectedTool);
  const detail = presentation === 'detail';
  const PolicyEditor = detail ? 'details' : 'div';
  const status = (tool: ToolPolicy) =>
    !tool.enabled ? 'Выключен' : tool.available ? 'Настроено' : 'Нужно настроить';
  const help = (tool: ToolPolicy) => (
    <InfoHint label={'Состояние и описание: ' + TOOL_LABELS[tool.id]}>
      <p>
        {tool.available
          ? 'Настроено · доступность проверяется при вызове.'
          : tool.reason || 'Причина недоступности не указана сервером.'}
      </p>
      <dl className="asa-ai-tool-hint">
        <dt>Когда используется</dt>
        <dd>{tool.usageDescription || 'Сервер не указал условия использования.'}</dd>
        <dt>Параметры запроса</dt>
        <dd>
          {tool.parameters.length ? tool.parameters.join(' · ') : 'Параметры не указаны сервером.'}
        </dd>
        <dt>Результат</dt>
        <dd>{tool.resultDescription || 'Описание результата не указано сервером.'}</dd>
        <dt>Неизменяемые ограничения</dt>
        <dd>
          {tool.hardLimits.length ? (
            <ul>
              {tool.hardLimits.map((limit) => (
                <li key={limit}>{limit}</li>
              ))}
            </ul>
          ) : (
            'Ограничения не указаны сервером.'
          )}
        </dd>
      </dl>
    </InfoHint>
  );
  return (
    <section
      className={'asa-ai-tools asa-ai-tools-' + presentation}
      aria-labelledby="ai-tool-policies-title"
    >
      <div className="asa-ai-tools-heading">
        <h2 id="ai-tool-policies-title">
          {detail && selectedTool ? TOOL_LABELS[selectedTool] : 'Инструменты помощника'}
        </h2>
        {detail && selected ? (
          help(selected)
        ) : (
          <InfoHint label="Как работают разрешения инструментов">
            <p>
              Разрешения действуют для подключённых моделей и проверяются сервером перед вызовом.
              Включение инструмента не заменяет настройку подключения и проверку прав пользователя.
            </p>
          </InfoHint>
        )}
        {detail && selected ? <span className="asa-ai-tool-status">{status(selected)}</span> : null}
        {configuration ? (
          <button
            type="button"
            className="asa-ai-tools-refresh"
            aria-label="Обновить состояние инструментов"
            disabled={loading || busy}
            onClick={reloadCurrent}
          >
            Обновить
          </button>
        ) : null}
      </div>
      {loading ? <p role="status">Загружаем инструменты…</p> : null}
      {error ? (
        <div className="asa-cloud-error" role="alert">
          <p>{error}</p>
          <button type="button" disabled={loading || busy} onClick={reloadCurrent}>
            Загрузить актуальные настройки
          </button>
          {conflict && configuration ? (
            <button
              type="button"
              onClick={() => {
                setEdits(editable(configuration));
                setConflict(false);
                setError('');
                attempt.current = null;
              }}
            >
              Сбросить черновик и показать текущие значения
            </button>
          ) : null}
        </div>
      ) : null}
      {!configuration && !loading ? (
        <p role="status">Состояние инструментов неизвестно. Сохранение недоступно.</p>
      ) : null}
      {configuration ? (
        <PolicyEditor className={detail ? 'asa-ai-tool-disclosure' : undefined}>
          {detail ? (
            <summary>
              {selectedTool === 'create_working_file' || selectedTool === 'edit_working_file'
                ? 'Лимит ответа и инструкция'
                : 'Инструкция для модели'}
              {changed ? ' · не сохранено' : ''}
            </summary>
          ) : null}
          <form onSubmit={(event) => void save(event)}>
            <div className="asa-ai-tools-grid">
              {TOOL_IDS.map((id) => {
                const tool = configuration.tools.find((item) => item.id === id)!;
                const edit = edits.find((item) => item.id === id)!;
                const instruction = (
                  <>
                    {(id === 'create_working_file' || id === 'edit_working_file') && (
                      <div className="asa-ai-file-limit">
                        <label>
                          Токенов на шаг
                          <select
                            aria-label={'Токенов на шаг · ' + TOOL_LABELS[id]}
                            value={edit.outputTokens ?? ''}
                            disabled={busy || !writable}
                            onChange={(event) =>
                              update(
                                id,
                                'outputTokens',
                                event.target.value ? Number(event.target.value) : undefined,
                              )
                            }
                          >
                            <option value="">Авто</option>
                            {[2048, 4096, 8192, 16384, 32768].map((n) => (
                              <option key={n} value={n}>
                                {n.toLocaleString('ru-RU')}
                              </option>
                            ))}
                          </select>
                        </label>
                        <InfoHint label="Как применяется лимит ответа">
                          <p>
                            В режиме «Авто» для llama.cpp с подтверждённым контекстом от 65 536
                            токенов доступно до 16 384 токенов на шаг. Учитываются предел модели и
                            четверть контекста. Для облака по умолчанию до 8 192 токенов. Каждый шаг
                            может оплачиваться отдельно. Для повышения лимита обновите каталог
                            Polza. Ollama использует собственные настройки.
                          </p>
                        </InfoHint>
                      </div>
                    )}
                    <label className="asa-ai-tool-instructions">
                      Инструкция для модели
                      <textarea
                        rows={2}
                        value={edit.instructions}
                        maxLength={3000}
                        disabled={busy || !writable}
                        onChange={(event) => update(id, 'instructions', event.target.value)}
                        aria-label={'Дополнительные инструкции: ' + TOOL_LABELS[id]}
                        placeholder="Когда и как использовать инструмент"
                      />
                    </label>
                  </>
                );
                return (
                  <article
                    className="asa-ai-tool-card"
                    key={id}
                    aria-label={TOOL_LABELS[id]}
                    hidden={selectedTool !== undefined && selectedTool !== id}
                  >
                    {!detail ? (
                      <>
                        <h3>{TOOL_LABELS[id]}</h3>
                        {help(tool)}
                        <span
                          className={
                            'asa-ai-tool-status' + (tool.enabled && tool.available ? ' ready' : '')
                          }
                        >
                          {status(tool)}
                        </span>
                        <a href={'#/admin/ai?section=tools&tool=' + id}>Настроить</a>
                        <label className="asa-ai-tool-toggle">
                          <span className="asa-ai-tool-toggle-text">Включить инструмент</span>
                          <input
                            type="checkbox"
                            checked={edit.enabled}
                            disabled={busy || !writable}
                            onChange={(event) => update(id, 'enabled', event.target.checked)}
                          />
                        </label>
                      </>
                    ) : null}
                    {presentation !== 'switches' ? (
                      detail ? (
                        instruction
                      ) : (
                        <details>
                          <summary>Инструкция для модели</summary>
                          {instruction}
                        </details>
                      )
                    ) : null}
                  </article>
                );
              })}
              {presentation === 'all' ? (
                <article className="asa-ai-tool-card" aria-label="Видео, 3D и звук">
                  <h3>Видео, 3D и звук</h3>
                  <span>
                    Модели Polza AI и доступ в чате настраиваются во вкладках «Видео», «3D-модели» и
                    «Звук».
                  </span>
                </article>
              ) : null}
            </div>
            <div className="asa-ai-tools-actions">
              {!writable ? (
                <span role="status">
                  Настройки инструментов ещё не установлены. Сохранение недоступно.
                </span>
              ) : null}
              {changed ? <span role="status">Есть несохранённые изменения.</span> : null}
              <button
                type="submit"
                className="asa-cloud-apply"
                disabled={busy || loading || invalid || conflict || !changed || !writable}
              >
                {busy ? 'Сохраняем…' : detail ? 'Сохранить инструкцию' : 'Сохранить инструменты'}
              </button>
              {notice ? (
                <span role="status" className="asa-cloud-confirmed">
                  {notice}
                </span>
              ) : null}
            </div>
          </form>
        </PolicyEditor>
      ) : null}
    </section>
  );
}
