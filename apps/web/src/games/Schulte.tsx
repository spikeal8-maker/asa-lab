import { observeSchulte, submitSchulte } from './schulte-score';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { call } from '../api-call';
import { Podium, Period, useCircles, useScores, seconds } from './Champions';
import './schulte.css';

function shuffle(size: number) {
  const board = Array.from({ length: size * size }, (_, i) => i + 1);
  for (let i = board.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [board[i], board[j]] = [board[j]!, board[i]!];
  }
  return board;
}
type Round = { board: number[]; token?: string; scope?: string };
function Timer({ start }: { start: number }) {
  const [ms, set] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => set(performance.now() - start), 100);
    return () => clearInterval(timer);
  }, [start]);
  return <time>{seconds(ms)}</time>;
}

const SchulteRecords = memo(function SchulteRecords({
  size,
  scope,
  picker,
}: Pick<ReturnType<typeof useCircles>, 'scope' | 'picker'> & { size: number }) {
  const [revision, setRevision] = useState(0);
  const scores = useScores('schulte', scope, size, revision);
  useEffect(() => {
    const refresh = () => setRevision((v) => v + 1);
    window.addEventListener('schulte-score', refresh);
    return () => window.removeEventListener('schulte-score', refresh);
  }, []);

  const record = (ms: number | null | undefined) => (ms ? seconds(ms) : '—');

  return (
    <Podium scores={scores} title={'Шульте · ' + size + '×' + size}>
      <div className="game-filters">
        {picker}
        <Period scores={scores} />
      </div>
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
    </Podium>
  );
});

const Cell = memo(function Cell({
  n,
  index,
  playing,
  found,
  wrong,
  onPick,
}: {
  n: number;
  index: number;
  playing: boolean;
  found: boolean;
  wrong: boolean;
  onPick: (index: number) => void;
}) {
  return (
    <button
      type="button"
      disabled={!playing || found}
      className={wrong ? 'st-wrong' : found ? 'st-found' : !playing && n === 1 ? 'st-one' : ''}
      onClick={() => onPick(index)}
    >
      {n}
    </button>
  );
});

export default function Schulte({ back }: { back: () => void }) {
  const { scope, picker, ready, reconnect } = useCircles();
  const [size, setSize] = useState(5);
  const [round, setRound] = useState<Round>(() => ({ board: shuffle(5) }));

  // Several clicks can arrive before React commits the next frame.
  const trail = useRef<number[] | null>(null);
  const [found, setFound] = useState(0);
  const [mistakes, setMistakes] = useState(0);
  const [wrong, setWrong] = useState(-1);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [startTime, setStartTime] = useState(0);
  useEffect(
    () =>
      observeSchulte(({ token, localMs, temporary, receipt }) => {
        if (token !== round.token) return;
        const device = seconds(localMs);
        if (!receipt) {
          setMessage(
            device +
              ' · ' +
              (temporary
                ? 'Оставьте вкладку открытой до отправки.'
                : 'Сохранено на устройстве. Отправим автоматически.'),
          );
        } else if (!receipt.ranked) setMessage(device + ' · Сервер не подтвердил результат');
        else {
          const label = receipt.best === receipt.elapsed ? 'Личный рекорд' : 'Ваше время';
          setMessage(
            (receipt.elapsed - localMs > 2000 ? 'На устройстве ' + device + ' · В зачёте' : label) +
              ' · ' +
              seconds(receipt.elapsed),
          );
        }
      }),
    [round.token],
  );
  const playing = startTime > 0 && found < size * size;
  const reset = (n: number) => {
    setSize(n);
    setRound({ board: shuffle(n) });
    setStartTime(0);
    trail.current = null;
    setFound(0);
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
      if (
        !result.ok ||
        !result.data?.token ||
        !Array.isArray(result.data.board) ||
        result.data.board.length !== size * size ||
        new Set(result.data.board).size !== size * size ||
        result.data.board.some((n) => !Number.isInteger(n) || n < 1 || n > size * size)
      ) {
        setBusy(false);
        setMessage('Нет связи с рейтингом. Доступна тренировка.');
        return;
      }
      game = { ...result.data, ...(scope ? { scope } : {}) };
    }
    trail.current = [];
    setFound(0);
    setMistakes(0);
    setWrong(-1);
    setRound(game);
    setStartTime(performance.now());
    setBusy(false);
  }

  const pick = useCallback(
    (i: number) => {
      const steps = trail.current;
      const n = round.board[i];
      if (!steps || n === undefined || n <= steps.length) return;
      if (n !== steps.length + 1) {
        setMistakes((count) => count + 1);
        setWrong(i);
        return;
      }
      setWrong(-1);
      steps.push(i);
      setFound(steps.length);
      if (steps.length < round.board.length) return;
      trail.current = null;
      const localMs = Math.round(performance.now() - startTime);
      if (!round.token || !round.scope) {
        setMessage('Тренировка · ' + seconds(localMs));
        return;
      }
      if (!submitSchulte({ scope: round.scope, size, steps, token: round.token, localMs }))
        setMessage(seconds(localMs) + ' · Войдите в свою учётную запись для зачёта.');
    },
    [round, size, startTime],
  );
  return (
    <main className="portal-content" id="main-content">
      <div className="schulte">
        <header className="game-topbar">
          <button type="button" className="game-return" onClick={back}>
            ← Игры
          </button>
          <h1>Таблица Шульте</h1>
          {reconnect}
          <SchulteRecords size={size} scope={scope} picker={playing || busy ? null : picker} />
        </header>
        <div className="st-layout">
          <section className="st-arena">
            <div className="st-head">
              {playing ? (
                <>
                  <strong>
                    Найдите <em>{found + 1}</em>
                  </strong>
                  <span>{round.token ? 'На время' : 'Тренировка'}</span>
                  <Timer start={startTime} />
                </>
              ) : (
                <>
                  <strong>От 1 до {size * size}</strong>
                  <div className="st-sizes">
                    {[3, 4, 5, 6, 7, 8].map((n) => (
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

            <div
              className="st-line"
              role="progressbar"
              aria-label="Найдено чисел"
              aria-valuenow={found}
              aria-valuemax={size * size}
            >
              <i style={{ transform: 'scaleX(' + found / (size * size) + ')' }} />
            </div>
            {found === size * size ? (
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
                  Найдено {found} из {size * size} · Ошибок {mistakes}
                </span>
              </div>
            ) : (
              <div
                className="schulte-grid"
                data-size={size}
                style={{ gridTemplateColumns: 'repeat(' + size + ',1fr)' }}
              >
                {round.board.map((n, i) => (
                  <Cell
                    key={i}
                    index={i}
                    n={n}
                    playing={playing}
                    found={n <= found}
                    wrong={wrong === i}
                    onPick={pick}
                  />
                ))}
              </div>
            )}
            {playing ? (
              <div className="st-controls">
                <span>
                  {found} из {size * size} · Ошибок {mistakes}
                </span>
                <button type="button" onClick={() => reset(size)}>
                  Прервать попытку
                </button>
              </div>
            ) : (
              <>
                {!found && message && (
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
                      {busy ? 'Получаем поле…' : found ? 'Ещё раз' : 'Начать игру'}{' '}
                      <span aria-hidden="true">▶</span>
                    </button>
                  )}
                  <button type="button" disabled={busy} onClick={() => void begin(false)}>
                    Тренировка
                  </button>
                </div>
                {ready && !scope && <small>Доступна тренировка</small>}
              </>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
