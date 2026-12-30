import { useLayoutEffect, useRef, useState } from 'react';
import { registerEditorLeaveGuard } from '../creator-portal/portal-navigation-guard';
import type { useElectronicsWorkbench } from './use-electronics-workbench';
import { useSimulationReadiness } from './simulation-startup-budget';
import './electronics-departure.css';

type Controller = ReturnType<typeof useElectronicsWorkbench>;
type Step = 'saving' | 'review' | 'copying' | 'copy-error';

function explanation(c: Controller, starting: boolean): string {
  if (c.saveStatus === 'saved')
    return 'Сервер подтвердил сохранение. Теперь проект доступен на другом компьютере.';
  if (c.saveIssue === 'conflict')
    return 'На сервере другая версия. Объединить изменения автоматически не удалось.';
  if (c.saveIssue === 'auth')
    return 'Сеанс изменился. Для сохранения войдите под той же учётной записью.';
  if (c.departure.rejection === 413) return 'Размер проекта превышает допустимый размер запроса.';
  if (c.departure.rejection === 400)
    return 'Сервер отклонил данные схемы. Сохраните доступную копию перед выходом.';
  if (starting) return 'Дождитесь запуска модели и повторите сохранение.';
  if (c.saveIssue === 'offline')
    return 'Не удалось получить подтверждение. Проверьте подключение к сети.';
  return 'Сервер ещё не подтвердил последнюю правку.';
}

/** Keep the actual editor mounted until its latest document is safe or the user explicitly leaves. */
export function ElectronicsDeparture({ controller: c }: { controller: Controller }) {
  const simulationStatus = useSimulationReadiness(c);
  const dialog = useRef<HTMLDialogElement>(null);
  const target = useRef<(() => void) | null>(null);
  const [step, setStep] = useState<Step>('review');
  const working = step === 'saving' || step === 'copying';
  const saved = c.saveStatus === 'saved';
  const canCopy = c.saveIssue === 'conflict' && c.departure.canCopy;

  function finish(leave: boolean) {
    const proceed = target.current;
    target.current = null;
    dialog.current?.close();
    if (leave && c.departure.inScope()) proceed?.();
  }

  async function attempt(copy: boolean) {
    const requested = target.current;
    if (!requested) return;
    setStep(copy ? 'copying' : 'saving');
    try {
      if (!copy) await c.saveBeforeLeave();
      const confirmed = copy
        ? await c.departure.saveConflictCopy(() => target.current === requested)
        : !c.departure.needsSave();
      if (!c.departure.inScope() || requested !== target.current) return;
      if (confirmed) {
        finish(true);
        return;
      }
    } catch {
      // A transport failure may also mean a lost response. Keep the local work.
    }
    if (c.departure.inScope() && requested === target.current)
      setStep(copy ? 'copy-error' : 'review');
  }

  useLayoutEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!c.departure.needsSave()) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    const remove = registerEditorLeaveGuard({
      needsSave: () => !!target.current || c.departure.needsSave(),
      request(proceed, traversal) {
        if (target.current) return;
        target.current = proceed;
        dialog.current?.showModal();
        // A browser traversal during a pending request can be cancelled without
        // waiting for the network. A permanent rejection needs user input.
        if (c.saveStatus === 'error' || (traversal && (c.busy || c.saveStatus === 'saving'))) {
          setStep('review');
        } else void attempt(false);
      },
    });
    return () => {
      window.removeEventListener('beforeunload', warn);
      remove();
    };
  });

  return (
    <dialog
      ref={dialog}
      className="electronics-departure"
      aria-labelledby="electronics-departure-title"
      onCancel={(event) => {
        event.preventDefault();
        finish(false);
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <h2 id="electronics-departure-title">
        {working
          ? 'Сохраняем проект…'
          : saved
            ? 'Проект сохранён'
            : 'Изменения не сохранены на сервере'}
      </h2>
      <div role="status">
        <p>
          {working
            ? 'Дождитесь подтверждения перед переходом на другой компьютер.'
            : explanation(c, simulationStatus === 'starting')}
        </p>
        {!working && !saved && (
          <p>
            {c.localCopySaved
              ? 'Копия есть в этом браузере. На другом компьютере может открыться старая схема.'
              : 'Последние изменения могут остаться только в этой вкладке. При выходе они могут потеряться.'}
          </p>
        )}
        {!working && canCopy && (
          <p>
            Можно сохранить текущую схему и код отдельно как «{c.departure.copyTitle}». Исходный
            проект не изменится.
          </p>
        )}
        {step === 'copy-error' && (
          <p role="alert">
            Не удалось подтвердить содержимое копии. Оставайтесь в редакторе и повторите попытку.
          </p>
        )}
      </div>
      <div className="electronics-departure-actions">
        <button type="button" className="btn-secondary" onClick={() => finish(false)}>
          Остаться в редакторе
        </button>
        {!working &&
          (saved ? (
            <button type="button" className="btn-primary" onClick={() => finish(true)}>
              Выйти
            </button>
          ) : (
            <>
              {canCopy && (
                <button type="button" className="btn-primary" onClick={() => void attempt(true)}>
                  Сохранить копию и выйти
                </button>
              )}
              <button
                type="button"
                className={canCopy ? 'btn-secondary' : 'btn-primary'}
                onClick={() => void attempt(false)}
              >
                Повторить и выйти
              </button>
              {!c.project?.privateClassroomCopy && (
                <button type="button" className="btn-secondary" onClick={c.exportEmergencyCopy}>
                  Скачать копию JSON
                </button>
              )}
              <button type="button" className="exit-without-save" onClick={() => finish(true)}>
                Выйти без подтверждения
              </button>
            </>
          ))}
      </div>
    </dialog>
  );
}
