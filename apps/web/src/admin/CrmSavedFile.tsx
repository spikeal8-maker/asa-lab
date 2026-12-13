import { useEffect, useRef, useState } from 'react';
import { crmApi, type CrmRequest } from './crm-user-api';
import { CrmIcon } from './CrmIcons';

type Saved = { name: string; version: number };
export function CrmSavedFile({
  item,
  file,
  denied,
}: {
  item: CrmRequest;
  file: Saved;
  denied: () => void;
}) {
  const [open, toggle] = useState(false);
  const [source, show] = useState<string | null>(null);
  const [preview, render] = useState<string | null>(null);
  const [error, fail] = useState('');
  const [busy, wait] = useState(false);
  const epoch = useRef(0);
  useEffect(
    () => () => {
      epoch.current++;
    },
    [],
  );
  async function load() {
    const current = ++epoch.current;
    toggle(!open);
    show(null);
    render(null);
    fail('');
    wait(false);
    if (open) return;
    try {
      const reply = await crmApi.readFile(item, file);
      if (current !== epoch.current) return;
      if (!reply.ok) {
        if (reply.status === 401 || reply.status === 403) denied();
        throw Error();
      }
      const data = reply.data;
      if (
        data.name !== file.name ||
        data.version !== file.version ||
        typeof data.content !== 'string' ||
        data.content.length > 96000
      )
        throw Error();
      show(data.content);
    } catch {
      if (current === epoch.current) fail('Не удалось открыть сохранённую версию.');
    }
  }
  async function run(content: string) {
    if (preview) {
      render(null);
      return;
    }
    const current = epoch.current;
    wait(true);
    fail('');
    try {
      const [{ codePreviewDocument }, { htmlProject, threeScript }] = await Promise.all([
        import('../ai/ai-code-preview'),
        import('../ai/ai-html-project'),
      ]);
      const project = htmlProject(content);
      if (project.problems.length) throw Error();
      const document = codePreviewDocument(
        project.html,
        true,
        false,
        new Map(),
        project.needsThree ? await threeScript() : '',
      );
      if (!document) throw Error();
      if (current === epoch.current) render(document);
    } catch {
      if (current === epoch.current)
        fail('Не удалось запустить эту версию автономно. Проверьте код и зависимости.');
    } finally {
      if (current === epoch.current) wait(false);
    }
  }
  function download(content: string) {
    const url = URL.createObjectURL(new Blob([content], { type: 'application/octet-stream' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <div className="crq-file">
      <button type="button" aria-expanded={open} onClick={() => void load()}>
        <CrmIcon name="projects" size={15} />
        {file.name} <small>версия {file.version}</small>
      </button>
      {open && (
        <>
          {error && <p role="alert">{error}</p>}
          {source === null && !error && <p role="status">Открываем файл…</p>}
          {source !== null && (
            <>
              <div className="crq-file-actions">
                {/\.html$/i.test(file.name) && (
                  <button type="button" disabled={busy} onClick={() => void run(source)}>
                    {busy ? 'Подготовка…' : preview ? 'Код' : 'Запустить в изоляции'}
                  </button>
                )}
                <button type="button" onClick={() => download(source)}>
                  Скачать оригинал
                </button>
              </div>
              {preview ? (
                <iframe
                  sandbox="allow-scripts"
                  referrerPolicy="no-referrer"
                  title={'Предпросмотр ' + file.name}
                  srcDoc={preview}
                />
              ) : (
                <pre>{source}</pre>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
