import { ClassAvatar } from '../games/AvatarHonors';
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  participantsApi,
  PARTICIPANT_FACTORS,
  type ParticipantSettings,
  type ParticipantFactor,
  type ParticipantMetrics,
  type ParticipantProfile,
  type ParticipantGrades,
  type ParticipantManualHistory,
  type ParticipantStaff,
  type ParticipantResultHistory,
} from '../classroom-participants-api';
import { newClientId } from '../client-id';
import { journalRevisionLabel } from '../classroom-journal-api';
import { GradeMark } from './JournalGrade';
import { onSessionLoggedOut } from '../session-fetch';
import { ParticipantAssignmentsList } from './ParticipantAssignmentsList';
import { avatarFileError, createAvatarDataUrl } from '../creator-portal/avatar-file';
import { SEAT_AWARDS, SeatAwardRow } from './SeatAwards';
import { useSchoolTime } from './school-time';
import { useClassroomActionFeedback } from './ClassroomActionFeedback';
import './classroom-participants.css';

export const FACTOR_LABELS = {
  projects: 'Проекты',
  logins: 'Дни со входом',
  days: 'Активные дни',
  time: 'Активное время',
  grades: 'Оценки',
};

const equalWeights = { projects: 1, logins: 1, days: 1, time: 1, grades: 1 };

function factorSummary(key: ParticipantFactor, days: number) {
  switch (key) {
    case 'projects':
      return (
        'До ' +
        5 * Math.ceil(days / 7) +
        ' новых работ. Архив входит в расчёт, игры и корзина исключены.'
      );
    case 'logins':
      return 'Один успешный вход за день. Повторные входы ничего не добавляют.';
    case 'days':
      return 'Дни, когда ученик вносил изменения в проект.';
    case 'time':
      return (
        'До ' +
        days * 10 +
        ' минут за период, максимум час в день. Учитывается работа с изменениями, без пересечений вкладок.'
      );
    case 'grades':
      return 'Средний процент за задания и ручные оценки. Ноль учитывается, отозванная оценка исключается.';
  }
}
export function ParticipantRating({
  metrics,
  settings,
}: {
  metrics: ParticipantMetrics;
  settings: ParticipantSettings;
}): JSX.Element {
  return (
    <details className="participant-rating">
      <summary>
        {metrics.score === null
          ? 'Рейтинг выключен'
          : `Рейтинг ${metrics.score} · место ${metrics.rank}`}
      </summary>
      <p>За {settings.periodDays} дней. Среднее с учётом веса каждого фактора, от 0 до 100.</p>
      <ul>
        {PARTICIPANT_FACTORS.filter((key) => settings.factors[key]).map((key) => (
          <li key={key}>
            {FACTOR_LABELS[key]}: {Number(metrics.factors[key]).toFixed(1)} / 100 · вес{' '}
            {settings.weights?.[key] ?? 1}{' '}
            <small>
              (
              {key === 'projects'
                ? `${metrics.sources[key]} из ${5 * Math.ceil(settings.periodDays / 7)} работ`
                : key === 'time'
                  ? `${(metrics.sources[key] / 60).toFixed(1)} из ${settings.periodDays * 10} минут`
                  : key === 'grades'
                    ? `${metrics.sources[key]} результатов, средний процент`
                    : `${metrics.sources[key]} из ${settings.periodDays} дней`}
              )
            </small>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function ClassroomRatingSettings({
  classroomId,
  readOnly,
  onSaved,
}: {
  classroomId: string;
  readOnly: boolean;
  onSaved: () => void;
}): JSX.Element {
  const [settings, setSettings] = useState<ParticipantSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { notice, setNotice } = useClassroomActionFeedback(
    JSON.stringify(['rating', classroomId, readOnly]),
  );
  const receipt = useRef<{ payload: string; id: string } | null>(null);
  const generation = useRef(0);
  const load = useCallback(async () => {
    const token = ++generation.current;
    setError(null);
    setSettings(null);
    const result = await participantsApi.roster(classroomId);
    if (token !== generation.current) return;
    if (result.ok) setSettings(result.data.settings);
    else setError(result.error.message);
  }, [classroomId]);
  useEffect(() => {
    setBusy(false);
    receipt.current = null;
    void load();
    return () => {
      generation.current++;
    };
  }, [load]);
  async function save(): Promise<void> {
    if (!settings || busy || readOnly) return;
    const input = {
      expectedRevision: settings.revision,
      periodDays: settings.periodDays,
      factors: settings.factors,
      ...(settings.weights ? { weights: settings.weights } : {}),
    };
    const payload = JSON.stringify(input);
    if (receipt.current?.payload !== payload) receipt.current = { payload, id: newClientId() };
    setBusy(true);
    setError(null);
    setNotice('');
    const token = generation.current;
    const result = await participantsApi.mutate<ParticipantSettings>(
      classroomId,
      'settings',
      input,
      receipt.current.id,
    );
    if (token !== generation.current) return;
    setBusy(false);
    if (result.ok) {
      setSettings(result.data);
      receipt.current = null;
      setNotice('Рейтинг сохранён');
      onSaved();
    } else setError(result.error.message);
  }
  const weights = settings?.weights ?? equalWeights;
  const total = PARTICIPANT_FACTORS.reduce(
    (sum, key) => sum + (settings?.factors[key] ? weights[key] : 0),
    0,
  );
  return (
    <section className="participant-settings" aria-label="Настройки рейтинга">
      <h3>Рейтинг класса</h3>
      {!settings && !error ? <p role="status">Загружаем настройки…</p> : null}
      {error ? (
        <p role="alert">
          {error}{' '}
          <button type="button" onClick={() => void load()}>
            Обновить
          </button>
        </p>
      ) : null}
      {settings ? (
        <>
          <fieldset className="class-settings-rating" disabled={readOnly || busy}>
            <legend className="sr-only">Факторы рейтинга</legend>
            <div className="class-settings-line">
              <label>
                Период{' '}
                <select
                  aria-label="Период рейтинга"
                  value={settings.periodDays}
                  onChange={(e) =>
                    setSettings({ ...settings, periodDays: Number(e.target.value) as 7 | 30 | 90 })
                  }
                >
                  {[7, 30, 90].map((days) => (
                    <option key={days} value={days}>
                      {days} дней
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="btn-secondary"
                disabled={!PARTICIPANT_FACTORS.some((key) => weights[key] !== 1)}
                onClick={() => setSettings({ ...settings, weights: equalWeights })}
              >
                Равные веса
              </button>
            </div>
            <p>
              Чем больше вес, тем сильнее фактор влияет на балл ученика. Доля пересчитывается сразу.
            </p>
            <div aria-hidden="true" className="class-factor-row class-factor-heading">
              <span>Фактор</span>
              <span>Вес</span>
              <span>Доля</span>
            </div>
            {PARTICIPANT_FACTORS.map((key) => (
              <div className="class-factor-row" key={key}>
                <label>
                  <input
                    type="checkbox"
                    checked={settings.factors[key]}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        factors: { ...settings.factors, [key]: e.target.checked },
                      })
                    }
                  />
                  <span>{FACTOR_LABELS[key]}</span>
                </label>
                <select
                  aria-label={'Вес · ' + FACTOR_LABELS[key]}
                  value={weights[key]}
                  disabled={!settings.factors[key]}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      weights: { ...weights, [key]: Number(e.currentTarget.value) },
                    })
                  }
                >
                  {Array.from({ length: 10 }, (_, i) => (
                    <option key={i + 1} value={i + 1}>
                      {i + 1}
                    </option>
                  ))}
                </select>
                <span className="class-factor-share">
                  {settings.factors[key] && total > 0
                    ? ((weights[key] * 100) / total).toLocaleString('ru-RU', {
                        maximumFractionDigits: 1,
                      }) + '%'
                    : '—'}
                </span>
                <small>{factorSummary(key, settings.periodDays)}</small>
              </div>
            ))}
          </fieldset>
          {total === 0 ? (
            <p role="status">
              Рейтинг выключен. Для доступа по рейтингу нужен хотя бы один фактор.
            </p>
          ) : (
            <p>
              Каждый выбранный фактор даёт от 0 до 100 баллов. Баллы умножаются на веса,
              складываются и делятся на сумму весов ({total}). Пустой фактор даёт 0. При одинаковом
              балле место делится.
            </p>
          )}
          <p>
            Рейтинг класса — среднее баллов учеников, включая нули. Ученики без рейтинга в расчёт не
            входят.
          </p>
          <button
            type="button"
            className="btn-secondary"
            disabled={readOnly || busy}
            onClick={() => void save()}
          >
            {busy ? 'Сохраняем…' : 'Сохранить рейтинг'}
          </button>
          {notice ? <p role="status">{notice}</p> : null}
        </>
      ) : null}
    </section>
  );
}

/** PNG conversion reuses the current bitmap decoding/cropping pipeline. The
 * API independently decodes and re-encodes; this is convenience, not trust. */
async function avatarPng(file: File): Promise<string> {
  const invalid = avatarFileError(file);
  if (invalid) throw new Error(invalid);
  const normalized = await createAvatarDataUrl(file);
  const raw = atob(normalized.slice(normalized.indexOf(',') + 1));
  const bitmap = await createImageBitmap(
    new Blob([Uint8Array.from(raw, (char) => char.charCodeAt(0))], { type: 'image/webp' }),
  );
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 320;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Не удалось подготовить изображение.');
    context.drawImage(bitmap, 0, 0);
    const data = canvas.toDataURL('image/png');
    if (data.length > 293_360)
      throw new Error('После уменьшения аватар больше 220 КБ. Выберите более простое изображение.');
    return data;
  } finally {
    bitmap.close();
  }
}

export function ParticipantMeritsAndAvatars({
  classroomId,
  seatId,
  profile,
  onChanged,
  readOnly = false,
  mutationsDisabled = false,
  accountLearner = false,
  learnerView = false,
}: {
  classroomId: string;
  seatId: string;
  profile: ParticipantProfile;
  onChanged: () => Promise<void>;
  readOnly?: boolean;
  mutationsDisabled?: boolean;
  accountLearner?: boolean;
  learnerView?: boolean;
}): JSX.Element {
  const meritFormId = useId();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [meritDraft, setMeritDraft] = useState<{
    id: string;
    title: string;
    description: string;
  } | null>(null);
  const [meritHistory, setMeritHistory] = useState<{
    offset: number;
    hasMore: boolean;
    items: Array<{
      eventId: number;
      meritId: string;
      title: string;
      granted: boolean;
      at: string;
    }>;
  } | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [avatarTitle, setAvatarTitle] = useState('');
  const [secret, setSecret] = useState(false);
  const [achievement, setAchievement] = useState('');
  type AvatarUploadInput = {
    title: string;
    dataUrl: string;
    secret: boolean;
    meritId: string | null;
    builtinAward: string | null;
  };
  const [uploads, setUploads] = useState<
    Array<{
      name: string;
      suffix: string;
      dataUrl: string;
      id: string;
      attempted?: boolean;
      submitted?: { input: AvatarUploadInput; unlockLabel: string };
    }>
  >([]);
  const uploadSubmitted = uploads.some((file) => file.submitted);
  const uploadControlStyle = {
    minHeight: 44,
    minWidth: 44,
    maxWidth: '100%',
    boxSizing: 'border-box' as const,
  };
  const uploadAtCapacity = profile.avatars.length >= 24;
  const uploadBlocked = uploadAtCapacity && !uploads.some((file) => file.attempted);
  const preparedUploads = uploads.map((file) => ({
    ...file,
    submitted: file.submitted ?? {
      input: {
        title: (avatarTitle.trim() || file.name).slice(0, 55) + file.suffix,
        dataUrl: file.dataUrl,
        secret,
        meritId: secret && achievement.startsWith('custom:') ? achievement.slice(7) : null,
        builtinAward: secret && achievement.startsWith('builtin:') ? achievement.slice(8) : null,
      },
      unlockLabel:
        (achievement.startsWith('custom:')
          ? profile.merits.find((merit) => merit.id === achievement.slice(7))?.title
          : SEAT_AWARDS.find((award) => `builtin:${award.key}` === achievement)?.label) ??
        'Только по выдаче доступа',
    },
  }));
  function cancelUpload(): void {
    setUploads([]);
    setAvatarTitle('');
    setSecret(false);
    setAchievement('');
    setError(null);
  }
  const [choice, setChoice] = useState<string | null>(
    profile.avatars.find((a) => a.selected && a.available)?.id ?? null,
  );
  const receipt = useRef<{ payload: string; id: string } | null>(null);
  const confirmedAvatar = profile.avatars.find((a) => a.selected && a.available)?.id ?? null;
  useEffect(() => {
    setChoice(confirmedAvatar);
  }, [confirmedAvatar, classroomId, seatId]);
  const scope = useRef(0);
  const historyRequest = useRef(0);
  useEffect(() => {
    historyRequest.current++;
    setError(null);
    setBusy(false);
    setTitle('');
    setDescription('');
    setMeritDraft(null);
    setMeritHistory(null);
    setHistoryBusy(false);
    setHistoryError(null);
    setAvatarTitle('');
    setSecret(false);
    setAchievement('');
    setUploads([]);
    receipt.current = null;
    return () => {
      scope.current++;
    };
  }, [classroomId, seatId]);
  const archived = profile.status !== 'active';
  const locked = busy || archived || mutationsDisabled;
  async function mutate(
    action: string,
    input: Record<string, unknown>,
    requestId?: string,
  ): Promise<boolean> {
    const token = scope.current;
    const payload = JSON.stringify({ action, input });
    if (!requestId && receipt.current?.payload !== payload)
      receipt.current = { payload, id: newClientId() };
    const result = await participantsApi.mutate(
      classroomId,
      action,
      input,
      requestId ?? receipt.current!.id,
    );
    if (token !== scope.current) return false;
    if (!result.ok) {
      setError(result.error.message);
      return false;
    }
    receipt.current = null;
    return true;
  }
  async function action(kind: string, input: Record<string, unknown>): Promise<void> {
    const token = scope.current;
    if (locked) return;
    setBusy(true);
    setError(null);
    try {
      if (await mutate(kind, input)) {
        historyRequest.current++;
        setMeritHistory(null);
        setHistoryBusy(false);
        setHistoryError(null);
        await onChanged();
      }
    } finally {
      if (token === scope.current) setBusy(false);
    }
  }
  async function saveMeritEdit(): Promise<void> {
    if (locked || !meritDraft) return;
    const token = scope.current;
    setBusy(true);
    setError(null);
    try {
      const saved = await mutate('merit_update', meritDraft);
      if (token !== scope.current || !saved) return;
      setMeritDraft(null);
      historyRequest.current++;
      setMeritHistory(null);
      setHistoryBusy(false);
      setHistoryError(null);
      await onChanged();
    } finally {
      if (token === scope.current) setBusy(false);
    }
  }
  async function loadMeritHistory(more = false): Promise<void> {
    if (historyBusy || (more && (!meritHistory || !meritHistory.hasMore))) return;
    const token = scope.current;
    const request = ++historyRequest.current;
    const offset = more && meritHistory ? meritHistory.offset + meritHistory.items.length : 0;
    setHistoryBusy(true);
    setHistoryError(null);
    try {
      const result =
        learnerView && !accountLearner
          ? await participantsApi.seatMeritHistory(offset)
          : await participantsApi.meritHistory(classroomId, seatId, offset);
      if (token !== scope.current || request !== historyRequest.current) return;
      if (!result.ok) {
        setHistoryError(result.error.message);
        return;
      }
      setMeritHistory(
        more && meritHistory
          ? { ...result.data, offset: 0, items: [...meritHistory.items, ...result.data.items] }
          : result.data,
      );
    } finally {
      if (token === scope.current && request === historyRequest.current) {
        setHistoryBusy(false);
      }
    }
  }
  async function upload(): Promise<void> {
    if (locked || uploads.length === 0 || uploadBlocked) return;
    setBusy(true);
    setError(null);
    const token = scope.current;
    // Bind the complete batch to its request IDs before the first request. A lost
    // response must retry exactly the same payload, including the unlock rule.
    setUploads(preparedUploads);
    try {
      for (const file of preparedUploads) {
        if (uploadAtCapacity && !file.attempted) break;
        setUploads((current) =>
          current.map((item) => (item.id === file.id ? { ...item, attempted: true } : item)),
        );
        if (!(await mutate('avatar', file.submitted.input, file.id))) break;
        setUploads((current) => current.filter((item) => item.id !== file.id));
      }
      if (token === scope.current) await onChanged();
    } finally {
      if (token === scope.current) setBusy(false);
    }
  }
  return (
    <div className="participant-recognition">
      {error ? <p role="alert">{error}</p> : null}
      {!learnerView && profile.metrics.role === 'helper' ? (
        <p>
          Помощник помогает с организацией занятий в этом классе. Эта роль не даёт доступа к чужим
          работам, оценкам, управлению классом или учительскому API.
        </p>
      ) : null}
      <section>
        <h3>{learnerView ? 'Мои заслуги' : 'Заслуги преподавателя'}</h3>
        {profile.merits.length === 0 ? (
          <p>{learnerView ? 'Здесь появятся твои достижения.' : 'Собственных заслуг пока нет.'}</p>
        ) : null}
        <ul className="participant-merits">
          {profile.merits.map((merit) => (
            <li key={merit.id}>
              <strong>{merit.title}</strong>
              <p>{merit.description}</p>
              {readOnly ? (
                merit.granted ? (
                  <span>Выдана</span>
                ) : null
              ) : (
                <button
                  type="button"
                  disabled={locked}
                  aria-pressed={merit.granted}
                  onClick={() =>
                    void action('merit_grant', { seatId, id: merit.id, granted: !merit.granted })
                  }
                >
                  {merit.granted ? 'Отозвать' : 'Выдать'}
                </button>
              )}
              {!readOnly ? (
                <button
                  type="button"
                  disabled={locked}
                  aria-label={`Редактировать награду: ${merit.title}`}
                  onClick={() =>
                    setMeritDraft({
                      id: merit.id,
                      title: merit.title,
                      description: merit.description,
                    })
                  }
                >
                  Редактировать
                </button>
              ) : null}
              {!readOnly && meritDraft?.id === merit.id ? (
                <form
                  className="participant-merit-edit"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void saveMeritEdit();
                  }}
                >
                  <fieldset disabled={locked}>
                    <legend>Редактирование награды</legend>
                    <label>
                      Название
                      <input
                        required
                        maxLength={60}
                        value={meritDraft.title}
                        onChange={(event) =>
                          setMeritDraft((draft) =>
                            draft ? { ...draft, title: event.target.value } : draft,
                          )
                        }
                      />
                    </label>
                    <label htmlFor={`${meritFormId}-edit-description`}>Описание награды</label>
                    <textarea
                      id={`${meritFormId}-edit-description`}
                      maxLength={240}
                      value={meritDraft.description}
                      onChange={(event) =>
                        setMeritDraft((draft) =>
                          draft ? { ...draft, description: event.target.value } : draft,
                        )
                      }
                    />
                    <button type="submit">Сохранить изменения награды</button>
                    <button type="button" onClick={() => setMeritDraft(null)}>
                      Отменить редактирование
                    </button>
                  </fieldset>
                </form>
              ) : null}
            </li>
          ))}
        </ul>
        {!readOnly ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!locked) {
                setBusy(true);
                setError(null);
                void mutate('merit', { title, description })
                  .then(async (ok) => {
                    if (ok) {
                      setTitle('');
                      setDescription('');
                      await onChanged();
                    }
                  })
                  .finally(() => setBusy(false));
              }
            }}
          >
            <fieldset disabled={locked || profile.merits.length >= 24}>
              <legend>Новая заслуга · до 24 на класс</legend>
              <div className="participant-merit-field">
                <label htmlFor={`${meritFormId}-title`}>Название заслуги</label>
                <input
                  id={`${meritFormId}-title`}
                  required
                  maxLength={60}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>
              <div className="participant-merit-field">
                <label htmlFor={`${meritFormId}-description`}>Описание</label>
                <textarea
                  id={`${meritFormId}-description`}
                  maxLength={240}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
              <button type="submit">Создать заслугу</button>
            </fieldset>
          </form>
        ) : null}
        <section aria-label="История наград">
          <h4>История выдачи и отзыва наград</h4>
          <button
            type="button"
            disabled={historyBusy}
            onClick={() => {
              if (meritHistory) {
                historyRequest.current++;
                setMeritHistory(null);
                setHistoryError(null);
                setHistoryBusy(false);
              } else {
                void loadMeritHistory();
              }
            }}
          >
            {meritHistory ? 'Скрыть историю наград' : 'Показать историю наград'}
          </button>
          {historyBusy ? <p role="status">Загрузка истории наград…</p> : null}
          {historyError ? <p role="alert">{historyError}</p> : null}
          {meritHistory ? (
            <>
              {meritHistory.items.length === 0 ? <p>Выдач и отзывов пока нет.</p> : null}
              <ul className="participant-merit-history">
                {meritHistory.items.map((entry) => (
                  <li key={entry.eventId}>
                    <span>
                      {entry.granted ? 'Выдана' : 'Отозвана'}: {entry.title}
                    </span>{' '}
                    <time dateTime={entry.at}>{new Date(entry.at).toLocaleString('ru-RU')}</time>
                  </li>
                ))}
              </ul>
              {meritHistory.hasMore ? (
                <button
                  type="button"
                  disabled={historyBusy}
                  onClick={() => void loadMeritHistory(true)}
                >
                  Показать ещё записи
                </button>
              ) : null}
            </>
          ) : null}
        </section>
      </section>
      <section>
        <h3>{learnerView ? 'Доступные мне аватары' : 'Аватары класса'}</h3>
        <p>
          {learnerView
            ? 'Выбери аватар для занятий в этом классе.'
            : 'Выбор относится к этому классу и сохраняет личный аватар аккаунта.'}
        </p>
        {profile.avatars.length === 0 ? <p>Аватаров класса пока нет.</p> : null}
        <div className="participant-avatar-grid">
          {profile.avatars.map((avatar) => (
            <div key={avatar.id}>
              <button
                type="button"
                disabled={locked || !avatar.available}
                aria-pressed={choice === avatar.id}
                aria-label={`Выбрать ${avatar.title}`}
                onClick={() => {
                  if (!locked) setChoice(avatar.id);
                }}
              >
                <img src={avatar.url} alt="" width={64} height={64} />
                <span>{avatar.title}</span>
              </button>
              {avatar.secret ? (
                <small>{avatar.available ? 'Секретный · открыт' : 'Секретный · закрыт'}</small>
              ) : null}
              {!readOnly && avatar.secret ? (
                <button
                  type="button"
                  disabled={locked}
                  onClick={() =>
                    void action('avatar_grant', {
                      seatId,
                      id: avatar.id,
                      granted: !avatar.permitted,
                    })
                  }
                >
                  {avatar.permitted
                    ? `Отозвать доступ: ${avatar.title}`
                    : `Разрешить: ${avatar.title}`}
                </button>
              ) : null}
            </div>
          ))}
        </div>
        <div className="participant-actions">
          <button
            type="button"
            disabled={locked}
            onClick={() => {
              if (!locked) setChoice(null);
            }}
          >
            Обычный аватар
          </button>
          <button
            type="button"
            disabled={locked}
            onClick={() => {
              if (locked) return;
              if (readOnly) {
                const token = scope.current;
                setBusy(true);
                setError(null);
                void (
                  accountLearner
                    ? participantsApi.mutate(
                        classroomId,
                        'avatar_choose',
                        { seatId, id: choice },
                        newClientId(),
                      )
                    : participantsApi.seatAvatar(choice, newClientId())
                )
                  .then(async (result) => {
                    if (token !== scope.current) return;
                    if (result.ok) await onChanged();
                    else setError(result.error.message);
                  })
                  .finally(() => {
                    if (token === scope.current) setBusy(false);
                  });
              } else void action('avatar_choose', { seatId, id: choice });
            }}
          >
            Сохранить аватар
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              setChoice(profile.avatars.find((a) => a.selected && a.available)?.id ?? null)
            }
          >
            Отмена выбора
          </button>
        </div>
        {!readOnly ? (
          <fieldset
            disabled={locked || (profile.avatars.length >= 24 && uploads.length === 0)}
            style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 8 }}
          >
            <legend>Загрузить аватары · до 24 на класс</legend>
            <p>
              PNG, JPEG, WebP до 8 МБ исходный файл; 320×320 после уменьшения, до 220 КБ. SVG и HTML
              запрещены.
            </p>
            <label>
              Название аватара
              <input
                maxLength={60}
                style={uploadControlStyle}
                disabled={uploadSubmitted}
                value={avatarTitle}
                onChange={(e) => setAvatarTitle(e.target.value)}
              />
            </label>
            <label style={{ minHeight: 44, alignItems: 'center' }}>
              <input
                type="checkbox"
                style={{ width: 20, height: 20, minWidth: 20, flexShrink: 0 }}
                disabled={uploadSubmitted}
                checked={secret}
                onChange={(e) => setSecret(e.target.checked)}
              />
              Секретный аватар
            </label>
            {secret ? (
              <label>
                Открыть при достижении
                <select
                  style={uploadControlStyle}
                  disabled={uploadSubmitted}
                  value={achievement}
                  onChange={(e) => setAchievement(e.target.value)}
                >
                  <option value="">Только по выдаче доступа</option>
                  {SEAT_AWARDS.map((award) => (
                    <option key={award.key} value={`builtin:${award.key}`}>
                      {award.label}
                    </option>
                  ))}
                  {profile.merits.map((merit) => (
                    <option key={merit.id} value={`custom:${merit.id}`}>
                      {merit.title}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label>
              Файлы аватаров
              <input
                type="file"
                style={{ ...uploadControlStyle, width: '100%' }}
                disabled={uploadSubmitted || profile.avatars.length >= 24}
                accept="image/png,image/jpeg,image/webp"
                multiple
                onChange={(event) => {
                  if (locked) return;
                  const files = [...(event.target.files ?? [])];
                  event.target.value = '';
                  setError(null);
                  if (files.length + profile.avatars.length > 24) {
                    setError('В классе разрешено до 24 аватаров.');
                    return;
                  }
                  setBusy(true);
                  const token = scope.current;
                  void Promise.all(
                    files.map(async (file, i) => ({
                      name: file.name.replace(/\.[^.]+$/, ''),
                      suffix: files.length > 1 ? ` ${i + 1}` : '',
                      dataUrl: await avatarPng(file),
                      id: newClientId(),
                    })),
                  )
                    .then((files) => {
                      if (token === scope.current) setUploads(files);
                    })
                    .catch((problem: unknown) => {
                      if (token === scope.current)
                        setError(
                          problem instanceof Error
                            ? problem.message
                            : 'Не удалось подготовить аватар.',
                        );
                    })
                    .finally(() => {
                      if (token === scope.current) setBusy(false);
                    });
                }}
              />
            </label>
            {uploads.length > 0 ? (
              <>
                <div className="participant-avatar-grid">
                  {preparedUploads.map((file) => (
                    <div key={file.id}>
                      <img
                        src={file.dataUrl}
                        alt={file.submitted.input.title}
                        width={64}
                        height={64}
                      />
                      <p>{file.submitted.input.title}</p>
                      <small>
                        {file.submitted.input.secret
                          ? `Секретный · ${file.submitted.unlockLabel}`
                          : 'Доступен всем ученикам класса'}
                      </small>
                    </div>
                  ))}
                </div>
                {uploadSubmitted ? (
                  <p role="status">
                    Параметры отправлены. Повтор загрузки сохранит те же названия и условия доступа.
                    Отмена уберёт очередь, но уже сохранённые аватары останутся в классе.
                  </p>
                ) : null}
                {uploadAtCapacity ? (
                  <p role="status">
                    В классе уже 24 аватара. Можно повторить только ранее отправленные файлы.
                    Остальные файлы остаются в очереди; её можно отменить.
                  </p>
                ) : null}
                <button
                  type="button"
                  style={uploadControlStyle}
                  disabled={uploadBlocked}
                  onClick={() => void upload()}
                >
                  Загрузить {uploads.length}
                </button>
                <button type="button" style={uploadControlStyle} onClick={cancelUpload}>
                  Отмена загрузки
                </button>
              </>
            ) : null}
          </fieldset>
        ) : null}
      </section>
    </div>
  );
}

/** Preserve the complete authorized comment, but avoid a wall of text in the history list. */
function ParticipantHistoryNote({ text }: { text: string }): JSX.Element {
  const characters = Array.from(text);
  if (characters.length <= 140) return <p>{text}</p>;
  return (
    <details className="participant-history-note">
      <summary>
        <span className="participant-history-note-preview">
          {characters.slice(0, 72).join('').trimEnd()}…
        </span>
        <span className="participant-history-note-action">Весь текст</span>
      </summary>
      <p>{text}</p>
    </details>
  );
}

type ProfileResult = ParticipantGrades['results'][number];

/** Strict ISO publication instant, with PostgreSQL's full microsecond precision. */
function profilePublicationTime(value: string): readonly [number, number] | null {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|([+-])(\d{2}):?(\d{2}))$/.exec(
      value,
    );
  if (!match || match[0] !== value) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offsetHour = Number(match[10] ?? 0);
  const offsetMinute = Number(match[11] ?? 0);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > days[month - 1]! ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHour > 23 ||
    offsetMinute > 59
  )
    return null;
  // Set the year explicitly: Date.UTC treats years 00..99 as 1900..1999.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  const offset = (offsetHour * 60 + offsetMinute) * (match[9] === '-' ? -1 : 1);
  return [date.getTime() - offset * 60_000, Number((match[7] ?? '').padEnd(6, '0'))];
}

/** Reconcile copies of the server projection, never synthesize grade fields. */
function latestProfileResults(items: readonly ProfileResult[]): ProfileResult[] | null {
  const groups = new Map<string, ProfileResult[]>();
  const times = new Map<string, readonly [number, number]>();
  for (const item of items) {
    const time = profilePublicationTime(item.published_at);
    if (!time) return null;
    times.set(item.published_at, time);
    const group = groups.get(item.assignment_id) ?? [];
    group.push(item);
    groups.set(item.assignment_id, group);
  }
  const compareTime = (a: ProfileResult, b: ProfileResult): number => {
    const left = times.get(a.published_at)!;
    const right = times.get(b.published_at)!;
    return left[0] - right[0] || left[1] - right[1];
  };
  const payload = (r: ProfileResult) =>
    JSON.stringify([r.assignment_title, r.raw_points, r.max_points, r.display_grade, r.feedback]);
  const selected: ProfileResult[] = [];
  for (const group of groups.values()) {
    group.sort(
      (a, b) =>
        compareTime(a, b) ||
        (a.published_at < b.published_at ? -1 : a.published_at > b.published_at ? 1 : 0),
    );
    const latest = group[group.length - 1]!;
    // Equal instants with identical fields coalesce using a stable timestamp
    // spelling. Conflicting fields have no authoritative ordering (no revision
    // in this projection): fail closed and let explicit retry reread the pages.
    if (group.some((r) => compareTime(r, latest) === 0 && payload(r) !== payload(latest)))
      return null;
    selected.push(latest);
  }
  return selected;
}

export function ParticipantGradeHistory({
  classroomId,
  seatId,
  seatSession = false,
  compact: preferCompact = false,
  variant = 'default',
}: {
  classroomId: string;
  seatId: string;
  seatSession?: boolean;
  compact?: boolean;
  variant?: 'default' | 'teacherProfile';
}): JSX.Element {
  const teacherProfile = variant === 'teacherProfile';
  const [detailedView, setDetailedView] = useState(false);
  const canSwitchView = teacherProfile && preferCompact;
  const compact = preferCompact && !detailedView;
  const gradeRail = useRef<HTMLUListElement>(null);
  const time = useSchoolTime();
  const historyTime = useMemo(
    () =>
      new Intl.DateTimeFormat('ru-RU', {
        timeZone: time.timeZone,
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }),
    [time.timeZone],
  );
  const momentLabel = (value: string) => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : historyTime.format(date);
  };
  // A lesson date is a calendar day, not an instant in the school time zone.
  const lessonDateLabel = (value: string) => value.split('-').reverse().join('.');
  const [data, setData] = useState<ParticipantGrades | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<ParticipantManualHistory | null>(null);
  const [historyColumn, setHistoryColumn] = useState<string | null>(null);
  const [resultHistory, setResultHistory] = useState<ParticipantResultHistory | null>(null);
  const [historyAssignment, setHistoryAssignment] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  const generation = useRef(0);
  const gradeGeneration = useRef(0);
  const historyGeneration = useRef(0);
  const identity = `${classroomId}:${seatId}:${seatSession}`;
  const currentIdentity = useRef(identity);
  currentIdentity.current = identity;
  const [loadedIdentity, setLoadedIdentity] = useState(identity);
  const currentData = useRef(data);
  currentData.current = data;
  const paging = useRef(false);
  const loggedOut = useRef(false);
  const pages = useRef({ journal: [0], results: [0] });
  type GradeStream = 'refresh' | 'journal' | 'results';
  const failedPage = useRef<{ offset: number; resultOffset: number; stream: GradeStream } | null>(
    null,
  );
  function historyError(message: string, status: number): void {
    setError(message);
    if ([401, 403, 404].includes(status)) {
      paging.current = false;
      currentData.current = null;
      pages.current = { journal: [0], results: [0] };
      failedPage.current = { offset: 0, resultOffset: 0, stream: 'refresh' };
      generation.current++;
      gradeGeneration.current++;
      historyGeneration.current++;
      setData(null);
      setHistory(null);
      setResultHistory(null);
      setLoading(false);
      setHistoryLoading(false);
    }
  }
  async function showResultHistory(assignmentId: string, offset = 0): Promise<void> {
    const scope = generation.current;
    const token = ++historyGeneration.current;
    if (!offset) setResultHistory(null);
    setError(null);
    setHistory(null);
    setHistoryAssignment(assignmentId);
    setHistoryLoading(true);
    const r = seatSession
      ? await participantsApi.seatResultHistory(assignmentId, offset)
      : await participantsApi.resultHistory(classroomId, seatId, assignmentId, offset);
    if (scope !== generation.current || token !== historyGeneration.current) return;
    setHistoryLoading(false);
    if (r.ok)
      setResultHistory((old) =>
        offset && old ? { ...r.data, items: [...old.items, ...r.data.items] } : r.data,
      );
    else historyError(r.error.message, r.status);
  }
  async function showManualHistory(columnId: string, beforeRevision?: number): Promise<void> {
    const scope = generation.current;
    const token = ++historyGeneration.current;
    if (!beforeRevision) setHistory(null);
    setError(null);
    setResultHistory(null);
    setHistoryColumn(columnId);
    setHistoryLoading(true);
    const r = seatSession
      ? await participantsApi.seatHistory(columnId, beforeRevision)
      : await participantsApi.history(classroomId, seatId, columnId, beforeRevision);
    if (scope !== generation.current || token !== historyGeneration.current) return;
    setHistoryLoading(false);
    if (r.ok)
      setHistory((old) =>
        beforeRevision && old ? { ...r.data, items: [...old.items, ...r.data.items] } : r.data,
      );
    else historyError(r.error.message, r.status);
  }
  const load = useCallback(
    async (offset = 0, resultOffset = 0, stream: GradeStream = 'refresh') => {
      if (teacherProfile && (paging.current || loggedOut.current)) return;
      const token = ++gradeGeneration.current;
      setError(null);
      setLoading(true);
      if (teacherProfile) {
        paging.current = true;
        // Refresh only the explicitly loaded pages, never chase next cursors.
        // SQL 0209 projects only the journal page at offset, not every changed
        // column. A results click refreshes the other already loaded journal
        // pages once each. These companions update loaded IDs only; neither
        // their columns/cursors nor their result pages expand the loaded set.
        const requests =
          stream === 'refresh'
            ? Array.from(
                { length: Math.max(pages.current.journal.length, pages.current.results.length) },
                (_, i) => ({
                  offset: pages.current.journal[i] ?? 0,
                  resultOffset: pages.current.results[i] ?? 0,
                  journal: i < pages.current.journal.length,
                  results: i < pages.current.results.length,
                }),
              )
            : [
                {
                  offset,
                  resultOffset,
                  journal: stream === 'journal',
                  results: stream === 'results',
                },
                ...(stream === 'results'
                  ? pages.current.journal
                      .filter((loadedOffset) => loadedOffset !== offset)
                      .map((loadedOffset) => ({
                        offset: loadedOffset,
                        resultOffset,
                        journal: false,
                        results: false,
                      }))
                  : []),
              ];
        let merged = stream === 'refresh' ? null : currentData.current;
        const unique = <T,>(items: readonly T[], key: (item: T) => string): T[] => [
          ...new Map(items.map((item) => [key(item), item])).values(),
        ];
        for (const request of requests) {
          const result = await participantsApi.grades(
            classroomId,
            seatId,
            request.offset,
            request.resultOffset,
          );
          if (
            token !== gradeGeneration.current ||
            identity !== currentIdentity.current ||
            loggedOut.current
          )
            return;
          if (!result.ok) {
            paging.current = false;
            setLoading(false);
            // This response belongs to the current identity, even when its first
            // read failed. Expose its error/retry without revealing the old seat.
            setLoadedIdentity(identity);
            failedPage.current = { offset, resultOffset, stream };
            historyError(result.error.message, result.status);
            return;
          }
          const incoming = result.data;
          const previous: ParticipantGrades | null = merged;
          const journalColumns = request.journal
            ? unique(
                [...(previous?.journal.columns ?? []), ...incoming.journal.columns],
                (c) => c.id,
              )
            : previous!.journal.columns;
          const loadedColumns = new Set(journalColumns.map((c) => c.id));
          const journalGrades = [
            ...new Map(
              [
                ...(previous?.journal.grades ?? []),
                ...(currentData.current?.journal.grades ?? []),
                ...incoming.journal.grades,
              ]
                .filter((g) => loadedColumns.has(g.columnId))
                .sort(
                  (a, b) =>
                    a.revision - b.revision ||
                    Date.parse(a.publishedAt) - Date.parse(b.publishedAt) ||
                    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
                )
                .map((grade) => [grade.columnId, grade] as const),
            ).values(),
          ];
          const incomingIds = new Set(incoming.results.map((r) => r.assignment_id));
          const results = request.results
            ? latestProfileResults([
                ...(previous?.results ?? []),
                // A stale focus page cannot roll back a newer loaded projection.
                // Retain only IDs seen on the explicitly refreshed result pages.
                ...(currentData.current?.results.filter((r) => incomingIds.has(r.assignment_id)) ??
                  []),
                ...incoming.results,
              ])
            : previous!.results;
          if (results === null) {
            currentData.current = null;
            setData(null);
            historyGeneration.current++;
            setHistory(null);
            setResultHistory(null);
            setHistoryLoading(false);
            failedPage.current = { offset: 0, resultOffset: 0, stream: 'refresh' };
            paging.current = false;
            setLoading(false);
            setLoadedIdentity(identity);
            setError('Не удалось определить актуальный результат. Повторите загрузку оценок.');
            return;
          }
          merged = {
            journal: {
              ...(request.journal ? incoming.journal : previous!.journal),
              columns: journalColumns,
              // Immutable IDs identify revisions; columnId identifies the one
              // current grade, including null. Companions cannot add columns.
              grades: journalGrades,
            },
            resultOffset: request.results ? incoming.resultOffset : previous!.resultOffset,
            nextResultOffset: request.results
              ? incoming.nextResultOffset
              : previous!.nextResultOffset,
            results,
          };
        }
        if (stream === 'journal')
          pages.current.journal = [...new Set([...pages.current.journal, offset])];
        if (stream === 'results')
          pages.current.results = [...new Set([...pages.current.results, resultOffset])];
        failedPage.current = null;
        currentData.current = merged;
        setData(merged);
        setLoadedIdentity(identity);
        paging.current = false;
        setLoading(false);
        return;
      }
      const result = seatSession
        ? await participantsApi.seatGrades(offset, resultOffset)
        : await participantsApi.grades(classroomId, seatId, offset, resultOffset);
      if (token !== gradeGeneration.current || identity !== currentIdentity.current) return;
      setLoading(false);
      setLoadedIdentity(identity);
      if (result.ok)
        setData((old) =>
          (offset || resultOffset) && old
            ? {
                ...result.data,
                journal: {
                  ...result.data.journal,
                  columns: [...old.journal.columns, ...result.data.journal.columns].filter(
                    (c, i, all) => all.findIndex((other) => other.id === c.id) === i,
                  ),
                  grades: [...old.journal.grades, ...result.data.journal.grades].filter(
                    (g, i, all) => all.findIndex((other) => other.id === g.id) === i,
                  ),
                },
                results: [...old.results, ...result.data.results].filter(
                  (r, i, all) =>
                    all.findIndex((other) => other.assignment_id === r.assignment_id) === i,
                ),
              }
            : result.data,
        );
      else {
        generation.current++;
        historyGeneration.current++;
        setData(null);
        setHistory(null);
        setResultHistory(null);
        setHistoryLoading(false);
        setError(result.error.message);
      }
    },
    [classroomId, seatId, seatSession, identity, teacherProfile],
  );
  useEffect(() => {
    pages.current = { journal: [0], results: [0] };
    currentData.current = null;
    paging.current = false;
    loggedOut.current = false;
    failedPage.current = null;
    setData(null);
    setHistory(null);
    setResultHistory(null);
    setHistoryLoading(false);
    void load();
    const refresh = () => {
      void load();
    };
    window.addEventListener('focus', refresh);
    const unsubscribe = onSessionLoggedOut(() => {
      loggedOut.current = true;
      paging.current = false;
      currentData.current = null;
      generation.current++;
      gradeGeneration.current++;
      historyGeneration.current++;
      setData(null);
      setHistory(null);
      setResultHistory(null);
      setHistoryLoading(false);
      setLoading(false);
      setError('Войдите, чтобы открыть оценки.');
    });
    return () => {
      generation.current++;
      gradeGeneration.current++;
      historyGeneration.current++;
      window.removeEventListener('focus', refresh);
      unsubscribe();
    };
  }, [load]);
  if (loadedIdentity !== identity) return <p role="status">Загружаем оценки…</p>;
  const dates = new Map(data?.journal.columns.map((column) => [column.id, column.date]) ?? []);
  const sortedGrades = [...(data?.journal.grades ?? [])].sort(
    (left, right) =>
      (dates.get(right.columnId) ?? '').localeCompare(dates.get(left.columnId) ?? '') ||
      Date.parse(right.publishedAt) - Date.parse(left.publishedAt) ||
      left.id.localeCompare(right.id),
  );
  const displayedGrades = teacherProfile
    ? sortedGrades
    : compact
      ? [...(data?.journal.grades ?? [])]
          .sort(
            (left, right) =>
              (dates.get(right.columnId) ?? '').localeCompare(dates.get(left.columnId) ?? '') ||
              right.publishedAt.localeCompare(left.publishedAt) ||
              left.id.localeCompare(right.id),
          )
          .slice(0, 3)
      : (data?.journal.grades ?? []);
  const gradeViewHeading = (
    <header className="teacher-profile-grade-heading">
      <h2>{compact ? 'Оценки этого класса' : 'Оценки'}</h2>
      <button type="button" onClick={() => setDetailedView((value) => !value)}>
        {compact ? 'Подробнее' : 'Компактно'}
      </button>
    </header>
  );
  if (teacherProfile && compact) {
    // Presentation only: keep both independently paged streams and their current
    // server-selected revisions. No additional reads or inferred total count.
    const tokens = [
      ...displayedGrades.map((grade) => {
        const column = data?.journal.columns.find((entry) => entry.id === grade.columnId);
        return {
          key: `journal:${grade.id}`,
          source: 'journal',
          date: column?.date ?? grade.publishedAt,
          dateLabel: column?.date ? lessonDateLabel(column.date) : momentLabel(grade.publishedAt),
          title: column?.category ?? 'Ручная оценка',
          value: journalRevisionLabel(column?.preset, grade.value),
          grade: <GradeMark preset={column?.preset} value={grade.value} />,
          detail: grade.authorName,
        };
      }),
      ...(data?.results ?? []).map((result) => ({
        key: `result:${result.assignment_id}`,
        source: 'results',
        date: result.published_at,
        dateLabel: momentLabel(result.published_at),
        title: result.assignment_title,
        grade: null,
        value:
          result.display_grade ??
          (result.raw_points === null
            ? 'Без балла'
            : `${result.raw_points} / ${result.max_points}`),
        detail: result.feedback,
      })),
    ].sort((a, b) => Date.parse(b.date) - Date.parse(a.date) || a.key.localeCompare(b.key));
    const move = (direction: number) => {
      const rail = gradeRail.current;
      rail?.scrollBy({ left: direction * rail.clientWidth, behavior: 'smooth' });
    };
    return (
      <section className="participant-grades teacher-profile-grades" aria-label="Оценки">
        {gradeViewHeading}
        {error ? (
          <p role="alert">
            {error}{' '}
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                const failed = failedPage.current;
                void load(
                  failed?.offset ?? 0,
                  failed?.resultOffset ?? 0,
                  failed?.stream ?? 'refresh',
                );
              }}
            >
              Повторить
            </button>
          </p>
        ) : null}
        {loading ? <p role="status">Загружаем оценки…</p> : null}
        {tokens.length > 0 ? (
          <div className="teacher-profile-grade-strip">
            <button type="button" aria-label="Предыдущие оценки" onClick={() => move(-1)}>
              ←
            </button>
            <ul
              ref={gradeRail}
              className="participant-grade-list"
              aria-label="Оценки текущего класса"
              tabIndex={0}
              onKeyDown={(event) => {
                const rail = event.currentTarget;
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                event.preventDefault();
                rail.scrollTo({
                  left:
                    event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? rail.scrollWidth
                        : rail.scrollLeft +
                          (event.key === 'ArrowRight' ? 1 : -1) * rail.clientWidth,
                });
              }}
            >
              {tokens.map((token) => (
                <li
                  key={token.key}
                  className="participant-grade-row"
                  data-grade-source={token.source}
                  title={`${token.source === 'journal' ? 'Ручная оценка' : 'Задание'} · ${token.title} · ${token.dateLabel} · ${token.value}${token.detail ? ` · ${token.detail}` : ''}`}
                >
                  <div className="participant-grade-context">
                    <span>{token.title}</span>
                    <time dateTime={token.date}>{token.dateLabel}</time>
                  </div>
                  <strong className="participant-grade-value">{token.grade ?? token.value}</strong>
                </li>
              ))}
            </ul>
            <button type="button" aria-label="Следующие оценки" onClick={() => move(1)}>
              →
            </button>
          </div>
        ) : data ? (
          <p>Оценок пока нет.</p>
        ) : null}
        {data?.journal.nextOffset != null || data?.nextResultOffset != null ? (
          <div className="teacher-profile-grade-paging">
            {data.journal.nextOffset != null ? (
              <button
                type="button"
                disabled={loading}
                aria-label="Ещё ручные оценки"
                onClick={() => void load(data.journal.nextOffset!, data.resultOffset, 'journal')}
              >
                Ещё ручные
              </button>
            ) : null}
            {data.nextResultOffset != null ? (
              <button
                type="button"
                disabled={loading}
                aria-label="Ещё результаты"
                onClick={() => void load(data.journal.offset, data.nextResultOffset!, 'results')}
              >
                Ещё задания
              </button>
            ) : null}
          </div>
        ) : null}
      </section>
    );
  }
  return (
    <section
      className={`participant-grades${compact ? ' participant-grade-summary' : ''}`}
      aria-label={teacherProfile ? 'Оценки' : compact ? 'Последние оценки' : 'Оценки и история'}
    >
      {canSwitchView ? (
        gradeViewHeading
      ) : (
        <h2>{teacherProfile ? 'Оценки' : compact ? 'Последние оценки' : 'Оценки и история'}</h2>
      )}
      {error ? (
        <p role="alert">
          {error}
          <button
            type="button"
            className="btn-secondary"
            disabled={teacherProfile && loading}
            onClick={() => {
              const failed = teacherProfile ? failedPage.current : null;
              void load(
                failed?.offset ?? 0,
                failed?.resultOffset ?? 0,
                failed?.stream ?? 'refresh',
              );
            }}
          >
            Повторить
          </button>
        </p>
      ) : null}
      {loading ? <p role="status">Загружаем оценки…</p> : null}
      {data ? (
        <>
          <ul
            className="participant-grade-list"
            aria-label={teacherProfile ? 'Ручные оценки' : undefined}
          >
            {displayedGrades.map((grade) => {
              const column = data.journal.columns.find((c) => c.id === grade.columnId);
              return (
                <li
                  key={grade.id}
                  className="participant-grade-row"
                  data-grade-source={teacherProfile ? 'journal' : undefined}
                >
                  <div className="participant-grade-context">
                    {column?.date ? (
                      <time dateTime={column.date}>{lessonDateLabel(column.date)}</time>
                    ) : null}
                    <span>{column?.category}</span>
                  </div>
                  <strong className="participant-grade-value">
                    <GradeMark preset={column?.preset} value={grade.value} />
                  </strong>
                  <small className="participant-grade-author">{grade.authorName}</small>
                  {!teacherProfile && !compact ? (
                    <button
                      type="button"
                      className="btn-secondary"
                      disabled={historyLoading}
                      onClick={() => void showManualHistory(grade.columnId)}
                    >
                      История
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <ul
            className="participant-grade-list"
            aria-label={teacherProfile ? 'Результаты заданий' : undefined}
          >
            {(teacherProfile
              ? [...data.results].sort(
                  (a, b) =>
                    Date.parse(b.published_at) - Date.parse(a.published_at) ||
                    a.assignment_id.localeCompare(b.assignment_id),
                )
              : compact
                ? data.results.slice(0, 3)
                : data.results
            ).map((result) => (
              <li
                key={result.assignment_id}
                className="participant-grade-row"
                data-grade-source={teacherProfile ? 'results' : undefined}
              >
                <div className="participant-grade-context">
                  <time dateTime={result.published_at}>{momentLabel(result.published_at)}</time>
                  <span>{result.assignment_title}</span>
                </div>
                <strong className="participant-grade-value">
                  {result.display_grade ??
                    (result.raw_points === null
                      ? 'Без балла'
                      : `${result.raw_points} / ${result.max_points}`)}
                </strong>
                {result.feedback && (!teacherProfile || !compact) ? (
                  <p className="participant-grade-feedback">{result.feedback}</p>
                ) : null}
                {!teacherProfile && !compact ? (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={historyLoading}
                    onClick={() => void showResultHistory(result.assignment_id)}
                  >
                    История результата
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
          {data.journal.grades.length + data.results.length === 0 ? <p>Оценок пока нет.</p> : null}
        </>
      ) : null}
      {(!compact || teacherProfile) && data?.journal.nextOffset != null ? (
        <button
          type="button"
          className="btn-secondary"
          disabled={loading || historyLoading}
          onClick={() => void load(data.journal.nextOffset!, data.resultOffset, 'journal')}
        >
          Ещё ручные оценки
        </button>
      ) : null}
      {(!compact || teacherProfile) && data?.nextResultOffset != null ? (
        <button
          type="button"
          className="btn-secondary"
          disabled={loading || historyLoading}
          onClick={() => void load(data.journal.offset, data.nextResultOffset!, 'results')}
        >
          Ещё результаты
        </button>
      ) : null}
      {!teacherProfile && history ? (
        <div className="participant-history">
          <h3>История ручной оценки</h3>
          <ol>
            {history.items.map((grade) => (
              <li key={grade.id} className="participant-history-row">
                <div className="participant-history-heading">
                  <span>Версия {grade.revision}: </span>
                  <strong>
                    <GradeMark
                      preset={
                        history.preset ??
                        data?.journal.columns.find((column) => column.id === historyColumn)?.preset
                      }
                      value={grade.value}
                    />
                  </strong>
                </div>
                <div className="participant-history-meta">
                  <span>{grade.authorName}</span>
                  <time dateTime={grade.publishedAt}>{momentLabel(grade.publishedAt)}</time>
                </div>
                {grade.reason ? <ParticipantHistoryNote text={grade.reason} /> : null}
              </li>
            ))}
          </ol>
          {history.nextBeforeRevision !== null && historyColumn ? (
            <button
              type="button"
              className="btn-secondary"
              disabled={historyLoading}
              onClick={() => void showManualHistory(historyColumn, history.nextBeforeRevision!)}
            >
              Ещё история
            </button>
          ) : null}
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              historyGeneration.current++;
              setHistoryLoading(false);
              setHistory(null);
            }}
          >
            Закрыть историю
          </button>
        </div>
      ) : null}
      {!teacherProfile && historyLoading ? <p role="status">Загружаем историю…</p> : null}
      {!teacherProfile && resultHistory ? (
        <div className="participant-history">
          <h3>История результата</h3>
          <ol>
            {resultHistory.items.map((r) => (
              <li key={r.id} className="participant-history-row">
                <div className="participant-history-heading">
                  <span>
                    Попытка {r.attempt_number}, версия {r.revision}:{' '}
                  </span>
                  <strong>
                    {r.raw_points === null ? 'Без балла' : `${r.raw_points} / ${r.max_points}`}
                  </strong>
                </div>
                <div className="participant-history-meta">
                  <span>{r.author}</span>
                  <time dateTime={r.published_at}>{momentLabel(r.published_at)}</time>
                </div>
                {r.reason ? <ParticipantHistoryNote text={r.reason} /> : null}
                {r.feedback ? <ParticipantHistoryNote text={r.feedback} /> : null}
              </li>
            ))}
          </ol>
          {resultHistory.hasMore && historyAssignment ? (
            <button
              type="button"
              className="btn-secondary"
              disabled={historyLoading}
              onClick={() => void showResultHistory(historyAssignment, resultHistory.offset + 30)}
            >
              Ещё история
            </button>
          ) : null}
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              historyGeneration.current++;
              setHistoryLoading(false);
              setResultHistory(null);
            }}
          >
            Закрыть историю
          </button>
        </div>
      ) : null}
    </section>
  );
}

/** Coordinator hook: SeatResults / student home can include this component.
 * The endpoint uses only the Seat cookie and exposes no classmates' data. */
export function StudentParticipantSummary({
  accountSeat,
}: {
  accountSeat?: { classroomId: string; seatId: string };
}): JSX.Element {
  const [profile, setProfile] = useState<ParticipantProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const accountClassId = accountSeat?.classroomId;
  const accountSeatId = accountSeat?.seatId;
  const identity = `${accountClassId ?? 'seat'}:${accountSeatId ?? 'self'}`;
  const currentIdentity = useRef(identity);
  currentIdentity.current = identity;
  const [loadedIdentity, setLoadedIdentity] = useState(identity);
  const load = useCallback(async () => {
    const token = ++generation.current;
    setError(null);
    const r =
      accountClassId && accountSeatId
        ? await participantsApi.profile(accountClassId, accountSeatId)
        : await participantsApi.seatProfile();
    if (token !== generation.current || currentIdentity.current !== identity) return;
    setLoadedIdentity(identity);
    if (r.ok) setProfile(r.data);
    else {
      setProfile(null);
      setError(r.error.message);
    }
  }, [accountClassId, accountSeatId, identity]);
  useEffect(() => {
    setProfile(null);
    void load();
    const refresh = () => {
      void load();
    };
    window.addEventListener('focus', refresh);
    const unsubscribe = onSessionLoggedOut(() => {
      generation.current++;
      setProfile(null);
      setError('Войдите, чтобы открыть профиль.');
    });
    return () => {
      generation.current++;
      window.removeEventListener('focus', refresh);
      unsubscribe();
    };
  }, [load]);
  return (
    <section className="student-participant-summary" aria-label="Мои показатели">
      {error ? (
        <p role="alert">
          {error}{' '}
          <button type="button" onClick={() => void load()}>
            Повторить
          </button>
        </p>
      ) : null}
      {!profile && !error ? <p role="status">Загружаем показатели…</p> : null}
      {profile && loadedIdentity === identity ? (
        <Fragment key={`${identity}:${profile.metrics.seatId}`}>
          <p>
            Всего работ: <strong>{profile.metrics.totalWorks}</strong> · в архиве{' '}
            {profile.metrics.archivedWorks}
          </p>
          <ParticipantRating metrics={profile.metrics} settings={profile.settings} />
          <SeatAwardRow keys={profile.builtinAwards.map((award) => award.awardKey)} />
          {profile.metrics.role === 'helper' ? (
            <section className="participant-helper-classes" aria-label="Мои классы помощника">
              <h2>Мои классы помощника</h2>
              {(profile.helperClasses ?? []).length ? (
                <ul>
                  {profile.helperClasses.map((entry) => (
                    <li key={entry.id}>{entry.title} · Помощник</li>
                  ))}
                </ul>
              ) : (
                <p>Сейчас нет действующих классов помощника.</p>
              )}
            </section>
          ) : (
            <ParticipantGradeHistory
              key={`${accountClassId}:${profile.metrics.seatId}:summary`}
              classroomId={accountClassId ?? ''}
              seatId={profile.metrics.seatId}
              seatSession={!accountSeat}
              compact
            />
          )}
          <details>
            <summary>Оценки и история</summary>
            <ParticipantGradeHistory
              key={`${accountClassId}:${profile.metrics.seatId}:history`}
              classroomId={accountClassId ?? ''}
              seatId={profile.metrics.seatId}
              seatSession={!accountSeat}
            />
          </details>
          <details>
            <summary>Задания</summary>
            <ParticipantAssignmentsList
              key={`${accountClassId}:${profile.metrics.seatId}:assignments`}
              classroomId={accountClassId ?? ''}
              seatId={profile.metrics.seatId}
              seatSession={!accountSeat}
              learner
              readOnly={profile.status !== 'active'}
            />
          </details>
          <ParticipantMeritsAndAvatars
            classroomId={accountSeat?.classroomId ?? ''}
            seatId={profile.metrics.seatId}
            profile={profile}
            onChanged={load}
            readOnly
            learnerView
            accountLearner={Boolean(accountSeat)}
          />
        </Fragment>
      ) : null}
    </section>
  );
}

export function ClassroomStaffProfile({
  classroomId,
  accountId,
  onClose,
}: {
  classroomId: string;
  accountId: string;
  onClose: () => void;
}): JSX.Element {
  const [data, setData] = useState<ParticipantStaff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setData(null);
    setError(null);
    void participantsApi.staff(classroomId, accountId).then((r) => {
      if (!active) return;
      if (r.ok) setData(r.data);
      else setError(r.error.message);
    });
    return () => {
      active = false;
    };
  }, [classroomId, accountId, retry]);
  return (
    <section className="participant-staff-profile">
      <button type="button" onClick={onClose}>
        К преподавателям
      </button>
      {error ? (
        <p role="alert">
          {error}{' '}
          <button type="button" onClick={() => setRetry((n) => n + 1)}>
            Повторить
          </button>
        </p>
      ) : !data ? (
        <p role="status">Загружаем профиль…</p>
      ) : (
        <>
          <header>
            {data.avatarUrl ? (
              <ClassAvatar id={accountId} kind="teachers">
                <img src={data.avatarUrl} alt="" width={64} height={64} />
              </ClassAvatar>
            ) : null}
            <h2>{data.name}</h2>
          </header>
          <p>Действующие роли в классах, доступных вам обоим.</p>
          <ul>
            {data.classes.map((c) => (
              <li key={`${c.id}:${c.role}`}>
                {c.title} ·{' '}
                {c.role === 'owner'
                  ? 'Основной преподаватель'
                  : c.role === 'co_teacher'
                    ? 'Коллега-преподаватель'
                    : c.role === 'school_admin'
                      ? 'Менеджер организации'
                      : 'Владелец организации'}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export function ClassroomParticipantManagers({
  classroomId,
  onOpen,
}: {
  classroomId: string;
  onOpen: (accountId: string) => void;
}): JSX.Element {
  const [items, setItems] = useState<Array<{
    accountId: string;
    name: string;
    role: string;
  }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setItems(null);
    setError(null);
    void participantsApi.managers(classroomId).then((r) => {
      if (!active) return;
      if (r.ok) setItems(r.data);
      else setError(r.error.message);
    });
    return () => {
      active = false;
    };
  }, [classroomId, retry]);
  return (
    <section aria-label="Действующие менеджеры">
      <h3>Менеджеры организации</h3>
      {error ? (
        <p role="alert">
          {error}{' '}
          <button type="button" onClick={() => setRetry((n) => n + 1)}>
            Повторить
          </button>
        </p>
      ) : null}
      {!items && !error ? <p role="status">Загружаем действующие роли…</p> : null}
      {items?.length === 0 ? <p>В этом классе нет действующих менеджеров организации.</p> : null}
      {items ? (
        <ul>
          {items.map((person) => (
            <li key={person.accountId}>
              <button
                type="button"
                className="participant-staff-name"
                onClick={() => onOpen(person.accountId)}
              >
                {person.name}
              </button>{' '}
              · {person.role === 'owner' ? 'Владелец организации' : 'Менеджер организации'}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
