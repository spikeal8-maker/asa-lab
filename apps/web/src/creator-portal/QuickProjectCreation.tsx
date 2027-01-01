import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, type ModuleSummary, type Project } from '../api';
import { newClientId } from '../client-id';
import { portalSessionEpoch } from '../portal-requests';
import { ProjectModuleIcon } from '../modules/ProjectModuleIcon';
import { validCadChoice, type CadEditor, type CadChoice } from './cad-choice';

export const HOME_MODULES = ['three-d', 'electronics', 'blocks', 'robotics'] as const;
export type HomeModule = (typeof HOME_MODULES)[number];
export const homeModuleTitle = (key: string): string =>
  key === 'three-d'
    ? '3D-моделирование'
    : key === 'electronics'
      ? 'Электроника'
      : key === 'blocks'
        ? 'Программирование · Scratch'
        : key === 'robotics'
          ? 'Робототехника'
          : 'Проект';

// An interrupted classic 3D request must remain classic, even when the pilot
// turns on between the first POST and its idempotent retry.
type Intent = { module: HomeModule; key: string; kind?: CadChoice['kind']; editor?: CadEditor };
interface CreationContext {
  contextKey: string;
  modules: readonly ModuleSummary[] | null;
  modulesError: boolean;
  cadEnabled: boolean;
  busy: boolean;
  create: (module: HomeModule) => void;
}
const Context = createContext<CreationContext | null>(null);

export function useQuickProjectCreation(): CreationContext {
  const value = useContext(Context);
  if (!value) throw new Error('Project creation provider missing');
  return value;
}

/** Only a numeric scroll position, never a private project list, is retained. */
export function useProjectScroll(ready: boolean, loadMore?: () => void): () => void {
  const { contextKey } = useQuickProjectCreation();
  const path = `${location.pathname}${location.search}${location.hash}`;
  const key = `asa-project-scroll:${contextKey}:${path}`;
  const restored = useRef<string | null>(null);
  useEffect(() => {
    if (restored.current !== key) restored.current = null;
    if (!ready || restored.current === key) return;
    let y = 0;
    try {
      y = Number(sessionStorage.getItem(key) ?? 0);
    } catch {
      /* Storage can be disabled. */
    }
    const frame = requestAnimationFrame(() => {
      const top = Number.isFinite(y) ? Math.max(0, y) : 0;
      // Rebuild a long list on return from the editor without keeping private rows in storage.
      if (top > 0 && loadMore && document.documentElement.scrollHeight < top + window.innerHeight) {
        loadMore();
        return;
      }
      window.scrollTo(0, top);
      restored.current = key;
    });
    return () => cancelAnimationFrame(frame);
  }, [ready, key, loadMore]);
  return () => {
    try {
      sessionStorage.setItem(key, String(window.scrollY));
    } catch {
      /* Optional. */
    }
  };
}

export function QuickProjectCreation({
  contextKey,
  onCreated,
  children,
}: {
  contextKey: string;
  onCreated: (project: Project, editor?: CadEditor) => void;
  children: ReactNode;
  seatLearner?: boolean;
}): JSX.Element {
  const storageKey = `asa-pending-create:${contextKey}`;
  const [intent, setIntent] = useState<Intent | null>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') as Intent | null;
      return saved &&
        HOME_MODULES.includes(saved.module) &&
        (saved.editor === undefined ||
          (saved.module === 'three-d' &&
            validCadChoice({ kind: saved.kind ?? 'part', editor: saved.editor }))) &&
        typeof saved.key === 'string' &&
        /^[\da-f-]{36}$/i.test(saved.key)
        ? saved
        : null;
    } catch {
      return null;
    }
  });
  const pending = useRef(intent);
  const inFlight = useRef(false);
  const alive = useRef(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modules, setModules] = useState<readonly ModuleSummary[] | null>(null);
  const cad = modules?.find((item) => item.moduleKey === 'cad');
  const cadEnabled = cad?.availability === 'active' && cad.creatable;
  const [modulesError, setModulesError] = useState(false);
  const unavailableRetry = intent?.editor && modules !== null && !cadEnabled;
  const [reload, setReload] = useState(0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    setModulesError(false);
    void api.listProjectModules().then((result) => {
      if (!active) return;
      if (!result.ok) {
        setModulesError(true);
        return;
      }
      const available = result.data.items.filter(
        (module) =>
          module.moduleKey === 'cad' ||
          (HOME_MODULES.includes(module.moduleKey as HomeModule) &&
            module.creatable &&
            module.availability === 'active'),
      );
      // The shelf and filter keep their public 3D key even when the classic
      // creator leaves the catalogue. The actual create request uses CAD.
      const pilot = available.find((module) => module.moduleKey === 'cad');
      if (
        pilot?.availability === 'active' &&
        pilot.creatable &&
        !available.some((module) => module.moduleKey === 'three-d')
      ) {
        available.push({ ...pilot, moduleKey: 'three-d', displayName: homeModuleTitle('three-d') });
      }
      setModules(available);
    });
    return () => {
      active = false;
    };
  }, [reload]);

  function forgetIntent(): void {
    pending.current = null;
    setIntent(null);
    setError(null);
    try {
      sessionStorage.removeItem(storageKey);
    } catch {
      /* No persistent storage. */
    }
  }

  async function create(module: HomeModule): Promise<void> {
    if (inFlight.current) return;
    if (pending.current && pending.current.module !== module) {
      setError('Сначала завершите предыдущее создание. Повтор не создаст второй проект.');
      return;
    }
    if (!modules?.some((item) => item.moduleKey === module)) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const epoch = portalSessionEpoch();
    const current = () => alive.current && epoch === portalSessionEpoch();
    try {
      let next = pending.current;
      if (next?.editor && !cadEnabled) {
        setError('Создание в ASA-CAD выключено. Проверьте «Мои проекты» перед повтором.');
        return;
      }
      if (next?.editor || (!next && module === 'three-d' && cadEnabled)) {
        try {
          const { chooseCadProject, checkCadRelease } = await import('./cad-launch');
          if (!current()) return;
          const choice = next?.editor
            ? { editor: next.editor, kind: next.kind ?? 'part' }
            : await chooseCadProject();
          if (!choice || !current()) return;
          await checkCadRelease();
          if (!current()) return;
          next ??= { module, key: newClientId(), ...choice };
        } catch {
          if (current()) setError('Не удалось подключить ASA-CAD. Попробуйте ещё раз.');
          return;
        }
      }
      next ??= { module, key: newClientId() };
      pending.current = next;
      setIntent(next);
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        /* In-memory retry remains safe. */
      }
      const result = await api.createProject({
        scope: 'personal',
        module: next.editor ? 'cad' : next.module,
        ...(next.editor ? { cadKind: next.kind ?? 'part', cadEditor: next.editor } : {}),
        automaticTitle: true,
        idempotencyKey: next.key,
      });
      if (!current()) return;
      if (!result.ok) {
        setError(
          result.status === 0
            ? 'Ответ сервера не получен. Повторите ту же операцию.'
            : result.error.message || 'Не удалось создать проект.',
        );
        return;
      }
      forgetIntent();
      if (next.editor) onCreated(result.data.project, next.editor);
      else onCreated(result.data.project);
    } catch {
      if (current()) setError('Ответ сервера не получен. Повторите ту же операцию.');
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  }

  return (
    <Context.Provider
      value={{
        contextKey,
        modules,
        modulesError,
        cadEnabled,
        busy,
        create: (module) => void create(module),
      }}
    >
      {children}
      {modulesError || intent || error ? (
        <div className="portal-create-notice" role={error || modulesError ? 'alert' : 'status'}>
          {modulesError ? (
            <>
              <span>Не удалось загрузить среды.</span>
              <button type="button" onClick={() => setReload((n) => n + 1)}>
                Повторить
              </button>
            </>
          ) : (
            <>
              <span>
                {busy
                  ? 'Создаём проект…'
                  : unavailableRetry
                    ? 'Создание в ASA-CAD выключено. Проверьте «Мои проекты» перед повтором.'
                    : (error ?? 'Создание проекта ещё не подтверждено.')}
              </span>
              {!busy && intent && modules && !unavailableRetry ? (
                <button type="button" onClick={() => void create(intent.module)}>
                  Продолжить создание
                </button>
              ) : null}
              {!busy && ((!intent && error) || unavailableRetry) ? (
                <button type="button" onClick={forgetIntent}>
                  Закрыть
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </Context.Provider>
  );
}

export function QuickCreateMenu(): JSX.Element {
  const { modules, cadEnabled, busy, create } = useQuickProjectCreation();
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent): void => {
      if (event.target instanceof Node && !details.current?.contains(event.target))
        details.current?.removeAttribute('open');
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, []);
  return (
    <details
      ref={details}
      className="portal-quick-create"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          details.current?.removeAttribute('open');
          details.current?.querySelector('summary')?.focus();
        }
      }}
    >
      <summary className="portal-header-create" aria-label="Создать проект">
        <span aria-hidden="true">＋</span>
        <span className="portal-header-create-label">Создать</span>
      </summary>
      <div className="portal-create-options" aria-label="Тип нового проекта">
        {modules && !modules.some((item) => item.moduleKey !== 'cad') ? (
          <span>Сейчас нет доступных сред.</span>
        ) : modules === null ? (
          <span>Загружаем среды…</span>
        ) : (
          HOME_MODULES.map((key) =>
            modules.some((module) => module.moduleKey === key) ? (
              <button
                key={key}
                type="button"
                disabled={busy}
                onClick={() => {
                  details.current?.removeAttribute('open');
                  create(key);
                }}
              >
                <strong>
                  <ProjectModuleIcon moduleKey={key} size={28} />
                  {key === 'three-d'
                    ? '3D модель'
                    : key === 'electronics'
                      ? 'Электрическая цепь'
                      : key === 'robotics'
                        ? 'Робототехника'
                        : 'Программа Scratch'}
                </strong>
                <small>
                  {key === 'three-d'
                    ? cadEnabled
                      ? 'ASA 3D, Fusion или КОМПАС'
                      : 'Моделирование из объёмных фигур'
                    : key === 'electronics'
                      ? 'Сборка и проверка электронных схем'
                      : key === 'robotics'
                        ? 'Робот, программа Arduino и своё поле'
                        : 'Визуальное программирование Scratch 3'}
                </small>
              </button>
            ) : null,
          )
        )}
      </div>
    </details>
  );
}
