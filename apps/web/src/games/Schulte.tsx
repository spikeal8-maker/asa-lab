import { useEffect, useState } from 'react';
import { call } from '../api-call';
import { Podium, Period, useCircles, useScores, Results, seconds } from './Champions';
import './schulte.css';

function shuffle(size: number) {
  const board = Array.from({ length: size * size }, (_, i) => i + 1);
  for (let i = board.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [board[i], board[j]] = [board[j]!, board[i]!];
  }
  return board;
}
type Round = { board: number[]; token?: string };
function Timer({ start }: { start: number }) {
  const [ms, set] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => set(performance.now() - start), 100);
    return () => clearInterval(timer);
  }, [start]);
  return <time>{seconds(ms)}</time>;
}
export default function Schulte({ back }: { back: () => void }) {
  const { scope, picker, ready } = useCircles();
  const [size, setSize] = useState(5);
  const [round, setRound] = useState<Round>(() => ({ board: shuffle(5) }));
  const [steps, setSteps] = useState<number[]>([]);
  const [mistakes, setMistakes] = useState(0);
  const [wrong, setWrong] = useState(-1);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [startTime, setStartTime] = useState(0);
  const [revision, setRevision] = useState(0);
  const scores = useScores('schulte', scope, size, revision);
  const playing = startTime > 0 && steps.length < size * size;
  const reset = (n: number) => {
    setSize(n);
    setRound({ board: shuffle(n) });
    setStartTime(0);
    setSteps([]);
    setMistakes(0);
    setMessage('');
    setWrong(-1);
  };
  async function begin(ranked: boolean) {
    setBusy(true);
    setMessage('');
    let game: Round = { board: shuffle(size) };
    if (ranked) {
      const result = await call<Round>('/api/games/schulte/round', {
        method: 'POST',
        body: JSON.stringify({ scope, size }),
        signal: AbortSignal.timeout(8000),
      });
      if (!result.ok || !result.data.token || result.data.board.length !== size * size) {
        setBusy(false);
        setMessage('Нет связи с рейтингом. Доступна тренировка.');
        return;
      }
      game = result.data;
    }
    setSteps([]);
    setMistakes(0);
    setWrong(-1);
    setRound(game);
    setStartTime(performance.now());
    setBusy(false);
  }
  async function pick(i: number) {
    if (!playing || busy) return;
    if (round.board[i] !== steps.length + 1) {
      setMistakes(mistakes + 1);
      setWrong(i);
      return;
    }
    setWrong(-1);
    const next = [...steps, i];
    setSteps(next);
    if (next.length < size * size) return;
    const local = seconds(performance.now() - startTime);
    if (!round.token) {
      setMessage('Тренировка · ' + local);
      return;
    }
    setBusy(true);
    setMessage('Проверяем время…');
    const result = await call<{ ranked: boolean; elapsed: number; best: number }>(
      '/api/games/schulte/round',
      {
        method: 'POST',
        body: JSON.stringify({ scope, size, steps: next, token: round.token }),
        signal: AbortSignal.timeout(10000),
      },
    );
    if (result.ok && result.data.ranked) {
      setMessage(
        (result.data.best === result.data.elapsed ? 'Личный рекорд' : 'Ваше время') +
          ' · ' +
          seconds(result.data.elapsed),
      );
      setRevision((v) => v + 1);
    } else setMessage(local + ' · Сервер не подтвердил результат');
    setBusy(false);
  }
  const record = (ms: number | null | undefined) => (ms ? seconds(ms) : '—');
  return (
    <main className="portal-content" id="main-content">
      <div className="schulte">
        <header>
          <button type="button" onClick={back}>
            ← Игры
          </button>
          <span>/</span>
          <h1>Таблица Шульте</h1>
        </header>
        {scope && !playing && !busy && (
          <Podium scores={scores} title={'Шульте · ' + size + '×' + size} />
        )}
        <div className="st-layout">
          <section className="st-arena">
            <div className="st-head">
              {playing ? (
                <>
                  <strong>
                    Найдите <em>{steps.length + 1}</em>
                  </strong>
                  <span>{round.token ? 'На время' : 'Тренировка'}</span>
                  <Timer start={startTime} />
                </>
              ) : (
                <>
                  <strong>От 1 до {size * size}</strong>
                  <div className="st-sizes">
                    {[3, 4, 5, 6].map((n) => (
                      <button
                        type="button"
                        disabled={busy}
                        key={n}
                        aria-pressed={size === n}
                        onClick={() => reset(n)}
                      >
                        {n}×{n}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
            <div className="st-line">
              <i style={{ width: (100 * steps.length) / (size * size) + '%' }} />
            </div>
            {steps.length === size * size ? (
              <div className="st-finish">
                <svg width="66" height="66" viewBox="0 0 64 64" aria-hidden="true">
                  <circle cx="32" cy="32" r="31" fill="var(--asa-cyan-100)" />
                  <path
                    d="M22 18H13Q12 33 25 33M42 18H51Q52 33 39 33M32 36V47M22 48H42"
                    fill="none"
                    stroke="var(--asa-amber-500)"
                    strokeWidth="4"
                    strokeLinecap="round"
                  />
                  <path fill="var(--asa-amber-500)" d="M19 14H45Q45 39 32 39Q19 39 19 14Z" />
                  <path
                    d="m26 25 4 4 8-8"
                    fill="none"
                    stroke="var(--asa-ink-900)"
                    strokeWidth="3"
                    strokeLinecap="round"
                  />
                </svg>
                <strong role="status">{message}</strong>
                <span>
                  Найдено {steps.length} из {size * size} · Ошибок {mistakes}
                </span>
              </div>
            ) : (
              <div
                className="schulte-grid"
                style={{ gridTemplateColumns: 'repeat(' + size + ',1fr)' }}
              >
                {round.board.map((n, i) => (
                  <button
                    type="button"
                    key={i}
                    disabled={!playing || n <= steps.length}
                    className={
                      wrong === i
                        ? 'st-wrong'
                        : playing && n <= steps.length
                          ? 'st-found'
                          : !playing && n === 1
                            ? 'st-one'
                            : ''
                    }
                    onClick={() => void pick(i)}
                  >
                    {n}
                  </button>
                ))}
              </div>
            )}
            {playing ? (
              <div className="st-controls">
                <span>
                  {steps.length} из {size * size} · Ошибок {mistakes}
                </span>
                <button type="button" onClick={() => reset(size)}>
                  Прервать попытку
                </button>
              </div>
            ) : (
              <>
                {!steps.length && message && (
                  <div className="st-result" role="status">
                    {message}
                  </div>
                )}
                <div className="st-controls">
                  {scope && (
                    <button
                      type="button"
                      disabled={busy}
                      className="st-play"
                      onClick={() => void begin(true)}
                    >
                      {steps.length ? 'Ещё раз' : 'Начать игру'} <span aria-hidden="true">▶</span>
                    </button>
                  )}
                  <button type="button" disabled={busy} onClick={() => void begin(false)}>
                    Тренировка
                  </button>
                </div>
                <small>
                  {scope
                    ? 'Лучшее время автоматически попадает в зачёт.'
                    : ready
                      ? 'Без сетевого доступа доступна тренировка.'
                      : 'Проверяем доступ…'}
                </small>
              </>
            )}
          </section>
          <aside>
            <div className="st-record">
              <div>
                <span>Личный рекорд</span>
                <strong>{record(scores.data?.personal)}</strong>
              </div>
              <div>
                <span>За {scores.days} дней</span>
                <strong>{record(scores.data?.recent)}</strong>
              </div>
            </div>
            <section className="game-champions st-leaders">
              <div>
                <h2>Самые быстрые</h2>
                {!playing && !busy && picker}
              </div>
              {!playing && scope && <Period scores={scores} />}
              <small>
                Топ-10 · {scores.days} дней · {size}×{size}
              </small>
              {scope ? (
                <Results scores={scores} mode="time" />
              ) : (
                <p>Рейтинг доступен при разрешённой сетевой игре.</p>
              )}
            </section>
            <p className="st-tip">
              Нажимайте числа по порядку. Старайтесь держать взгляд в центре поля. На тренировке
              время остаётся вне рейтинга.
            </p>
          </aside>
        </div>
      </div>
    </main>
  );
}
