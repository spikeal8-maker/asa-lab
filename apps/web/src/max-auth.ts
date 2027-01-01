const MAX_LAUNCH_PATH = '/max-login';

type MaxBridgeGlobal = typeof globalThis & {
  readonly WebApp?: { readonly initData?: unknown };
};

export function isMaxLaunchLocation(location: Location = window.location): boolean {
  return (location.pathname.replace(/\/+$/, '') || '/') === MAX_LAUNCH_PATH;
}

const launchValue = (value: unknown) =>
  typeof value === 'string' && value.length > 0 && value.length <= 16 * 1024 ? value : null;

function bridgeData(): string | null {
  try {
    return launchValue((globalThis as MaxBridgeGlobal).WebApp?.initData);
  } catch {
    return null;
  }
}

/** Only the server can verify either value. Never put the fragment in a URL request. */
function legacyData(location: Location): string | null {
  return launchValue(new URLSearchParams(location.hash.replace(/^#\??/, '')).get('WebAppData'));
}

/** Only a Mini App launch needs the bridge. Even async scripts can hold up load,
 * so wait for native load first. One deadline covers both the page and the SDK. */
export async function readMaxInitData(
  location: Location = window.location,
  signal?: AbortSignal,
): Promise<string | null> {
  if (signal?.aborted || !isMaxLaunchLocation(location)) return null;
  const injected = bridgeData();
  if (injected) return injected;
  const fallback = legacyData(location);
  const href = location.href;
  return new Promise((resolve) => {
    const script = document.createElement('script');
    const timer = window.setTimeout(finish, 5000);
    function finish() {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      window.removeEventListener('load', start);
      script.onload = script.onerror = null;
      script.remove();
      resolve(!signal?.aborted && location.href === href ? (bridgeData() ?? fallback) : null);
    }
    function start() {
      if (location.href !== href || bridgeData()) return finish();
      script.src = 'https://st.max.ru/js/max-web-app.js';
      script.referrerPolicy = 'no-referrer';
      script.onload = script.onerror = finish;
      document.head.append(script);
    }
    signal?.addEventListener('abort', finish, { once: true });
    if (document.readyState === 'complete') start();
    else window.addEventListener('load', start, { once: true });
  });
}

export function leaveMaxLaunch(): void {
  window.history.replaceState(null, '', '/#/');
}
