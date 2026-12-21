import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { api, type ModuleSummary, type Project, type ProjectScope } from '../api';
import { newClientId } from '../client-id';
import { CloseIcon } from '../electronics/workbench-icons';
import { ModuleGlyph, moduleAccent } from '../modules/ModuleGlyph';
import { orderModulesForCreation } from './create-project-modal.model';

import { chooseCadProject, checkCadRelease, type CadChoice } from '../creator-portal/cad-launch';
export function CreateProjectModal({
  scope,
  classroomId,
  initialModule,
  onClose,
  onCreated,
}: {
  scope: ProjectScope;
  classroomId?: string;
  initialModule?: string | undefined;
  onClose: () => void;
  onCreated: (project: Project) => void;
}): JSX.Element {
  const [title, setTitle] = useState('');
  const [modules, setModules] = useState<ModuleSummary[] | null>(null);
  const [selectedModule, setSelectedModule] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [suggestingTitle, setSuggestingTitle] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const titleIsAutomatic = useRef(true);
  const suggestionRequest = useRef(0);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.requestAnimationFrame(() => titleRef.current?.focus());
    return () => {
      document.body.style.overflow = previousOverflow;
      previous?.focus?.();
    };
  }, []);

  useEffect(() => {
    let active = true;
    void api.listModules().then((result) => {
      if (!active) return;
      if (!result.ok) {
        setError('Не удалось загрузить список учебных сред.');
        setModules([]);
        return;
      }
      const orderedModules = orderModulesForCreation(result.data.items);
      setModules(orderedModules);
      const requestedModule = orderedModules.find(
        (module) => module.moduleKey === initialModule && module.creatable,
      );
      setSelectedModule(
        requestedModule?.moduleKey ??
          orderedModules.find((module) => module.creatable)?.moduleKey ??
          null,
      );
    });
    return () => {
      active = false;
    };
  }, [initialModule]);

  useEffect(() => {
    if (!selectedModule) return;
    const request = suggestionRequest.current + 1;
    suggestionRequest.current = request;
    if (titleIsAutomatic.current) setTitle('');
    setSuggestingTitle(true);
    void api
      .suggestProjectTitle({
        scope,
        classroomId: scope === 'classroom' ? (classroomId ?? null) : null,
        module: selectedModule,
      })
      .then((result) => {
        if (suggestionRequest.current !== request) return;
        setSuggestingTitle(false);
        if (!result.ok) {
          if (!titleRef.current?.value.trim()) {
            setError('Не удалось подобрать номер. Введите название.');
          }
          return;
        }
        if (titleIsAutomatic.current || !titleRef.current?.value.trim()) {
          titleIsAutomatic.current = true;
          setTitle(result.data.title);
          setError(null);
        }
      });
  }, [classroomId, scope, selectedModule]);

  function trap(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape' && !busy) {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])',
    );
    if (!focusable || focusable.length === 0) return;
    const first = focusable[0] as HTMLElement;
    const last = focusable[focusable.length - 1] as HTMLElement;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setError('Введите название проекта.');
      titleRef.current?.focus();
      return;
    }
    if (!selectedModule) {
      setError('Выберите доступную учебную среду.');
      return;
    }
    setBusy(true);
    setError(null);
    let choice: CadChoice | null = null;
    if (selectedModule === 'cad') {
      try {
        choice = await chooseCadProject();
        if (!choice) {
          setBusy(false);
          return;
        }
        await checkCadRelease();
      } catch {
        setBusy(false);
        setError('Не удалось подключить ASA-CAD. Повторите попытку.');
        return;
      }
    }
    const result = await api.createProject({
      ...(choice ? { cadKind: choice.kind, cadEditor: choice.editor } : {}),
      scope,
      classroomId: scope === 'classroom' ? (classroomId ?? null) : null,
      title: trimmed,
      module: selectedModule,
      automaticTitle: titleIsAutomatic.current,
      idempotencyKey: newClientId(),
    });
    setBusy(false);
    if (result.ok) {
      onCreated(result.data.project);
    } else {
      setError(result.error.message || 'Не удалось создать проект.');
    }
  }

  return (
    <div
      className="modal-backdrop project-create-backdrop"
      onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}
    >
      <div
        ref={dialogRef}
        className="project-create-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-project-title"
        onKeyDown={trap}
      >
        <div className="project-create-heading">
          <div>
            <p className="project-create-eyebrow">Новый проект</p>
            <h2 id="create-project-title">Что вы хотите создать?</h2>
          </div>
          <button
            type="button"
            className="project-create-close"
            onClick={onClose}
            disabled={busy}
            aria-label="Закрыть"
          >
            <CloseIcon />
          </button>
        </div>
        <form className="project-create-form" onSubmit={(event) => void submit(event)} noValidate>
          <div className="project-title-field">
            <div className="project-title-label-row">
              <label htmlFor="project-title">Название проекта</label>
              <span>Можно изменить</span>
            </div>
            <input
              ref={titleRef}
              id="project-title"
              value={title}
              maxLength={255}
              aria-describedby="project-title-status"
              onChange={(event) => {
                titleIsAutomatic.current = false;
                setTitle(event.target.value);
              }}
            />
            <span id="project-title-status" className="project-title-status" aria-live="polite">
              {suggestingTitle ? 'Подбираем следующий номер…' : '\u00a0'}
            </span>
          </div>
          <fieldset className="module-picker" aria-busy={modules === null}>
            <legend>Среда проекта</legend>
            {modules === null ? <p className="module-picker-loading">Загружаем среды…</p> : null}
            <div className="module-picker-grid">
              {modules?.map((module) => {
                const selected = selectedModule === module.moduleKey;
                const style = {
                  '--module-accent': moduleAccent(module.moduleKey),
                } as CSSProperties;
                return (
                  <label
                    key={module.moduleKey}
                    className={`module-tile${selected ? ' selected' : ''}${
                      module.creatable ? '' : ' disabled'
                    }`}
                    style={style}
                  >
                    <input
                      type="radio"
                      name="module"
                      value={module.moduleKey}
                      checked={selected}
                      disabled={!module.creatable}
                      onChange={() => setSelectedModule(module.moduleKey)}
                    />
                    <span className="module-tile-icon">
                      <ModuleGlyph module={module} />
                    </span>
                    <span className="module-tile-title">{module.displayName}</span>
                    <span className="module-tile-description">{module.shortDescription}</span>
                    {selected ? (
                      <span className="module-selected-indicator" aria-hidden="true">
                        ✓
                      </span>
                    ) : null}
                    {!module.creatable ? <span className="module-coming">Скоро</span> : null}
                  </label>
                );
              })}
            </div>
          </fieldset>
          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="project-create-actions">
            <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
              Отмена
            </button>
            <button
              type="submit"
              className="btn-primary"
              disabled={busy || modules === null || !selectedModule || !title.trim()}
            >
              {busy ? 'Создаём…' : 'Создать проект'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
