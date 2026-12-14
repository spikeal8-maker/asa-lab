import { useBotRanking } from '../games/Champions';
import { Robot } from '../games/Robot';
import { useState } from 'react';
import type { CheckersBotDefinition, CheckersBotId, CheckersSide } from '@asa-lab/checkers';

export type CheckersBotSideChoice = CheckersSide | 'random';

export function resolveCheckersBotSideChoice(
  choice: CheckersBotSideChoice,
  randomValue = Math.random(),
): CheckersSide {
  if (choice !== 'random') return choice;
  return randomValue < 0.5 ? 'light' : 'dark';
}

export function CheckersBotSetup({
  bots,
  selectedBotId,
  sideChoice,
  onSideChoice,
  onStart,
  onOpenCampaign,
  onBack,
}: {
  bots: readonly CheckersBotDefinition[];
  selectedBotId: CheckersBotId;
  sideChoice: CheckersBotSideChoice;
  onSideChoice: (choice: CheckersBotSideChoice) => void;
  onStart: (botId: CheckersBotId) => void;
  onOpenCampaign: () => void;
  onBack: () => void;
}): JSX.Element {
  const ranking = useBotRanking('checkers');
  const [chosen, setChosen] = useState<CheckersBotId>(selectedBotId);
  const selected = bots.find((bot) => bot.id === chosen) ?? bots[0]!;
  return (
    <main className="checkers-compact-setup" id="main-content" tabIndex={-1}>
      <header className="checkers-compact-heading">
        <button type="button" onClick={onBack}>
          ← Шашки
        </button>
        <h1>Игра с компьютером</h1>
      </header>
      <section className="checkers-setup-card checkers-bot-picker">
        <fieldset className="checkers-difficulty">
          <legend>Уровень сложности</legend>
          {(['iskra', 'taktik', 'master', 'titan'] as const).map((id, index) => (
            <label key={id}>
              <input
                type="radio"
                name="checkers-difficulty"
                checked={chosen === id}
                onChange={() => setChosen(id)}
              />
              <Robot name={id} tier={index + 1} size={32} />
              {['Лёгкий', 'Средний', 'Сложный', 'Эксперт'][index]}
            </label>
          ))}
        </fieldset>
        <p>
          <strong>
            <Robot name={selected.id} tier={Math.ceil(selected.rung / 2)} />
            {selected.displayName} · +{[0, 1, 2, 3, 4, 5, 7, 12][selected.rung]} очк.{' '}
            {ranking.badge(selected.id)}
          </strong>{' '}
          · {selected.description}
        </p>
        <fieldset className="checkers-difficulty">
          <legend>Какими шашками играть?</legend>
          {(['light', 'dark', 'random'] as const).map((side, index) => (
            <label key={side}>
              <input
                type="radio"
                name="checkers-side"
                checked={sideChoice === side}
                onChange={() => onSideChoice(side)}
              />
              {['Светлыми', 'Тёмными', 'Случайный цвет'][index]}
            </label>
          ))}
        </fieldset>
        <button type="button" className="checkers-primary-action" onClick={() => onStart(chosen)}>
          Начать партию
        </button>
        {ranking.panel}
        <details>
          <summary>Все боты и учебная лестница</summary>
          {bots.map((bot) => (
            <button
              type="button"
              key={bot.id}
              aria-pressed={chosen === bot.id}
              onClick={() => setChosen(bot.id)}
            >
              <Robot name={bot.id} tier={Math.ceil(bot.rung / 2)} />
              {bot.displayName} · +{[0, 1, 2, 3, 4, 5, 7, 12][bot.rung]} очк.{' '}
              {ranking.badge(bot.id)}
            </button>
          ))}
          <button type="button" onClick={onOpenCampaign}>
            Открыть учебную лестницу
          </button>
        </details>
      </section>
    </main>
  );
}

export function CheckersCampaignChoices({
  bots,
  sideChoice,
  onSideChoice,
  unlockedBotRung,
  onStart,
}: {
  bots: readonly CheckersBotDefinition[];
  sideChoice: CheckersBotSideChoice;
  onSideChoice: (choice: CheckersBotSideChoice) => void;
  unlockedBotRung: number;
  onStart: (botId: CheckersBotId) => void;
}): JSX.Element {
  return (
    <>
      {' '}
      <fieldset className="checkers-side-choice">
        <legend>Какими шашками играть?</legend>
        {(['light', 'dark', 'random'] as const).map((choice) => (
          <label key={choice}>
            <input
              type="radio"
              name="checkers-campaign-side"
              value={choice}
              checked={sideChoice === choice}
              onChange={() => onSideChoice(choice)}
            />
            {choice === 'light'
              ? 'Светлыми — первый ход ваш'
              : choice === 'dark'
                ? 'Тёмными — первым ходит бот'
                : 'Случайно — сторона выбирается при старте'}
          </label>
        ))}
      </fieldset>
      <section className="checkers-bot-grid" aria-label="Учебная лестница ASA Bot">
        {bots.map((bot) => {
          const locked = bot.rung > unlockedBotRung;
          return (
            <article key={bot.id} className={`checkers-bot-card${locked ? ' locked' : ''}`}>
              <span className="checkers-bot-rung">Уровень {bot.rung}</span>
              <div className="checkers-bot-token" aria-hidden="true">
                <Robot name={bot.id} tier={Math.ceil(bot.rung / 2)} />
              </div>
              <h2>{bot.displayName}</h2>
              <p>{bot.description}</p>
              <small>
                {locked
                  ? 'Открой уровень победами и практикой в учебной кампании.'
                  : 'Победа здесь учитывается в прогрессе лестницы.'}
              </small>
              <button type="button" disabled={locked} onClick={() => onStart(bot.id)}>
                {locked ? 'Сначала предыдущий уровень' : 'Начать учебную партию'}
              </button>
            </article>
          );
        })}
      </section>
    </>
  );
}
