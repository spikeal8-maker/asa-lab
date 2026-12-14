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
