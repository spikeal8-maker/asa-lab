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
  type SimulationSuspendClock,
  type ElectronicsSimulationWorkerResponse,
} from './simulation-worker-protocol';

import type { SimulationKernel, PreparedStep } from './simulation-worker-kernel';
import { SimulationWorkerClock, type WorkerTime } from './simulation-worker-clock';

export interface ElectronicsSimulationWorkerScope {
  onmessage: ((event: MessageEvent<DocumentMessage | SimulationSuspendClock>) => void) | null;
  postMessage(message: ElectronicsSimulationWorkerResponse): void;
}

export function installSimulationWorker<Cache>(
  scope: ElectronicsSimulationWorkerScope,
  kernel: SimulationKernel<Cache>,
  time?: WorkerTime,
) {
  const clock = new SimulationWorkerClock(kernel, time);
  let activeGeneration = 0;
  let activeRequest = 0;
  let revise: ((notice: SimulationDiscardPreparation) => void) | undefined;
  let templateOwner:
    | {
        generation: number;
        projectSessionId: string;
        pending: boolean;
        reuse: Cache;
      }
    | undefined;

  function disposeTemplateOwner() {
    if (templateOwner) {
      kernel.discard?.(templateOwner.reuse);
      kernel.close(templateOwner.reuse);
    }
    templateOwner = undefined;
  }

  let preparedWake: PreparedStep | undefined;

  function releasePreparedWake() {
    preparedWake?.dispose();
    preparedWake = undefined;
  }

  const receive = liveDocumentReceiver();
  scope.onmessage = (event): void => {
    try {
      if (event.data.kind === 'suspend-clock') {
        if (
          event.data.protocolVersion === ELECTRONICS_SIMULATION_WORKER_PROTOCOL &&
          event.data.engineRevision === ELECTRONICS_SIMULATION_ENGINE_REVISION &&
          event.data.generationId === activeGeneration &&
          event.data.projectSessionId === templateOwner?.projectSessionId
        )
          clock.interrupt();
        return;
      }
      const epoch = clock.interrupt(event.data.kind === 'advance' && !!event.data.liveClock);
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
          kernel.discard?.(templateOwner.reuse, request.preparedRequestId);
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
        kernel.discard?.(templateOwner.reuse);
        releasePreparedWake();
        preparedWake = kernel.prepare?.(request, templateOwner.reuse) ?? undefined;
        return;
      }
      if (
        request.protocolVersion !== ELECTRONICS_SIMULATION_WORKER_PROTOCOL ||
        request.engineRevision !== ELECTRONICS_SIMULATION_ENGINE_REVISION
      ) {
        releasePreparedWake();
        disposeTemplateOwner();
        if (request.kind !== 'cancel-generation') scope.postMessage(kernel.inspect(request));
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
        scope.postMessage(kernel.inspect(request));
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
          reuse: kernel.open(),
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
      const evaluate = (work: SimulationAdvanceRequest) => {
        const ready = clock.take(work);
        return ready ? Promise.resolve(ready) : kernel.advance(work, isCurrent, owner?.reuse);
      };
      const evaluated = resumed ?? evaluate(request);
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
            response = await evaluate(current);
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
            if (!discard && response.ok && response.kind === 'advance')
              clock.start(
                epoch,
                request,
                response.advance.following ?? response.advance,
                owner?.reuse,
              );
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
      clock.interrupt();
      if (request.kind === 'suspend-clock') return;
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
    void kernel
      .advance(request, active)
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
      ...(request.liveClock && { liveClock: true as const }),
      kind: 'advance',
      document: request.document,
      state,
      requestedHorizonMicroseconds: from + 25_000,
      clockThroughMicroseconds: from + 50_000,
    };
  }
}
