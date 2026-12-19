import './ai-media-admin.css';
import { AdminPolzaCatalog } from './AdminPolzaCatalog';
export function AdminAiVideo({
  kind,
  connected,
  onDirtyChange,
  onAccessDenied,
}: {
  kind: 'video' | '3d' | 'audio';
  connected: boolean;
  onDirtyChange: (value: boolean) => void;
  onAccessDenied: () => void;
}) {
  return (
    <section
      className="asa-ai-integration-panel"
      aria-label={'Настройки ' + { video: 'видео', '3d': '3D-моделей', audio: 'звука' }[kind]}
    >
      <AdminPolzaCatalog
        key={kind}
        kind={kind}
        connected={connected}
        onDirtyChange={onDirtyChange}
        onAccessDenied={onAccessDenied}
      />
    </section>
  );
}
