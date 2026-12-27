import { useState } from 'react';
import type { NumberRule } from './studio-actions';
import './studio-actions.css';
export function ValuePad({
  pad,
  onCancel,
  onSet,
}: {
  pad: { text: boolean; value: string; rule?: NumberRule | undefined };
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
  const { rule } = pad;
  const allowed = (n: number) =>
    !rule || (n >= rule.min && n <= rule.max && (!rule.integer || Number.isInteger(n)));
  const valid = pad.text
    ? value.length <= 512
    : /^-?\d+(\.\d+)?$/.test(value) &&
      value.length <= 24 &&
      Number.isFinite(Number(value)) &&
      allowed(Number(value));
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
      {rule && (
        <p className="sa-limits" role="status" data-error={!valid}>
          {rule.label} · {rule.integer ? 'целое ' : ''}от {rule.min} до {rule.max}
        </p>
      )}
      {pad.text ? (
        <div>
          {['Старт', 'Стоп', 'Финиш', 'Да', 'Нет', 'Привет!'].map((s) => (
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
          {[0, 0.5, 1, 2, 5, 10, 20, 45, 50, 85, 90, 100, 105, 180, 360]
            .filter(
              (n) =>
                allowed(n) &&
                (![85, 105, 360].includes(n) ||
                  n === rule?.max ||
                  (n === 360 && rule?.max === 36000)),
            )
            .map((n) => (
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
        {Array.from(pad.text ? letters : rule?.integer ? digits : digits + '.').map((s) => (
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
              disabled={!!rule && rule.min >= 0}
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
