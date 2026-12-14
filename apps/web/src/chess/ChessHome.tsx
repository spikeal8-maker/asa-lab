import { HomeLeaders } from '../games/Champions';
import type { ChessNetworkScope } from '@asa-lab/contracts';
import { GameMode } from '../games/GameMode';
import {
  ASA_BOT_PROFILES,
  parseFen,
  validateChessDocument,
  type ChessDocument,
  type ChessPosition,
} from '@asa-lab/chess';
import { useEffect, useState } from 'react';
import { api, type Project, type PublicUser } from '../api';
import { ChessBoard } from './ChessBoard';
import { buildChessHomeSummary } from './chess-home-ui';
import { chessNetworkApi } from './chess-network-api';
import { startLivePoll } from './live-poll';
import './chess-home.css';

interface ChessHomeProps {
  readonly seatLearner?: boolean;
  readonly projectId: string;
  readonly user: PublicUser;
  readonly onBack: () => void;
  readonly onOpenBoard: () => void;
  readonly onOpenLocal: () => void;
  readonly onOpenOnline: () => void;
  readonly onOpenTraining: () => void;
  readonly onOpenLearning: () => void;
  readonly onOpenReview: () => void;
  readonly onOpenBot: () => void;
}

export function ChessHome(props: ChessHomeProps): JSX.Element {
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [project, setProject] = useState<Project | null>(null);
  const [document, setDocument] = useState<ChessDocument | null>(null);
  const [position, setPosition] = useState<ChessPosition | null>(null);
  const [notice, setNotice] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [circles, setCircles] = useState<ChessNetworkScope[]>([]);
  const networkAllowed = circles.length > 0;
  useEffect(
    () =>
      startLivePoll(
        async (isCurrent) => {
          const result = await chessNetworkApi.access();
          if (isCurrent()) setCircles(result.ok && result.data.allowed ? result.data.scopes : []);
        },
        5000,
        () => setCircles([]),
      ),
    [],
  );

  useEffect(() => {
    let active = true;
    void api.openProject<ChessDocument>(props.projectId).then((response) => {
      if (!active) return;
      if (!response.ok) {
        setNotice(response.error.message || 'Шахматный центр не удалось открыть.');
        setState('error');
        return;
      }
      const parsedDocument = validateChessDocument(response.data.draft.document);
      if (!parsedDocument.ok) {
        setNotice(`Повреждён шахматный документ: ${parsedDocument.message}`);
        setState('error');
        return;
      }
      const parsedPosition = parseFen(parsedDocument.value.currentFen);
      if (!parsedPosition.ok) {
        setNotice(`Повреждена шахматная позиция: ${parsedPosition.message}`);
        setState('error');
        return;
      }
      setProject(response.data.project);
      setDocument(parsedDocument.value);
      setPosition(parsedPosition.value);
      setState('ready');
    });
    return () => {
      active = false;
    };
  }, [props.projectId, loadAttempt]);

  if (state !== 'ready' || !document || !position || !project) {
    return (
      <main className="asa-chess-home-loading" role="status" aria-live="polite">
        <div>
          <p>{state === 'error' ? notice : 'Загружаем шахматный центр…'}</p>
          {state === 'error' && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setState('loading');
                setLoadAttempt((attempt) => attempt + 1);
              }}
            >
              Повторить загрузку
            </button>
          )}
        </div>
      </main>
    );
  }

  const summary = buildChessHomeSummary(document);
  const latestMove = document.moves.at(-1)?.uci;
  return (
    <main className="asa-chess-home-shell">
      <div className="asa-chess-home-title-row">
        <h1>Шахматы</h1>
        <button type="button" aria-label="Вернуться к играм" onClick={props.onBack}>
          ← Игры
        </button>
      </div>
      {networkAllowed && <HomeLeaders game="chess" scopes={circles} />}
      <div className="asa-chess-home-layout">
        <section className="asa-chess-home-modes" aria-label="Начать игру">
          <h2>С кем сыграем?</h2>
          {networkAllowed && (
            <GameMode
              mode="online"
              title="Играть с человеком"
              detail="Найти соперника или ввести код"
              onClick={props.onOpenOnline}
            />
          )}
          <GameMode
            mode="bot"
            title="Играть с компьютером"
            detail={`4 уровня сложности · ${ASA_BOT_PROFILES.length} ботов`}
            onClick={props.onOpenBot}
          />
          <GameMode
            mode="local"
            title="Двое на одном устройстве"
            detail="Ходите по очереди"
            onClick={props.onOpenLocal}
          />
          {!networkAllowed && (
            <p className="asa-chess-home-access-note">Онлайн-игра сейчас недоступна.</p>
          )}
        </section>
        <section className="asa-chess-home-board-panel" aria-label="Ваша шахматная доска">
          <ChessBoard
            position={position}
            orientation={document.orientation}
            selectedSquare={null}
            legalMoves={[]}
            lastMoveUci={latestMove}
            disabled
            testId="asa-chess-home-position"
            onSquare={() => undefined}
            onMove={() => undefined}
          />
          {(document.mode !== 'analysis' || summary.halfMoves > 0) && document.result === '*' && (
            <button type="button" className="asa-chess-home-resume" onClick={props.onOpenBoard}>
              Продолжить партию <span aria-hidden="true">→</span>
            </button>
          )}
        </section>
        <div className="asa-chess-home-tools" aria-label="Тренировки и разбор">
          <button type="button" aria-label="Шахматные задачи" onClick={props.onOpenTraining}>
            <strong>Шахматные задачи</strong>
            <small>
              Решено {summary.solvedPuzzles} из {summary.totalPuzzles} · рейтинг{' '}
              {summary.puzzleRating}
            </small>
          </button>
          <button type="button" onClick={props.onOpenLearning}>
            <strong>Уроки шахмат</strong>
            <small>Правила, тактика и объяснения</small>
          </button>
          <button type="button" aria-label="Разобрать свою партию" onClick={props.onOpenReview}>
            <strong>Разобрать свою партию</strong>
            <small>Посмотреть ходы и ошибки</small>
          </button>
        </div>
      </div>
    </main>
  );
}
