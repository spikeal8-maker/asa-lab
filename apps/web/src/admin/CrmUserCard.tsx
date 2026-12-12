import { CrmIcon, CrmInfo } from './CrmIcons';
import { ClassroomWorkCard } from '../components/ClassroomWorkCard';
import { publicModuleName } from '../projects-public/presentation';
import { CrmResponsibilities } from './CrmResponsibilities';
import { CrmSeatDetail } from './CrmSeatDetail';
import { CrmEmailChange } from './CrmEmailChange';
import { CrmRequests, PlatformCrm } from './CrmRequests';
import { CrmClasses } from './CrmClasses';
import { useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  crmApi,
  crmProjectSnapshotUrl,
  type CrmSubject,
  type CrmProfile,
  type CrmContentPage,
  type CrmDocument,
  type CrmContentCategory,
} from './crm-user-api';
import './crm-user-card.css';
import { CrmUserDialog } from './CrmUserDialog';
import { CrmUserDashboard } from './CrmUserDashboard';
const roleLabel: Record<string, string> = {
  creator: 'Автор',
  educator: 'Преподаватель',
  registered_student: 'Учащийся',
  guardian: 'Представитель',
  platform_admin: 'Администратор платформы',
};
const stateLabel: Record<string, string> = {
  verified: 'Подтверждено',
  suspended: 'Приостановлено',
  revoked: 'Отозвано',
  provisional: 'Предварительно',
  active: 'Действует',
  issued: 'Выдано',
  removed: 'Удалено',
  closed: 'Закрыто',
  archived: 'В архиве',
  deleted: 'Удалено',
  owner: 'Владелец класса',
  co_teacher: 'Совместное преподавание',
};
type CrmPane =
  | 'classes'
  | 'overview'
  | 'profile'
  | 'access'
  | 'history'
  | 'notes'
  | 'activity'
  | CrmContentCategory;
type CrmCardProps = CrmSubject & {
  onAccessDenied: () => void;
  onChanged?: () => void;
  pane?: CrmPane;
  history?: ReactNode;
};
export function CrmUserCardLauncher({
  trigger,
  title = 'Полная карточка пользователя',
  children,
  ...props
}: CrmCardProps & { trigger?: ReactNode; title?: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="admin-user-history">
      <button
        type="button"
        className={trigger ? 'admin-user-row' : 'btn-secondary'}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={trigger ? `Открыть карточку: ${title}` : undefined}
        onClick={() => setOpen(true)}
      >
        {trigger ?? 'Полная карточка пользователя'}
      </button>
      {open ? (
        <CrmUserDialog title={title} onClose={() => setOpen(false)}>
          <CrmUserCard {...props} />
          {children}
        </CrmUserDialog>
      ) : null}
    </div>
  );
}
export function CrmUserCard(props: CrmCardProps) {
  return (
    <CrmCardBody
      key={`${props.kind}:${props.targetId}:${props.classroomId ?? 'platform'}`}
      {...props}
    />
  );
}
export function CrmProjectReader({
  subject,
  projectId,
  versionId,
  onAccessDenied,
}: {
  subject: CrmSubject;
  projectId: string;
  versionId?: string | undefined;
  onAccessDenied: () => void;
}) {
  const [value, setValue] = useState<CrmDocument | null>(null),
    [failure, setFailure] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  async function read() {
    const request = ++sequence.current;
    setBusy(true);
    setFailure(null);
    const result = await crmApi.project(subject, projectId, versionId);
    if (request !== sequence.current) return;
    setBusy(false);
    if (!result.ok) {
      setFailure(result.error.message);
      if (result.status === 401 || result.status === 403) {
        setValue(null);
        onAccessDenied();
      }
      return;
    }
    setValue(result.data);
  }
  return (
    <div>
      <button type="button" disabled={busy} onClick={() => void read()}>
        {busy
          ? 'Загружаем проект…'
          : versionId
            ? 'Просмотр сохранённой версии'
            : 'Просмотр проекта'}
      </button>
      {failure ? <p role="alert">{failure}</p> : null}
      {value ? (
        <div>
          <CrmDocumentView value={value} />
          <button type="button" onClick={() => setValue(null)}>
            Закрыть данные проекта
          </button>
        </div>
      ) : null}
    </div>
  );
}
export function CrmDocumentView({ value }: { value: CrmDocument }) {
  const root =
    value.document && typeof value.document === 'object'
      ? (value.document as Record<string, unknown>)
      : null;
  const sections = root
    ? Object.entries(root)
        .slice(0, 12)
        .map(([name, data]) => ({
          name,
          count: Array.isArray(data)
            ? `${data.length} элементов`
            : data && typeof data === 'object'
              ? `${Object.keys(data).length} полей`
              : typeof data,
        }))
    : [];
  function download() {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(value.document, null, 2)], { type: 'application/json' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = `project-${value.projectId}-revision-${value.revision}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <section aria-label="Сохранённые данные проекта">
      <h4>{value.title}</h4>
      <p>
        {publicModuleName(value.module)} · версия {value.revision} ·{' '}
        {value.source === 'saved_version' ? 'сохранённая версия' : 'текущий черновик'} · только
        просмотр
      </p>
      <p>
        Сохранено:{' '}
        <time dateTime={value.updatedAt}>{new Date(value.updatedAt).toLocaleString('ru-RU')}</time>
      </p>
      {value.source !== 'saved_version' && value.preview ? (
        <figure>
          <img
            className="crm-project-preview"
            src={value.preview.dataUrl}
            alt={`Сохранённый вид проекта «${value.title}»`}
          />
          <figcaption>
            Изображение сохранения № {value.preview.revision}
            {value.preview.revision !== value.revision ? ' — может отличаться от документа' : ''}
          </figcaption>
        </figure>
      ) : (
        <p>Для этой версии изображение не сохранено.</p>
      )}
      {sections.length ? (
        <dl>
          {sections.map((section) => (
            <div key={section.name}>
              <dt>{section.name}</dt>
              <dd>{section.count}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <button type="button" onClick={download}>
        Скачать документ JSON
      </button>
      <CrmInfo title="Полные данные проекта — только просмотр" wide>
        <pre className="crm-document">{JSON.stringify(value.document, null, 2)}</pre>
      </CrmInfo>
    </section>
  );
}
export function CrmClassPanel({
  subject,
  onAccessDenied,
}: {
  subject: CrmSubject;
  onAccessDenied: () => void;
}) {
  return (
    <CrmClasses
      subject={subject}
      denied={onAccessDenied}
      seat={(value) => <CrmUserCard {...value} onAccessDenied={onAccessDenied} />}
      project={(value, id) => (
        <CrmProjectReader subject={value} projectId={id} onAccessDenied={onAccessDenied} />
      )}
    />
  );
}
function CrmCardBody(subject: CrmCardProps) {
  const platform = useContext(PlatformCrm);
  const [profile, setProfile] = useState<CrmProfile | null>(null),
    [failure, setFailure] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [reload, setReload] = useState(0);
  const [selectedTab, setTab] = useState<CrmPane>('overview');
  const tab = subject.pane ?? selectedTab;
  const [name, setName] = useState(''),
    [birth, setBirth] = useState(''),
    [country, setCountry] = useState(''),
    [bio, setBio] = useState(''),
    [reason, setReason] = useState('');
  const [capability, setCapability] = useState('educator'),
    [capabilityState, setCapabilityState] = useState('verified');
  const live = useRef(true),
    sequence = useRef(0);
  const denied = useRef(subject.onAccessDenied);
  denied.current = subject.onAccessDenied;
  function revoke() {
    sequence.current++;
    live.current = false;
    setProfile(null);
    setBusy(false);
    denied.current();
  }
  function apply(value: CrmProfile) {
    setProfile(value);
    setName(value.name ?? '');
    setBirth(value.birthDate ?? '');
    setCountry(value.country ?? '');
    setBio(value.bio ?? '');
    setReason('');
  }
  useEffect(() => {
    live.current = true;
    const request = ++sequence.current;
    setBusy(true);
    setFailure(null);
    void crmApi.profile(subject).then((result) => {
      if (!live.current || request !== sequence.current) return;
      setBusy(false);
      if (!result.ok) {
        setFailure(result.error.message);
        if (result.status === 401 || result.status === 403) {
          revoke();
        }
        return;
      }
      apply(result.data);
    });
    return () => {
      live.current = false;
      sequence.current++;
    };
  }, [reload]);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!profile) return;
    setBusy(true);
    setFailure(null);
    const result = await crmApi.saveProfile(subject, {
      version: profile.version,
      name: name.trim(),
      birthDate: birth || null,
      country: country.trim().toUpperCase() || null,
      bio,
      reason: reason.trim(),
    });
    if (!live.current) return;
    setBusy(false);
    if (!result.ok) {
      setFailure(result.error.message);
      if (result.status === 401 || result.status === 403) {
        revoke();
      }
      return;
    }
    apply(result.data);
    subject.onChanged?.();
  }
  async function changeStudentStatus() {
    if (!profile) return;
    setBusy(true);
    setFailure(null);
    const result = await crmApi.studentStatus(subject, {
      version: profile.version,
      status: profile.status === 'suspended' ? 'active' : 'suspended',
      reason: reason.trim(),
    });
    if (!live.current) return;
    setBusy(false);
    if (!result.ok) {
      setFailure(result.error.message);
      if (result.status === 401 || result.status === 403) {
        revoke();
      }
      return;
    }
    apply(result.data);
    subject.onChanged?.();
  }
  async function changeCapability() {
    if (!profile) return;
    setBusy(true);
    setFailure(null);
    const result = await crmApi.capability(subject, {
      version: profile.version,
      capability,
      state: capabilityState,
      reason: reason.trim(),
    });
    if (!live.current) return;
    setBusy(false);
    if (!result.ok) {
      setFailure(result.error.message);
      if (result.status === 401 || result.status === 403) {
        revoke();
      }
      return;
    }
    apply(result.data);
    subject.onChanged?.();
  }
  return (
    <section className="crm-full-card" aria-label="Полная карточка пользователя">
      <div className="crm-full-heading">
        <h3>{profile?.kind === 'student' ? 'Учебный профиль' : 'Профиль'}</h3>
        <button type="button" onClick={() => setReload((x) => x + 1)} disabled={busy}>
          Обновить карточку
        </button>
      </div>
      {failure ? <p role="alert">{failure}</p> : null}
      {!profile && !failure ? <p role="status">Загружаем карточку…</p> : null}
      {profile ? (
        <>
          {subject.pane === undefined ? (
            <nav className="crm-full-nav cp-rail" aria-label="Разделы CRM">
              {(
                [
                  ['overview', 'Обзор'],
                  ['profile', 'Профиль'],
                  ...(platform && !subject.classroomId ? [['classes', 'Классы'] as const] : []),
                  ['projects', 'Проекты'],
                  ...(subject.history || subject.kind === 'student'
                    ? [['history', 'Публикации и история'] as const]
                    : []),
                  ...(subject.kind === 'student' ? [['notes', 'Заметки'] as const] : []),
                  ['messages', 'Переписка с ИИ'],
                  ['activity', 'Входы и действия'],
                  ['access', 'Безопасность и доступ'],
                ] as const
              ).map(([key, label]) => (
                <button
                  type="button"
                  key={key}
                  aria-pressed={tab === key}
                  aria-label={label}
                  onClick={() => setTab(key)}
                >
                  <CrmIcon name={key === 'access' ? 'security' : key} />
                  {key === 'messages'
                    ? 'Чаты ИИ'
                    : key === 'history'
                      ? 'Публикации'
                      : key === 'activity'
                        ? 'Действия'
                        : key === 'access'
                          ? 'Доступ'
                          : label}
                </button>
              ))}
            </nav>
          ) : null}
          {tab === 'classes' && platform ? (
            <CrmClassPanel subject={subject} onAccessDenied={revoke} />
          ) : null}
          {tab === 'overview' ? (
            <CrmUserDashboard subject={subject} onAccessDenied={revoke} />
          ) : null}
          {tab === 'profile' ? (
            <>
              <dl className="crm-full-summary">
                <div>
                  <dt>Тип записи</dt>
                  <dd>{profile.kind === 'student' ? 'Ученическое место' : 'Аккаунт'}</dd>
                </div>
                <div>
                  <dt>Регистрация</dt>
                  <dd>{new Date(profile.registeredAt).toLocaleString('ru-RU')}</dd>
                </div>
                <div>
                  <dt>Возраст</dt>
                  <dd>{profile.age === null ? 'Не указан' : `${profile.age} лет`}</dd>
                </div>
                <div>
                  <dt>Класс</dt>
                  <dd>
                    {profile.classId ? (
                      <a href={`#/classrooms/${encodeURIComponent(profile.classId)}`}>
                        {profile.classTitle ?? 'Открыть класс'}
                      </a>
                    ) : (
                      (profile.classTitle ??
                      (profile.kind === 'account'
                        ? profile.linkedIdentities.some((i) => i.kind === 'student') ||
                          profile.teachingClasses?.length
                          ? 'Классы и учебные работы доступны в разделе «Классы»'
                          : 'Связанные учебные места и преподавательские классы не найдены'
                        : 'Не указан'))
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Почта</dt>
                  <dd>{profile.email ?? 'Не указана'}</dd>
                </div>
                <div>
                  <dt>Состояние</dt>
                  <dd>{stateLabel[profile.status] ?? profile.status}</dd>
                </div>
              </dl>
              <form className="crm-full-form" onSubmit={(event) => void save(event)}>
                <label>
                  Имя
                  <input
                    value={name}
                    maxLength={120}
                    required
                    disabled={!profile.canEdit || busy}
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
                <label>
                  Дата рождения
                  <input
                    type="date"
                    value={birth}
                    required={profile.kind === 'account'}
                    disabled={!profile.canEdit || busy}
                    onChange={(event) => setBirth(event.target.value)}
                  />
                </label>
                <label>
                  Страна — код из двух букв
                  <input
                    value={country}
                    maxLength={2}
                    required={profile.kind === 'account'}
                    disabled={!profile.canEdit || busy}
                    onChange={(event) => setCountry(event.target.value)}
                  />
                </label>
                <label className="crm-full-wide">
                  О пользователе
                  <textarea
                    value={bio}
                    maxLength={2000}
                    rows={3}
                    disabled={!profile.canEdit || busy}
                    onChange={(event) => setBio(event.target.value)}
                  />
                </label>
                {profile.canEdit ? (
                  <>
                    <label className="crm-full-wide">
                      Причина изменения
                      <textarea
                        value={reason}
                        minLength={3}
                        maxLength={500}
                        rows={2}
                        required
                        disabled={busy}
                        onChange={(event) => setReason(event.target.value)}
                      />
                    </label>
                    <button type="submit" disabled={busy || reason.trim().length < 3}>
                      {busy ? 'Сохраняем…' : 'Сохранить профиль'}
                    </button>
                  </>
                ) : (
                  <p>Просмотр учебной карточки в пределах вашего класса.</p>
                )}
              </form>
            </>
          ) : tab === 'access' ? (
            <>
              <h4>Права и доступ</h4>
              {subject.kind === 'account' ? (
                <CrmResponsibilities
                  scopeKind="platform"
                  scopeId={null}
                  targetId={subject.targetId}
                  onDenied={revoke}
                />
              ) : null}
              {profile.canEdit ? (
                <label className="crm-full-reason">
                  Причина изменения доступа
                  <textarea
                    value={reason}
                    minLength={3}
                    maxLength={500}
                    rows={2}
                    disabled={busy}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </label>
              ) : (
                <p>
                  Просмотр учебной карточки в пределах вашего класса. Изменение доступа недоступно.
                </p>
              )}
              <ul>
                {profile.capabilities.map((item) => (
                  <li key={item.capability}>
                    {roleLabel[item.capability] ?? item.capability}:{' '}
                    {stateLabel[item.state] ?? item.state}
                  </li>
                ))}
              </ul>
              {!profile.capabilities.length ? (
                <p>
                  {profile.kind === 'student'
                    ? 'Глобальные права аккаунта не применяются к ученическому месту.'
                    : 'Дополнительные права не назначены.'}
                </p>
              ) : null}
              {profile.canEdit ? (
                <p>
                  <a href="/#/admin/organizations">Каталог организаций (просмотр состава)</a>
                </p>
              ) : null}
              <ul>
                {profile.memberships.map((item) => (
                  <li key={item.id}>
                    {item.title}: {item.role} · {stateLabel[item.state] ?? item.state}
                  </li>
                ))}
              </ul>
              <ul>
                {(profile.teachingClasses ?? []).map((item) => (
                  <li key={item.id}>
                    <a href={`#/classrooms/${encodeURIComponent(item.id)}`}>Класс «{item.title}»</a>
                    : {item.role === 'owner' ? 'Ответственный преподаватель' : 'Преподаватель'} ·{' '}
                    {item.status}
                  </li>
                ))}
              </ul>
              {profile.canEdit && profile.kind === 'account' ? (
                <CrmEmailChange
                  key={`${profile.id}:${profile.version}`}
                  accountId={profile.id}
                  version={profile.version}
                  onChanged={() => {
                    setReload((value) => value + 1);
                    subject.onChanged?.();
                  }}
                  onDenied={revoke}
                />
              ) : null}
              {profile.canEdit && profile.kind === 'student' && profile.status !== 'removed' ? (
                <div>
                  <button
                    type="button"
                    disabled={busy || reason.trim().length < 3}
                    onClick={() => void changeStudentStatus()}
                  >
                    {profile.status === 'suspended'
                      ? 'Восстановить доступ ученика'
                      : 'Приостановить доступ ученика'}
                  </button>
                  <p>
                    Причина обязательна. Приостановка завершает входы ученика и сохраняет проекты и
                    историю.
                  </p>
                </div>
              ) : null}
              {profile.canManageCapabilities ? (
                <div className="crm-full-form">
                  <label>
                    Право
                    <select
                      value={capability}
                      disabled={busy}
                      onChange={(event) => setCapability(event.target.value)}
                    >
                      {Object.entries(roleLabel)
                        .filter(([key]) => key !== 'platform_admin')
                        .map(([key, label]) => (
                          <option key={key} value={key}>
                            {label}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    Состояние права
                    <select
                      value={capabilityState}
                      disabled={busy}
                      onChange={(event) => setCapabilityState(event.target.value)}
                    >
                      {Object.entries(stateLabel)
                        .filter(([key]) => ['verified', 'suspended', 'revoked'].includes(key))
                        .map(([key, label]) => (
                          <option key={key} value={key}>
                            {label}
                          </option>
                        ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    disabled={busy || reason.trim().length < 3}
                    onClick={() => void changeCapability()}
                  >
                    Изменить право
                  </button>
                  <p>
                    Причина обязательна. Доступ администратора платформы управляется в разделе
                    «Безопасность и доступ» карточки аккаунта.
                  </p>
                </div>
              ) : null}
              {profile.linkedIdentities.length ? (
                <>
                  <h4>Связанные записи</h4>
                  <ul>
                    {profile.linkedIdentities.map((item) => (
                      <li key={`${item.kind}:${item.id}`}>
                        {item.kind === 'account' ? 'Аккаунт' : 'Ученическое место'}:{' '}
                        {item.name ?? 'Без имени'}
                      </li>
                    ))}
                  </ul>
                  <p>Связанные записи сохраняют собственные проекты и учебную историю.</p>
                </>
              ) : null}
            </>
          ) : tab === 'notes' ? (
            <CrmSeatDetail
              subject={{ ...subject, classroomId: profile.classId ?? subject.classroomId }}
              notes
              onAccessDenied={revoke}
            />
          ) : tab === 'history' ? (
            subject.kind === 'student' ? (
              <CrmSeatDetail
                subject={{ ...subject, classroomId: profile.classId ?? subject.classroomId }}
                onAccessDenied={revoke}
                renderProject={(projectId, versionId) => (
                  <CrmProjectReader
                    subject={{ ...subject, classroomId: profile.classId ?? subject.classroomId }}
                    projectId={projectId}
                    versionId={versionId}
                    onAccessDenied={revoke}
                  />
                )}
              />
            ) : (
              subject.history
            )
          ) : tab === 'activity' ? (
            <>
              <h4>Все входы и устройства</h4>
              <CrmContent subject={subject} category="sessions" onAccessDenied={revoke} />
              <h4>Все действия</h4>
              <CrmContent subject={subject} category="events" onAccessDenied={revoke} />
            </>
          ) : tab === 'projects' || tab === 'messages' ? (
            <>
              {tab === 'messages' ? (
                <CrmCorrespondence subject={subject} onAccessDenied={revoke} />
              ) : (
                <CrmContent key={tab} subject={subject} category={tab} onAccessDenied={revoke} />
              )}
            </>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
export function CrmCorrespondence({
  subject,
  onAccessDenied,
}: {
  subject: CrmSubject;
  onAccessDenied: () => void;
}) {
  const platform = useContext(PlatformCrm);
  const [archive, setArchive] = useState(false);
  return (
    <>
      {platform && (
        <div className="cp-switch" role="group" aria-label="Вид переписки">
          <button type="button" aria-pressed={!archive} onClick={() => setArchive(false)}>
            По запросам
          </button>
          <button type="button" aria-pressed={archive} onClick={() => setArchive(true)}>
            Все сообщения
          </button>
        </div>
      )}
      {platform && !archive ? (
        <CrmRequests subject={subject} />
      ) : (
        <CrmContent subject={subject} category="messages" onAccessDenied={onAccessDenied} />
      )}
    </>
  );
}

export function CrmContent({
  subject,
  category,
  onAccessDenied,
}: {
  subject: CrmSubject;
  category: CrmContentCategory;
  onAccessDenied: () => void;
}) {
  const [moduleKey, chooseModule] = useState('');
  const [page, setPage] = useState<CrmContentPage | null>(null),
    [failure, setFailure] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [document, setDocument] = useState<CrmDocument | null>(null);
  const sequence = useRef(0),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    setPage(null);
    setDocument(null);
    void load(null);
    return () => {
      mounted.current = false;
      sequence.current++;
    };
  }, [moduleKey, category, subject.targetId, subject.kind, subject.classroomId]);
  async function load(cursor: string | null) {
    const current = ++sequence.current;
    setBusy(true);
    setFailure(null);
    const result = await crmApi.content(subject, category, cursor, moduleKey);
    if (!mounted.current || current !== sequence.current) return;
    setBusy(false);
    if (!result.ok) {
      setFailure(result.error.message);
      if (result.status === 401 || result.status === 403) {
        setPage(null);
        setDocument(null);
        onAccessDenied();
      }
      return;
    }
    setPage((old) => ({
      ...result.data,
      items: cursor && old ? [...old.items, ...result.data.items] : result.data.items,
    }));
  }
  const previewRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (document) previewRef.current?.focus();
  }, [document]);
  async function openProject(id: string) {
    setDocument(null);
    setFailure(null);
    const current = ++sequence.current;
    setBusy(true);
    const result = await crmApi.project(subject, id);
    if (!mounted.current || current !== sequence.current) return;
    setBusy(false);
    if (!result.ok) {
      setFailure(result.error.message);
      if (result.status === 401 || result.status === 403) {
        setPage(null);
        onAccessDenied();
      }
      return;
    }
    setDocument(result.data);
  }
  return (
    <section
      aria-label={
        {
          projects: 'Проекты пользователя',
          messages: 'Переписка пользователя с ИИ',
          sessions: 'Входы пользователя',
          events: 'Действия пользователя',
        }[category]
      }
    >
      <h4>
        {
          {
            projects: 'Все проекты пользователя',
            messages: 'Вопросы и ответы ИИ',
            sessions: 'Все сохранённые входы',
            events: 'Все сохранённые действия',
          }[category]
        }
      </h4>
      {busy ? <p role="status">Загружаем…</p> : null}
      {failure ? (
        <div role="alert">
          <p>{failure}</p>
          <button type="button" onClick={() => void load(page?.next ?? null)}>
            Повторить
          </button>
          <button
            type="button"
            onClick={() => {
              setPage(null);
              void load(null);
            }}
          >
            Загрузить заново
          </button>
        </div>
      ) : null}
      {category === 'projects' && (page?.modules || moduleKey) ? (
        <label className="crm-project-filter">
          Направление проекта
          <select value={moduleKey} onChange={(e) => chooseModule(e.target.value)}>
            <option value="">
              Все направления · {Object.values(page?.modules ?? {}).reduce((a, b) => a + b, 0)}
            </option>
            {[
              ...new Set([
                'electronics',
                'robotics',
                'blocks',
                'three-d',
                ...Object.keys(page?.modules ?? {}),
              ]),
            ].map((m) => (
              <option value={m} key={m}>
                {m === 'blocks' ? 'Scratch' : publicModuleName(m)} · {page?.modules?.[m] ?? 0}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {page && !page.items.length && !busy ? <p>Сохранившихся записей нет.</p> : null}
      {document ? (
        <section
          tabIndex={-1}
          ref={previewRef}
          className="crm-inspect"
          aria-label="Просмотр проекта"
        >
          <CrmDocumentView value={document} />
          <button type="button" onClick={() => setDocument(null)}>
            Закрыть просмотр
          </button>
        </section>
      ) : null}
      {category === 'projects' ? (
        <ul className="classroom-work-card-list" aria-busy={busy}>
          {page?.items.map((item) => (
            <ClassroomWorkCard
              key={item.id}
              projectId={item.id}
              title={item.title ?? item.id}
              moduleKey={item.module ?? 'all'}
              moduleLabel={publicModuleName(item.module ?? 'all')}
              archived={item.status === 'archived'}
              createdAt={item.occurredAt}
              updatedAt={item.updatedAt ?? item.occurredAt}
              usage={item.usage}
              snapshotUrl={
                item.snapshotRevision
                  ? crmProjectSnapshotUrl(subject, item.id, item.snapshotRevision)
                  : null
              }
              onPreview={() => void openProject(item.id)}
            />
          ))}
        </ul>
      ) : (
        <ol className="crm-full-content" data-content={category}>
          {page?.items.map((item) => (
            <li key={item.id} data-author={item.role}>
              {category === 'messages' ? (
                <>
                  {item.title ? <div className="crq-thread">{item.title}</div> : null}
                  <strong>{item.role === 'user' ? 'Пользователь' : 'ИИ'}</strong>
                  <p className="crm-message-text">{item.text}</p>
                  <small>
                    {item.state === 'complete'
                      ? 'Завершено'
                      : item.state === 'stopped'
                        ? 'Остановлено'
                        : item.state}
                    <CrmInfo title="Сведения о сообщении">
                      <p>Диалог · {item.threadId}</p>
                      <p>Запрос · {item.requestId}</p>
                    </CrmInfo>
                  </small>
                </>
              ) : category === 'sessions' ? (
                <>
                  <strong>
                    Вход:{' '}
                    {item.state === 'revoked'
                      ? 'Завершён'
                      : item.state === 'expired'
                        ? 'Срок истёк'
                        : 'Действует'}
                  </strong>
                  <span>
                    Последняя связь:{' '}
                    {item.lastSeenAt
                      ? new Date(item.lastSeenAt).toLocaleString('ru-RU')
                      : 'Не зафиксирована'}
                  </span>
                  <small>Сессия: {item.id}</small>
                </>
              ) : (
                <>
                  <strong>{item.eventType}</strong>
                  <span>
                    {item.module ?? 'Система'} · {item.state}
                  </span>
                  <span>
                    IP: {item.ipAddress ?? 'Не зафиксирован'} ·{' '}
                    {item.device ?? 'Устройство не зафиксировано'}
                  </span>
                </>
              )}
              <time dateTime={item.occurredAt}>
                {new Date(item.occurredAt).toLocaleString('ru-RU')}
              </time>
            </li>
          ))}
        </ol>
      )}
      {page?.next && !failure ? (
        <button type="button" disabled={busy} onClick={() => void load(page.next)}>
          Ещё записи
        </button>
      ) : null}
    </section>
  );
}
