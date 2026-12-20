import { rubles, operationNames } from './AiBilling';
import { CrmSavedFile } from './CrmSavedFile';
import { aiDiagnosticMessage } from './ai-error-message';
import { CrmIcon, CrmInfo, CrmAvatar } from './CrmIcons';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  crmApi,
  crmRequestPath,
  type CrmSubject,
  type CrmRequest,
  type CrmRequestPage,
  type CrmRequestDetail,
} from './crm-user-api';
import { CrmUserDialog } from './CrmUserDialog';
import './crm-activity.css';

export const PlatformCrm = createContext<null | {
  denied: () => void;
  renderUser: (item: CrmRequest, close: () => void) => ReactNode;
}>(null);
const when = (value: string) =>
  new Date(value).toLocaleString('ru-RU', {
    timeZone: 'Europe/Moscow',
    day: '2-digit',
    month: '2-digit',
    ...(new Date(value).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
    hour: '2-digit',
    minute: '2-digit',
  });
const states: Record<string, string> = {
  succeeded: 'Готово',
  complete: 'Готово',
  admitted: 'Принят',
  running: 'В работе',
  failed: 'Ошибка',
  stopped: 'Остановлен',
  cancelled: 'Отменён',
  submitting: 'Передаётся',
  storing: 'Сохраняется',
  unknown: 'Неизвестно',
};
const count = (n: string | null) => (n === null ? '—' : BigInt(n).toLocaleString('ru-RU'));

function Detail({ item, denied }: { item: CrmRequest; denied: () => void }) {
  const [value, setValue] = useState<CrmRequestDetail | null>(null),
    [error, setError] = useState(''),
    [revision, retry] = useState(0),
    [missing, noImage] = useState(false);
  const revoke = useRef(denied);
  revoke.current = denied;
  useEffect(() => {
    let active = true;
    setError('');
    void crmApi.readRequest(item).then((reply) => {
      if (!active) return;
      if (!reply.ok) {
        if (reply.status === 401 || reply.status === 403) revoke.current();
        setError(reply.error.message);
      } else setValue(reply.data);
    });
    return () => {
      active = false;
    };
  }, [item, revision]);
  if (error)
    return (
      <p role="alert">
        {error}{' '}
        <button type="button" onClick={() => retry((n) => n + 1)}>
          Повторить
        </button>
      </p>
    );
  if (!value) return <p role="status">Загружаем запрос…</p>;
  return (
    <div className="crq-detail">
      {value.question ? (
        <section>
          <strong>Запрос</strong>
          <p>{value.question}</p>
        </section>
      ) : null}
      {value.answer ? (
        <section>
          <strong>Ответ ИИ</strong>
          <p>{value.answer}</p>
        </section>
      ) : null}
      {item.operation === 'stt' ? (
        <p>Аудиозапись и расшифровка голосового ввода не хранятся.</p>
      ) : !value.question &&
        !value.answer &&
        !value.media &&
        !value.imageState &&
        !value.files?.length ? (
        <p>Содержимое не сохранилось. В журнале остались сведения о запросе.</p>
      ) : null}
      {value.imageState ? (
        <p>
          Генерация изображения · {states[value.imageState] ?? 'Неизвестно'}{' '}
          {value.size ? ' · ' + value.size + ' × ' + value.size : ''}
        </p>
      ) : null}
      {value.imageReady ? (
        missing ? (
          <p>Файл изображения недоступен.</p>
        ) : (
          <img
            src={crmRequestPath(item) + '/image'}
            alt="Сохранённое изображение ИИ"
            loading="lazy"
            onError={() => noImage(true)}
          />
        )
      ) : null}
      {value.media && (
        <section className="crq-media">
          <strong>{operationNames[value.media.kind]}</strong>
          {value.media.kind === 'image' && value.media.url ? (
            <img
              src={value.media.url}
              loading="lazy"
              referrerPolicy="no-referrer"
              alt="Изображение ИИ"
            />
          ) : null}
          {value.media.kind === 'video' && value.media.url ? (
            <video controls preload="none" src={value.media.url} />
          ) : null}
          {value.media.kind === 'audio' && (value.media.recording || value.media.url) ? (
            <audio
              controls
              preload="none"
              src={value.media.recording ? crmRequestPath(item) + '/recording' : value.media.url!}
            />
          ) : null}
          {value.media.kind === '3d' && value.media.preview ? (
            <img
              src={value.media.preview}
              alt="Предпросмотр 3D-модели"
              referrerPolicy="no-referrer"
              loading="lazy"
            />
          ) : null}
          {value.media.url ? (
            <a href={value.media.url} target="_blank" rel="noopener noreferrer">
              Открыть результат ↗
            </a>
          ) : null}
        </section>
      )}
      {value.files?.length ? (
        <div className="crq-files">
          {value.files.map((file) => (
            <CrmSavedFile
              key={item.id + '/' + file.name + '/' + file.version}
              file={file}
              item={item}
              denied={denied}
            />
          ))}
        </div>
      ) : null}
      <footer>
        <span>{item.actual ?? item.model ?? 'Модель неизвестна'}</span>
        {item.durationMs !== null && (
          <span>{(item.durationMs / 1000).toLocaleString('ru-RU')} с</span>
        )}
        {item.costRub != null && <b>{rubles(item.costRub)}</b>}
        <CrmInfo title="Подробности запроса">
          <p>Провайдер · {item.provider ?? '—'}</p>
          <p>Запрошена модель · {item.model ?? '—'}</p>
          <p>Токены на входе · {count(item.input)}</p>
          <p>Токены на выходе · {count(item.output)}</p>
          <p>Время по Москве · {when(item.at)}</p>
        </CrmInfo>
      </footer>
      {item.error && (
        <p role="alert">
          {aiDiagnosticMessage(item.error) ?? 'Ошибка запроса'} <code>{item.error}</code>
        </p>
      )}
    </div>
  );
}
type Props = {
  subject?: CrmSubject;
  from?: string;
  to?: string;
  model?: string;
  fallback?: ReactNode;
  compact?: boolean;
  onDenied?: () => void;
};
export function CrmRequests(props: Props) {
  const platform =
    useContext(PlatformCrm) ??
    (props.subject?.kind === 'student' && props.subject.classroomId && props.onDenied
      ? { denied: props.onDenied, renderUser: () => null }
      : null);
  if (!platform) return <>{props.fallback}</>;
  return (
    <Feed
      key={JSON.stringify([
        props.from,
        props.to,
        props.model,
        props.subject?.kind,
        props.subject?.targetId,
      ])}
      {...props}
      platform={platform}
    />
  );
}
function Feed({
  subject,
  from,
  to,
  model,
  platform,
  compact,
}: Props & { platform: NonNullable<React.ContextType<typeof PlatformCrm>> }) {
  const [limit, change] = useState(20),
    [pages, setPages] = useState<string[]>([]),
    [revision, refresh] = useState(0),
    [error, fail] = useState('');
  const [page, show] = useState<CrmRequestPage | null>(null),
    [opened, expand] = useState(''),
    [person, open] = useState<CrmRequest | null>(null);
  const revoke = useRef(platform.denied);
  revoke.current = platform.denied;
  const cursor = pages.at(-1),
    kind = subject?.kind,
    target = subject?.targetId;
  useEffect(() => {
    let active = true;
    const q = new URLSearchParams({ limit: String(limit) });
    if (kind && target) {
      q.set('kind', kind);
      q.set('target', target);
    }
    if (from && to) {
      q.set('from', from);
      q.set('to', to);
    }
    if (model) q.set('model', model);
    if (cursor) q.set('cursor', cursor);
    fail('');
    show(null);
    expand('');
    void crmApi.requests(q).then((r) => {
      if (!active) return;
      if (!r.ok) {
        if (r.status === 401 || r.status === 403) revoke.current();
        fail(r.error.message);
        return;
      }
      if (!Array.isArray(r.data?.items)) {
        fail('Журнал запросов пока недоступен.');
        return;
      }
      show(r.data);
    });
    return () => {
      active = false;
    };
  }, [limit, from, to, model, kind, target, cursor, revision]);
  const offset = pages.length * limit;
  const items = page?.items ?? [];
  const close = () => open(null);
  return (
    <section className={compact ? 'crq crq-compact' : 'crq'} aria-label="Журнал запросов ИИ">
      <header>
        <div>
          <h3>{compact ? 'Последний запрос ИИ' : 'Последние запросы'}</h3>
          {!compact && model && <small>{model}</small>}
        </div>
        {!compact ? (
          <div className="crq-controls">
            <label>
              <select
                aria-label="Запросов на странице"
                value={limit}
                onChange={(e) => {
                  change(Number(e.target.value));
                  setPages([]);
                }}
              >
                {[20, 50, 100, 150].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => {
                setPages([]);
                refresh((v) => v + 1);
              }}
            >
              <CrmIcon name="refresh" size={16} /> <span className="sr-only">Обновить</span>
            </button>
          </div>
        ) : null}
      </header>
      {error ? (
        <p role="alert">
          {error}{' '}
          <button type="button" onClick={() => refresh((v) => v + 1)}>
            Повторить загрузку
          </button>
        </p>
      ) : !page ? (
        <p role="status">Загружаем журнал…</p>
      ) : !items.length ? (
        <p>Запросов в журнале нет.</p>
      ) : null}
      {items.slice(0, compact ? 1 : limit).map((item) => {
        const key = item.kind + item.targetId + item.id;
        const operation =
          item.image && item.operation === 'chat'
            ? 'Чат с изображением'
            : (operationNames[item.operation ?? 'chat'] ?? 'Запрос');
        return (
          <article className={'crq-item' + (kind ? ' single' : '')} key={key}>
            {!kind ? (
              <button
                type="button"
                className="crq-person"
                onClick={() => open(item)}
                aria-label={'Открыть карточку: ' + item.name}
              >
                <CrmAvatar id={item.targetId} kind={item.kind} />
                <span>
                  <strong>{item.name}</strong>
                  <small>
                    {item.kind === 'student'
                      ? (item.classTitle ?? 'Ученическое место')
                      : item.username
                        ? '@' + item.username
                        : 'Аккаунт'}
                  </small>
                </span>
              </button>
            ) : null}
            <button
              type="button"
              className="crq-body"
              aria-expanded={opened === key}
              onClick={() => expand(opened === key ? '' : key)}
            >
              <span className="crq-kind" title={operation}>
                <CrmIcon
                  name={item.operation === 'image' || item.image ? 'image' : 'messages'}
                  size={17}
                />
              </span>
              <span className="crq-chat">
                <strong>{item.title || operation}</strong>
                <small>
                  <time dateTime={item.at} title="По Москве">
                    {when(item.at)}
                  </time>
                  {!compact && (
                    <>
                      <span>{operation}</span>
                      <span>{item.model}</span>
                      {(item.input != null || item.output != null) && (
                        <span title="Вход → выход, токены">
                          {count(item.input)} → {count(item.output)}
                        </span>
                      )}
                      {item.costRub != null && <b>{rubles(item.costRub)}</b>}
                    </>
                  )}
                </small>
              </span>
              <span className="cp-state" data-state={item.state}>
                {states[item.state] ?? 'Нет данных'}
              </span>
            </button>
            {opened === key ? (
              <Detail
                item={item}
                denied={() => {
                  show(null);
                  expand('');
                  platform.denied();
                }}
              />
            ) : null}
          </article>
        );
      })}
      {!compact && (items.length || pages.length) ? (
        <footer>
          <span aria-live="polite">
            {items.length ? offset + 1 + '–' + (offset + items.length) : 'Нет записей'} · МСК
          </span>
          <div className="crq-controls">
            <button
              type="button"
              disabled={!pages.length}
              onClick={() => setPages((old) => old.slice(0, -1))}
            >
              Назад
            </button>
            <button
              type="button"
              disabled={!page?.next}
              onClick={() => {
                if (page?.next) setPages((old) => [...old, page.next!]);
              }}
            >
              Далее
            </button>
          </div>
        </footer>
      ) : null}
      {person ? (
        <CrmUserDialog
          avatarId={person.targetId}
          avatarKind={person.kind}
          title={person.name}
          onClose={close}
        >
          {platform.renderUser(person, close)}
        </CrmUserDialog>
      ) : null}
    </section>
  );
}
