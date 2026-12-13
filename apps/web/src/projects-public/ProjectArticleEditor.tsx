import { useLayoutEffect, useRef, useState } from 'react';
import { articleLink, ProjectArticle } from './ProjectArticle';

type Props = {
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (text: string) => void;
};
type Range = { start: number; end: number };
const maxLength = 2000;

export function ProjectArticleEditor({ value, disabled, onChange }: Props) {
  const field = useRef<HTMLTextAreaElement>(null);
  const selection = useRef<Range | null>(null);
  const [preview, setPreview] = useState(false);
  const [link, setLink] = useState<Range | null>(null);
  const [address, setAddress] = useState('');
  const [error, setError] = useState('');
  const addressField = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (link) addressField.current?.focus();
  }, [link]);
  useLayoutEffect(() => {
    if (!link && !preview && selection.current && field.current) {
      field.current.focus();
      field.current.setSelectionRange(selection.current.start, selection.current.end);
      selection.current = null;
    }
  });
  function range(): Range {
    return { start: field.current!.selectionStart, end: field.current!.selectionEnd };
  }
  function replace({ start, end }: Range, text: string, offset: number, length: number) {
    const next = value.slice(0, start) + text + value.slice(end);
    if (next.length > maxLength) {
      setError(
        'Для оформления нужно ещё ' + (next.length - maxLength) + ' знаков. Сократите текст.',
      );
      return;
    }
    setError('');
    setLink(null);
    selection.current = { start: start + offset, end: start + offset + length };
    onChange(next);
  }
  function inline(marker: string) {
    const area = range();
    const content = value.slice(area.start, area.end) || 'текст';
    const size = marker.length;
    const wrapped =
      area.start >= size &&
      value.slice(area.start - size, area.start) === marker &&
      value.slice(area.end, area.end + size) === marker;
    if (wrapped)
      replace({ start: area.start - size, end: area.end + size }, content, 0, content.length);
    else replace(area, marker + content + marker, size, content.length);
  }
  function block(mark: string, fallback: string) {
    const area = range();
    const start = value.slice(0, area.start).lastIndexOf('\n') + 1;
    const next = value.indexOf('\n', Math.max(area.start, area.end - 1));
    const end = next === -1 ? value.length : next;
    const lines = (value.slice(start, end) || fallback).split('\n');
    const prefix = (i: number) => (mark === '1. ' ? i + 1 + '. ' : mark);
    const clear = lines.every((line, i) => line.startsWith(prefix(i)));
    const changed = lines
      .map((line, i) =>
        clear
          ? line.slice(prefix(i).length)
          : prefix(i) + line.replace(/^(?:## |[-*] |\d+\. |> )/u, ''),
      )
      .join('\n');
    replace({ start, end }, changed, 0, changed.length);
  }
  function insertLink() {
    if (!link) return;
    const target = articleLink(address.trim());
    if (!target) {
      setError('Введите полный адрес, начинающийся с https://');
      return;
    }
    const caption = (value.slice(link.start, link.end) || target.hostname).replace(
      /[[\]\\\n]/gu,
      ' ',
    );
    const url = target.href.replaceAll('(', '%28').replaceAll(')', '%29');
    replace(link, '[' + caption + '](' + url + ')', 1, caption.length);
  }
  return (
    <div className="project-article-editor">
      <textarea
        id="properties-description"
        ref={field}
        rows={6}
        maxLength={maxLength}
        hidden={preview}
        value={value}
        disabled={disabled || !!link}
        placeholder="Что вы сделали? Опишите детали, сборку и проверку проекта."
        onChange={(event) => {
          setError('');
          onChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && ['b', 'i'].includes(event.key.toLowerCase())) {
            event.preventDefault();
            inline(event.key.toLowerCase() === 'b' ? '**' : '*');
          }
        }}
      />
      {preview && (
        <section className="project-article-proof" aria-label="Предпросмотр описания">
          {value.trim() ? <ProjectArticle text={value} /> : <p>Здесь появится описание проекта.</p>}
        </section>
      )}
      {link ? (
        <div className="project-article-link">
          <input
            ref={addressField}
            type="url"
            aria-label="Адрес ссылки"
            placeholder="https://"
            value={address}
            disabled={disabled}
            onChange={(event) => {
              setAddress(event.target.value);
              setError('');
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                insertLink();
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                selection.current = link;
                setLink(null);
                setError('');
              }
            }}
          />
          <button type="button" disabled={disabled} onClick={insertLink}>
            Вставить ссылку
          </button>
          <button
            type="button"
            onClick={() => {
              selection.current = link;
              setLink(null);
              setError('');
            }}
          >
            Отмена
          </button>
        </div>
      ) : (
        <div className="project-article-format" role="group" aria-label="Оформление описания">
          {!preview && (
            <>
              <button
                type="button"
                disabled={disabled}
                aria-label="Полужирный"
                title="Полужирный"
                onClick={() => inline('**')}
              >
                <strong>Ж</strong>
              </button>
              <button
                type="button"
                disabled={disabled}
                aria-label="Курсив"
                title="Курсив"
                onClick={() => inline('*')}
              >
                <em>К</em>
              </button>
              <button
                type="button"
                disabled={disabled}
                aria-label="Заголовок"
                title="Заголовок"
                onClick={() => block('## ', 'Заголовок')}
              >
                H2
              </button>
              <button
                type="button"
                disabled={disabled}
                aria-label="Список деталей"
                title="Список деталей"
                onClick={() => block('- ', 'Деталь')}
              >
                • ≡
              </button>
              <button
                type="button"
                disabled={disabled}
                aria-label="Шаги сборки"
                title="Шаги сборки"
                onClick={() => block('1. ', 'Шаг')}
              >
                1. ≡
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  setAddress('');
                  setError('');
                  setLink(range());
                }}
              >
                Ссылка
              </button>
            </>
          )}
          <button
            type="button"
            aria-pressed={preview}
            onClick={() => {
              setError('');
              setPreview(!preview);
            }}
          >
            {preview ? 'К тексту' : 'Просмотр'}
          </button>
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
