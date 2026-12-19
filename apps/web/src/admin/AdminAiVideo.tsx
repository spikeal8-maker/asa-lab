import './ai-media-admin.css';
import { useState } from 'react';
import { AdminPolzaCatalog } from './AdminPolzaCatalog';

export function AdminAiVideo({
  connected,
  onAccessDenied,
}: {
  connected: boolean;
  onAccessDenied: () => void;
}) {
  const [kind, setKind] = useState<'video' | '3d' | 'audio'>('video');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <section className="asa-ai-integration-panel" aria-label="Настройки видео">
      <div role="group" aria-label="Тип генерации" className="asa-polza-media-tabs">
        {(['video', '3d', 'audio'] as const).map((k) => (
          <button
            type="button"
            key={k}
            aria-pressed={kind === k}
            disabled={busy || dirty}
            onClick={() => setKind(k)}
          >
            {k === 'video' ? 'Видео' : k === 'audio' ? 'Звук' : '3D-модели'}
          </button>
        ))}
      </div>
      <AdminPolzaCatalog
        kind={kind}
        connected={connected}
        onDirtyChange={setDirty}
        onBusyChange={setBusy}
        onAccessDenied={onAccessDenied}
      />
    </section>
  );
}
