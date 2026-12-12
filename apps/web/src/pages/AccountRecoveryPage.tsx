import { useState, useRef, type FormEvent } from 'react';
import '../admin/crm-account-access.css';
export function AccountRecoveryPage({ token }: { token: string }) {
  const proof = useRef(token),
    lock = useRef(false);
  const [busy, setBusy] = useState(false),
    [done, setDone] = useState(false),
    [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current || !proof.current) return;
    const form = event.currentTarget,
      data = new FormData(form);
    if (data.get('password') !== data.get('repeat')) {
      setError('Пароли не совпадают.');
      return;
    }
    setBusy(true);
    setError('');
    lock.current = true;
    try {
      const response = await fetch('/api/crm/v1/recover', {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: proof.current, password: data.get('password') }),
      });
      if (response.ok && (await response.json()).changed === true) {
        proof.current = '';
        form.reset();
        setDone(true);
      } else
        setError(
          response.status === 429
            ? 'Слишком много попыток. Попробуйте позже.'
            : response.status === 400
              ? 'Ссылка истекла, отозвана или уже использована. Запросите новую у администратора.'
              : 'Не удалось сохранить пароль. Повторите попытку.',
        );
    } catch {
      setError('Нет ответа сервера. Проверьте вход с новым паролем перед повтором.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <main className="crm-recovery login-card">
      <p>ASA Lab · Восстановление доступа</p>
      <h1>{done ? 'Пароль изменён' : 'Новый пароль'}</h1>
      {done ? (
        <p role="status">Прежние сеансы завершены. Войдите с новым паролем.</p>
      ) : !token ? (
        <p role="alert">
          Откройте полную ссылку от администратора. При обновлении страницы нужно открыть её заново.
        </p>
      ) : (
        <form onSubmit={submit}>
          <p>Придумайте пароль от 10 до 200 символов. Не передавайте его администратору.</p>
          <label>
            Новый пароль
            <input
              type="password"
              autoComplete="new-password"
              name="password"
              required
              minLength={10}
              maxLength={200}
            />
          </label>
          <label>
            Повторите пароль
            <input
              type="password"
              autoComplete="new-password"
              name="repeat"
              required
              minLength={10}
              maxLength={200}
            />
          </label>
          {error ? <p role="alert">{error}</p> : null}
          <button className="btn-primary" disabled={busy}>
            {busy ? 'Сохраняем…' : 'Сохранить новый пароль'}
          </button>
        </form>
      )}
      <a href="/?recovered=1#/sign-in">Перейти ко входу</a>
    </main>
  );
}
