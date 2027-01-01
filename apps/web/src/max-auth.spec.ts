// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isMaxLaunchLocation, readMaxInitData } from './max-auth';

function location(pathname: string, hash = ''): Location {
  return { pathname, hash } as Location;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('MAX mini-app launch data', () => {
  it('recognizes the dedicated mini-app path even before Bridge supplies initData', () => {
    expect(isMaxLaunchLocation(location('/max-login'))).toBe(true);
    expect(isMaxLaunchLocation(location('/max-login/'))).toBe(true);
    expect(isMaxLaunchLocation(location('/'))).toBe(false);
  });

  const launch = () => location('/max-login/', '#WebAppData=query_id%3Dlegacy%26hash%3Dold');
  const sdk = () =>
    document.querySelector<HTMLScriptElement>('script[src="https://st.max.ru/js/max-web-app.js"]');

  it('uses a native bridge immediately, ahead of the signed fragment', async () => {
    vi.stubGlobal('WebApp', { initData: 'query_id=bridge&hash=signed' });
    expect(await readMaxInitData(launch())).toBe('query_id=bridge&hash=signed');
    expect(sdk()).toBeNull();
  });

  it('does not consume WebApp or fragments on other routes', async () => {
    vi.stubGlobal('WebApp', { initData: 'query_id=bridge&hash=signed' });
    for (const path of ['/', '/confirm-email', '/max-login-other', '/max-login/sub']) {
      expect(await readMaxInitData(location(path, '#WebAppData=ignored'))).toBeNull();
    }
    expect(sdk()).toBeNull();
  });

  it('never waits beyond a single deadline for both native page load and SDK', async () => {
    vi.useFakeTimers();
    vi.spyOn(document, 'readyState', 'get').mockReturnValue('interactive');
    const result = readMaxInitData(launch());
    vi.advanceTimersByTime(4500);
    expect(sdk()).toBeNull();
    window.dispatchEvent(new Event('load'));
    expect(sdk()?.referrerPolicy).toBe('no-referrer');
    vi.advanceTimersByTime(500);
    expect(await result).toBe('query_id=legacy&hash=old');
    expect(sdk()).toBeNull();
  });

  it('does not start the SDK after an expired page load deadline', async () => {
    vi.useFakeTimers();
    vi.spyOn(document, 'readyState', 'get').mockReturnValue('loading');
    const result = readMaxInitData(location('/max-login'));
    vi.advanceTimersByTime(5000);
    expect(await result).toBeNull();
    window.dispatchEvent(new Event('load'));
    expect(sdk()).toBeNull();
  });

  it('discards a stale launch and oversized values', async () => {
    vi.stubGlobal('WebApp', { initData: 'X'.repeat(16385) });
    const large = readMaxInitData(location('/max-login', '#WebAppData=' + 'X'.repeat(16385)));
    sdk()!.dispatchEvent(new Event('load'));
    expect(await large).toBeNull();
    const url = new URL('https://asa.example/max-login#WebAppData=legacy');
    const stale = readMaxInitData(url as unknown as Location);
    url.pathname = '/';
    vi.stubGlobal('WebApp', { initData: 'stale' });
    sdk()!.dispatchEvent(new Event('load'));
    expect(await stale).toBeNull();
  });
});
