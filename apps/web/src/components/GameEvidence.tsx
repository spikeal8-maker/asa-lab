import { useEffect, useState } from 'react';
import { call } from '../api-call';
import { useSchoolTime } from './school-time';
import './game-evidence.css';

interface Match {
  id: string;
  game: 'chess' | 'checkers';
  result: '1-0' | '0-1' | '1/2-1/2';
  color: 'black' | 'white';
  finishedAt: string;
  moveCount: number;
  notation: string | null;
  href: string;
}

function useMatches(path: string) {
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<{ key: string; items: Match[] | null } | null>(null);
  const key = path + ':' + revision;
  useEffect(() => {
    const controller = new AbortController();
    void call<{ items: Match[] }>(path, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      setSnapshot({
        key,
        items: result.ok && Array.isArray(result.data.items) ? result.data.items : null,
      });
    });
    return () => controller.abort();
  }, [path, key]);
  return {
    items: snapshot?.key === key ? snapshot.items : undefined,
    reload: () => setRevision((value) => value + 1),
  };
}

function MatchRecord({
  match,
  learner = false,
}: {
  readonly match: Match;
  readonly learner?: boolean;
}) {
  const time = useSchoolTime();
  const side = match.color === 'white' ? 'Белые' : 'Чёрные';
  return (
    <details>
      <summary>
        {time.dateTime(match.finishedAt)} · {side} · {match.result} · ходов {match.moveCount}
      </summary>
      <p>{match.notation || 'Партия завершилась без ходов.'}</p>
      {learner ? (
        <a href={match.href} target="_blank" rel="noreferrer">
          Открыть запись партии
        </a>
      ) : (
        <small>Партия {match.id}</small>
      )}
    </details>
  );
}

export function GameEvidence({
  tool,
  activityRunId,
  answer,
  disabled,
  onChange,
}: {
  readonly tool: Match['game'];
  readonly activityRunId: string;
  readonly answer: string;
  readonly disabled: boolean;
  readonly onChange: (next: string) => void;
}) {
  const { items, reload } = useMatches(
    '/api/learning/essay/runs/' + encodeURIComponent(activityRunId) + '/games',
  );
  const [selected, setSelected] = useState<string[]>([]);
  const links = new Set(answer.split(/\r?\n/));
  const matches = items?.filter((item) => item.game === tool) ?? [];
  const attached = matches.filter((item) => links.has(item.href));
  const chosen = matches.filter((item) => !links.has(item.href) && selected.includes(item.id));
  const additions = chosen.map((item) => item.href).join('\n');
  const next = [answer, additions].filter(Boolean).join('\n') + (additions ? '\n' : '');
  const count = attached.length + chosen.length;
  return (
    <section className="game-evidence" aria-label="Мои сетевые партии">
      <header>
        <strong>
          {tool === 'chess' ? 'Шахматы' : 'Шашки'} · приложено {attached.length} из 3
        </strong>
        <a href="#/games" target="_blank" rel="noreferrer">
          Открыть игры ↗
        </a>
      </header>
      <p>
        Выберите до трёх завершённых сетевых партий после выдачи задания. Ссылки добавятся в ответ.
        Оставьте каждую на отдельной строке и допишите свой разбор.
      </p>
      {items === undefined ? (
        <p role="status">Загружаем партии…</p>
      ) : items === null ? (
        <p role="alert">Не удалось получить записи игр.</p>
      ) : !matches.length ? (
        <p>Подходящих партий пока нет. Завершите игру в этом профиле и обновите список.</p>
      ) : (
        <ol>
          {matches.map((item, index) => {
            const added = links.has(item.href);
            const checked = added || selected.includes(item.id);
            return (
              <li key={item.id}>
                <input
                  type="checkbox"
                  checked={checked}
                  aria-label={'Партия ' + (index + 1)}
                  disabled={disabled || added || (!checked && count >= 3)}
                  onChange={() =>
                    setSelected((values) =>
                      checked ? values.filter((id) => id !== item.id) : [...values, item.id],
                    )
                  }
                />
                <MatchRecord match={item} learner />
              </li>
            );
          })}
        </ol>
      )}
      <footer>
        <button
          type="button"
          className="btn-secondary"
          disabled={disabled || items === undefined}
          onClick={() => {
            setSelected([]);
            reload();
          }}
        >
          Обновить список
        </button>
        {matches.length > 0 ? (
          <button
            type="button"
            className="btn-secondary"
            disabled={disabled || !chosen.length || count > 3 || next.length > 40000}
            onClick={() => {
              onChange(next);
              setSelected([]);
            }}
          >
            Приложить партии
          </button>
        ) : null}
      </footer>
      {next.length > 40000 ? (
        <p role="alert">Сократите ответ, чтобы добавить ссылки на партии.</p>
      ) : null}
    </section>
  );
}

export function ReviewedGameEvidence({
  text,
  attemptId,
  classroomId,
}: {
  readonly text: string;
  readonly attemptId: string;
  readonly classroomId: string;
}) {
  const { items, reload } = useMatches(
    '/api/classrooms/' +
      encodeURIComponent(classroomId) +
      '/attempts/' +
      encodeURIComponent(attemptId) +
      '/games',
  );
  const references = text
    .split(/\r?\n/)
    .filter((line) => line.startsWith('/api/learning/essay/runs/') && line.includes('/games/'));
  return (
    <section className="game-evidence" aria-label="Проверка сетевых партий">
      {items === undefined ? (
        <p role="status">Сверяем партии со сдачей…</p>
      ) : items === null ? (
        <p role="alert">
          Не удалось проверить партии.{' '}
          <button type="button" className="btn-secondary" onClick={reload}>
            Повторить
          </button>
        </p>
      ) : (
        <>
          <strong>Подтверждено сервером · {items.length} из 3</strong>
          {references.length > items.length ? (
            <p>Повторы и неподтверждённые ссылки не учитываются.</p>
          ) : null}
          {items.map((item) => (
            <MatchRecord key={item.id} match={item} />
          ))}
          <p>Проверьте разбор ходов перед выставлением результата.</p>
        </>
      )}
    </section>
  );
}
