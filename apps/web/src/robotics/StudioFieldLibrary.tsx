import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { type RoboticsWorldDocument } from '@asa-lab/robotics/world-document';

import { studioFields, studioScene } from './studio-field-library';
import { StudioFieldThumbnail } from './StudioFieldThumbnail';
import { FieldPanelIcon } from './FieldPanelIcon';

type Snapshot = Pick<RoboticsWorldDocument, 'field' | 'initialPose'>;
type Props = {
  world: RoboticsWorldDocument;
  apply: (scene: Snapshot, task?: string) => boolean;
  savedFields?: readonly Snapshot[] | undefined;
  save?: ((fields: readonly Snapshot[]) => boolean) | undefined;
  close: () => void;
  upload: () => void;
  download?: (() => void) | undefined;
};

export default function StudioFieldLibrary({
  world,
  apply,
  close,
  upload,
  download,
  savedFields = [],
  save,
}: Props) {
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
  function store() {
    const label = window.prompt('Название поля', current)?.trim();
    if (!label || !save) return;
    const entries = savedFields.filter((s) => s.field.templateLabel !== label);
    if (
      entries.length < savedFields.length &&
      !window.confirm('Заменить своё поле «' + label + '»?')
    )
      return;
    if (entries.length >= 8 || label.length > 60) {
      setError('Сохраните до восьми полей с названием не длиннее 60 символов.');
      return;
    }
    if (
      save([
        { field: { ...world.field, templateLabel: label }, initialPose: world.initialPose },
        ...entries,
      ])
    ) {
      setSaved(true);
      setError('');
    } else setError('Не удалось сохранить поле в проекте.');
  }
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
        Текущее поле: <strong>{current}</strong> · {world.field.widthMeters.toLocaleString('ru-RU')}{' '}
        × {world.field.heightMeters.toLocaleString('ru-RU')} м
      </p>
      <nav className="fm-tabs" aria-label="Поля">
        <button type="button" aria-pressed={!saved} onClick={() => setSaved(false)}>
          Трассы <span>{fields.length}</span>
        </button>
        <button type="button" aria-pressed={saved} onClick={() => setSaved(true)}>
          Мои поля <span>{savedFields.length}</span>
        </button>
      </nav>
      {error && (
        <div role="alert" className="fm-error">
          {error}
        </div>
      )}
      <div className="fm-gallery-scroll" key={String(saved)}>
        {saved ? (
          savedFields.length ? (
            <div className="fm-field-grid">
              {savedFields.map((scene, index) => (
                <article key={index} className="fm-field-card">
                  <button
                    type="button"
                    aria-label={'Открыть своё поле: ' + scene.field.templateLabel}
                    onClick={() => open(scene)}
                  >
                    <span className="fm-field-image">
                      <StudioFieldThumbnail {...scene} />
                    </span>
                    <span className="fm-field-description">
                      <strong>{scene.field.templateLabel}</strong>
                    </span>
                  </button>
                  <div className="fm-entry-tools">
                    <span>
                      {scene.field.widthMeters} × {scene.field.heightMeters} м
                    </span>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={'Удалить поле ' + scene.field.templateLabel}
                      onClick={() => {
                        if (
                          window.confirm(
                            'Удалить поле «' + scene.field.templateLabel + '» из проекта?',
                          )
                        )
                          save?.(savedFields.filter((_, i) => i !== index));
                      }}
                    >
                      <FieldPanelIcon name="remove" />
                    </button>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="fm-empty">
              <FieldPanelIcon name="field" />
              <h3>Здесь будут ваши поля</h3>
              <p>Расставьте предметы и сохраните поле. Его миниатюра появится в этом списке.</p>
              <button type="button" className="button primary" onClick={store}>
                Сохранить текущее поле
              </button>
            </div>
          )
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
                {item.id !== 'empty' && (
                  <div className="fm-entry-tools fm-lesson-tools">
                    <button
                      type="button"
                      className="button"
                      data-fm-lesson={item.id}
                      aria-label={'Загрузить задание целиком: ' + item.label}
                      onClick={() => {
                        if (
                          !window.confirm(
                            'Загрузить задание «' +
                              item.label +
                              '»? Поле, сборка и её блоки заменятся. Текстовые черновики сохранятся.',
                          )
                        )
                          return;
                        if (apply(item.scene, item.id)) close();
                        else setError('Не удалось открыть задание. Проверьте проект.');
                      }}
                    >
                      <FieldPanelIcon name="perspective" />
                      <span>Загрузить задание целиком</span>
                    </button>
                    <small>Поле, сборка и программа</small>
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </div>
      <footer className="fm-gallery-footer">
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
          <button type="button" className="button" onClick={download}>
            <FieldPanelIcon name="download" />
            Скачать поле
          </button>
        )}
        {save && (
          <button type="button" className="button primary" onClick={store}>
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              aria-hidden="true"
            >
              <path d="M4 3h12l5 5v13H3V3ZM7 3v6h9V3M7 21v-8h10v8" />
            </svg>
            В мои поля
          </button>
        )}
      </footer>
    </dialog>,
    document.body,
  );
}
