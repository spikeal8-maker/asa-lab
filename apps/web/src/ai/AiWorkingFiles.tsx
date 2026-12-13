import { htmlProject, type HtmlAssets } from './ai-html-project';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { createAiScopeCall } from './ai-scope-api';
import { AiMessageContent } from './AiMessageContent';
import { AiChatIcon } from './AiChatIcon';
import type { AiGeneratedImage } from '@asa-lab/contracts';

export interface WorkingFileInfo {
  id: string;
  name: string;
  anchorRequestId: string;
  version: number;
  headVersion?: number;
  content?: string;
  sourceMessageId: string | null;
  sourceBlock: number | null;
  updatedAt?: string;
  versions?: { version: number; summary: string; createdAt: string }[];
}
export function AiWorkingFiles({
  threadId,
  seatId,
  refreshKey,
  busy,
  onSources,
  onAttach,
  messages,
  targets,
  latestRequestId,
}: {
  threadId: string;
  seatId?: string | undefined;
  refreshKey: string;
  busy: boolean;
  onAttach?: (file: File) => void;
  onSources: (files: WorkingFileInfo[]) => void;
  messages: readonly {
    id: string;
    requestId: string;
    role: string;
    content?: string;
    createdAt?: string;
    webSearch?: unknown;
    generatedImages?: readonly AiGeneratedImage[];
  }[];
  targets: Readonly<Record<string, HTMLElement>>;
  latestRequestId: string | undefined;
}): JSX.Element | null {
  const call = useMemo(() => createAiScopeCall(seatId), [seatId]);
  const [files, setFiles] = useState<WorkingFileInfo[]>([]);
  const [name, setName] = useState('');
  const [version, setVersion] = useState<number | null>(null);
  const [assets, setAssets] = useState<HtmlAssets>(new Map());
  const [file, setFile] = useState<WorkingFileInfo | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const seenFile = useRef(false);
  const previousTurn = useRef(latestRequestId);
  const seenVersion = useRef<string>();
  const base = '/api/ai/threads/' + encodeURIComponent(threadId) + '/working-files';
  useEffect(() => {
    const controller = new AbortController();
    void call<{ items: WorkingFileInfo[] }>(base, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) {
        setFiles(result.data.items);
        onSources(result.data.items);
        setName((previous) =>
          result.data.items.some((f) => f.name === previous)
            ? previous
            : (result.data.items.at(-1)?.name ?? ''),
        );
      }
    });
    return () => controller.abort();
  }, [base, call, refreshKey, refresh, onSources]);
  const head = files.find((f) => f.name === name);
  // A new version belongs beside its saving reply, not forever beside v1.
  // Timestamps only choose presentation; all file access remains server-owned.
  const updatedAt = Date.parse(head?.updatedAt ?? '');
  const savingReply = Number.isFinite(updatedAt)
    ? messages.find((m) => m.role === 'assistant' && Date.parse(m.createdAt ?? '') >= updatedAt)
    : undefined;
  const mentionedReply = [...messages]
    .reverse()
    .find(
      (m) =>
        m === savingReply ||
        (m.role === 'assistant' && head && m.content?.includes('`' + head.name + '`')),
    );
  const anchor =
    mentionedReply ??
    savingReply ??
    messages.find((m) => m.id === head?.sourceMessageId) ??
    messages.find((m) => m.requestId === head?.anchorRequestId && m.role === 'assistant') ??
    messages.find((m) => m.requestId === head?.anchorRequestId) ??
    messages.find((m) => m.role === 'assistant') ??
    messages[0];
  const target = anchor ? targets[anchor.id] : undefined;
  useEffect(() => {
    if (!head) return;
    const versionKey = head.id + ':' + head.version;
    if (!seenFile.current) {
      seenFile.current = true;
      previousTurn.current = latestRequestId;
      setCollapsed(Boolean(latestRequestId && latestRequestId !== head.anchorRequestId));
    } else if (seenVersion.current !== versionKey) {
      previousTurn.current = latestRequestId;
      setCollapsed(false);
      setVersion(null);
    } else if (previousTurn.current !== latestRequestId) {
      previousTurn.current = latestRequestId;
      setCollapsed(true);
      setVersion(null);
    }
    seenVersion.current = versionKey;
  }, [head?.id, head?.version, latestRequestId]);
  useEffect(() => {
    if (!head || collapsed || !target) return;
    const controller = new AbortController();
    void call<WorkingFileInfo>(
      base + '/' + encodeURIComponent(head.name) + (version ? '?version=' + version : ''),
      { signal: controller.signal },
    ).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) {
        setFile(result.data);
        setError('');
      } else setError(result.error.message);
    });
    return () => controller.abort();
  }, [base, call, head?.id, head?.name, head?.version, version, refresh, collapsed, target]);
  useEffect(() => {
    if (!file?.content || !file.name.endsWith('.html') || collapsed) {
      setAssets(new Map());
      return;
    }
    const controller = new AbortController();
    const refs = htmlProject(file.content).names;
    const required = files.filter((f) => refs.includes(f.name));
    // Resolve only direct basename references from the authenticated thread list.
    // Pin each dependency to the revision just listed, even if a new one is saved.
    setAssets(new Map());
    if (!required.length) return;
    void Promise.all(
      required.slice(0, 12).map(async (f) => {
        const response = await call<WorkingFileInfo>(
          base + '/' + encodeURIComponent(f.name) + '?version=' + f.version,
          { signal: controller.signal },
        );
        if (
          response.ok &&
          response.data.id === f.id &&
          response.data.name === f.name &&
          response.data.version === f.version &&
          typeof response.data.content === 'string'
        )
          return [f.name, response.data.content] as const;
        return null;
      }),
    )
      .then((results) => {
        if (!controller.signal.aborted)
          setAssets(new Map(results.filter((entry) => entry !== null)));
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('Не удалось получить файлы проекта.');
      });
    return () => controller.abort();
  }, [file, files, collapsed, call, base]);
  async function restore(): Promise<void> {
    if (!file || !head || saving || busy) return;
    setSaving(true);
    setError('');
    const result = await call<WorkingFileInfo>(
      base + '/' + encodeURIComponent(file.name) + '/restore',
      {
        method: 'POST',
        body: JSON.stringify({
          version: file.version,
          expectedVersion: head.version,
          operationId: crypto.randomUUID(),
        }),
      },
    );
    setSaving(false);
    if (result.ok) {
      setVersion(null);
      setFile(result.data);
      setRefresh((n) => n + 1);
    } else {
      setError(result.error.message);
      setRefresh((n) => n + 1);
    }
  }
  if (!head || !target) return null;
  if (collapsed)
    return createPortal(
      <button
        type="button"
        className="chat-working-collapsed"
        aria-label={'Открыть файл ' + head.name}
        aria-expanded={false}
        onClick={() => setCollapsed(false)}
      >
        <AiChatIcon name="file" size={18} />
        <span>{head.name}</span>
        <small>v{head.version}</small>
        <span className="chat-working-open">Открыть</span>
        <AiChatIcon name="chevron-down" size={16} />
      </button>,
      target,
    );
  if (!file) return null;
  const language = file.name.split('.').at(-1) ?? 'text';
  // The server stores literal code; choose a fence longer than any in that code.
  const longest = Math.max(2, ...((file.content ?? '').match(/`+/g) ?? []).map((s) => s.length));
  const fence = '`'.repeat(longest + 1);
  return createPortal(
    <section className="chat-working-files" aria-label="Рабочие файлы чата">
      <AiMessageContent
        key={file.id}
        seatId={seatId}
        generatedAssets={{
          threadId,
          images: messages.flatMap((message) => message.generatedImages ?? []),
        }}
        previewEvidence={[
          ...messages.map((message) => message.webSearch),
          anchor?.webSearch,
        ].filter(Boolean)}
        content={fence + language + '\n' + (file.content ?? '') + '\n' + fence}
        codeHeader={{
          name: file.name,
          assets,
          actions: (
            <>
              <button
                type="button"
                aria-label="Свернуть предпросмотр"
                data-ai-tooltip="Свернуть в строку"
                onClick={() => setCollapsed(true)}
              >
                <AiChatIcon name="chevron-down" size={17} />
              </button>
              {onAttach && file.name.endsWith('.html') && (
                <button
                  type="button"
                  data-ai-tooltip="Прикрепить исходный HTML"
                  aria-label="Прикрепить HTML к сообщению"
                  disabled={busy || saving}
                  onClick={() =>
                    onAttach(new File([file.content ?? ''], file.name, { type: 'text/html' }))
                  }
                >
                  <AiChatIcon name="attachment" size={17} />
                </button>
              )}
              {file.version !== head.version && (
                <button
                  type="button"
                  aria-label="Восстановить эту версию"
                  data-ai-tooltip="Восстановить как новую версию"
                  disabled={busy || saving}
                  onClick={() => void restore()}
                >
                  <AiChatIcon name="refresh" size={17} />
                </button>
              )}
            </>
          ),
          controls: (
            <>
              <span className="ai-working-picker" data-ai-tooltip={file.name}>
                <AiChatIcon name="file" size={16} />
                <select
                  className="ai-working-name"
                  aria-label="Рабочий файл"
                  title={file.name}
                  value={file.name}
                  onChange={(event) => {
                    setFile(null);
                    setVersion(null);
                    setName(event.target.value);
                  }}
                >
                  {files.map((f) => (
                    <option key={f.id} value={f.name}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </span>
              <select
                className="ai-working-version"
                aria-label="Версия файла"
                title={file.versions?.find((v) => v.version === file.version)?.summary}
                value={file.version}
                disabled={saving}
                onChange={(event) =>
                  setVersion(
                    Number(event.target.value) === head.version ? null : Number(event.target.value),
                  )
                }
              >
                {file.versions?.map((v) => (
                  <option key={v.version} value={v.version}>
                    v{v.version}
                  </option>
                ))}
              </select>
            </>
          ),
        }}
      />
      {error && (
        <p role="alert" className="asa-ai-preview-notice">
          {error}
        </p>
      )}
    </section>,
    target,
  );
}
