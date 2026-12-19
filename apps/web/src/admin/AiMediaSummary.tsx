import { useState, useEffect } from 'react';
import { call } from './admin-api';
const links = [
  ['image', 'Изображения'],
  ['video', 'Видео'],
  ['3d', '3D-модели'],
  ['audio', 'Звук'],
] as const;
export function AiMediaSummary() {
  const [counts, setCounts] = useState<Record<string, number> | null>(null);
  useEffect(() => {
    let live = true;
    void call<{
      credentialCurrent: boolean;
      mediaKinds?: string[];
      items: { kind: string; media?: unknown; active: boolean; selected: boolean }[];
    }>('/api/admin/v1/ai/polza/models')
      .then((r) => {
        if (
          !live ||
          !r.ok ||
          !r.data?.credentialCurrent ||
          !Array.isArray(r.data.items) ||
          !Array.isArray(r.data.mediaKinds)
        )
          return;
        setCounts(
          Object.fromEntries(
            links.map(([k]) => [
              k,
              r.data.mediaKinds?.includes(k)
                ? r.data.items.filter((m) => m.active && m.selected && m.kind === k && m.media)
                    .length
                : 0,
            ]),
          ),
        );
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return (
    <nav className="ai-media-summary" aria-label="Модели генерации">
      {links.map(([kind, title]) => (
        <a
          key={kind}
          href={'#/admin/ai?section=' + (kind === 'image' ? 'comfyui&provider=polza' : kind)}
        >
          {title}
          {counts ? (
            <b title="Моделей из облачного каталога разрешено в чате">{counts[kind]}</b>
          ) : null}
        </a>
      ))}
    </nav>
  );
}
