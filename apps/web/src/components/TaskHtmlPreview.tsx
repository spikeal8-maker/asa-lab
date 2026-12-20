import { useEffect, useMemo, useState } from 'react';
import './task-blocks.css';

/** A static reconstruction in an opaque origin. Never insert author markup in ASA's DOM. */
export function TaskHtmlPreview({ source }: { readonly source: string }): JSX.Element {
  const [preview, setPreview] = useState<typeof import('../ai/ai-code-preview') | null>();
  const [code, setCode] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    let current = true;
    void import('../ai/ai-code-preview')
      .then((module) => {
        if (current) setPreview(module);
      })
      .catch(() => {
        if (current) setPreview(null);
      });
    return () => {
      current = false;
    };
  }, []);
  // Use only the static renderer. It rebuilds permitted nodes with parse5,
  // removes navigable URLs and sets a no-script, no-network CSP before the body.
  const doc = useMemo(() => preview?.codePreviewDocument(source, false), [preview, source]);
  if (!source.trim()) return <p className="task-html-empty">Добавьте код страницы HTML.</p>;
  return (
    <figure className={expanded ? 'task-block-html is-expanded' : 'task-block-html'}>
      <figcaption>
        <strong>HTML</strong>
        <button type="button" onClick={() => setCode(!code)}>
          {code ? 'Показать страницу' : 'Исходный код'}
        </button>
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Свернуть' : 'Развернуть'}
        </button>
      </figcaption>
      {code ? (
        <pre tabIndex={0}>
          <code>{source}</code>
        </pre>
      ) : preview === undefined ? (
        <p role="status">Готовим страницу…</p>
      ) : doc ? (
        <iframe title="Страница HTML" sandbox="" referrerPolicy="no-referrer" srcDoc={doc} />
      ) : (
        <p role="alert">Не удалось показать страницу. Можно открыть исходный код.</p>
      )}
      <small>Скрипты и внешние ресурсы отключены.</small>
    </figure>
  );
}
