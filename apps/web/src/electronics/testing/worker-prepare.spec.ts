/* @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { beforeAll, expect, it, vi } from 'vitest';
import {
  createElectronicsAdvanceSession,
  resetElectronicsTimedState,
} from '@asa-lab/electronics/engine';
import { buildAssembly } from '../assemblies';
import { ElectronicsSimulationWorkerClient } from '../simulation-worker-client';
import {
  elapsedPairs,
  liveDocumentSender,
  type DocumentMessage,
} from '../simulation-worker-protocol';
import {
  asaSimulationKernel,
  evaluateSimulationWorkerRequestBatched,
} from '../simulation-worker-evaluator';
import {
  installSimulationWorker,
  type ElectronicsSimulationWorkerScope,
} from '../simulation-worker-runtime';
import { rover } from '../robot-assembly';
import { fourDigitAssembly } from '../four-digit-assembly';
import {
  configureProductionLibrary,
  type OwnerCatalogManifest,
} from '../production-manifest-adapter';

import {
  ELECTRONICS_SIMULATION_ENGINE_REVISION,
  ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
  type ElectronicsSimulationWorkerMessage,
  type ElectronicsSimulationWorkerResponse,
  type SimulationAdvanceRequest,
} from '../simulation-worker-protocol';

beforeAll(() =>
  configureProductionLibrary(
    JSON.parse(
      readFileSync('apps/web/public/assets/electronics/component-database/catalog.json', 'utf8'),
    ) as OwnerCatalogManifest,
  ),
);

function fixture(recipe = rover) {
  const built = buildAssembly(
    {
      schemaVersion: 4,
      components: [],
      connections: [],
      simulation: { running: false, maxIterations: 24 },
      viewport: { x: 0, y: 0, zoom: 1 },
    },
    recipe,
  );
  // Jumpers can share a vertices array, as in the connected breadboard fixture.
  built.connections[0]!.vertices = [];
  built.connections[1]!.vertices = built.connections[0]!.vertices;
  return built;
}

it('joins one elapsed rover interval only after an exact grant, without publishing private steps', async () => {
  const posted: ElectronicsSimulationWorkerResponse[] = [];
  const scope = {
    onmessage: null as ((event: MessageEvent<ElectronicsSimulationWorkerMessage>) => void) | null,
    postMessage: (reply: ElectronicsSimulationWorkerResponse) => posted.push(reply),
  };
  vi.stubGlobal('self', scope);
  try {
    await import('../simulation.worker');
    const send = (request: ElectronicsSimulationWorkerMessage) =>
      scope.onmessage!({
        data: structuredClone(request),
      } as MessageEvent<ElectronicsSimulationWorkerMessage>);
    let index = 0;
    async function step(input: SimulationAdvanceRequest) {
      const requestId = 'step-' + ++index;
      send({ ...input, requestId });
      await vi.waitFor(() => expect(posted[0]?.requestId).toBe(requestId), {
        interval: 2,
        timeout: 3000,
      });
      const response = posted.shift()!;
      if (!response.ok || response.kind !== 'advance') throw Error('Missing reply');
      expect(response.advance.executionStatus).toBe('ready');
      return response;
    }
    const start: SimulationAdvanceRequest = {
      kind: 'advance',
      generationId: 1,
      projectSessionId: 'drive',
      requestId: 'base',
      protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
      engineRevision: ELECTRONICS_SIMULATION_ENGINE_REVISION,
      document: fixture(),
      state: resetElectronicsTimedState(),
      requestedHorizonMicroseconds: 25000,
    };
    const base = await step(start);
    const first = { ...start, state: base.advance.state, requestedHorizonMicroseconds: 50000 };
    const ordinary = await step(first);
    const next = { ...start, state: ordinary.advance.state, requestedHorizonMicroseconds: 75000 };
    const direct = await step(next);
    // One authoritative clock grant produces both ordinary checkpoints.
    const combined = await step({ ...first, clockThroughMicroseconds: 75000 });
    const { following, ...previous } = combined.advance;
    expect(previous).toEqual(ordinary.advance);
    expect(following).toEqual(direct.advance);
    expect(posted).toHaveLength(0);
    const partial = await step({ ...first, clockThroughMicroseconds: 62500 });
    expect(partial.advance.following).toEqual(
      (await step({ ...next, requestedHorizonMicroseconds: 62500 })).advance,
    );
    for (const clockThroughMicroseconds of [50000, 75001, Number.NaN, 57000.1]) {
      expect((await step({ ...first, clockThroughMicroseconds })).advance).toEqual(
        ordinary.advance,
      );
    }
    const third = { ...next, state: direct.advance.state, requestedHorizonMicroseconds: 100000 };
    const thirdResult = await step(third);
    const fourth = {
      ...third,
      state: thirdResult.advance.state,
      requestedHorizonMicroseconds: 125000,
    };
    const fourthResult = await step(fourth);

    // Cold start delivers one and prepares one. A warm poll claims that
    // checkpoint, delivers the following step and precomputes just one more.
    const cold = await step({
      ...first,
      clockThroughMicroseconds: 75000,
      prepareThroughMicroseconds: 100000,
    });
    expect(cold.advance).toEqual(ordinary.advance);
    const warm = await step({
      ...next,
      clockThroughMicroseconds: 100000,
      prepareThroughMicroseconds: 125000,
    });
    expect(warm.metrics.pipelineHit).toBe(true);
    expect(warm.advance).toEqual({ ...direct.advance, following: thirdResult.advance });
    expect(posted).toHaveLength(0);
    const claimed = await step(fourth);
    expect(claimed.metrics.pipelineHit).toBe(true);
    expect(claimed.advance).toEqual(fourthResult.advance);
    expect((await step(fourth)).metrics.pipelineHit).toBeUndefined();

    const issue = async (h = 75000) => {
      const head = await step({ ...first, prepareThroughMicroseconds: h });
      expect(head.advance).toEqual(ordinary.advance);
      expect(posted).toHaveLength(0);
      return head.advance.state;
    };
    await issue();
    const joined = await step(next);
    expect(joined.metrics.pipelineHit).toBe(true);
    expect(joined.advance).toEqual(direct.advance);
    expect((await step(next)).metrics.pipelineHit).toBeUndefined();

    const unshared = structuredClone(next.document);
    unshared.connections[1]!.vertices = [];
    for (const override of [
      { document: unshared },
      { projectSessionId: 'other' },
      { requestedHorizonMicroseconds: 74999 },
      { document: { ...next.document, viewport: { ...next.document.viewport, zoom: 1.75 } } },
      {
        inputEvents: [
          { atMicroseconds: 50001, targetId: 'uno', operation: 'serialRx', payload: 'UC' },
        ],
      },
    ]) {
      await issue();
      const different = { ...next, ...override };
      const response = await step(different);
      expect(response.metrics.pipelineHit).toBeUndefined();
      expect(response.advance).toEqual((await step(different)).advance);
    }
    // Even a by-reference transport cannot rewrite the captured checkpoint.
    const altered = await step({
      ...first,
      inputEvents: [
        { atMicroseconds: 30000, targetId: 'front', operation: 'distanceMeters', payload: 0.14 },
      ],
    });
    expect(altered.advance.state).not.toEqual(ordinary.advance.state);
    expect(
      (
        await step({
          ...first,
          clockThroughMicroseconds: 75000,
          inputEvents: [
            {
              atMicroseconds: 30000,
              targetId: 'front',
              operation: 'distanceMeters',
              payload: 0.14,
            },
          ],
        })
      ).advance,
    ).toEqual(altered.advance);
    const alias = await issue();
    Object.assign(alias, altered.advance.state);
    const changed = await step({ ...next, state: alias });
    expect(changed.metrics.pipelineHit).toBeUndefined();
    expect(changed.advance).toEqual((await step({ ...next, state: alias })).advance);
    await issue(75001);
    expect((await step(next)).metrics.pipelineHit).toBeUndefined();
    await issue();
    send({ ...start, kind: 'cancel-generation' });
    expect((await step({ ...next, generationId: 2 })).metrics.pipelineHit).toBeUndefined();
    expect(posted).toHaveLength(0);
  } finally {
    vi.unstubAllGlobals();
  }
}, 15000);

it.each([rover, fourDigitAssembly()])(
  'replays elapsed $id steps byte-for-byte after the editor stops polling',
  async (recipe) => {
    const doc = fixture(recipe);
    let at = 0;
    let tick: (() => void) | undefined;
    const replies: ElectronicsSimulationWorkerResponse[] = [];
    const scope: ElectronicsSimulationWorkerScope = {
      onmessage: null,
      postMessage: (response) => replies.push(structuredClone(response)),
    };
    let firstPrivateHit: boolean | undefined;
    installSimulationWorker(
      scope,
      {
        ...asaSimulationKernel,
        async advance(request, active, cache) {
          const response = await asaSimulationKernel.advance(request, active, cache);
          if (request.requestId.includes('/private/') && firstPrivateHit === undefined)
            firstPrivateHit = !!(response?.ok && response.metrics.pipelineHit);
          return response;
        },
      },
      {
        now: () => at,
        schedule(run) {
          tick = run;
          return () => {
            tick = undefined;
          };
        },
      },
    );
    const post = liveDocumentSender((data) =>
      scope.onmessage!(new MessageEvent('message', { data: structuredClone(data) })),
    );
    let state = resetElectronicsTimedState();
    const advance = async (target: number, paired: boolean) => {
      post({
        kind: 'advance',
        generationId: 1,
        projectSessionId: recipe.id,
        requestId: String(target),
        protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
        engineRevision: ELECTRONICS_SIMULATION_ENGINE_REVISION,
        document: doc,
        liveClock: true,
        state,
        requestedHorizonMicroseconds: target,
        ...(paired && { clockThroughMicroseconds: target + 25000 }),
        ...(!paired && target === 50000 && { prepareThroughMicroseconds: 75000 }),
      });
      await vi.waitFor(() => expect(replies).toHaveLength(1), { interval: 2, timeout: 3000 });
      const response = replies.shift()!;
      if (!response.ok || response.kind !== 'advance') throw Error('Missing reply');
      return response;
    };
    state = (await advance(25000, false)).advance.state;
    state = (await advance(50000, false)).advance.state;
    // Freeze host requests. Only the worker's monotonic clock advances.
    for (at = 35; at <= 360; at += 25) {
      await vi.waitFor(() => expect(tick).toBeDefined(), { interval: 2 });
      const run = tick!;
      tick = undefined;
      run();
    }
    await vi.waitFor(() => expect(tick).toBeDefined(), { interval: 2 });
    expect(replies).toHaveLength(0);
    expect(firstPrivateHit).toBe(true);
    for (let target = 75000; target <= 375000; target += 50000) {
      const pair = await advance(target, true);
      expect(pair.metrics.pipelineHit).toBe(true);
      const { following, ...first } = pair.advance;
      expect(following).toBeDefined();
      for (const point of [first, following!]) {
        const direct = await evaluateSimulationWorkerRequestBatched(
          {
            kind: 'advance',
            generationId: 1,
            projectSessionId: recipe.id,
            requestId: 'independent',
            protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
            engineRevision: ELECTRONICS_SIMULATION_ENGINE_REVISION,
            document: doc,
            state,
            requestedHorizonMicroseconds: point.committedHorizonMicroseconds,
          },
          () => true,
        );
        if (!direct?.ok || direct.kind !== 'advance') throw Error('Missing reference');
        expect(point).toEqual(direct.advance);
        state = direct.advance.state;
      }
    }
    post({
      kind: 'cancel-generation',
      requestId: 'stop',
      generationId: 1,
      projectSessionId: recipe.id,
      protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
      engineRevision: ELECTRONICS_SIMULATION_ENGINE_REVISION,
    });
    expect(tick).toBeUndefined();
  },
  15000,
);

// Exercise the actual transport on both sides. A sleeping host cannot accept
// results just because they have already arrived from the background thread.
it('streams only elapsed pairs and revokes them on a changed input, state or generation', async () => {
  vi.resetModules();
  const doc = fixture();
  const sent: DocumentMessage[] = [];
  const replies: ElectronicsSimulationWorkerResponse[] = [];
  let corrupt = false;
  let deliver: ((e: MessageEvent<ElectronicsSimulationWorkerResponse>) => void) | undefined;
  const scope = {
    location: window.location,
    onmessage: null as ((event: MessageEvent<DocumentMessage>) => void) | null,
    postMessage(data: ElectronicsSimulationWorkerResponse) {
      if (
        corrupt &&
        data.ok &&
        data.kind === 'advance' &&
        data.requestId.endsWith('/next') &&
        data.advance.following
      ) {
        corrupt = false;
        data = { ...data, advance: data.advance.following };
      }
      replies.push(data);
      deliver?.({
        data: structuredClone(data),
      } as MessageEvent<ElectronicsSimulationWorkerResponse>);
    },
  };
  class LocalWorker {
    onmessage: ((event: MessageEvent<ElectronicsSimulationWorkerResponse>) => void) | null = null;
    constructor() {
      deliver = (e) => this.onmessage?.(e);
    }
    postMessage(data: DocumentMessage) {
      sent.push(data);
      scope.onmessage!({ data: structuredClone(data) } as MessageEvent<DocumentMessage>);
    }
    terminate() {
      deliver = undefined;
    }
  }
  vi.stubGlobal('self', scope);
  vi.stubGlobal('Worker', LocalWorker);
  const client = ElectronicsSimulationWorkerClient.forLiveController();
  try {
    await import('../simulation.worker');
    let gen = client.beginGeneration('rover');
    const base = await client.advance(gen, doc, resetElectronicsTimedState(), 25000);
    const run = (state: typeof base.state, at: number) =>
      client.advance(gen, doc, state, at, [], undefined, at + 125000, at + 25000);
    const first = await run(base.state, 50000);
    await vi.waitFor(() => expect(replies).toHaveLength(4), { timeout: 5000 });
    expect(sent).toHaveLength(2);
    const grant = sent[1] as SimulationAdvanceRequest;
    expect(elapsedPairs(grant)).toBe(2);
    for (const limit of [100000, 125001, 200000, Infinity, Number.NaN])
      expect(elapsedPairs({ ...grant, streamThroughMicroseconds: limit })).toBe(0);
    expect(elapsedPairs({ ...grant, streamThroughMicroseconds: 125000 })).toBe(1);
    expect(elapsedPairs({ ...grant, prepareThroughMicroseconds: 100000 })).toBe(0);
    expect(
      elapsedPairs({ ...grant, inputEvents: [null] } as unknown as SimulationAdvanceRequest),
    ).toBe(0);
    // A malformed grant must return an explicit failure, never leave the
    // consumer waiting for a private window that cannot be computed.
    const rejected = { ...grant, requestId: 'malformed', inputEvents: [null] };
    scope.onmessage!({ data: rejected } as unknown as MessageEvent<DocumentMessage>);
    await vi.waitFor(() =>
      expect(replies.find((r) => r.requestId === 'malformed')).toMatchObject({ ok: false }),
    );
    expect(first.following?.committedHorizonMicroseconds).toBe(75000);
    const second = await run(first.following!.state, 100000);
    const third = await run(second.following!.state, 150000);
    expect(sent).toHaveLength(2);
    // Compare every continuation, including peripherals, TX and the solver.
    const expected = (state: typeof base.state, at: number) => {
      const session = createElectronicsAdvanceSession(
        doc,
        { state, requestedHorizonMicroseconds: at },
        { observeLedTemporal: true, observeSevenSegmentTemporal: true },
      );
      try {
        let result;
        do result = session.step();
        while (!result);
        return result.state;
      } finally {
        session.dispose();
      }
    };
    let state = base.state;
    for (const point of [
      first,
      first.following!,
      second,
      second.following!,
      third,
      third.following!,
    ]) {
      state = expected(state, point.committedHorizonMicroseconds);
      expect(point.state).toEqual(state);
    }
    const before = await run(third.following!.state, 200000);
    const changed = await client.advance(gen, doc, before.following!.state, 250000, [
      { targetId: 'front', operation: 'distanceMeters', payload: 0.14, atMicroseconds: 225001 },
    ]);
    expect(sent).toHaveLength(4);
    expect(changed.committedHorizonMicroseconds).toBe(250000);
    const again = await run(changed.state, 275000);
    const copy = await run(structuredClone(again.following!.state), 325000);
    expect(sent).toHaveLength(6);
    gen = client.beginGeneration('new');
    const restarted = await run(copy.following!.state, 375000);
    expect(restarted.committedHorizonMicroseconds).toBe(375000);
    expect(sent.filter((m) => m.kind === 'advance')).toHaveLength(7);
    const later = await run(restarted.following!.state, 425000);
    expect(later.following?.committedHorizonMicroseconds).toBe(450000);
    const last = await run(later.following!.state, 475000);
    expect(last.following?.committedHorizonMicroseconds).toBe(500000);
    expect(sent.filter((m) => m.kind === 'advance')).toHaveLength(7);
    corrupt = true;
    const valid = await run(last.following!.state, 525000);
    await expect(run(valid.following!.state, 575000)).rejects.toMatchObject({
      code: 'invalid-response',
    });

    const display = fixture(fourDigitAssembly());
    gen = client.beginGeneration('digits');
    const start = await client.advance(gen, display, resetElectronicsTimedState(), 25000);
    const turn = async (state: typeof start.state, at: number, payload: number) => {
      const input = {
        targetId: 'pot',
        operation: 'wiperPosition' as const,
        payload,
        atMicroseconds: at - 24_999,
      };
      const result = await client.advance(
        gen,
        display,
        state,
        at,
        [input],
        undefined,
        at + 125_000,
        at + 25_000,
      );
      const message = sent.at(-1) as SimulationAdvanceRequest;
      expect(message.inputEvents).toEqual([input]);
      expect(elapsedPairs(message)).toBe(1);
      expect(result.committedHorizonMicroseconds).toBe(at);
      expect(result.following?.committedHorizonMicroseconds).toBe(at + 25_000);
      return result.following!.state;
    };
    const high = await turn(start.state, 50_000, 1);
    const low = await turn(high, 100_000, 0);
    const pause = await client.advance(
      gen,
      display,
      structuredClone(low),
      150_000,
      [],
      undefined,
      275_000,
      175_000,
    );
    expect(elapsedPairs(sent.at(-1) as SimulationAdvanceRequest)).toBe(2);
    expect(pause.following?.committedHorizonMicroseconds).toBe(175_000);

    // Revoke while an explicit pair is still in flight, then admit a
    // different value. Neither a stale generation nor a second input
    // can cancel the claimed window or wait on its private suffix.
    const real = client.advance(
      gen,
      display,
      structuredClone(pause.following!.state),
      200_000,
      [],
      undefined,
      325_000,
      225_000,
    );
    const root = sent.at(-1)!.requestId;
    const count = sent.length;
    client.reviseUnclaimedWindows(gen - 1);
    expect(sent).toHaveLength(count);
    client.reviseUnclaimedWindows(gen);
    client.reviseUnclaimedWindows(gen);
    expect(sent).toHaveLength(count + 1);
    expect(sent.at(-1)).toMatchObject({
      kind: 'discard-preparation',
      preparedRequestId: root + '/next',
    });
    const accepted = await real;
    expect(accepted.following?.committedHorizonMicroseconds).toBe(225_000);
    expect(replies.find((reply) => reply.requestId === root)).not.toHaveProperty('nextWindow');
    const highAgain = await turn(accepted.following!.state, 250_000, 1);
    expect(replies.some((reply) => reply.requestId.startsWith(root + '/next'))).toBe(false);

    // A turn arrives before the UI receives a short pair. Nothing may run
    // ahead until a later host poll covers the next two full intervals.
    for (const boundary of [314_200, 325_000]) {
      const pair = client.advance(
        gen,
        display,
        structuredClone(highAgain),
        300_000,
        [],
        undefined,
        undefined,
        boundary,
      );
      const input = {
        targetId: 'pot',
        operation: 'wiperPosition',
        payload: 0,
        atMicroseconds: 325_001,
      };
      const count = sent.length;
      client.reviseUnclaimedWindows(gen, input, boundary + 49_999);
      expect(sent).toHaveLength(count);
      client.reviseUnclaimedWindows(gen, input, boundary + 50_000);
      const revised = sent.length;
      expect(revised).toBe(count + 1);
      client.reviseUnclaimedWindows(gen, input, boundary + 60_000);
      const previous = await pair;
      const state = previous.following!.state;
      const result = await client.advance(
        gen,
        display,
        state,
        boundary + 25_000,
        [input],
        undefined,
        undefined,
        boundary + 50_000,
      );
      expect(sent).toHaveLength(revised);
      const reference = await client.advance(
        gen,
        display,
        structuredClone(state),
        boundary + 25_000,
        [input],
        undefined,
        undefined,
        boundary + 50_000,
      );
      expect(result).toStrictEqual(reference);
      expect(result.following?.committedHorizonMicroseconds).toBe(boundary + 50_000);
    }

    for (const timing of ['early', 'buffered', 'changed', 'second', 'more', 'tail', 'future']) {
      const pair = client.advance(
        gen,
        display,
        structuredClone(highAgain),
        300_000,
        [],
        undefined,
        425_000,
        325_000,
      );
      const parent = sent.at(-1)!.requestId;
      if (timing === 'buffered')
        await vi.waitFor(() =>
          expect(replies.some((r) => r.requestId === parent + '/next/next')).toBe(true),
        );
      const input = {
        targetId: 'pot',
        operation: 'wiperPosition',
        payload: 0,
        atMicroseconds: 300_001,
      };
      const tail = timing === 'tail' || timing === 'future';
      const second = timing === 'second' || tail;
      const boundary = tail ? 425_000 : second ? 375_000 : 325_000;
      let prior = second
        ? client.advance(
            gen,
            display,
            (await pair).following!.state,
            350_000,
            [],
            undefined,
            undefined,
            375_000,
          )
        : pair;
      if (tail)
        prior = client.advance(
          gen,
          display,
          (await prior).following!.state,
          400_000,
          [],
          undefined,
          undefined,
          boundary,
        );
      client.reviseUnclaimedWindows(gen, input, timing === 'future' ? 474_999 : 475_000);
      const beforeClaim = sent.length;
      const previous = await prior;
      const state = previous.following!.state;
      const value = timing === 'changed' ? 0.4 : 0;
      const events = [{ ...input, payload: value, atMicroseconds: boundary + 1 }];
      if (timing === 'more')
        events.push({ ...input, payload: 0.6, atMicroseconds: boundary + 6_000 });
      const result = await client.advance(
        gen,
        display,
        state,
        boundary + 25_000,
        events,
        undefined,
        undefined,
        boundary + 50_000,
      );
      expect(sent.length - beforeClaim).toBe(
        timing === 'changed' || timing === 'more' || timing === 'future' ? 1 : 0,
      );
      const reference = await client.advance(
        gen,
        display,
        structuredClone(state),
        boundary + 25_000,
        events,
        undefined,
        undefined,
        boundary + 50_000,
      );
      expect(result).toStrictEqual(reference);
      expect(result.following?.committedHorizonMicroseconds).toBe(boundary + 50_000);
    }
  } finally {
    client.dispose();
    vi.unstubAllGlobals();
  }
}, 20000);
