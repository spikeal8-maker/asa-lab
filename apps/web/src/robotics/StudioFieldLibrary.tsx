import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { type RoboticsWorldDocument } from '@asa-lab/robotics/world-document';
import { studioFields, studioScene } from './studio-field-library';
import { StudioFieldThumbnail } from './StudioFieldThumbnail';
import { FieldPanelIcon } from './FieldPanelIcon';

type Snapshot = Pick<RoboticsWorldDocument, 'field' | 'initialPose'>;
type Props = {
  world: RoboticsWorldDocument;
  apply: (scene: Snapshot) => boolean;
  close: () => void;
  upload: () => void;
  download?: (() => void) | undefined;
};

export default function StudioFieldLibrary({ world, apply, close, upload, download }: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const current = world.field.templateLabel ?? 'Моё поле';
  const fields = useMemo(() => studioFields.map((t) => ({ ...t, scene: studioScene(t) })), []);
  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, []);
  function open(scene: Snapshot) {
    if (
      !window.confirm(
        'Открыть поле «' +
          scene.field.templateLabel +
          '»? Размеры, предметы и старт заменятся. Робот и программы сохранятся.',
      )
    )
      return;
    if (apply(scene)) close();
    else
      setError(
        'Не удалось разместить эту сборку. Проверьте её размеры и начальное положение на поле.',
      );
  }
  return createPortal(
    <dialog
      className="fm-dialog fm-gallery"
      ref={modal}
      aria-labelledby="fm-title"
      onCancel={close}
    >
      <header>
        <div>
          <span className="fm-eyebrow">ASA LAB · ПОЛЕ</span>
          <h2 id="fm-title">Выберите поле</h2>
        </div>
        <button type="button" className="icon-button" aria-label="Закрыть окно" onClick={close}>
          ×
        </button>
      </header>
      <p className="fm-current-field">
        Текущее поле <strong>{current}</strong> · {world.field.widthMeters.toLocaleString('ru-RU')}{' '}
        × {world.field.heightMeters.toLocaleString('ru-RU')} м
      </p>
      <nav className="fm-tabs" aria-label="Поля">
        <button type="button" aria-pressed={!saved} onClick={() => setSaved(false)}>
          Трассы <span>{fields.length}</span>
        </button>
        <button type="button" aria-pressed={saved} onClick={() => setSaved(true)}>
          Мои поля
        </button>
      </nav>
      {error && (
        <div role="alert" className="fm-error">
          {error}
        </div>
      )}
      <div className="fm-gallery-scroll" key={String(saved)}>
        {saved ? (
          <div className="fm-empty">
            <FieldPanelIcon name="field" />
            <h3>{current}</h3>
            <p>
              Поле хранится вместе с роботом в проекте ASA Lab. Чтобы использовать его в другом
              проекте, откройте сохранённый файл поля.
            </p>
            <button
              type="button"
              className="button primary"
              onClick={() => {
                close();
                upload();
              }}
            >
              Открыть файл поля
            </button>
          </div>
        ) : (
          <div className="fm-field-grid">
            {fields.map((item) => (
              <article key={item.id} className="fm-field-card">
                <button
                  type="button"
                  data-fm-preset={item.id}
                  aria-label={'Открыть поле: ' + item.label}
                  onClick={() => open(item.scene)}
                >
                  <span className="fm-field-image">
                    <StudioFieldThumbnail {...item.scene} />
                  </span>
                  <span className="fm-field-description">
                    <span className="fm-field-title">
                      <strong>{item.label}</strong>
                      <span className="fm-field-size">{item.size}</span>
                    </span>
                    <small>{item.description}</small>
                  </span>
                </button>
              </article>
            ))}
          </div>
        )}
      </div>
      <footer className="fm-gallery-footer">
        <span>Сохранение проекта включает поле и точку старта</span>
        <button
          type="button"
          className="button"
          onClick={() => {
            close();
            upload();
          }}
        >
          <FieldPanelIcon name="upload" />
          Открыть файл
        </button>
        {download && (
          <button type="button" className="button primary" onClick={download}>
            <FieldPanelIcon name="download" />
            Скачать поле
          </button>
        )}
      </footer>
    </dialog>,
    document.body,
  );
}
