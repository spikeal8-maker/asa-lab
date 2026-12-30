import { useEffect, useRef, useState } from 'react';
import {
  journalApi,
  journalPresets,
  journalLevels,
  type JournalScale,
  type JournalPreset,
} from '../classroom-journal-api';
import { GradeMark } from './JournalGrade';

interface ScaleProps {
  classroomId: string;
  readOnly?: boolean;
}
export function JournalScaleSettings(props: ScaleProps) {
  return <Settings key={props.classroomId} {...props} />;
}
function Settings({ classroomId, readOnly = false }: ScaleProps) {
  const [scale, setScale] = useState<JournalScale | null>(null);
  const [preset, setPreset] = useState<JournalPreset>('five');
  const [archived, setArchived] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [saved, setSaved] = useState(false);
  const active = useRef(false);
  const receipt = useRef<{ payload: string; id: string } | null>(null);
  useEffect(() => {
    active.current = true;
    let current = true;
    void journalApi.settings(classroomId).then((r) => {
      if (!current) return;
      if (r.ok) {
        setScale(r.data.scale);
        setPreset(r.data.scale.preset);
        setArchived(r.data.status !== 'active');
        setError('');
      } else setError(r.error.message);
    });
    return () => {
      current = false;
      active.current = false;
    };
  }, [classroomId, reload]);
  async function save() {
    if (!scale || busy || archived || readOnly) return;
    const input = { preset, expectedRevision: scale.version };
    const payload = JSON.stringify(input);
    if (receipt.current?.payload !== payload)
      receipt.current = { payload, id: crypto.randomUUID() };
    setBusy(true);
    setError('');
    setSaved(false);
    const r = await journalApi.scale(classroomId, { ...input, requestId: receipt.current.id });
    if (!active.current) return;
    setBusy(false);
    if (r.ok) {
      setScale(r.data);
      receipt.current = null;
      setSaved(true);
    } else setError(r.error.message);
  }
  return (
    <fieldset
      className="learning-notification-settings class-journal-scale"
      aria-label="Шкала ручного журнала"
      disabled={readOnly}
    >
      <legend>Шкала ручного журнала</legend>
      <p>Выбор действует только на новые столбцы. Прежние оценки сохраняют свою шкалу.</p>
      {error ? (
        <p role="alert">
          {error}{' '}
          <button
            disabled={busy}
            onClick={() => {
              receipt.current = null;
              setScale(null);
              setError('');
              setSaved(false);
              setReload((n) => n + 1);
            }}
          >
            Обновить шкалу
          </button>
        </p>
      ) : null}
      <label>
        Шкала новых столбцов{' '}
        <select
          value={preset}
          disabled={!scale || busy || archived}
          onChange={(e) => {
            setPreset(e.target.value as JournalPreset);
            setSaved(false);
          }}
        >
          {Object.entries(journalPresets).map(([id, title]) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
      </label>
      {scale ? (
        <div className="class-journal-preview" aria-label="Пример шкалы" role="group">
          {(preset === 'hundred' ? [0, 25, 50, 75, 100] : journalLevels(preset)).map((value) => (
            <div key={value}>
              <GradeMark preset={preset} value={value} size={32} compact />
              {preset === 'smileys' || preset === 'symbols' ? <small>{value}</small> : null}
            </div>
          ))}
        </div>
      ) : null}
      {scale ? (
        <p>
          {preset === 'smileys' || preset === 'symbols'
            ? 'В рейтинге уровень 1 даёт 0%, уровень 5 даёт 100%. Шаг между уровнями — 25 процентных пунктов.'
            : preset === 'three_five'
              ? 'Можно поставить 3, 4 или 5.'
              : 'Ноль считается оценкой. Пустая ячейка означает, что оценки нет.'}
        </p>
      ) : null}
      <button
        className="btn-primary"
        disabled={!scale || busy || archived || scale.preset === preset}
        onClick={() => void save()}
      >
        {busy ? 'Сохраняем…' : 'Сохранить шкалу'}
      </button>
      {saved ? <p role="status">Шкала сохранена, версия {scale?.version}.</p> : null}
      {archived ? <p>Архивный класс: только просмотр.</p> : null}
    </fieldset>
  );
}
