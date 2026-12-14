import { CrmIcon, CrmInfo } from './CrmIcons';
import { useState, useRef, useEffect, type FormEvent } from 'react';
import { call, type AdminAccount } from './admin-api';
import { crmApi } from './crm-user-api';
import './crm-account-access.css';

type Action = 'issue' | 'cancel' | 'close';
const labels = {
  issue: 'Создать ссылку восстановления',
  cancel: 'Отозвать ссылку',
  close: 'Удалить аккаунт',
};
export function CrmAccountAccess({
  account,
  onChanged,
  onAccessDenied,
}: {
  account: Pick<AdminAccount, 'accountId' | 'status' | 'username' | 'email'>;
  onChanged: () => void;
  onAccessDenied: () => void;
}) {
  const [action, choose] = useState<Action | null>(null),
    [busy, setBusy] = useState(false);
  const [erase, selectErase] = useState(false);
  const [result, setResult] = useState<{ url: string; until: string } | null>(null),
    [notice, setNotice] = useState('');
  const [version, setVersion] = useState(''),
    [error, setError] = useState('');
  const serial = useRef(0),
    lock = useRef(false);
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  useEffect(() => {
    if (!result) return;
    const timeout = setTimeout(
      () => {
        setResult(null);
        setNotice('Срок ссылки истёк.');
      },
      Math.max(0, Date.parse(result.until) - Date.now()),
    );
    return () => clearTimeout(timeout);
  }, [result]);
  if (account.status === 'closed') return <p>Аккаунт удалён. Вход закрыт, почта освобождена.</p>;
  async function open(next: Action | null) {
    const current = ++serial.current;
    choose(next);
    selectErase(false);
    setVersion('');
    setError('');
    setNotice('');
    setResult(null);
    if (!next) return;
    const reply = await crmApi.profile({ kind: 'account', targetId: account.accountId });
    if (current !== serial.current) return;
    if (!reply.ok) {
      if ([401, 403].includes(reply.status)) return onAccessDenied();
      setError('Не удалось проверить актуальность аккаунта.');
      return;
    }
    if (
      reply.data.id !== account.accountId ||
      reply.data.email !== account.email ||
      reply.data.status !== account.status ||
      !reply.data.canManageCapabilities
    ) {
      setError('Данные изменились. Обновите карточку.');
      return;
    }
    setVersion(reply.data.version);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || !version || lock.current) return;
    const current = serial.current,
      form = event.currentTarget,
      data = new FormData(form);
    if (action === 'close' && data.get('confirm') !== account.username) {
      setError('Введите логин без @ в точности как в карточке.');
      return;
    }
    const requested = action === 'close' && data.get('erase') === 'yes' ? 'erase' : action;
    lock.current = true;
    setBusy(true);
    setError('');
    const pending = call<{ token?: string; expiresAt?: string; action: Action | 'erase' }>(
      '/api/crm/v1/users/account/' + encodeURIComponent(account.accountId) + '/access',
      {
        method: 'PUT',
        body: JSON.stringify({
          action: requested,
          version,
          reason: data.get('reason'),
          password: data.get('password') ?? undefined,
          confirm: data.get('confirm') ?? undefined,
        }),
      },
    );
    const field = form.elements.namedItem('password') as HTMLInputElement | null;
    if (field) field.value = '';
    const reply = await pending;
    if (current !== serial.current) return;
    setBusy(false);
    lock.current = false;
    if (!reply.ok) {
      if (reply.status === 401 || reply.status === 403) return onAccessDenied();
      setError(reply.error.message);
      return;
    }
    if (reply.data.action !== requested) {
      setError('Обновите данные перед повтором.');
      return;
    }
    choose(null);
    if (action === 'issue' && reply.data.token && reply.data.expiresAt) {
      setResult({
        url: window.location.origin + '/?recover-account#' + reply.data.token,
        until: reply.data.expiresAt,
      });
    } else if (action === 'cancel') setNotice('Все ранее выданные ссылки отозваны.');
    else if (action === 'close') {
      setNotice(
        requested === 'erase'
          ? 'Аккаунт удалён. Профиль и личные чаты очищены.'
          : 'Аккаунт удалён, почта освобождена.',
      );
      onChanged();
    }
  }
  return (
    <section className="crm-access" aria-label="Восстановление и удаление">
      <header>
        <CrmIcon name="key" />
        <h3>
          {action === 'issue'
            ? 'Восстановление пароля'
            : action === 'close'
              ? 'Удаление аккаунта'
              : action === 'cancel'
                ? 'Отзыв ссылки'
                : 'Пароль и аккаунт'}
        </h3>
        <CrmInfo title="Как восстановить доступ">
          <p>
            Сначала проверьте личность пользователя. Передайте ссылку лично. Почта и MAX для этого
            не нужны.
          </p>
          <p>
            Пользователь задаёт пароль сам. Новая ссылка отменяет предыдущую. Старый пароль
            действует до завершения восстановления.
          </p>
        </CrmInfo>
      </header>
      {!action ? (
        <div className="crm-access-actions">
          {account.status === 'active' ? (
            <button className="btn-secondary" type="button" onClick={() => void open('issue')}>
              {labels.issue}
            </button>
          ) : (
            <span>Для восстановления сначала разрешите вход.</span>
          )}
          <button type="button" className="btn-secondary" onClick={() => void open('cancel')}>
            {labels.cancel}
          </button>
          <button type="button" className="admin-danger-button" onClick={() => void open('close')}>
            {labels.close}
          </button>
        </div>
      ) : (
        <form key={action} onSubmit={submit}>
          {action === 'close' ? (
            <>
              <p>
                Будет закрыт вход в @{account.username} и освобождена почта{' '}
                {account.email ?? ' (не указана)'}. Сеансы завершатся. Восстановить вход нельзя.
              </p>
              <label className="crm-erase-option">
                <input
                  type="checkbox"
                  name="erase"
                  value="yes"
                  checked={erase}
                  onChange={(e) => selectErase(e.target.checked)}
                  disabled={busy}
                />
                <span>Также безвозвратно очистить профиль и личные чаты ИИ со всеми файлами</span>
              </label>
              <small>
                Проекты, публикации, ученические места, служебные связи, журнал действий и расход ИИ
                сохранятся.
              </small>
              <label>
                Для удаления введите логин {account.username}
                <input name="confirm" required autoComplete="off" />
              </label>
            </>
          ) : null}
          {action === 'issue' && <small>Для @{account.username} · один раз · 15 минут</small>}
          <label>
            Причина
            <input
              name="reason"
              minLength={3}
              maxLength={500}
              required
              placeholder="Например, потерян доступ"
              aria-label="Основание для журнала"
            />
          </label>
          {action !== 'cancel' ? (
            <label>
              Пароль администратора
              <input
                type="password"
                name="password"
                aria-label="Ваш пароль администратора"
                autoComplete="current-password"
                maxLength={200}
                required
              />
            </label>
          ) : null}
          <div className="crm-access-actions">
            <button
              disabled={!version || busy}
              className={action === 'close' ? 'admin-danger-button' : 'btn-primary'}
            >
              {busy
                ? 'Выполняем…'
                : action === 'close' && erase
                  ? 'Удалить аккаунт и очистить данные'
                  : labels[action]}
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={busy}
              onClick={() => void open(null)}
            >
              Отмена
            </button>
          </div>
        </form>
      )}
      {result ? (
        <div>
          <label>
            Ссылка видна один раз, до {new Date(result.until).toLocaleTimeString('ru-RU')}
            <input readOnly value={result.url} onFocus={(e) => e.currentTarget.select()} />
          </label>
          <div className="crm-access-actions">
            <button
              type="button"
              className="btn-primary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(result.url);
                  setNotice('Ссылка скопирована.');
                } catch {
                  setNotice('Выделите ссылку и скопируйте вручную.');
                }
              }}
            >
              Скопировать ссылку
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setResult(null);
                setNotice('Ссылка скрыта и действует до истечения срока.');
              }}
            >
              Скрыть
            </button>
          </div>
        </div>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
