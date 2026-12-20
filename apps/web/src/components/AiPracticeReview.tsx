import { useEffect, useMemo, useState } from 'react';
import './essay-tools.css';

// Extract complete pages or fenced fragments without importing student markup into the DOM.
export function practicePages(text: string): string[] {
  const pages: string[] = [];
  let start = -1;
  let fence = '';
  for (const line of text.matchAll(/^[^\r\n]+/gm)) {
    const value = line[0].trim();
    if (start === -1 && /^(?:\x60{3}|~~~)html$/i.test(value)) {
      fence = value.slice(0, 3);
      start = line.index! + line[0].length;
    } else if (start !== -1 && value === fence) {
      const body = text.slice(start, line.index).trim();
      if (body) pages.push(body);
      start = -1;
    }
  }
  if (pages.length || start !== -1) return pages;
  const endTag = /<\/html\s*>/gi;
  let pos = 0;
  for (const match of text.matchAll(endTag)) {
    const part = text.slice(pos, match.index! + match[0].length);
    const opening = part.search(/<html(?:\s|>)/i);
    if (opening >= 0) pages.push(part.slice(opening));
    pos += part.length;
  }
  return pages;
}

// No generated script execution, image requests, navigation or access to the portal.
function PracticeFrame({ source }: { readonly source: string }) {
  const [doc, setDoc] = useState<string | null>();
  useEffect(() => {
    let active = true;
    void import('../ai/ai-code-preview')
      .then(({ codePreviewDocument }) => {
        if (active) setDoc(codePreviewDocument(source, false));
      })
      .catch(() => {
        if (active) setDoc(null);
      });
    return () => {
      active = false;
    };
  }, [source]);
  if (doc === undefined) return <p role="status">Готовим просмотр страницы…</p>;
  return doc ? (
    <iframe title="Макет из ответа" sandbox="" referrerPolicy="no-referrer" srcDoc={doc} />
  ) : (
    <p role="alert">Не удалось показать макет. Исходный код остался в ответе.</p>
  );
}

export function AiPracticeReview({
  text,
  author = false,
}: {
  readonly text: string;
  readonly author?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  const [mobile, setMobile] = useState(true);
  const [number, setNumber] = useState<number | null>(null);
  const pages = useMemo(() => practicePages(text), [text]);
  const index = Math.min(number ?? pages.length - 1, pages.length - 1);
  if (!author && !pages.length) return null;
  return (
    <details className="essay-ai-work" onToggle={(event) => setVisible(event.currentTarget.open)}>
      <summary>
        {author ? 'Проверить страницу перед сдачей' : 'Посмотреть страницу ученика'}
        {pages.length > 0 && ' · ' + pages.length}
      </summary>
      {author && (
        <p>
          Вставьте в ответ два варианта страницы от &lt;html&gt; до &lt;/html&gt;. Для каждого
          опишите изменения, источники изображений и то, как проверили факты. Преподаватель получит
          весь текст ответа.
        </p>
      )}
      {pages.length > 0 ? (
        <>
          <div className="essay-tools-row">
            <label>
              Вариант страницы{' '}
              <select value={index} onChange={(e) => setNumber(Number(e.target.value))}>
                {pages.map((_, i) => (
                  <option value={i} key={i}>
                    {i + 1} из {pages.length}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="btn-secondary"
              aria-pressed={mobile}
              onClick={() => setMobile(true)}
            >
              Телефон
            </button>
            <button
              type="button"
              className="btn-secondary"
              aria-pressed={!mobile}
              onClick={() => setMobile(false)}
            >
              Широкий экран
            </button>
          </div>
          <small>
            Статический просмотр без скриптов и внешних изображений. Размер окна{' '}
            {mobile ? '390' : '1024'} пикселей.
          </small>
          <div className="essay-ai-viewport" data-phone={mobile}>
            {visible && <PracticeFrame key={pages[index]} source={pages[index]!} />}
          </div>
        </>
      ) : (
        <small>
          Здесь появится макет, когда в ответе будет полная страница или блок кода HTML.
        </small>
      )}
    </details>
  );
}
