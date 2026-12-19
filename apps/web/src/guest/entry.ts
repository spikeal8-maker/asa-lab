const workshopHashes = new Set([
  '',
  '#/',
  '#home',
  '#robot',
  '#assembly',
  '#track',
  '#electro',
  '#code',
  '#cad',
  '#ai',
  '#games',
  '#chess',
  '#checkers',
  '#schulte',
  '#reaction',
  '#memory',
  '#story',
  '#projects',
  '#tour',
  '#about',
  '#resume',
  '#inside',
  '#create-game',
  '#track-code',
  '#electro-code',
]);

// Only inspect a plain guest entry. Never carry callback parameters or unknown
// fragments into the static document, or redirect the guest document itself.
export function guestDestination(
  location: Pick<Location, 'pathname' | 'search' | 'hash'>,
  enabledByDefault: boolean,
): string | null {
  const { pathname, search, hash } = location;
  if (pathname !== '/' || !workshopHashes.has(hash)) return null;
  const query = new URLSearchParams(search);
  const variants = query.getAll('guest');
  if (variants.length > 1 || (variants.length === 1 && variants[0] !== 'lab')) return null;
  if (!enabledByDefault && !variants.length) return null;
  for (const key of query.keys()) {
    if (key !== 'guest' && !/^utm_(source|medium|campaign|content|term)$/.test(key)) return null;
  }
  return '/guest-lab/index.html' + (hash === '#/' ? '' : hash);
}

export function hasGuestTransfer(): boolean {
  try {
    return Boolean(window.sessionStorage.getItem('asa.flow.pending.v1'));
  } catch {
    return false;
  }
}
