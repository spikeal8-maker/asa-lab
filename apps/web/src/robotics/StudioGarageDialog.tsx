import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { StudioAssemblyDocument } from '@asa-lab/robotics/document';
import { createCopy, currentCopy, customName, discardCopy, renameCopy } from './studio-garage';
import type { StudioRoverPreset } from './studio-rover';
import './studio-garage.css';

export type GarageAction = 'create' | 'rename' | 'delete';

export function StudioGarageDialog({
  action,
  value,
  initialModel,
  onClose,
  onSave,
}: {
  action: GarageAction;
  value: StudioAssemblyDocument;
  initialModel: StudioRoverPreset;
  onClose: () => void;
  onSave: (next: StudioAssemblyDocument) => boolean;
}) {
  const active = currentCopy(value);
  const [name, setName] = useState(action === 'create' ? customName(value) : (active?.name ?? ''));
  const [model, setModel] = useState(initialModel);
  const [bare, setBare] = useState(true);
  const [error, setError] = useState('');
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    input.current?.select();
    return () => dialog.close();
  }, []);
  const title =
    action === 'create'
      ? 'Создать своего робота'
      : action === 'rename'
        ? 'Переименовать робота'
        : 'Удалить робота?';
  const entries = value.garage?.entries ?? [];
  const full = entries.length >= 32 && action === 'create';
  const duplicate = entries.some(
    (entry) =>
      (action === 'create' || entry.id !== active?.id) &&
      entry.name.toLowerCase() === name.trim().toLowerCase(),
  );
  function save() {
    if (action !== 'delete') {
      if (!name.trim()) return setError('Введите название робота.');
      if (duplicate) return setError('Это название занято. Укажите другое.');
    }
    const next =
      action === 'create'
        ? createCopy(value, name, model, bare)
        : action === 'rename'
          ? renameCopy(value, name)
          : discardCopy(value);
    if (onSave(next)) onClose();
    else setError('Изменения не сохранены. Остановите запуск и проверьте настройки проекта.');
  }
  return createPortal(
    <dialog
      className="studio-garage-dialog"
      aria-labelledby="studio-garage-title"
      ref={ref}
      onCancel={onClose}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!full) save();
        }}
      >
        <h2 id="studio-garage-title">{title}</h2>
        {full ? (
          <p>
            В проекте уже есть 32 своих робота. Чтобы добавить ещё одного, удалите ненужную сборку.
          </p>
        ) : action === 'delete' ? (
          <p>Сборка «{active?.name}» будет удалена из проекта. Исходная модель останется.</p>
        ) : (
          <>
            <label>
              Название робота
              <input
                ref={input}
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setError('');
                }}
                maxLength={48}
                required
              />
            </label>
            {action === 'create' && (
              <>
                <fieldset>
                  <legend>Платформа</legend>
                  <div>
                    <button
                      type="button"
                      aria-pressed={model === 'user'}
                      onClick={() => setModel('user')}
                    >
                      Авторская TT
                    </button>
                    <button
                      type="button"
                      aria-pressed={model === 'round'}
                      onClick={() => setModel('round')}
                    >
                      Круглая N20
                    </button>
                  </div>
                </fieldset>
                <fieldset>
                  <legend>Начать с</legend>
                  <div>
                    <button type="button" aria-pressed={bare} onClick={() => setBare(true)}>
                      Только шасси
                    </button>
                    <button type="button" aria-pressed={!bare} onClick={() => setBare(false)}>
                      Копия сборки
                    </button>
                  </div>
                </fieldset>
                <p>
                  {bare
                    ? 'Добавьте моторы, колёса и электронику из каталога деталей.'
                    : 'Скопируем все детали и их расположение. Исходная сборка останется без изменений.'}
                </p>
              </>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" onClick={onClose}>
            {full ? 'Закрыть' : 'Отмена'}
          </button>
          {!full && (
            <button type="submit" data-action={action}>
              {action === 'create' ? 'Создать' : action === 'delete' ? 'Удалить' : 'Сохранить'}
            </button>
          )}
        </footer>
      </form>
    </dialog>,
    document.body,
  );
}
