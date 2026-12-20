import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AuthoredActivityDraft } from '../api';
import { createPortal } from 'react-dom';
import type { AssignmentDraft } from '../learning/prepare-assignment';
import { onSessionLoggedOut } from '../session-fetch';
import { AuthoredMaterialsPage } from '../pages/AuthoredMaterialsPage';
import {
  AssignLearningActivityDialog,
  type AssignmentAudience,
} from './AssignLearningActivityDialog';
import {
  useClassroomActionFeedback,
  useClassroomFeedbackPublisher,
} from './ClassroomActionFeedback';
import { CourseEditorDialog } from './CourseEditorDialog';
import {
  createAssignmentLifetime,
  type AssignmentFocusTicket,
  type AssignmentScope,
  type AssignmentStageToken,
} from './classroom-assignment-lifetime';

type AssignmentStep = { audience?: AssignmentAudience } & (
  | { kind: 'pick'; prepared?: AssignmentDraft }
  | { kind: 'edit'; draftId?: string; initialTask?: AuthoredActivityDraft; materialOnly?: boolean }
);

type AssignmentFlow = AssignmentStep & {
  readonly owner: object;
  readonly scope: AssignmentScope;
  readonly stage: AssignmentStageToken;
  readonly publish: (message: string | null) => void;
};

export function ClassroomAssignmentIssuer({
  classroomId,
  archived,
  onAssigned,
  compact = false,
}: {
  readonly classroomId: string;
  readonly archived: boolean;
  readonly onAssigned?: (destination: 'courses' | 'assignments') => void;
  readonly compact?: boolean;
}): JSX.Element {
  const [flow, setFlow] = useState<AssignmentFlow | null>(null);
  const issueButton = useRef<HTMLButtonElement>(null);
  const editorLeaveGuard = useRef<(() => boolean) | null>(null);
  const focusFrame = useRef<number | null>(null);
  const pendingFocus = useRef<{ source: AssignmentFlow; ticket: AssignmentFocusTicket } | null>(
    null,
  );
  const [lifetime] = useState(createAssignmentLifetime);
  const publisher = useClassroomFeedbackPublisher();
  const owner = useMemo(
    () => ({ classroomId, archived, publisher }),
    [classroomId, archived, publisher],
  );
  const binding = useRef<{ owner: object; scope: AssignmentScope } | null>(null);
  const { notice, setNotice } = useClassroomActionFeedback(
    JSON.stringify(['assignment', classroomId, archived]),
  );
  const currentFlow = flow?.owner === owner && !archived ? flow : null;
  const issuing = currentFlow !== null;

  useLayoutEffect(() => {
    const scope = lifetime.activate();
    binding.current = { owner, scope };
    setFlow(null);
    editorLeaveGuard.current = null;
    const unsubscribe = onSessionLoggedOut(() => {
      scope.dispose();
      if (binding.current?.scope === scope) binding.current = null;
      if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
      focusFrame.current = null;
      pendingFocus.current = null;
      editorLeaveGuard.current = null;
      setFlow(null);
    });
    return () => {
      unsubscribe();
      scope.dispose();
      if (binding.current?.scope === scope) binding.current = null;
      if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
      focusFrame.current = null;
      pendingFocus.current = null;
      editorLeaveGuard.current = null;
    };
  }, [lifetime, owner]);

  useLayoutEffect(() => {
    if (!issuing) return;
    // The preview opens image overlays on body, alongside the editor.
    const background = issueButton.current?.closest<HTMLElement>('#root');
    const previousInert = background?.inert ?? false;
    const previousOverflow = document.documentElement.style.overflow;
    if (background) background.inert = true;
    document.documentElement.style.overflow = 'hidden';
    return () => {
      if (background) background.inert = previousInert;
      document.documentElement.style.overflow = previousOverflow;
    };
  }, [issuing]);

  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (issuing || !pending) return;
    pendingFocus.current = null;
    const { source, ticket } = pending;
    const scheduled = requestAnimationFrame(() => {
      if (focusFrame.current !== scheduled) return;
      focusFrame.current = null;
      if (binding.current?.owner === source.owner && source.scope.canRestoreFocus(ticket)) {
        issueButton.current?.focus({ preventScroll: true });
      }
    });
    focusFrame.current = scheduled;
  }, [issuing]);

  function startFlow() {
    const current = binding.current;
    if (!current || current.owner !== owner || archived) return;
    const stage = current.scope.start();
    if (!stage) return;
    if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    focusFrame.current = null;
    pendingFocus.current = null;
    editorLeaveGuard.current = null;
    setNotice(null);
    setFlow({ kind: 'pick', owner, scope: current.scope, stage, publish: setNotice });
  }

  function changeStep(source: AssignmentFlow, next: AssignmentStep) {
    const stage = source.scope.advance(source.stage);
    if (!stage) return;
    editorLeaveGuard.current = null;
    source.publish(null);
    setFlow({
      ...(source.audience ? { audience: source.audience } : {}),
      ...next,
      owner: source.owner,
      scope: source.scope,
      stage,
      publish: source.publish,
    });
  }

  function closeFlow(source: AssignmentFlow) {
    const ticket = source.scope.finish(source.stage);
    if (!ticket) return;
    pendingFocus.current = { source, ticket };
    setFlow(null);
    editorLeaveGuard.current = null;
  }

  function finishAssignment(
    source: AssignmentFlow,
    message: string,
    destination: 'courses' | 'assignments',
  ) {
    const ticket = source.scope.finish(source.stage);
    if (!ticket) return;
    // onAssigned is the dialog's confirmed API-success boundary. An obsolete
    // scope or stage reaches none of these UI mutations or the publisher.
    source.publish(message);
    onAssigned?.(destination);
    pendingFocus.current = { source, ticket };
    setFlow(null);
    editorLeaveGuard.current = null;
  }

  return (
    <>
      {!archived && compact ? (
        <button
          ref={issueButton}
          type="button"
          className="portal-create-button classroom-roster-issue"
          aria-label="Выдать задание"
          onClick={startFlow}
        >
          <span className="classroom-desktop-label">Выдать задание</span>
          <span className="classroom-mobile-label">Задание</span>
        </button>
      ) : !archived ? (
        <div className="classroom-assignment-issue">
          <button
            ref={issueButton}
            type="button"
            className="portal-create-button"
            onClick={startFlow}
          >
            Выдать задание
          </button>
        </div>
      ) : null}
      {notice ? (
        <p className="notice-success" role="status">
          {notice}
        </p>
      ) : null}
      {currentFlow?.kind === 'pick'
        ? createPortal(
            <AssignLearningActivityDialog
              key={currentFlow.stage.sequence}
              classroomId={classroomId}
              prepared={currentFlow.prepared ?? null}
              {...(currentFlow.audience ? { audience: currentFlow.audience } : {})}
              onClose={(audience) => {
                if (currentFlow.prepared) {
                  changeStep(currentFlow, {
                    kind: 'edit',
                    draftId: currentFlow.prepared.id,
                    materialOnly: currentFlow.prepared.materialOnly === true,
                    audience,
                  });
                } else closeFlow(currentFlow);
              }}
              onCreate={(draftId, initialTask, audience) => {
                changeStep(currentFlow, {
                  kind: 'edit',
                  ...(audience ? { audience } : {}),
                  ...(draftId ? { draftId } : {}),
                  ...(initialTask ? { initialTask } : {}),
                });
              }}
              onAssigned={(title, count, wholeClass, study) =>
                finishAssignment(
                  currentFlow,
                  study
                    ? `Материал «${title}» выдан. Получателей сейчас · ${count}. Прогресс доступен в разделе «Курсы» класса.`
                    : `Задание «${title}» выдано${wholeClass ? ' всему классу' : ''}. Получателей: ${count}.`,
                  study ? 'courses' : 'assignments',
                )
              }
            />,
            document.body,
          )
        : null}
      {currentFlow?.kind === 'edit'
        ? createPortal(
            <div className="classroom-assignment-editor-backdrop">
              <CourseEditorDialog
                open
                screen
                showHeader={false}
                title={
                  currentFlow.materialOnly || currentFlow.initialTask?.kind === 'manual'
                    ? currentFlow.draftId
                      ? 'Редактор материала класса'
                      : 'Новый материал класса'
                    : currentFlow.draftId
                      ? 'Редактор задания класса'
                      : 'Новое задание класса'
                }
                closeLabel="Вернуться к классу"
                className="classroom-assignment-editor"
                onClose={() => {
                  if (
                    currentFlow.scope.isCurrent(currentFlow.stage) &&
                    editorLeaveGuard.current?.()
                  ) {
                    closeFlow(currentFlow);
                  }
                }}
              >
                <AuthoredMaterialsPage
                  key={currentFlow.stage.sequence}
                  embedded
                  onRegisterLeaveGuard={(guard) => {
                    if (currentFlow.scope.isCurrent(currentFlow.stage)) {
                      editorLeaveGuard.current = guard;
                    }
                  }}
                  classroomCreation={{
                    draftId: currentFlow.draftId ?? null,
                    ...(currentFlow.initialTask ? { initialTask: currentFlow.initialTask } : {}),
                    onClose: () => closeFlow(currentFlow),
                    onPrepared: (prepared) => {
                      changeStep(currentFlow, { kind: 'pick', prepared });
                    },
                  }}
                />
              </CourseEditorDialog>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
