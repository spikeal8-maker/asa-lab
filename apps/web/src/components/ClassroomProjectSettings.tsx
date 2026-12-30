import { useEffect, useId, useRef, useState } from 'react';
import { call } from '../api-call';
import { useClassroomActionFeedback } from './ClassroomActionFeedback';
import './classroom-games-settings.css';
type Override = 'inherit' | 'allow' | 'deny';
const labels = {
  publish: 'Публикация проектов',
  download: 'Скачивание проектов',
  comments: 'Комментарии под публикациями',
};
type Minimum = 'downloadMinRating' | 'commentsMinRating';
interface Policy {
  publish: boolean;
  download: boolean;
  comments?: boolean;
  downloadMinRating?: number | null;
  commentsMinRating?: number | null;
  version: number;
  publishOverride?: Override;
  downloadOverride?: Override;
  commentsOverride?: Override;
}
export function ClassroomProjectSettings({
  classroomId,
  seatId,
  readOnly = false,
  standardAccess,
  onDirtyChange,
}: {
  classroomId: string;
  seatId?: string;
  readOnly?: boolean;
  standardAccess?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}): JSX.Element {
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [draft, setDraft] = useState<
    (Omit<Policy, Minimum> & Partial<Record<Minimum, number | null | ''>>) | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { notice, setNotice } = useClassroomActionFeedback(
    JSON.stringify(['projects', classroomId, seatId ?? null, readOnly]),
  );
  const [attempt, setAttempt] = useState(0);
  const publicationHelpId = useId();
  const generation = useRef(0);
  const loadedMode = useRef(standardAccess);
  // Until a policy is first saved, its publication default follows the
  // classroom's confirmed access mode. Keep unrelated draft edits intact.
  useEffect(() => {
    if (!policy || seatId || standardAccess === undefined || loadedMode.current === standardAccess)
      return;
    loadedMode.current = standardAccess;
    if (policy.version !== 0 || policy.publish === standardAccess) return;
    setPolicy({ ...policy, publish: standardAccess });
    setDraft((current) =>
      current && current.publish === policy.publish
        ? { ...current, publish: standardAccess }
        : current,
    );
  }, [policy, seatId, standardAccess]);
  const path = `/api/project-distribution/classrooms/${encodeURIComponent(classroomId)}/${seatId ? `seats/${encodeURIComponent(seatId)}` : 'policy'}`;
  const dirty = !!policy && !!draft && JSON.stringify(policy) !== JSON.stringify(draft);
  const valid = (value: number | null | '' | undefined) =>
    value == null ||
    (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100);
  const invalid = !seatId && (!valid(draft?.downloadMinRating) || !valid(draft?.commentsMinRating));
  const hasThreshold =
    !seatId && (draft?.commentsMinRating != null || draft?.downloadMinRating != null);
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    const token = ++generation.current;
    setPolicy(null);
    setDraft(null);
    setError(null);
    setBusy(false);
    void call<Policy>(path, { cache: 'no-store' })
      .then((result) => {
        if (token !== generation.current) return;
        if (result.ok) {
          setPolicy(result.data);
          setDraft(result.data);
        } else setError('Не удалось загрузить разрешения проектов.');
      })
      .catch(() => {
        if (token === generation.current) setError('Не удалось загрузить разрешения проектов.');
      });
    return () => {
      generation.current++;
    };
  }, [path, attempt]);
  async function save(): Promise<void> {
    if (!draft || !policy || busy || readOnly || invalid) return;
    const token = generation.current;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const input = seatId
        ? {
            publishOverride: draft.publishOverride,
            downloadOverride: draft.downloadOverride,
            ...(typeof policy.comments === 'boolean'
              ? { commentsOverride: draft.commentsOverride ?? 'inherit' }
              : {}),
            expectedVersion: policy.version,
          }
        : {
            publish: draft.publish,
            download: draft.download,
            ...(typeof policy.comments === 'boolean' ? { comments: draft.comments ?? false } : {}),
            ...(typeof policy.comments === 'boolean'
              ? {
                  downloadMinRating: draft.downloadMinRating,
                  commentsMinRating: draft.commentsMinRating,
                }
              : {}),
            expectedVersion: policy.version,
          };
      const result = await call<Policy>(path, { method: 'PUT', body: JSON.stringify(input) });
      if (token !== generation.current) return;
      if (result.ok) {
        setPolicy(result.data);
        setDraft(result.data);
        setNotice('Разрешения проектов сохранены.');
      } else
        setError(
          result.status === 409
            ? 'Настройки уже изменились. Обновите их и повторите изменение.'
            : 'Не удалось сохранить разрешения проектов.',
        );
    } catch {
      if (token === generation.current) setError('Не удалось сохранить разрешения проектов.');
    } finally {
      if (token === generation.current) setBusy(false);
    }
  }
  return (
    <fieldset className="classroom-games-settings" aria-busy={busy || (!policy && !error)}>
      <legend>{seatId ? 'Проекты ученика' : 'Проекты класса'}</legend>
      {!draft && !error ? <p role="status">Загружаем разрешения проектов…</p> : null}
      {draft ? (
        <>
          {(['publish', 'download', 'comments'] as const).map((key) => {
            const disabled =
              readOnly || busy || (key === 'comments' && typeof policy?.comments !== 'boolean');
            const help = key === 'publish' ? publicationHelpId : undefined;
            if (seatId)
              return (
                <label className="classroom-games-settings-row" key={key}>
                  {labels[key]}
                  <select
                    aria-describedby={help}
                    aria-label={labels[key]}
                    value={draft[`${key}Override`] ?? 'inherit'}
                    disabled={disabled}
                    onChange={(event) =>
                      setDraft({ ...draft, [`${key}Override`]: event.target.value })
                    }
                  >
                    <option value="inherit">Как в классе</option>
                    <option value="allow">Разрешить</option>
                    <option value="deny">Запретить</option>
                  </select>
                </label>
              );
            const minimum = key === 'publish' ? null : (`${key}MinRating` as const);
            const score = minimum ? draft[minimum] : null;
            return (
              <div key={key} className="class-project-rule">
                <label>
                  <input
                    type="checkbox"
                    aria-describedby={help}
                    checked={draft[key] ?? false}
                    disabled={disabled}
                    onChange={(event) =>
                      setDraft({
                        ...draft,
                        [key]: event.target.checked,
                        ...(!event.target.checked && minimum && score != null
                          ? { [minimum]: policy?.[minimum] == null ? undefined : null }
                          : {}),
                      })
                    }
                  />
                  <span>{labels[key]}</span>
                </label>
                {minimum && typeof policy?.comments === 'boolean' && draft[key] ? (
                  <div className="class-project-limit">
                    <select
                      aria-label={'Условие доступа · ' + labels[key]}
                      disabled={disabled}
                      value={score == null ? 'always' : 'rating'}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          [minimum]:
                            e.target.value === 'rating'
                              ? (policy[minimum] ?? 50)
                              : policy[minimum] == null
                                ? undefined
                                : null,
                        })
                      }
                    >
                      <option value="always">Без порога</option>
                      <option value="rating">По рейтингу</option>
                    </select>
                    {score != null ? (
                      <input
                        type="number"
                        aria-label={'Минимальный рейтинг · ' + labels[key]}
                        min={0}
                        max={100}
                        step={1}
                        value={score}
                        aria-invalid={!valid(score)}
                        disabled={disabled}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            [minimum]: e.target.value === '' ? '' : e.target.valueAsNumber,
                          })
                        }
                      />
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
          {invalid ? <p role="alert">Укажите целый порог рейтинга от 0 до 100.</p> : null}
          {standardAccess ? (
            <p className="classroom-games-help">
              В обычном режиме ограничения класса на скачивание и комментарии действуют только для
              учеников с личной защитой.
            </p>
          ) : null}
          {hasThreshold ? (
            <p className="classroom-games-help">
              Если установлен порог, нужен рейтинг этого класса не ниже указанного значения.
            </p>
          ) : null}
          <p className="classroom-games-help">
            Личные правила ученика имеют приоритет. Для скачивания нужны разрешения платформы и
            автора.
          </p>
          <p id={publicationHelpId} className="classroom-games-help">
            Отключение разрешения запрещает новые публикации и обновления. Прежние публикации
            сохраняются. Для заявки на публикацию нужно разрешение. Заявки проходят модерацию.
          </p>
          <button
            type="button"
            className="btn-secondary"
            disabled={readOnly || busy || !dirty || invalid}
            onClick={() => void save()}
          >
            {busy ? 'Сохраняем…' : 'Сохранить разрешения'}
          </button>
        </>
      ) : null}
      {error ? (
        <p role="alert">
          {error}{' '}
          <button type="button" disabled={busy} onClick={() => setAttempt((value) => value + 1)}>
            Обновить разрешения
          </button>
        </p>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
    </fieldset>
  );
}
