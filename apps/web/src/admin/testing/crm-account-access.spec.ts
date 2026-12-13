// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { AccountRecoveryPage } from '../../pages/AccountRecoveryPage';
import { CrmAccountAccess } from '../CrmAccountAccess';
import { crmApi } from '../crm-user-api';
import { crmProfileFixture } from './crm-user.fixture';
it('erases the recovery fragment before SDK initialization and submits only the proof and matching passwords', async () => {
  const proof = 'a'.repeat(43),
    replaceState = vi.fn();
  const win = {
    location: { pathname: '/', search: '?recover-account', hash: '#' + proof },
    history: { replaceState },
    __asaTakeEmailProof: undefined as undefined | (() => string),
  };
  runInNewContext(readFileSync('apps/web/public/email-proof-bootstrap.js', 'utf8'), {
    window: win,
  });
  expect(replaceState).toHaveBeenCalledWith(null, '', '/?recover-account');
  expect(win.__asaTakeEmailProof?.()).toBe(proof);
  expect(win.__asaTakeEmailProof).toBeUndefined();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ changed: true }) }));
  vi.stubGlobal('fetch', fetch);
  const el = document.createElement('div'),
    root = createRoot(el);
  try {
    await act(async () => root.render(createElement(AccountRecoveryPage, { token: proof })));
    const submit = () =>
      act(async () => {
        el.querySelector('form')!.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        );
      });
    const [one, two] = el.querySelectorAll('input');
    one!.value = 'strong password';
    await submit();
    expect(fetch).not.toHaveBeenCalled();
    two!.value = one!.value;
    await submit();
    expect(fetch).toHaveBeenCalledWith(
      '/api/crm/v1/recover',
      expect.objectContaining({
        credentials: 'omit',
        body: JSON.stringify({ token: proof, password: 'strong password' }),
      }),
    );
    expect(el.textContent).toContain('Пароль изменён');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
it('requires explicit login confirmation and never provides recovery for closed accounts', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const profile = crmProfileFixture();
  vi.spyOn(crmApi, 'profile').mockResolvedValue({
    ok: true,
    status: 200,
    data: { ...profile, status: 'active', canManageCapabilities: true },
  });
  const el = document.createElement('div'),
    root = createRoot(el);
  const render = (status: string) =>
    act(async () =>
      root.render(
        createElement(CrmAccountAccess, {
          account: { accountId: profile.id, email: profile.email, username: 'login', status },
          onAccessDenied: vi.fn(),
          onChanged: vi.fn(),
        }),
      ),
    );
  try {
    await render('active');
    await act(async () => {
      Array.from(el.querySelectorAll('button'))
        .find((b) => b.textContent === 'Удалить аккаунт')!
        .click();
    });
    expect(el.textContent).toContain('Для удаления введите логин login');
    const erase = el.querySelector<HTMLInputElement>('input[name=erase]')!;
    expect(erase.checked).toBe(false);
    await act(async () => erase.click());
    expect(el.textContent).toContain('Удалить аккаунт и очистить данные');
    await act(async () => {
      el.querySelector('form')!.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
    });
    expect(el.textContent).toContain('в точности');
    await render('closed');
    expect(el.querySelector('button')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
