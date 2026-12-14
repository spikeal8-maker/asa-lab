import { HomeLeaders } from '../games/Champions';
import type { ChessNetworkScope } from '@asa-lab/contracts';
import { useEffect, useState } from 'react';
import { checkersNetworkApi } from './checkers-network-api';
import { GameMode } from '../games/GameMode';
import { createInitialCheckersDocument, type CheckersDocument } from '@asa-lab/checkers';
import { CheckersBoardV2 } from './CheckersBoardV2';
import './checkers-parity.css';
import './checkers.css';

export interface CheckersLobbyAssignment {
  readonly id: string;
  readonly title: string;
  readonly description: string;
}

export interface CheckersLobbyResume {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
}

export interface CheckersLobbyViewModel {
  readonly studentName: string;
  readonly resume?: CheckersLobbyResume;
  readonly assignments: readonly CheckersLobbyAssignment[];
  readonly learningProgressLabel: string;
  readonly learningProgressPercent: number;
  readonly currentBotName: string;
  readonly classPlayAvailable: boolean;
  readonly classGameCount: number;
  readonly teacherFeedback?: string;
}
const initial = createInitialCheckersDocument('game');
export function CheckersLobby({
  model,
  position = initial,
  onBack,
  onOpen,
}: {
  model: CheckersLobbyViewModel;
  projectTitle: string;
  position?: CheckersDocument;
  onBack(): void;
  onOpen(id: string): void;
}): JSX.Element {
  const [circles, setCircles] = useState<ChessNetworkScope[]>([]);
  const networkAllowed = circles.length > 0;
  useEffect(() => {
    let active = true;
    let pending = false;
    const update = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const result = await checkersNetworkApi.access();
        if (active) setCircles(result.ok && result.data.allowed ? result.data.scopes : []);
      } finally {
        pending = false;
      }
    };
    void update();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('focus', update);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('focus', update);
    };
  }, []);
  return (
    <main className="checkers-compact-home" id="main-content" tabIndex={-1}>
      <header className="checkers-compact-heading">
        <button type="button" aria-label="Вернуться к играм ASA Lab" onClick={onBack}>
          ← Игры
        </button>
        <h1>Шашки</h1>
      </header>
      {networkAllowed && <HomeLeaders game="checkers" scopes={circles} />}
      <div className="checkers-compact-layout">
        <section className="checkers-compact-board" aria-label="Доска шашек">
          <CheckersBoardV2 pieces={position.pieces} disabled />
        </section>
        <section className="checkers-compact-actions" aria-label="Начать игру в шашки">
          <h2>С кем сыграем?</h2>
          {networkAllowed && (
            <GameMode
              mode="online"
              title="Играть с человеком"
              detail="Найти соперника или ввести код"
              onClick={() => onOpen('network')}
            />
          )}
          <GameMode
            mode="bot"
            title="Играть с компьютером"
            detail="Выбрать уровень и цвет шашек"
            onClick={() => onOpen('bot-play')}
          />
          <GameMode
            mode="local"
            title="Вдвоём на одном устройстве"
            detail="Ходите по очереди"
            onClick={() => onOpen('local-play')}
          />
          {model.resume && (
            <button type="button" onClick={() => onOpen(model.resume!.id)}>
              Продолжить партию · {model.resume.title}
            </button>
          )}
          {model.resume && (
            <p>
              <strong>Незавершённая партия</strong>
              <br />
              {model.resume.title}
              <br />
              {model.resume.detail}
            </p>
          )}
          <p className="game-rules">Русские шашки · обязательное взятие</p>
          {model.teacherFeedback && <p>{model.teacherFeedback}</p>}
          <details>
            <summary>Обучение и задания</summary>
            <button type="button" onClick={() => onOpen('learning-path')}>
              Задачи и обучение
            </button>
            <p aria-label={model.learningProgressLabel}>{model.learningProgressLabel}</p>
            {model.classPlayAvailable && (
              <button type="button" onClick={() => onOpen('class-play')}>
                Открыть игры класса
              </button>
            )}
            {model.assignments.length > 0 && <h2>Назначенные задания</h2>}
            {model.assignments.map((item) => (
              <article key={item.id}>
                <h3>{item.title}</h3>
                <p>{item.description}</p>
                <button type="button" onClick={() => onOpen(item.id)}>
                  Открыть
                </button>
              </article>
            ))}
          </details>
        </section>
      </div>
    </main>
  );
}
