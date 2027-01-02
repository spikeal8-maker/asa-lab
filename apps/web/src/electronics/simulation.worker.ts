import { createElectronicsWorkerElectricalTemplateOwner } from '@asa-lab/electronics/engine';
import {
  discardElapsedObservation,
  evaluateDedicatedSimulationWorkerRequest,
  prepareDedicatedSimulationWorkerWake,
  evaluateSimulationWorkerRequest,
} from './simulation-worker-evaluator';
import {
  ELECTRONICS_SIMULATION_ENGINE_REVISION,
  ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
  liveDocumentReceiver,
  elapsedPairs,
  revisableEnd,
  nextWindowId,
  type SimulationAdvanceRequest,
  type SimulationDiscardPreparation,
  type DocumentMessage,
  type ElectronicsSimulationWorkerResponse,
} from './simulation-worker-protocol';

interface ElectronicsSimulationWorkerScope {
  onmessage: ((event: MessageEvent<DocumentMessage>) => void) | null;
  postMessage(message: ElectronicsSimulationWorkerResponse): void;
}

const scope = self as unknown as ElectronicsSimulationWorkerScope;
let activeGeneration = 0;
let activeRequest = 0;
let revise: ((notice: SimulationDiscardPreparation) => void) | undefined;
let templateOwner:
  | {
      generation: number;
      projectSessionId: string;
      pending: boolean;
      reuse: ReturnType<typeof createElectronicsWorkerElectricalTemplateOwner>;
    }
  | undefined;

function disposeTemplateOwner() {
  if (templateOwner) discardElapsedObservation(templateOwner.reuse);
  templateOwner?.reuse.dispose();
  templateOwner = undefined;
}

let preparedWake: ReturnType<typeof prepareDedicatedSimulationWorkerWake> | undefined;

function releasePreparedWake() {
  preparedWake?.dispose();
  preparedWake = undefined;
}

const receive = liveDocumentReceiver();
scope.onmessage = (event): void => {
  try {
    const request = receive(event.data);
    if (request.kind === 'discard-preparation') {
      if (
        request.generationId === activeGeneration &&
        request.protocolVersion === ELECTRONICS_SIMULATION_WORKER_PROTOCOL &&
        request.engineRevision === ELECTRONICS_SIMULATION_ENGINE_REVISION
      )
        revise?.(request);
      if (
        templateOwner &&
        request.generationId === templateOwner.generation &&
        request.projectSessionId === templateOwner.projectSessionId
      )
        discardElapsedObservation(templateOwner.reuse);
      if (preparedWake?.matchesDiscard(request)) releasePreparedWake();
      return;
    }
    revise = undefined;
    if (request.kind === 'prepare-advance') {
      if (
        request.protocolVersion !== ELECTRONICS_SIMULATION_WORKER_PROTOCOL ||
        request.engineRevision !== ELECTRONICS_SIMULATION_ENGINE_REVISION ||
        request.generationId !== activeGeneration ||
        !templateOwner ||
        templateOwner.pending ||
        templateOwner.generation !== request.generationId ||
        templateOwner.projectSessionId !== request.projectSessionId
      )
        return;
      discardElapsedObservation(templateOwner.reuse);
      releasePreparedWake();
      preparedWake =
        prepareDedicatedSimulationWorkerWake(request, templateOwner.reuse) ?? undefined;
      return;
    }
    if (
      request.protocolVersion !== ELECTRONICS_SIMULATION_WORKER_PROTOCOL ||
      request.engineRevision !== ELECTRONICS_SIMULATION_ENGINE_REVISION
    ) {
      releasePreparedWake();
      disposeTemplateOwner();
      if (request.kind !== 'cancel-generation')
        scope.postMessage(evaluateSimulationWorkerRequest(request));
      return;
    }
    if (request.kind === 'cancel-generation') {
      releasePreparedWake();
      disposeTemplateOwner();
      activeGeneration = Math.max(activeGeneration, request.generationId + 1);
      return;
    }
    if (request.generationId < activeGeneration) return;
    activeGeneration = Math.max(activeGeneration, request.generationId);
    const token = ++activeRequest;
    if (request.kind === 'preflight') {
      releasePreparedWake();
      disposeTemplateOwner();
      scope.postMessage(evaluateSimulationWorkerRequest(request));
      return;
    }
    const canRetainTemplates =
      request.state?.lifecycle === 'running' &&
      (request.inputEvents === undefined ||
        (Array.isArray(request.inputEvents) && request.inputEvents.length === 0));
    if (
      templateOwner?.pending ||
      templateOwner?.generation !== request.generationId ||
      templateOwner?.projectSessionId !== request.projectSessionId ||
      !request.state?.continuation ||
      !canRetainTemplates
    )
      disposeTemplateOwner();
    if (canRetainTemplates) {
      templateOwner ??= {
        generation: request.generationId,
        projectSessionId: request.projectSessionId,
        pending: true,
        reuse: createElectronicsWorkerElectricalTemplateOwner(),
      };
      templateOwner.pending = true;
    }
    const owner = templateOwner;
    let current = request;
    const active = () => request.generationId >= activeGeneration && token === activeRequest;
    const pairs = elapsedPairs(request);
    const end = revisableEnd(request, pairs);
    const windows = end === undefined ? undefined : new Map<string, SimulationAdvanceRequest>();
    let discard: SimulationDiscardPreparation | undefined;
    const revoked = (id: string) =>
      discard !== undefined &&
      (id === discard.preparedRequestId || id === nextWindowId(discard.preparedRequestId));
    const isCurrent = () => active() && (current === request || !revoked(current.requestId));
    // Keep the private boundaries and the final checkpoint of this grant.
    // The host can report a turn before, during or after the private solve.
    if (windows)
      revise = (notice) => {
        if (!active() || discard || notice.projectSessionId !== request.projectSessionId) return;
        const id = notice.preparedRequestId;
        const first = nextWindowId(request.requestId);
        const second = nextWindowId(first);
        if (
          id !== first &&
          !(pairs && id === second) &&
          !(pairs === 2 && id === nextWindowId(second))
        )
          return;
        discard = notice;
        const ready = windows.get(id);
        if (ready && notice.replacementInput) replaceWindow(ready, notice, active);
      };
    const wake = preparedWake;
    preparedWake = undefined;
    const resumed = wake?.evaluate(request, isCurrent);
    if (!resumed) wake?.dispose();
    const evaluated =
      resumed ?? evaluateDedicatedSimulationWorkerRequest(request, isCurrent, owner?.reuse);
    void evaluated
      .then(async (response) => {
        // Return the first complete pair immediately. Extra replies are private
        // until the host asks for the exact checkpoint and matching inputs.
        for (let left = pairs; left > 0 && isCurrent(); left--) {
          if (!response?.ok || response.kind !== 'advance' || !response.advance.following) break;
          const last = response.advance.following;
          const next = nextWindow(current, last.state, last.committedHorizonMicroseconds);
          if (revoked(next.requestId) && !discard?.replacementInput) break;
          windows!.set(next.requestId, next);
          scope.postMessage({ ...response, nextWindow: true });
          current = next;
          if (discard?.preparedRequestId === next.requestId) {
            replaceWindow(next, discard, active);
            return;
          }
          response = await evaluateDedicatedSimulationWorkerRequest(
            current,
            isCurrent,
            owner?.reuse,
          );
        }
        if (owner && templateOwner === owner && isCurrent()) {
          if (
            !response?.ok ||
            response.kind !== 'advance' ||
            response.advance.executionStatus !== 'ready'
          )
            disposeTemplateOwner();
          else owner.pending = false;
        }
        if (response && isCurrent()) {
          scope.postMessage(response);
          // Keep the terminal checkpoint for a new elapsed input grant.
          // No timer or unconditional polling extends the stream.
          if (
            windows &&
            response.ok &&
            response.kind === 'advance' &&
            response.advance.following &&
            current.clockThroughMicroseconds === end &&
            response.advance.following.committedHorizonMicroseconds === end
          ) {
            const last = response.advance.following;
            const tail = nextWindow(current, last.state, last.committedHorizonMicroseconds);
            windows.set(tail.requestId, tail);
            if (discard?.replacementInput && discard.preparedRequestId === tail.requestId)
              replaceWindow(tail, discard, active);
          }
        }
      })
      .catch(() => {
        if (!isCurrent()) return;
        if (owner && templateOwner === owner) disposeTemplateOwner();
        failWindow(current);
      });
  } catch (error) {
    const request = event.data;
    releasePreparedWake();
    if (request.kind === 'prepare-advance' || request.kind === 'discard-preparation') return;
    disposeTemplateOwner();
    if (request.kind === 'cancel-generation') return;
    scope.postMessage({
      protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
      requestId: request.requestId,
      generationId: request.generationId,
      projectSessionId: request.projectSessionId,
      ok: false,
      code: 'internal',
      message: error instanceof Error ? error.message : 'Electronics Worker message failed.',
    });
  }
};

function failWindow(request: SimulationAdvanceRequest) {
  scope.postMessage({
    protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
    requestId: request.requestId,
    generationId: request.generationId,
    projectSessionId: request.projectSessionId,
    ok: false,
    code: 'internal',
    message: 'Electronics clock window failed.',
  });
}

function replaceWindow(
  window: SimulationAdvanceRequest,
  notice: SimulationDiscardPreparation,
  active: () => boolean,
) {
  // A new input invalidates electrical templates just like an ordinary advance.
  disposeTemplateOwner();
  const input = notice.replacementInput!;
  const from = window.state.continuation!.committedHorizonMicroseconds;
  // Same boundary rule as retimePendingInputsAfterCommitted for a single
  // event. The client must still match the exact re-timed input to claim it.
  const request = {
    ...window,
    requestId: notice.requestId,
    inputEvents: [{ ...input, atMicroseconds: Math.max(input.atMicroseconds, from + 1) }],
  };
  void evaluateDedicatedSimulationWorkerRequest(request, active)
    .then((response) => {
      if (response && active()) scope.postMessage(response);
    })
    .catch(() => {
      if (active()) failWindow(request);
    });
}

function nextWindow(
  request: SimulationAdvanceRequest,
  state: SimulationAdvanceRequest['state'],
  from: number,
): SimulationAdvanceRequest {
  return {
    protocolVersion: request.protocolVersion,
    engineRevision: request.engineRevision,
    generationId: request.generationId,
    projectSessionId: request.projectSessionId,
    requestId: nextWindowId(request.requestId),
    kind: 'advance',
    document: request.document,
    state,
    requestedHorizonMicroseconds: from + 25_000,
    clockThroughMicroseconds: from + 50_000,
  };
}
