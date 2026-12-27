import { useState } from 'react';
import './studio-actions.css';
export function ValuePad({
  pad,
  onCancel,
  onSet,
}: {
  pad: { text: boolean; value: string };
  onCancel: () => void;
  onSet: (s: string) => void;
}) {
  const [value, setValue] = useState(pad.value);
  const [fresh, setFresh] = useState(true);
  const [letters, setLetters] = useState('АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ');
  function choose(s: string) {
    setValue(s);
    setFresh(false);
  }
  const digits = '1234567890';
  const valid = pad.text
    ? value.length <= 512
    : /^-?\d+(\.\d+)?$/.test(value) && value.length <= 24 && Number.isFinite(Number(value));
  return (
    <div className="sa-pad" role="group" aria-label="Изменить значение">
      <div>
        <button type="button" onClick={onCancel}>
          Отмена
        </button>
        <output aria-label="Новое значение" data-fresh={fresh}>
          {value || '…'}
        </output>
        <button type="button" className="sa-primary" disabled={!valid} onClick={() => onSet(value)}>
          Готово
        </button>
      </div>
      {pad.text ? (
        <div>
          {['Старт', 'Стоп', 'Готово', 'Да', 'Нет', 'Привет!'].map((s) => (
            <button
              type="button"
              key={s}
              aria-label={'Вставить «' + s + '»'}
              onClick={() => choose(s)}
            >
              {s}
            </button>
          ))}
        </div>
      ) : (
        <div>
          {[0, 0.5, 1, 2, 5, 10, 20, 45, 50, 90, 100, 180].map((n) => (
            <button
              type="button"
              key={n}
              aria-label={'Значение ' + n}
              onClick={() => choose(String(n))}
            >
              {n}
            </button>
          ))}
        </div>
      )}
      <div className={pad.text ? 'sa-alpha' : 'sa-digits'}>
        {Array.from(pad.text ? letters : digits + '.').map((s) => (
          <button
            type="button"
            key={s}
            onClick={() => {
              const prior = fresh ? '' : value;
              if (s === '.' && prior.includes('.')) return;
              choose(prior + (s === '.' && (!prior || prior === '-') ? '0.' : s));
            }}
          >
            {s}
          </button>
        ))}
        <button
          type="button"
          aria-label="Стереть символ"
          onClick={() => choose(value.slice(0, -1))}
        >
          ⌫
        </button>
      </div>
      <div>
        {pad.text ? (
          <>
            {[
              'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ',
              'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
              digits + '.,!?+-',
            ].map((k) => (
              <button type="button" key={k} onClick={() => setLetters(k)}>
                {k.slice(0, 3)}
              </button>
            ))}
            <button
              type="button"
              onClick={() =>
                setLetters(
                  letters.toLowerCase() === letters ? letters.toUpperCase() : letters.toLowerCase(),
                )
              }
            >
              Аа
            </button>
            <button type="button" onClick={() => choose(value + ' ')}>
              Пробел
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => choose(value.startsWith('-') ? value.slice(1) : '-' + value)}
            >
              ±
            </button>
            {[-10, -1, 1, 10].map((n) => (
              <button
                type="button"
                key={n}
                onClick={() => choose(String(Number((Number(value || 0) + n).toFixed(8))))}
              >
                {n > 0 ? '+' : ''}
                {n}
              </button>
            ))}
          </>
        )}
        <button type="button" onClick={() => choose('')}>
          Очистить
        </button>
      </div>
    </div>
  );
}
