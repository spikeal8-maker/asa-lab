export const names = { field: 'Поле', robot: 'Робот', sensors: 'Датчики', pen: 'Рисунок пера' };
export type Kind = keyof typeof names;
export type Rect = { x: number; y: number; w: number; h: number };
type Frames = Partial<Record<Kind, Rect>>;
type Layout = { items: Kind[]; desktop: Frames; compact: Frames };
const key = (projectId: string) => 'asa-lab:robotics:layout:' + projectId + ':windows:v1';
export function decodeWindows(raw: string | null): Layout {
  const result: Layout = { items: [], desktop: {}, compact: {} };
  if (!raw || raw.length > 4096) return result;
  try {
    const parsed = JSON.parse(raw);
    const kinds = Object.keys(names) as Kind[];
    if (Array.isArray(parsed?.items)) {
      for (const k of parsed.items)
        if (kinds.includes(k) && !result.items.includes(k)) result.items.push(k);
    }
    for (const size of ['desktop', 'compact'] as const)
      for (const k of kinds) {
        const box = parsed?.[size]?.[k];
        if (!box) continue;
        const { x, y, w, h } = box;
        if ([x, y, w, h].every(Number.isFinite) && w > 0 && h > 0) result[size][k] = { x, y, w, h };
      }
  } catch {
    /* An incomplete preference must never prevent opening a project. */
  }
  return result;
}
export function loadWindows(projectId: string) {
  try {
    return decodeWindows(localStorage.getItem(key(projectId)));
  } catch {
    return decodeWindows(null);
  }
}
export function saveWindows(projectId: string, layout?: Layout) {
  try {
    if (layout) localStorage.setItem(key(projectId), JSON.stringify(layout));
    else localStorage.removeItem(key(projectId));
  } catch {
    /* Private browsing and full storage still allow an in-memory layout. */
  }
}

// Persist even untouched windows on open. Raising one window changes the
// stacking order but must never change the initial placement of its neighbours.
export function stackWindows(layout: Layout, items: Kind[]): Layout {
  const next = { items, desktop: { ...layout.desktop }, compact: { ...layout.compact } };
  items.forEach((kind, index) => {
    const h = kind === 'sensors' ? 224 : 278;
    next.desktop[kind] ??= {
      x: 28 + (index % 2) * 382,
      y: 32 + Math.floor(index / 2) * 290 + index * 16,
      w: 366,
      h,
    };
    next.compact[kind] ??= { x: 8 + index * 12, y: 12 + index * 46, w: 304, h: Math.min(h, 244) };
  });
  return next;
}
