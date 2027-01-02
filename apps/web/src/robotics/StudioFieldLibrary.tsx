import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { type RoboticsWorldDocument } from '@asa-lab/robotics/world-document';

import { cargoTerminal } from './studio-cargo-field';
import { studioFields, studioScene, trainingCourses } from './studio-field-library';
import { StudioFieldThumbnail } from './StudioFieldThumbnail';
import { FieldPanelIcon } from './FieldPanelIcon';

type Snapshot = Pick<RoboticsWorldDocument, 'field' | 'initialPose'>;
const stackTasks = [
  { id: 'asa-stack-ev3', label: 'Штабель · EV3' },
  { id: 'asa-stack-arm-parallel', label: 'Штабель · Параллельный' },
  { id: 'asa-stack-arm-articulated', label: 'Штабель · Угловой' },
  { id: 'asa-stack-arm-articulated-long', label: 'Штабель · Длинный' },
  { id: 'asa-stack-user', label: 'Штабель · TT' },
  { id: 'asa-stack-round', label: 'Штабель · N20' },
  { id: 'asa-stack-current', label: 'Штабель · моя сборка' },
];
function stackGoal(id: string) {
  return (
    'В зоне A1 поставьте жёлтый ящик на синий. Оба подвижные, по 60 г, ребро 40 мм.' +
    (id === 'asa-stack-ev3'
      ? ' EV3 опустит вилку до касания опоры и отъедет назад.'
      : id.startsWith('asa-stack-arm-')
        ? ' Манипулятор поднимет ящик и повернётся на 90° к опоре.'
        : '')
  );
}
type Props = {
  world: RoboticsWorldDocument;
  canStackWithCurrent?: boolean;
  arduino?: boolean;
  apply: (scene: Snapshot, task?: string) => boolean;
  savedFields?: readonly Snapshot[] | undefined;
  save?: ((fields: readonly Snapshot[]) => boolean) | undefined;
  currentLabel: string;
  startSaving?: boolean;
  close: () => void;
  upload: () => void;
  download?: (() => void) | undefined;
};

export default function StudioFieldLibrary({
  world,
  currentLabel: current,
  startSaving = false,
  canStackWithCurrent = false,
  arduino = false,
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
  const [expanded, setExpanded] = useState<string>();
  const [cargoChoice, setCargoChoice] = useState('asa-cargo');
  const availableStacks = stackTasks.filter(
    (task) => task.id !== 'asa-stack-current' || canStackWithCurrent,
  );
  const stack = availableStacks.find((task) => task.id === cargoChoice);
  const fields = useMemo(
    () => [
      cargoTerminal(),
      ...[
        ...trainingCourses,
        ...studioFields.filter(
          (item) =>
            item.id !== 'multilevel' &&
            item.id !== 'campus-levels-v24' &&
            !item.id.startsWith('arm-articulated-long'),
        ),
      ].map((t) => ({ ...t, scene: studioScene(t) })),
    ],
    [],
  );
  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, []);
  type Decision = { title: string; description: string; submit: string; action: () => void };
  const [decision, ask] = useState<Decision>();
  const [naming, setNaming] = useState(startSaving);
  const directSave = useRef(startSaving);
  const [name, setName] = useState(current);
  const [rename, setRename] = useState<number>();
  const sheet = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = sheet.current!;
    if (naming || decision) {
      dialog.showModal();
      dialog.querySelector('input')?.select();
    } else dialog.close();
    return () => dialog.close();
  }, [naming, decision]);
  function dismiss() {
    if (directSave.current) close();
    ask(undefined);
    setNaming(false);
  }
  function store(index?: number) {
    setError('');
    setRename(index);
    setName(index === undefined ? current : (savedFields[index]?.field.templateLabel ?? current));
    setNaming(true);
  }
  function submit() {
    if (!save) return;
    const label = name.trim();
    if (!label || label.length > 60) return;
    const scene = rename === undefined ? world : savedFields[rename]!;
    const entries = savedFields.filter((s, i) => i !== rename && s.field.templateLabel !== label);
    const replace = () => {
      if (entries.length >= 8) {
        directSave.current = false;
        dismiss();
        setError('В проекте можно сохранить до восьми полей.');
        return;
      }
      if (
        save([
          { field: { ...scene.field, templateLabel: label }, initialPose: scene.initialPose },
          ...entries,
        ])
      ) {
        dismiss();
        setSaved(true);
        setError('');
      } else {
        directSave.current = false;
        dismiss();
        setError('Не удалось сохранить поле в проекте.');
      }
    };
    if (savedFields.some((s, i) => i !== rename && s.field.templateLabel === label)) {
      setNaming(false);
      ask({
        title: 'Заменить своё поле?',
        description: 'Поле «' + label + '» уже есть в этом проекте.',
        submit: 'Заменить',
        action: replace,
      });
    } else replace();
  }
  function open(scene: Snapshot, id?: string) {
    const label = scene.field.templateLabel;
    const loadingStack = stack && id === stack.id;
    ask({
      title: id ? 'Загрузить задание целиком?' : 'Открыть поле?',
      description:
        (arduino && id
          ? 'Задание откроется в упрощённом режиме. Схема и программа Arduino сохранятся. '
          : '') +
        (loadingStack
          ? '«' +
            label +
            '». ' +
            stack.label +
            '. ' +
            stackGoal(stack.id) +
            ' ' +
            (id === 'asa-stack-current'
              ? 'Поле и блоки заменятся. Настройки вашей сборки и текстовые черновики сохранятся.'
              : 'Загрузим стандартного робота и заменим поле и блоки. Сборки в гараже и текстовые черновики сохранятся.')
          : '«' +
            label +
            '». ' +
            (id
              ? 'Поле, сборка и её блоки заменятся. Текстовые черновики сохранятся.'
              : 'Размеры, предметы и старт заменятся. Робот и программы сохранятся.')),
      submit: id ? 'Загрузить задание' : 'Открыть поле',
      action: () => {
        dismiss();
        try {
          if (apply(scene, id)) close();
          else
            setError(
              'Не удалось разместить эту сборку. Проверьте её размеры и начальное положение на поле.',
            );
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : 'Не удалось открыть задание.');
        }
      },
    });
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
                      aria-label={'Переименовать поле ' + scene.field.templateLabel}
                      onClick={() => store(index)}
                    >
                      <svg
                        width="15"
                        height="15"
                        aria-hidden="true"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                      >
                        <path d="m4 16 12-12 4 4-12 12-5 1ZM13 7l4 4" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={'Удалить поле ' + scene.field.templateLabel}
                      onClick={() =>
                        ask({
                          title: 'Удалить сохранённое поле?',
                          description:
                            '«' +
                            scene.field.templateLabel +
                            '» исчезнет из списка «Мои поля». Открытая сцена останется на месте.',
                          submit: 'Удалить',
                          action: () => {
                            dismiss();
                            save?.(savedFields.filter((_, i) => i !== index));
                          },
                        })
                      }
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
              <button type="button" className="button primary" onClick={() => store()}>
                Сохранить текущее поле
              </button>
            </div>
          )
        ) : (
          <div className="fm-field-grid">
            {fields.map((item) => {
              const cargo = item.id === 'asa-cargo';
              const description = cargo && stack ? stackGoal(stack.id) : item.description;
              return (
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
                      <small
                        id={'description-' + item.id}
                        className={expanded === item.id ? '' : 'fm-summary'}
                        title={description}
                      >
                        {description}
                      </small>
                    </span>
                  </button>
                  {description && (
                    <button
                      type="button"
                      className="fm-details-toggle"
                      aria-expanded={expanded === item.id}
                      aria-controls={'description-' + item.id}
                      onClick={() => setExpanded(expanded === item.id ? undefined : item.id)}
                    >
                      {expanded === item.id ? 'Свернуть' : 'Подробнее'}
                    </button>
                  )}
                  {item.id !== 'empty' && (!item.id.startsWith('asa-') || cargo) && (
                    <div className="fm-entry-tools fm-lesson-tools">
                      {cargo && (
                        <select
                          className="fm-cargo-task"
                          aria-label="Задание грузового терминала"
                          value={stack?.id ?? item.id}
                          onChange={(event) => setCargoChoice(event.currentTarget.value)}
                        >
                          <option value={item.id}>Подставка · EV3</option>
                          {availableStacks.map((task) => (
                            <option key={task.id} value={task.id}>
                              {task.label}
                            </option>
                          ))}
                        </select>
                      )}
                      <button
                        type="button"
                        className="button"
                        data-fm-lesson={item.id}
                        aria-label={'Загрузить задание целиком: ' + item.label}
                        onClick={() => open(item.scene, cargo && stack ? stack.id : item.id)}
                      >
                        <FieldPanelIcon name="perspective" />
                        <span>Загрузить задание целиком</span>
                      </button>
                      <small>
                        {cargo && stack?.id === 'asa-stack-current'
                          ? 'Поле и блоки для вашей сборки'
                          : 'Поле, сборка и программа'}
                      </small>
                    </div>
                  )}
                </article>
              );
            })}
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
          <button type="button" className="button primary" onClick={() => store()}>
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
      <dialog
        ref={sheet}
        className="fm-dialog fm-sheet"
        aria-labelledby="fm-sheet-title"
        onCancel={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dismiss();
        }}
      >
        <header>
          <div>
            <span className="fm-eyebrow">ASA LAB · ПОЛЕ</span>
            <h2 id="fm-sheet-title">
              {decision?.title ?? (rename === undefined ? 'Сохранить поле' : 'Переименовать поле')}
            </h2>
          </div>
          <button type="button" className="icon-button" aria-label="Закрыть" onClick={dismiss}>
            ×
          </button>
        </header>
        {decision ? (
          <div className="fm-confirm-body">
            <p>{decision.description}</p>
            <footer>
              <button type="button" className="button" onClick={dismiss}>
                Отмена
              </button>
              <button type="button" className="button primary" onClick={decision.action}>
                {decision.submit}
              </button>
            </footer>
          </div>
        ) : (
          <form
            className="fm-name-form"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <label>
              Название поля
              <input
                type="text"
                maxLength={60}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <p>Поле и стартовая позиция сохранятся в этом проекте.</p>
            <footer>
              <button type="button" className="button" onClick={dismiss}>
                Отмена
              </button>
              <button type="submit" className="button primary" disabled={!name.trim()}>
                Сохранить поле
              </button>
            </footer>
          </form>
        )}
      </dialog>
    </dialog>,
    document.body,
  );
}
