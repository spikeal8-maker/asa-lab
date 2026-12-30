/* @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { beforeAll, expect, it, vi } from 'vitest';
import { resetElectronicsTimedState } from '@asa-lab/electronics/engine';
import { buildAssembly } from '../assemblies';
import { rover } from '../robot-assembly';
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

function fixture() {
  const built = buildAssembly(
    {
      schemaVersion: 4,
      components: [],
      connections: [],
      simulation: { running: false, maxIterations: 24 },
      viewport: { x: 0, y: 0, zoom: 1 },
    },
    rover,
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
