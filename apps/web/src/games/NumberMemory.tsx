import { useEffect, useRef, useState } from 'react';
import { call } from '../api-call';
import { Podium, Period, useCircles, useScores } from './Champions';
import './number-memory.css';

type Challenge = { number: string; token?: string };
type Receipt = { correct: boolean; score: number; best: number; next?: Challenge };
type Turn =
  | { stage: 'home'; error?: string }
  | { stage: 'starting'; error?: never }
  | { stage: 'show' | 'recall'; current: Challenge }
  | {
      stage: 'result';
      current: Challenge;
      answer: string;
      next?: Challenge;
      saving?: boolean;
      error?: string;
      retry?: boolean;
      best?: number;
    };

const endpoint = '/api/games/memory/round';
const limit = 18;
const digits = (n: number) => n + ' ' + (n < 5 ? 'цифры' : 'цифр');
function practice(length: number): Challenge {
  let number = String(1 + Math.floor(Math.random() * 9));
  while (number.length < length) number += Math.floor(Math.random() * 10);
  return { number };
}
function valid(value: Challenge | undefined, length: number): value is Challenge {
  return (
    typeof value?.token === 'string' &&
    !!value.token &&
    typeof value.number === 'string' &&
    value.number.length === length &&
    /^[1-9][0-9]+$/.test(value.number)
  );
}
function showMs(length: number) {
  return 3000 + (length - 3) * 400;
}
function NumberStrip({ value }: { value: string }) {
  return (
    <span className="nm-number" dir="ltr">
      {value.match(/.{1,3}/g)?.map((group, i) => (
        <span key={i}>{group}</span>
      ))}
    </span>
  );
}
function Recall({
  length,
  ranked,
  submit,
}: {
  length: number;
  ranked: boolean;
  submit: (value: string) => void;
}) {
  const [value, setValue] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);
  const ready = value.length === length;
  return (
    <form
      className="nm-recall"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) submit(value);
      }}
    >
      <label htmlFor="nm-answer">Какое число вы видели?</label>
      <div className="nm-entry">
        <input
          id="nm-answer"
          ref={input}
          value={value}
          dir="ltr"
          spellCheck={false}
          inputMode="none"
          onPaste={ranked ? (event) => event.preventDefault() : undefined}
          onDrop={ranked ? (event) => event.preventDefault() : undefined}
          autoComplete="off"
          maxLength={length}
          onChange={(event) => setValue(event.target.value.replace(/\D/g, '').slice(0, length))}
        />
        <span>
          {value.length} / {length}
        </span>
      </div>
      <div className="nm-keys">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', '✓'].map((key) => {
          const check = key === '✓',
            back = key === '⌫';
          return (
            <button
              key={key}
              type={check ? 'submit' : 'button'}
              aria-label={check ? 'Проверить' : back ? 'Стереть цифру' : key}
              disabled={check ? !ready : back ? !value : ready}
              onPointerDown={(event) => event.preventDefault()}
              onClick={
                check
                  ? undefined
                  : () => {
                      setValue((old) => (back ? old.slice(0, -1) : (old + key).slice(0, length)));
                      input.current?.focus({ preventScroll: true });
                    }
              }
            >
              {key}
            </button>
          );
        })}
      </div>
      <small>Нажмите ✓ или Enter, чтобы проверить</small>
    </form>
  );
}
function Arena({
  scope,
  ready,
  record,
  busy,
}: {
  scope: string | undefined;
  ready: boolean;
  record: number | null | undefined;
  busy: (active: boolean) => void;
}) {
  const [turn, set] = useState<Turn>({ stage: 'home' });
  const [confirmed, setConfirmed] = useState(0);
  const best = Math.max(record ?? 0, confirmed);
  const request = useRef<AbortController>();
  const complete = useRef(false);
  const showing = turn.stage === 'show' ? turn.current : undefined;
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!showing) return;
    const hide = () => {
      set({ stage: 'recall', current: showing });
    };
    const hidden = () => {
      if (document.hidden) hide();
    };
    const timer = setTimeout(hide, showMs(showing.number.length));
    document.addEventListener('visibilitychange', hidden);
    hidden();
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [showing]);
  function start(current: Challenge) {
    complete.current = false;
    busy(true);
    set({ stage: 'show', current });
  }
  function home() {
    request.current?.abort();
    request.current = undefined;
    set({ stage: 'home' });
    busy(false);
  }
  function controller() {
    request.current?.abort();
    const next = new AbortController();
    request.current = next;
    return next;
  }
  async function ranked() {
    if (!scope) return;
    const pending = controller();
    busy(true);
    set({ stage: 'starting' });
    const response = await call<Challenge>(endpoint, {
      method: 'POST',
      body: JSON.stringify({ scope }),
      signal: AbortSignal.any([pending.signal, AbortSignal.timeout(8000)]),
    });
    if (pending.signal.aborted) return;
    if (response.ok && valid(response.data, 3)) start(response.data);
    else {
      busy(false);
      set({ stage: 'home', error: 'Рейтинг пока недоступен. Можно потренироваться.' });
    }
  }
  async function finish(current: Challenge, answer: string) {
    const length = current.number.length;
    const correct = current.number === answer;
    const result = { stage: 'result', current, answer } as const;
    if (!current.token) {
      set(correct && length < limit ? { ...result, next: practice(length + 1) } : result);
      return;
    }
    const pending = controller();
    set({ ...result, saving: true });
    const response = await call<Receipt>(endpoint, {
      method: 'POST',
      body: JSON.stringify({ scope, token: current.token, answer }),
      signal: AbortSignal.any([pending.signal, AbortSignal.timeout(8000)]),
    });
    if (pending.signal.aborted) return;
    if (
      !response.ok ||
      response.data?.correct !== correct ||
      (correct &&
        (response.data.score !== length ||
          (length < limit && !valid(response.data.next, length + 1))))
    ) {
      const expired = !response.ok && [400, 401, 403, 404, 409, 410, 422].includes(response.status);
      set({
        ...result,
        error: expired ? 'Раунд недоступен. Начните заново.' : 'Нет подтверждения от сервера.',
        retry: !expired,
      });
      return;
    }
    set({
      ...result,
      best: response.data.best,
      ...(correct && length < limit && response.data.next ? { next: response.data.next } : {}),
    });
    if (correct) {
      window.dispatchEvent(new Event('memory-score'));
      setConfirmed(response.data.best);
    }
  }
  if (turn.stage === 'home' || turn.stage === 'starting') {
    const pending = turn.stage === 'starting';
    return (
      <section className="nm-arena nm-home">
        <img src="/social/number-memory.svg" alt="" width="340" height="200" />
        <h2>Начните с трёх цифр</h2>
        <p>
          Запомните число за 3 секунды. Когда оно исчезнет, введите его. Каждый верный ответ
          добавляет одну цифру и немного времени.
        </p>
        <div className="nm-actions">
          {scope && (
            <button
              type="button"
              className="nm-primary"
              disabled={pending}
              onClick={() => void ranked()}
            >
              {pending ? 'Готовим число…' : 'На рекорд'}
            </button>
          )}
          <button
            type="button"
            className={scope ? 'nm-secondary' : 'nm-primary'}
            onClick={() => {
              request.current?.abort();
              start(practice(3));
            }}
          >
            Тренировка
          </button>
        </div>
        {turn.error ? (
          <p role="alert">{turn.error}</p>
        ) : (
          <small>
            {scope
              ? best
                ? 'Личный рекорд · ' + digits(best)
                : 'В зачёте самое длинное число'
              : ready
                ? 'Тренировка без записи в рейтинг'
                : 'Подключаем рейтинг…'}
          </small>
        )}
      </section>
    );
  }
  const current = turn.current;
  const length = current.number.length;
  const duration = showMs(length);
  return (
    <section className="nm-arena">
      <div className="nm-meta">
        <span>{current.token ? 'На рекорд' : 'Тренировка'}</span>
        <strong>{digits(length)}</strong>
      </div>
      {turn.stage === 'show' && (
        <div className="nm-show" data-ranked={!!current.token} aria-live="polite">
          <h2>Запомните число</h2>
          <NumberStrip value={current.number} />
          <div className="nm-track" aria-hidden="true">
            <span style={{ animationDuration: duration + 'ms' }} />
          </div>
          <button
            type="button"
            className="nm-secondary"
            onClick={() => set({ stage: 'recall', current })}
          >
            Я запомнил
          </button>
        </div>
      )}
      {turn.stage === 'recall' && (
        <Recall
          ranked={!!current.token}
          length={length}
          submit={(answer) => {
            if (complete.current) return;
            complete.current = true;
            void finish(current, answer);
          }}
        />
      )}
      {turn.stage === 'result' && (
        <>
          <div role="status" className="nm-feedback">
            <h2>
              {turn.answer === current.number
                ? length === limit
                  ? 'Все 18 цифр верны!'
                  : 'Верно!'
                : 'Не совпало'}
            </h2>
            {turn.answer !== current.number && (
              <>
                <small>Ваш ответ</small>
                <NumberStrip value={turn.answer} />
                <small>Было загадано</small>
              </>
            )}
            <NumberStrip value={current.number} />
            {turn.saving && <p>Проверяем результат…</p>}
            {turn.error && <p>{turn.error}</p>}
            {!!turn.best && <p>Личный рекорд · {digits(turn.best)}</p>}
          </div>
          <div className="nm-actions">
            {turn.next ? (
              <button
                className="nm-primary"
                type="button"
                onClick={() => {
                  if (turn.next) start(turn.next);
                }}
              >
                Дальше · {digits(length + 1)}
              </button>
            ) : turn.retry ? (
              <button
                type="button"
                className="nm-primary"
                onClick={() => void finish(current, turn.answer)}
              >
                Повторить отправку
              </button>
            ) : (
              !turn.saving && (
                <button
                  type="button"
                  className="nm-primary"
                  onClick={() => (current.token ? void ranked() : start(practice(3)))}
                >
                  Ещё раз
                </button>
              )
            )}
          </div>
        </>
      )}
      <button className="nm-reset" type="button" onClick={home}>
        {turn.stage === 'result' ? 'К выбору режима' : 'Завершить'}
      </button>
    </section>
  );
}

export default function NumberMemory({ back }: { back: () => void }) {
  const { scope, picker, ready, reconnect } = useCircles('memory');
  const [active, setActive] = useState(false);
  const scores = useScores('memory', scope);
  return (
    <main className="portal-content" id="main-content">
      <div className="number-memory">
        <header className="game-topbar">
          <button type="button" className="game-return" onClick={back}>
            ← Игры
          </button>
          <h1>Запомни число</h1>
          {reconnect}
          <Podium scores={scores} title="Запомни число">
            <div className="game-filters">
              {!active && picker}
              <Period scores={scores} />
            </div>
          </Podium>
        </header>
        <Arena scope={scope} ready={ready} record={scores.data?.personal} busy={setActive} />
      </div>
    </main>
  );
}
