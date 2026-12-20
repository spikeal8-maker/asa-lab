import { useRef, useState } from 'react';
import { insertIndent, sourceTokens, type SourceLanguage } from '../learning/essay-tools';
import './essay-tools.css';

function downloadSource(text: string, language: SourceLanguage) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  link.href = url;
  link.download = language === 'python' ? 'solution.py' : 'solution.cpp';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function SourceListing({
  text,
  language,
}: {
  readonly text: string;
  readonly language: SourceLanguage;
}) {
  return (
    <div className="essay-source">
      <div className="essay-tools-row">
        <strong>{language === 'python' ? 'Python' : 'C++'}</strong>
        <button
          type="button"
          className="btn-secondary"
          onClick={() => downloadSource(text, language)}
        >
          Скачать исходник
        </button>
      </div>
      <div className="essay-source-listing">
        <pre aria-hidden="true">
          {text
            .split('\n')
            .map((_, index) => index + 1)
            .join('\n')}
        </pre>
        <pre data-testid="submission-essay-text">
          {sourceTokens(text, language).map(({ kind, text }, index) =>
            kind === 'plain' ? (
              text
            ) : (
              <span key={index} className={'source-' + kind}>
                {text}
              </span>
            ),
          )}
        </pre>
      </div>
    </div>
  );
}

export function SourceAnswer({
  language,
  value,
  disabled,
  onChange,
}: {
  readonly language: SourceLanguage;
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (next: string) => void;
}) {
  const editor = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const suffix = language === 'python' ? '.py' : '.cpp';
  function insert(valueToInsert: string) {
    const input = editor.current;
    if (!input || input.disabled) return;
    const { selectionStart: start, selectionEnd: end } = input;
    const result = value.slice(0, start) + valueToInsert + value.slice(end);
    if (result.length > 40000) {
      setError('В ответе может быть не больше 40 000 символов.');
      return;
    }
    onChange(result);
    input.focus();
    queueMicrotask(() =>
      input.setSelectionRange(start + valueToInsert.length, start + valueToInsert.length),
    );
  }
  async function load(file: File) {
    setError('');
    if (!file.name.toLowerCase().endsWith(suffix) || file.size > 160000) {
      setError('Выберите текстовый файл ' + suffix + ' объёмом до 40 000 символов.');
      return;
    }
    if (value && !window.confirm('Заменить текущий ответ содержимым файла?')) return;
    setReading(true);
    try {
      const source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (!editor.current || editor.current.disabled || editor.current.value !== value) return;
      if (source.length > 40000 || source.includes('\0'))
        setError('Проверьте исходник и ограничение в 40 000 символов.');
      else onChange(source.replace(/\r\n?/gu, '\n'));
    } catch {
      setError('Не удалось прочитать файл. Проверьте кодировку UTF-8.');
    } finally {
      setReading(false);
    }
  }
  return (
    <div className="essay-source">
      <div className="essay-tools-row">
        <strong>{language === 'python' ? 'Python' : 'C++'}</strong>
        <input
          ref={picker}
          type="file"
          hidden
          accept={suffix}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void load(file);
          }}
        />
        <button
          type="button"
          className="btn-secondary"
          disabled={disabled || reading}
          onClick={() => picker.current?.click()}
        >
          {reading ? 'Читаем файл…' : 'Открыть ' + suffix}
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={disabled}
          onClick={() => insert('    ')}
        >
          Отступ
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={!value}
          onClick={() => downloadSource(value, language)}
        >
          Скачать исходник
        </button>
      </div>
      <textarea
        ref={editor}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        wrap="off"
        aria-label="Ваш письменный ответ"
        maxLength={40000}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            insert(insertIndent(value, event.currentTarget.selectionStart, language));
          }
        }}
      />
      {error && <p role="alert">{error}</p>}
      <small>
        Строк · {value.split('\n').length}. Символов · {value.length} из 40 000. Код проверяет
        преподаватель, запуска в браузере нет.
      </small>
    </div>
  );
}
