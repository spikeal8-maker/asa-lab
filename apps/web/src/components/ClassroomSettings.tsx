import { useEffect, useId, useRef, useState } from 'react';
import { ClassroomAiAccess } from './ClassroomAiAccess';
import { SAFE_MODE_PUBLICATION_HELP } from './ClassroomFields';
import { ClassroomGamesSettings } from './ClassroomGamesSettings';
import { ClassroomGradingScheme } from './ClassroomGradingScheme';
import { ClassroomRatingSettings } from './ClassroomParticipantPanels';
import { ClassroomProjectSettings } from './ClassroomProjectSettings';
import {
  ClassroomLearningReminders,
  LearningNotificationPreferences,
} from './LearningNotificationPreferences';
import './classroom-settings.css';

const sections = [
  ['access', 'Общие настройки'],
  ['projects', 'Проекты'],
  ['games', 'Игры'],
  ['ai', 'ИИ-чат'],
  ['rating', 'Рейтинг'],
  ['journal', 'Шкала журнала'],
  ['grades', 'Шкала заданий'],
  ['reminders', 'Напоминания'],
  ['personal', 'Мои оповещения'],
] as const;
type Section = (typeof sections)[number][0];

interface SettingsProps {
  classroomId: string;
  archived: boolean;
  busy: boolean;
  classSafeMode: boolean;
  legacyProtection: boolean;
  protectedCount: number;
  onProperties: () => void;
  onRatingSaved: () => void;
  onProtectionChange: (enabled: boolean, resetStudents?: boolean) => void;
}

function Safety({
  archived,
  busy,
  classSafeMode,
  legacyProtection,
  protectedCount,
  onProperties,
  onProtectionChange,
}: SettingsProps) {
  const confirmReset = () => {
    if (
      window.confirm(
        'Открыть обычный доступ всем ученикам этого класса? Личная защита будет отключена у всех. Ограничения сайта и отдельные запреты сохранятся.',
      )
    )
      onProtectionChange(false, true);
  };
  return (
    <fieldset className="class-settings-safety">
      <legend>Свойства и безопасность</legend>
      <div className="class-settings-line">
        <label className="classroom-safe-switch">
          <span>Безопасный режим для всех</span>
          <input
            type="checkbox"
            checked={classSafeMode}
            disabled={busy || archived}
            aria-describedby="classroom-protection-help"
            onChange={(event) => onProtectionChange(event.currentTarget.checked)}
          />
          <i aria-hidden="true" />
        </label>
        <button
          type="button"
          className="btn-secondary"
          disabled={busy || archived}
          onClick={onProperties}
        >
          Название и свойства класса
        </button>
      </div>
      <p>
        {classSafeMode
          ? 'Правила скачивания, комментариев и игр действуют для всего класса. Переключатель сохраняется сразу.'
          : legacyProtection
            ? 'Сохранены прежние правила проектов и игр. Чтобы перейти на обычный доступ, выберите, оставить ли личную защиту учеников.'
            : 'Для учеников без личной защиты действуют обычные правила сайта. Правила класса для скачивания, комментариев и игр применяются к ученикам с защитой.'}
      </p>
      <p id="classroom-protection-help">
        {SAFE_MODE_PUBLICATION_HELP} Личная защита ученика сохраняется.
      </p>
      {!classSafeMode ? (
        <div className="class-settings-reset">
          <span>С личной защитой · {protectedCount}</span>
          {legacyProtection ? (
            <button
              type="button"
              className="btn-secondary"
              disabled={busy || archived}
              onClick={() => onProtectionChange(false)}
            >
              Сохранить личную защиту
            </button>
          ) : null}
          <button
            type="button"
            className="btn-secondary"
            disabled={busy || archived}
            onClick={confirmReset}
          >
            Обычный доступ для всех
          </button>
        </div>
      ) : null}
    </fieldset>
  );
}

export default function ClassroomSettings(props: SettingsProps) {
  const { classroomId, archived, busy, classSafeMode, onRatingSaved } = props;
  const [current, setCurrent] = useState<Section>('access');
  const [ratingVersion, setRatingVersion] = useState(0);
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const jump = useRef<{ key: Section; top: number } | null>(null);

  // Keep all editors mounted so changing sections never discards an unfinished form.
  function move(key: Section) {
    const item = document.getElementById(id + key);
    if (!item) return;
    item.focus({ preventScroll: true });
    item.scrollIntoView({ block: 'start', behavior: 'instant' });
    // The last sections can share the same scroll position. Honour the actual
    // shortcut until the reader scrolls away from that position.
    jump.current = { key, top: item.getBoundingClientRect().top };
    setCurrent(key);
  }
  useEffect(() => {
    let frame: number | undefined;
    const update = () => {
      frame = undefined;
      const items = list.current?.children;
      if (!items?.length) return;
      const chosen = jump.current;
      if (chosen) {
        const top = document.getElementById(id + chosen.key)?.getBoundingClientRect().top;
        if (top !== undefined && Math.abs(top - chosen.top) < 1) return;
        jump.current = null;
      }
      const margin = parseFloat(getComputedStyle(items[0]!).scrollMarginTop) || 0;
      let active: Section = 'access';
      for (const [index, [key]] of sections.entries()) {
        if (items[index]!.getBoundingClientRect().top > margin + 16) break;
        active = key;
      }
      setCurrent(active);
    };
    const queue = () => {
      frame ??= window.requestAnimationFrame(update);
    };
    window.addEventListener('scroll', queue, true);
    window.addEventListener('resize', queue);
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', queue, true);
      window.removeEventListener('resize', queue);
    };
  }, [id]);
  const content = {
    access: <Safety {...props} />,
    projects: archived ? (
      <p>Правила проектов доступны после восстановления класса.</p>
    ) : (
      <ClassroomProjectSettings
        classroomId={classroomId}
        readOnly={archived || busy}
        standardAccess={!classSafeMode && !props.legacyProtection}
      />
    ),
    games: archived ? (
      <p>Правила игр доступны после восстановления класса.</p>
    ) : (
      <ClassroomGamesSettings
        classroomId={classroomId}
        readOnly={archived || busy}
        classSafeMode={classSafeMode || props.legacyProtection}
      />
    ),
    ai: (
      <ClassroomAiAccess
        classroomId={classroomId}
        readOnly={archived}
        ratingVersion={ratingVersion}
      />
    ),
    rating: (
      <ClassroomRatingSettings
        classroomId={classroomId}
        readOnly={archived}
        onSaved={() => {
          setRatingVersion((value) => value + 1);
          onRatingSaved();
        }}
      />
    ),
    journal: (
      <ClassroomGradingScheme classroomId={classroomId} readOnly={archived} section="manual" />
    ),
    grades: (
      <ClassroomGradingScheme classroomId={classroomId} readOnly={archived} section="assignments" />
    ),
    reminders: <ClassroomLearningReminders classroomId={classroomId} readOnly={archived} />,
    personal: <LearningNotificationPreferences classroomId={classroomId} />,
  };
  return (
    <section className="classroom-tab-panel classroom-settings-panel classroom-settings-workspace">
      <h2>Настройки класса</h2>
      {archived ? (
        <p className="class-settings-archive">
          Класс в архиве. Чтобы изменить настройки класса, восстановите его.
        </p>
      ) : null}
      <nav className="class-settings-nav" aria-label="Разделы настроек класса">
        <select
          aria-label="Раздел настроек класса"
          value={current}
          onChange={(e) => move(e.target.value as Section)}
        >
          {sections.map(([key, title]) => (
            <option key={key} value={key}>
              {title}
            </option>
          ))}
        </select>
        {sections.map(([key, title]) => (
          <button
            key={key}
            type="button"
            aria-label={'К разделу «' + title + '»'}
            aria-controls={id + key}
            aria-current={current === key ? 'location' : undefined}
            onClick={() => move(key)}
          >
            {title}
          </button>
        ))}
      </nav>
      <div ref={list} className="class-settings-sections">
        {sections.map(([key, title]) => (
          <div
            key={key}
            id={id + key}
            className="class-settings-section"
            data-section={key}
            tabIndex={-1}
            role="group"
            aria-label={'Раздел «' + title + '»'}
          >
            {content[key]}
          </div>
        ))}
      </div>
    </section>
  );
}
