import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { JournalScaleSettings } from './JournalScaleSettings';

export function ClassroomGradingScheme({
  classroomId,
  section = 'all',
  readOnly = false,
}: {
  readOnly?: boolean;
  classroomId: string;
  section?: 'all' | 'manual' | 'assignments';
}) {
  return (
    <>
      {section !== 'assignments' ? (
        <JournalScaleSettings classroomId={classroomId} readOnly={readOnly} />
      ) : null}
      {section !== 'manual' ? (
        <ClassroomGradingSchemeForClass
          key={classroomId}
          classroomId={classroomId}
          readOnly={readOnly}
        />
      ) : null}
    </>
  );
}

function ClassroomGradingSchemeForClass({
  classroomId,
  readOnly,
}: {
  classroomId: string;
  readOnly: boolean;
}) {
  const [publishedTitle, setPublishedTitle] = useState('');
  const [title, setTitle] = useState(''),
    [bands, setBands] = useState([
      { min: '0', label: '' },
      { min: '', label: '' },
    ]);
  const [version, setVersion] = useState<number | null>(null),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [loaded, setLoaded] = useState(false);
  const request = useRef<{ payload: string; id: string } | null>(null);
  const latestLoad = useRef(0),
    editRevision = useRef(0);
  const active = useRef(false);
  const load = useCallback(async () => {
    const loadId = ++latestLoad.current;
    const revisionAtStart = editRevision.current;
    const r = await api.classroomGradingScheme(classroomId);
    if (
      !active.current ||
      loadId !== latestLoad.current ||
      revisionAtStart !== editRevision.current
    )
      return;
    if (r.ok) {
      setTitle(r.data.title ?? '');
      setPublishedTitle(r.data.title ?? '');
      setVersion(r.data.version);
      setBands(
        r.data.bands.length
          ? r.data.bands.map((b) => ({ min: String(b.minBasisPoints / 100), label: b.label }))
          : [
              { min: '0', label: '' },
              { min: '', label: '' },
            ],
      );
      setLoaded(true);
      setError(null);
    } else setError(r.error.message);
  }, [classroomId]);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      latestLoad.current += 1;
    };
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  function editDraft() {
    editRevision.current += 1;
  }
  const valid =
    title.trim() &&
    bands.every(
      (b) =>
        b.label.trim() &&
        b.min !== '' &&
        /^\d+(?:\.\d{1,2})?$/.test(b.min) &&
        Number(b.min) >= 0 &&
        Number(b.min) <= 100,
    ) &&
    bands.some((b) => Number(b.min) === 0) &&
    new Set(bands.map((b) => Number(b.min))).size === bands.length;
  async function publish() {
    if (!valid || busy || readOnly) return;
    latestLoad.current += 1;
    const values = bands.map((b) => ({
      minBasisPoints: Math.round(Number(b.min) * 100),
      label: b.label.trim(),
    }));
    const payload = JSON.stringify({ title, bands: values });
    if (request.current?.payload !== payload)
      request.current = { payload, id: crypto.randomUUID() };
    setBusy(true);
    setError(null);
    const result = await api.publishGradingScheme(classroomId, title, values, request.current.id);
    if (!active.current) return;
    setBusy(false);
    if (result.ok) await load();
    else setError(result.error.message);
  }
  return (
    <fieldset
      className="learning-notification-settings classroom-assignment-scale"
      disabled={readOnly}
    >
      <legend>Шкала новых оцениваемых заданий</legend>
      <p>
        Шкала закрепляется при назначении. Новая версия не меняет прежние задания и результаты. Без
        шкалы показываются только исходные баллы.
      </p>
      {version ? (
        <p role="status">
          Выбрана шкала «{publishedTitle}», версия {version}.
        </p>
      ) : null}
      {error ? (
        <p role="alert">
          {error}
          <button onClick={() => void load()}>Обновить</button>
        </p>
      ) : null}
      {loaded ? (
        <>
          <label>
            Название шкалы
            <input
              maxLength={120}
              value={title}
              disabled={busy}
              onChange={(e) => {
                editDraft();
                setTitle(e.target.value);
              }}
            />
          </label>
          <div className="class-scale-bands">
            {bands.map((band, index) => (
              <div className="learning-notification-actions classroom-scale-band" key={index}>
                <label>
                  От, %
                  <input
                    aria-label={`Порог ${index + 1}, %`}
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    value={band.min}
                    disabled={busy}
                    onChange={(e) => {
                      editDraft();
                      setBands(
                        bands.map((b, i) => (i === index ? { ...b, min: e.target.value } : b)),
                      );
                    }}
                  />
                </label>
                <label>
                  Оценка
                  <input
                    aria-label={`Обозначение оценки ${index + 1}`}
                    maxLength={24}
                    value={band.label}
                    disabled={busy}
                    onChange={(e) => {
                      editDraft();
                      setBands(
                        bands.map((b, i) => (i === index ? { ...b, label: e.target.value } : b)),
                      );
                    }}
                  />
                </label>
                {bands.length > 2 ? (
                  <button
                    disabled={busy}
                    className="classroom-scale-remove"
                    aria-label={`Удалить диапазон ${index + 1}`}
                    title={`Удалить диапазон ${index + 1}`}
                    onClick={() => {
                      editDraft();
                      setBands(bands.filter((_, i) => i !== index));
                    }}
                  >
                    ×
                  </button>
                ) : null}
              </div>
            ))}
          </div>
          <p>Пороги должны различаться и начинаться с 0%. Укажите до двух знаков после запятой.</p>
          <div className="learning-notification-actions">
            <button
              disabled={busy || bands.length >= 10}
              onClick={() => {
                editDraft();
                setBands([...bands, { min: '', label: '' }]);
              }}
            >
              Добавить диапазон
            </button>
            <button
              className="btn-primary"
              disabled={busy || !valid}
              onClick={() => void publish()}
            >
              Сохранить шкалу для новых заданий
            </button>
            <button disabled={busy} onClick={() => void load()}>
              Отменить
            </button>
          </div>
        </>
      ) : null}
    </fieldset>
  );
}
