import { call } from '../api-call';
import { CLASSROOM_GAMES, type ClassroomGameKey } from '../games/game-catalog';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  gameAccessApi,
  gameAccessMessage,
  type ClassroomGamesPolicy,
  type GameRules,
} from '../games/game-access-api';
import { chessNetworkApi } from '../chess/chess-network-api';
import { useClassroomActionFeedback } from './ClassroomActionFeedback';
import type { ChessNetworkPolicy, ChessNetworkScope } from '@asa-lab/contracts';
import './classroom-games-settings.css';

/** Class and individual controls share one authoritative version. A stale
 * response from another class/Seat cannot populate the currently shown form.
 */
export function ClassroomGamesSettings({
  classroomId,
  seatId,
  classSafeMode,
  readOnly = false,
  onDirtyChange,
}: {
  classroomId: string;
  seatId?: string;
  classSafeMode?: boolean;
  readOnly?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}): JSX.Element {
  const inputId = useId();
  const generation = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const [policy, setPolicy] = useState<ClassroomGamesPolicy | null>(null);
  const [mode, setMode] = useState<ClassroomGamesPolicy['mode']>('allow');
  const [override, setOverride] =
    useState<NonNullable<ClassroomGamesPolicy['override']>>('inherit');
  const [threshold, setThreshold] = useState('');
  const [rules, setRules] = useState<GameRules>({});
  const changeRule = (key: ClassroomGameKey, rule: GameRules[ClassroomGameKey]) => {
    setRules((previous) => {
      const next = { ...previous };
      if (rule) next[key] = rule;
      else delete next[key];
      return next;
    });
  };
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { notice, setNotice } = useClassroomActionFeedback(
    JSON.stringify(['games', classroomId, seatId ?? null, readOnly]),
  );
  const [networkDirty, setNetworkDirty] = useState(false);

  const adopt = useCallback((value: ClassroomGamesPolicy): void => {
    setPolicy(value);
    setMode(value.mode);
    setRules(value.gameRules ?? {});
    setOverride(value.override ?? 'inherit');
    setThreshold(value.threshold === null ? '' : String(value.threshold));
  }, []);

  useEffect(() => {
    const token = ++generation.current;
    setPolicy(null);
    setError(null);
    setSaving(false);
    void gameAccessApi
      .readPolicy(classroomId, seatId)
      .then((result) => {
        if (token !== generation.current) return;
        if (result.ok) adopt(result.data);
        else setError('Не удалось загрузить доступ к играм.');
      })
      .catch(() => {
        if (token === generation.current) setError('Не удалось загрузить доступ к играм.');
      });
    return () => {
      generation.current++;
    };
  }, [classroomId, seatId, attempt, adopt]);

  const numericThreshold = Number(threshold);
  const validThreshold =
    (mode !== 'rating_threshold' ||
      (threshold.trim() !== '' &&
        Number.isFinite(numericThreshold) &&
        numericThreshold >= 0 &&
        numericThreshold <= 100)) &&
    Object.values(rules).every(
      (rule) =>
        rule.mode === 'deny' ||
        (Number.isFinite(rule.threshold) && rule.threshold >= 0 && rule.threshold <= 100),
    );
  const dirty =
    policy !== null &&
    (seatId
      ? override !== (policy.override ?? 'inherit')
      : mode !== policy.mode ||
        (mode === 'rating_threshold' && numericThreshold !== policy.threshold) ||
        CLASSROOM_GAMES.some(({ key }) => {
          const before = policy.gameRules?.[key],
            next = rules[key];
          return before?.mode !== next?.mode || before?.threshold !== next?.threshold;
        }) ||
        policy.state === 'revoked');

  useEffect(() => {
    onDirtyChange?.(dirty || networkDirty);
    return () => onDirtyChange?.(false);
  }, [dirty, networkDirty, onDirtyChange]);

  async function save(): Promise<void> {
    if (!policy || saving || readOnly || (!seatId && !validThreshold)) return;
    const token = generation.current;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const result = seatId
        ? await gameAccessApi.saveSeat(classroomId, seatId, {
            override,
            expectedVersion: policy.version,
          })
        : await gameAccessApi.saveClass(classroomId, {
            mode,
            ...(Object.keys(rules).length || policy.gameRules ? { gameRules: rules } : {}),
            threshold: mode === 'rating_threshold' ? numericThreshold : null,
            expectedVersion: policy.version,
          });
      if (token !== generation.current) return;
      if (result.ok) {
        adopt(result.data);
        setNotice('Доступ к играм сохранён.');
      } else {
        setError(
          result.status === 409
            ? 'Настройки уже изменились. Обновите их и повторите изменение.'
            : 'Не удалось сохранить доступ к играм.',
        );
      }
    } catch {
      if (token === generation.current) setError('Не удалось сохранить доступ к играм.');
    } finally {
      if (token === generation.current) setSaving(false);
    }
  }

  return (
    <fieldset
      className={`classroom-games-settings${seatId ? ' classroom-games-settings--seat' : ' classroom-games-settings--class'}`}
      aria-busy={saving || (!policy && !error)}
    >
      <legend>{seatId ? 'Игры ученика' : 'Игры в классе'}</legend>
      {!policy && !error ? <p role="status">Проверяем доступ к играм…</p> : null}
      {policy ? (
        <>
          <div className="classroom-games-settings-row">
            <label htmlFor={`${inputId}-mode`}>
              {seatId ? 'Индивидуальный доступ' : 'Доступ к играм'}
            </label>
            {seatId ? (
              <select
                id={`${inputId}-mode`}
                value={override}
                disabled={readOnly || saving}
                onChange={(event) => setOverride(event.target.value as typeof override)}
              >
                <option value="inherit">По правилу класса</option>
                <option value="allow">Разрешить</option>
                <option value="deny">Запретить</option>
              </select>
            ) : (
              <select
                id={`${inputId}-mode`}
                value={mode}
                disabled={readOnly || saving}
                onChange={(event) => setMode(event.target.value as typeof mode)}
              >
                <option value="allow">Разрешены</option>
                <option value="deny">Запрещены</option>
                <option value="rating_threshold">По рейтингу</option>
              </select>
            )}
            {!seatId && mode === 'rating_threshold' ? (
              <label className="classroom-games-threshold">
                От
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  max="100"
                  step="any"
                  value={threshold}
                  disabled={readOnly || saving}
                  onChange={(event) => setThreshold(event.target.value)}
                  aria-label="Порог рейтинга для игр"
                />
              </label>
            ) : null}
          </div>
          {seatId ? (
            policy.admissions ? (
              <ul className="classroom-game-access-summary">
                {CLASSROOM_GAMES.map(({ key, title }) => (
                  <li key={key}>
                    {title} · {gameAccessMessage(policy.admissions![key])}
                  </li>
                ))}
              </ul>
            ) : (
              policy.admission && (
                <p className="classroom-games-help">{gameAccessMessage(policy.admission)}</p>
              )
            )
          ) : (
            <>
              <p className="classroom-games-help">
                {policy.state === 'revoked'
                  ? 'Доступ приостановлен. Сохраните правило, чтобы возобновить управление играми.'
                  : mode === 'deny'
                    ? 'Все игры закрыты для класса. При включении игр снова будут действовать правила ниже.'
                    : mode === 'rating_threshold'
                      ? 'Берётся рейтинг ученика в этом классе. Если указаны два порога, действует больший. Без рейтинга игра закрыта.'
                      : 'У каждой игры можно задать свой порог рейтинга от 0 до 100 или закрыть её для класса.'}
              </p>
              <div className="classroom-game-rules">
                {CLASSROOM_GAMES.map(({ key, title }) => {
                  const rule = rules[key];
                  const id = inputId + '-' + key;
                  return (
                    <div key={key} className="classroom-games-settings-row">
                      <label htmlFor={id}>{title}</label>
                      <select
                        id={id}
                        disabled={readOnly || saving}
                        value={rule?.mode ?? 'inherit'}
                        onChange={(event) => {
                          const next = event.target.value;
                          changeRule(
                            key,
                            next === 'inherit'
                              ? undefined
                              : next === 'deny'
                                ? { mode: 'deny', threshold: null }
                                : { mode: 'rating_threshold', threshold: Number.NaN },
                          );
                        }}
                      >
                        <option value="inherit">Как у класса</option>
                        <option value="deny">Запретить</option>
                        <option value="rating_threshold">По рейтингу</option>
                      </select>
                      {rule?.mode === 'rating_threshold' && (
                        <label className="classroom-games-threshold">
                          От
                          <input
                            type="number"
                            inputMode="decimal"
                            min="0"
                            max="100"
                            step="any"
                            placeholder="0–100"
                            value={Number.isFinite(rule.threshold) ? rule.threshold : ''}
                            onChange={(event) =>
                              changeRule(key, {
                                mode: 'rating_threshold',
                                threshold: event.target.valueAsNumber,
                              })
                            }
                            disabled={readOnly || saving}
                            aria-label={'Порог рейтинга для игры «' + title + '»'}
                          />
                        </label>
                      )}
                    </div>
                  );
                })}
              </div>
              {classSafeMode === false && (
                <p className="classroom-games-help">
                  В обычном режиме для ученика без индивидуальной защиты действуют только личный
                  запрет и правила сетевой игры.
                </p>
              )}
            </>
          )}
          <div className="classroom-games-save">
            <button
              type="button"
              className="btn-secondary"
              disabled={readOnly || saving || !dirty || (!seatId && !validThreshold)}
              onClick={() => void save()}
            >
              {saving ? 'Сохраняем…' : 'Сохранить доступ'}
            </button>
          </div>
        </>
      ) : null}
      {!seatId && (
        <NamePolicy
          key={'nickname:' + classroomId}
          classroomId={classroomId}
          readOnly={!!readOnly}
        />
      )}
      {!seatId && (
        <ClassroomNetworkSettings
          key={classroomId}
          classroomId={classroomId}
          readOnly={readOnly}
          onDirtyChange={setNetworkDirty}
        />
      )}
      {error ? (
        <p role="alert" className="classroom-games-settings-error">
          {error}{' '}
          <button
            type="button"
            className="btn-ghost"
            disabled={saving}
            onClick={() => {
              if (dirty && !window.confirm('Несохранённый выбор будет потерян. Обновить правило?'))
                return;
              setAttempt((value) => value + 1);
            }}
          >
            Обновить настройки
          </button>
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="classroom-games-settings-notice">
          {notice}
        </p>
      ) : null}
    </fieldset>
  );
}

function ClassroomNetworkSettings({
  classroomId,
  readOnly,
  onDirtyChange,
}: {
  classroomId: string;
  readOnly: boolean;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const id = useId();
  const generation = useRef(0);
  const [policy, setPolicy] = useState<ChessNetworkPolicy | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [scope, setScope] = useState<ChessNetworkScope>('classroom');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { notice, setNotice } = useClassroomActionFeedback(
    JSON.stringify(['network', classroomId, readOnly]),
  );
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const current = ++generation.current;
    setError(null);
    setPolicy(null);
    void chessNetworkApi
      .readPolicy(classroomId)
      .then((result) => {
        if (current !== generation.current) return;
        if (result.ok) {
          setPolicy(result.data);
          setEnabled(result.data.enabled);
          setScope(result.data.scope);
        } else setError('Не удалось загрузить настройки сетевой игры.');
      })
      .catch(() => {
        if (current === generation.current)
          setError('Не удалось загрузить настройки сетевой игры.');
      });
    return () => {
      generation.current++;
    };
  }, [classroomId, attempt]);
  const dirty = Boolean(policy && (enabled !== policy.enabled || scope !== policy.scope));
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);
  async function save() {
    if (!policy || busy || readOnly) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const current = generation.current;
    try {
      const result = await chessNetworkApi.savePolicy(classroomId, {
        enabled,
        scope,
        expectedVersion: policy.version,
      });
      if (current !== generation.current) return;
      if (result.ok) {
        setPolicy(result.data);
        setNotice('Настройки сетевой игры сохранены.');
      } else
        setError(
          result.status === 409
            ? 'Настройки изменились. Обновите их перед сохранением.'
            : 'Не удалось сохранить настройки сети.',
        );
    } catch {
      if (current === generation.current) setError('Не удалось сохранить настройки сети.');
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  return (
    <fieldset className="classroom-network-settings" aria-busy={busy}>
      <legend>Сетевая игра в шахматы и шашки</legend>
      {!policy && !error && <p role="status">Загружаем настройки сети…</p>}
      {policy && (
        <>
          <div className="classroom-games-settings-row">
            <label className="classroom-game-toggle" htmlFor={id}>
              <input
                id={id}
                type="checkbox"
                checked={enabled}
                disabled={readOnly || busy}
                onChange={(event) => setEnabled(event.target.checked)}
              />
              Разрешить сетевую игру
            </label>
          </div>
          <div className="classroom-games-settings-row">
            <label htmlFor={`${id}-scope`}>Круг соперников</label>
            <select
              id={`${id}-scope`}
              value={scope}
              disabled={readOnly || busy || !enabled}
              onChange={(event) => setScope(event.target.value as ChessNetworkScope)}
            >
              <option value="classroom">Только свой класс</option>
              <option value="school">Только своя школа</option>
              <option value="platform">Вся платформа</option>
            </select>
            <button
              type="button"
              className="btn-secondary"
              disabled={!dirty || readOnly || busy}
              onClick={() => void save()}
            >
              Сохранить сетевой режим
            </button>
          </div>
          <p className="classroom-games-help">
            Круг ограничивает соперников и таблицы лидеров во всех играх, в том числе в связанном
            аккаунте. Смена правил завершает партии без результата.
          </p>
        </>
      )}
      {error && (
        <p role="alert">
          {error}{' '}
          <button type="button" disabled={busy} onClick={() => setAttempt((value) => value + 1)}>
            Обновить сеть
          </button>
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
    </fieldset>
  );
}

function NamePolicy({ classroomId, readOnly }: { classroomId: string; readOnly: boolean }) {
  type Policy = { enabled: boolean; version: number };
  const path = '/api/games/name-policy/' + encodeURIComponent(classroomId);
  const [policy, setPolicy] = useState<Policy>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void call<Policy>(path, { cache: 'no-store' }).then((r) => {
      if (!active) return;
      if (r.ok) {
        setPolicy(r.data);
        setNotice('');
      } else setNotice('Не удалось проверить разрешение.');
    });
    return () => {
      active = false;
    };
  }, [path, attempt]);
  async function save() {
    if (busy || readOnly || !policy) return;
    setBusy(true);
    const response = await call<Policy>(path, {
      method: 'PUT',
      body: JSON.stringify({ enabled: !policy.enabled, version: policy.version }),
    });
    if (response.ok) {
      setPolicy(response.data);
      setNotice('Настройка ника сохранена.');
    } else {
      setPolicy(undefined);
      setNotice('Обновите настройку перед повтором.');
    }
    setBusy(false);
  }
  return (
    <div className="classroom-games-help classroom-game-name-policy">
      <label className="classroom-game-toggle">
        <input
          type="checkbox"
          checked={policy?.enabled ?? false}
          disabled={!policy || busy || readOnly}
          onChange={() => void save()}
        />{' '}
        Разрешить ученикам выбирать игровой ник
      </label>
      <p>Для всех четырёх игр. Без разрешения в рейтинге виден только аватар.</p>
      {notice && (
        <small aria-live="polite">
          {notice}
          {!policy && (
            <button type="button" onClick={() => setAttempt((a) => a + 1)}>
              Обновить
            </button>
          )}
        </small>
      )}
    </div>
  );
}
