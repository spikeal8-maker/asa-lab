import { setEditToolsOpen } from './electronics-edit-tools';
import { installNativeSaveInputObserver } from '../tests/electronics/native-oracle-contracts';
import { visibleControlOverflow } from './helpers/visible-control-overflow';
import { createInterface } from 'node:readline';
import { appendFileSync, createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { test, expect, type Locator, type Page, type Request } from '@playwright/test';
import { parseElectronicsDocument } from '../contexts/electronics/domain/document';
import { normalizeLoadedDocument } from '../apps/web/src/electronics/use-workbench-project-state';
import {
  creatorViewFromLocation,
  creatorViewToHref,
} from '../apps/web/src/creator-portal/navigation';
import {
  clientToWorld,
  resolveWireVertexAssist,
  worldToClient,
} from '../apps/web/src/electronics/workbench-geometry';
import { STAGE_WIDTH, STAGE_HEIGHT } from '../apps/web/src/electronics/workbench-model';
import { buildNetlist, terminalKey } from '../contexts/electronics/domain/netlist';
import type { SchematicDocument } from '../apps/web/src/api';
import { localProjectDraftKey } from '../apps/web/src/modules/project-local-draft';
import {
  configureProductionLibrary,
  productionBreadboard,
} from '../apps/web/src/electronics/production-manifest-adapter';
import {
  catalogEntry,
  componentPointPosition,
  renderedSize,
  terminalPosition,
} from '../apps/web/src/electronics/component-catalog';
import {
  addComponentToDocument,
  moveComponentInDocument,
  snapComponentToBreadboard,
  terminalPositionInDocument,
} from '../apps/web/src/electronics/workbench-document';
import { isolateOptionalMaxSdk, loginWithOrganization } from './organization-login';
import { e2eAdminPool, seedTeacher } from './seed';
import type { SimulationTimedAdvancePayload } from '../apps/web/src/electronics/simulation-worker-protocol';

configureProductionLibrary(
  JSON.parse(
    readFileSync(
      resolve(process.cwd(), 'apps/web/public/assets/electronics/component-database/catalog.json'),
      'utf8',
    ),
  ),
);
type Realtime682Record = {
  sequence: number;
  kind: string;
  at: number;
  [key: string]: unknown;
};

function realtime682ButtonRelease(records: Realtime682Record[]): boolean {
  let down: Realtime682Record | undefined;
  let released = false;
  for (const row of records) {
    if (
      row.kind !== 'input' ||
      !['pointerdown', 'pointerup', 'pointercancel'].includes(String(row.type))
    )
      continue;
    if (row.target !== 'button-682' && row.pointerOrigin !== 'button-682') continue;
    if (row.type === 'pointerdown' && row.target === 'button-682') {
      if (down || !row.trusted || !Number.isInteger(row.pointerId) || row.buttons !== 1)
        return false;
      down = row;
    } else if (row.type !== 'pointerdown') {
      if (
        !down ||
        !row.trusted ||
        row.pointerId !== down.pointerId ||
        row.type === 'pointercancel' ||
        row.buttons !== 0
      )
        return false;
      released = true;
      down = undefined;
    }
  }
  return released && !down;
}

type ShortCycleEdge = { at: number; high: boolean };

function realtime682ShortCycleAudit(
  phaseMs: number,
  h0: number,
  electrical: ShortCycleEdge[],
  native: ShortCycleEdge[],
  cycles = 10,
  render?: {
    readonly opportunities: readonly { at: number; epoch: number }[];
    readonly samples: readonly { at: number; epoch: number }[];
  },
) {
  const frameMs = 1000 / 60,
    phaseBound = frameMs + 2,
    edgeBound = 2 * frameMs + 2;
  // instruction-us-v1: setup pinMode@0, loop entry@1, first HIGH@2;
  // HIGH phase delayUs+2, LOW phase delayUs+3, including next loop entry.
  const expected = Array.from({ length: cycles * 2 + 1 }, (_, index) => ({
    at: 2 + Math.floor(index / 2) * (2 * phaseMs * 1000 + 5) + (index % 2) * (phaseMs * 1000 + 2),
    high: index % 2 === 0,
  }));
  const errors: string[] = [];
  const physical = electrical.slice(
    electrical.findIndex((edge) => edge.high),
    electrical.findIndex((edge) => edge.high) + expected.length,
  );
  const shown = native.slice(
    native.findIndex((edge) => edge.high),
    native.findIndex((edge) => edge.high) + expected.length,
  );
  if (physical.length !== expected.length || shown.length !== expected.length)
    errors.push('missing-front');
  const lateness: number[] = [],
    phaseErrors: number[] = [],
    periodErrors: number[] = [];
  for (const [index, edge] of expected.entries()) {
    if (physical[index]?.at !== edge.at || physical[index]?.high !== edge.high)
      errors.push(`electrical-front-${index}`);
    const visible = shown[index];
    if (!visible) continue;
    if (visible.high !== edge.high) errors.push(`native-order-${index}`);
    const late = visible.at - (h0 + edge.at / 1000);
    lateness.push(late);
    if (late < -2 || late > edgeBound) errors.push(`edge-lateness-${index}`);
    if (index > 0) {
      const error = visible.at - shown[index - 1]!.at - (edge.at - expected[index - 1]!.at) / 1000;
      phaseErrors.push(error);
      if (Math.abs(error) > phaseBound) errors.push(`phase-duration-${index}`);
    }
    if (index > 1) {
      const error = visible.at - shown[index - 2]!.at - (edge.at - expected[index - 2]!.at) / 1000;
      periodErrors.push(error);
      if (Math.abs(error) > phaseBound) errors.push(`period-${index}`);
    }
  }
  const driftRange = lateness.length ? Math.max(...lateness) - Math.min(...lateness) : Infinity;
  if (driftRange > edgeBound) errors.push('cumulative-drift');
  const measureDuty = (edges: readonly ShortCycleEdge[]) => {
    let lit = 0;
    for (let index = 1; index < edges.length; index++) {
      const before = edges[index - 1]!;
      if (before.high) lit += edges[index]!.at - before.at;
    }
    const duration = (edges.at(-1)?.at ?? 0) - (edges[0]?.at ?? 0);
    return lit / duration;
  };
  const expectedDuration = (expected.at(-1)!.at - expected[0]!.at) / 1000;
  const expectedDuty = (cycles * (phaseMs * 1000 + 2)) / (expectedDuration * 1000);
  const duty = measureDuty(shown),
    dutyBound = Math.min(0.05, frameMs / expectedDuration + 0.02);
  const physicalDuty = phaseMs === 30 ? measureDuty(physical) : null;
  let sampledExpectedDuty: number | null = null;
  if (phaseMs === 30) {
    // The electrical cycle must still match the nominal 50% duty with the
    // exact instruction overhead in its HIGH and LOW durations.
    if (physicalDuty !== expectedDuty) errors.push('electrical-duty');
    const end = Math.max(h0 + expected.at(-1)!.at / 1000, shown.at(-1)?.at ?? h0);
    const lastSample = render?.samples.findIndex(({ at }) => at >= end) ?? -1;
    const samples = render?.samples.slice(0, lastSample + 1) ?? [];
    const opportunities = render?.opportunities.filter(({ at }) => at >= h0) ?? [];
    const start = opportunities[0]?.epoch;
    const complete =
      lastSample >= 0 &&
      start !== undefined &&
      Number.isSafeInteger(start) &&
      start > 0 &&
      shown.every(({ at }) => samples.some((sample) => sample.at === at)) &&
      samples.every(({ at, epoch }, index) => {
        const current = opportunities[index];
        const next = opportunities[index + 1];
        return (
          Number.isFinite(at) &&
          epoch === start + index &&
          current?.epoch === epoch &&
          next?.epoch === epoch + 1 &&
          Number.isFinite(next.at) &&
          current.at <= at &&
          at < next.at
        );
      });
    if (complete) {
      const reference = expected.map(({ at, high }) => ({
        at: samples.find((sample) => sample.at >= h0 + at / 1000)?.at ?? NaN,
        high,
      }));
      // Form the reference independently from the actual LED levels. Every
      // ideal transition also needs a distinct, witnessed rendering opportunity.
      if (
        reference.every(
          ({ at }, index) => Number.isFinite(at) && (index === 0 || at > reference[index - 1]!.at),
        )
      )
        sampledExpectedDuty = measureDuty(reference);
    }
    if (sampledExpectedDuty === null) errors.push('incomplete-native-raf');
  }
  const comparisonDuty = phaseMs === 30 ? sampledExpectedDuty : expectedDuty;
  if (
    !Number.isFinite(duty) ||
    (comparisonDuty !== null && Math.abs(duty - comparisonDuty) > dutyBound)
  )
    errors.push('integrated-duty');
  return {
    errors,
    expected,
    physical,
    shown,
    lateness,
    phaseErrors,
    periodErrors,
    driftRange,
    duty,
    expectedDuty,
    ...(phaseMs === 30 ? { physicalDuty, sampledExpectedDuty } : {}),
    dutyBound,
    phaseBound,
    edgeBound,
  };
}

function createRealtime682LongAudit(phaseMs: number, source: string) {
  const errors: string[] = [];
  let errorCount = 0,
    sequence = 0,
    lastAt = -Infinity;
  let h0: number | null = null,
    startAt: number | null = null,
    stopAt: number | null = null;
  let stopTrusted = false,
    stopVisible = false;
  let onBrightness: number | undefined,
    priorElectrical: boolean | undefined,
    priorNative: boolean | undefined;
  let boundGeneration: number | null = null;
  let lastHorizon = 0,
    lastReadyAt = 0,
    readyCount = 0;
  let seventhNativeRecordAt: number | null = null;
  let acknowledgement: {
    sent: number;
    acknowledged: number;
    dropped: number;
    errors: unknown[];
  } | null = null;
  const physical: ShortCycleEdge[] = [],
    native: ShortCycleEdge[] = [];
  const nativeFronts = () => Math.max(0, native.length - (native[0]?.high === false ? 1 : 0));
  const fail = (reason: string) => {
    errorCount++;
    if (errors.length < 64) errors.push(reason);
  };
  const accept = (row: Realtime682Record) => {
    if (row.sequence !== sequence + 1 || !Number.isFinite(row.at) || row.at < lastAt)
      fail('stream-sequence-or-time');
    sequence = row.sequence;
    lastAt = row.at;
    if (
      row.kind === 'input' &&
      row.type === 'click' &&
      row.trusted === true &&
      row.controlLabel === 'Остановить моделирование' &&
      stopAt !== null &&
      row.at >= stopAt
    )
      stopTrusted = true;
    if (row.kind === 'response' && row.source !== source && h0 !== null && stopAt === null)
      fail('foreign-active-response');
    if (row.kind === 'response' && row.source === source) {
      const advance = row.advance as SimulationTimedAdvancePayload | null;
      if (
        row.ok !== true ||
        !Number.isSafeInteger(row.generation) ||
        Number(row.generation) <= 0 ||
        !Number.isSafeInteger(row.requestGeneration) ||
        Number(row.requestGeneration) <= 0 ||
        row.generation !== row.requestGeneration ||
        (boundGeneration !== null && row.generation !== boundGeneration) ||
        !Number.isFinite(row.computeMs) ||
        Number(row.computeMs) < 0 ||
        !advance
      ) {
        fail('invalid-ready-envelope');
        return;
      }
      if (advance.executionStatus === 'yielded') {
        if (advance.result !== null) fail('yielded-result');
        return;
      }
      if (
        advance.executionStatus !== 'ready' ||
        !advance.result?.solved ||
        !advance.result.quality?.passed ||
        !Array.isArray(advance.diagnostics) ||
        advance.diagnostics.length !== 0 ||
        advance.committedHorizonMicroseconds !== advance.requestedHorizonMicroseconds ||
        !Number.isSafeInteger(advance.committedHorizonMicroseconds) ||
        advance.committedHorizonMicroseconds < lastHorizon
      ) {
        fail('invalid-complete-result');
        return;
      }
      if (h0 === null) {
        if (advance.committedHorizonMicroseconds !== 0) fail('missing-H0');
        h0 = row.at;
        boundGeneration = Number(row.generation);
      }
      const observation = advance.ledTemporal;
      if (
        !observation ||
        observation.fromMicroseconds !== lastHorizon ||
        observation.toMicroseconds !== advance.committedHorizonMicroseconds
      ) {
        fail('incomplete-temporal-window');
        return;
      }
      const componentIds = observation.components.map((entry) => entry.componentId);
      if (
        componentIds.length !== 3 ||
        new Set(componentIds).size !== 3 ||
        !['led0', 'led1', 'led2'].every((id) => componentIds.includes(id))
      )
        fail('invalid-temporal-component-ids');
      for (const led of observation.components) {
        if (led.truncated || led.samples.length === 0) {
          fail('missing-electrical-evidence');
          continue;
        }
        if (
          led.samples[0]!.atMicroseconds !== observation.fromMicroseconds ||
          led.samples.at(-1)!.atMicroseconds !== observation.toMicroseconds
        )
          fail('missing-temporal-endpoint');
        let priorSampleTime = -Infinity;
        for (const sample of led.samples) {
          if (
            !Number.isSafeInteger(sample.atMicroseconds) ||
            sample.atMicroseconds < observation.fromMicroseconds ||
            sample.atMicroseconds > observation.toMicroseconds ||
            sample.atMicroseconds <= priorSampleTime ||
            !Number.isFinite(sample.brightness) ||
            !Number.isFinite(sample.current)
          )
            fail('invalid-electrical-sample');
          priorSampleTime = sample.atMicroseconds;
          if (led.componentId !== 'led0') continue;
          const high = sample.brightness > 0;
          if (high) onBrightness ??= Math.round(sample.brightness);
          if (high !== priorElectrical) {
            if (physical.length < 9) physical.push({ at: sample.atMicroseconds, high });
            priorElectrical = high;
          }
        }
      }
      lastHorizon = advance.committedHorizonMicroseconds;
      lastReadyAt = row.at;
      readyCount++;
    }
    if (
      h0 !== null &&
      row.at >= h0 &&
      (stopAt === null || row.at < stopAt) &&
      (row.kind === 'render-opportunity-missed' || row.kind === 'render-opportunity-late')
    )
      fail('unobserved-render-opportunity');
    if (
      row.kind === 'paint' &&
      h0 !== null &&
      (!Number.isFinite(row.witnessAt) || Number(row.witnessAt) > row.at)
    )
      fail('invalid-native-time');
    if (
      row.kind === 'paint' &&
      h0 !== null &&
      Number(row.witnessAt) >= h0 &&
      (stopAt === null || Number(row.witnessAt) < stopAt)
    ) {
      const leds = row.leds as
        Array<{ brightness: number; loadedAt: number | null; visible: boolean }> | undefined;
      if (
        row.witnessKind !== 'render-opportunity-task' ||
        !leds ||
        leds.length !== 3 ||
        leds.some(
          (led) =>
            !led.visible ||
            !Number.isFinite(led.loadedAt) ||
            led.loadedAt > Number(row.witnessAt) ||
            !Number.isFinite(led.brightness),
        ) ||
        leds.slice(1).some((led) => led.brightness !== 0)
      ) {
        fail('missing-native-witness');
        return;
      }
      const led = leds[0]!;
      const high = led.brightness > 0;
      if (high && led.brightness !== onBrightness) fail('incorrect-native-brightness');
      if (high !== priorNative) {
        if (native.length < 9) {
          native.push({ at: Number(row.witnessAt), high });
          if (nativeFronts() === 7) seventhNativeRecordAt = row.at;
        }
        priorNative = high;
      }
    }
  };
  const envelope = (row: { kind: string; data: unknown }) => {
    if (row.kind === 'browser') accept(row.data as Realtime682Record);
    if (row.kind === 'start-action') startAt = Number((row.data as { at: number }).at);
    if (row.kind === 'long-stop-action') stopAt = Number((row.data as { at: number }).at);
    if (row.kind === 'long-stop-ui')
      stopVisible = (row.data as { visible: boolean }).visible === true;
    if (row.kind === 'ack-barrier') acknowledgement = row.data as typeof acknowledgement;
  };
  const state = () => ({
    h0,
    nativeFronts: nativeFronts(),
    retainedEdges: physical.length + native.length,
    sequence,
  });
  const finish = () => {
    if (h0 === null || startAt === null || h0 - startAt < 0 || h0 - startAt > 5000)
      fail('startup-boundary');
    if (stopAt === null || !stopTrusted || !stopVisible) fail('missing-native-Stop');
    if (
      !acknowledgement ||
      acknowledgement.sent !== sequence ||
      acknowledgement.acknowledged !== sequence ||
      acknowledgement.dropped !== 0 ||
      !Array.isArray(acknowledgement.errors) ||
      acknowledgement.errors.length !== 0
    )
      fail('incomplete-final-ACK');
    if (
      lastHorizon < 6 * phaseMs * 1000 + 17 ||
      (h0 !== null && Math.abs(lastHorizon / 1000 - (lastReadyAt - h0)) > 250)
    )
      fail('model-wall-clock');
    const report = realtime682ShortCycleAudit(phaseMs, h0 ?? NaN, physical, native, 3);
    for (const error of report.errors) fail(error);
    return {
      errors,
      errorCount,
      report,
      readyCount,
      sequence,
      h0,
      lastHorizon,
      lastReadyAt,
      stopAt,
      stopTrusted,
      stopVisible,
      acknowledgement,
    };
  };
  const hasSevenNativeFrontsBefore = (deadline: number) =>
    seventhNativeRecordAt !== null && seventhNativeRecordAt < deadline;
  return { accept, envelope, state, finish, hasSevenNativeFrontsBefore };
}

async function readRealtime682LongAudit(path: string, phaseMs: number, source: string) {
  const audit = createRealtime682LongAudit(phaseMs, source);
  const lines = createInterface({
    input: createReadStream(path, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    if (!line || line.length > 1_048_576)
      throw new Error('Invalid or oversized original journal line');
    audit.envelope(JSON.parse(line) as { kind: string; data: unknown });
  }
  return audit.finish();
}

// Test-only passive transport. A batch remains pending until Node has flushed
// its contiguous originals. Closed pages cannot erase already acknowledged data.
async function realtime682Journal(
  page: Page,
  path: string,
  long?: { phaseMs: number; observe: (row: Realtime682Record) => void },
) {
  const records: Realtime682Record[] = [];
  const errors: string[] = [];
  let acknowledged = 0;
  let onAcknowledgedBatch: ((batch: Realtime682Record[]) => void) | undefined;
  const waitForAcknowledgedRecord = (
    predicate: (record: Realtime682Record) => boolean,
    timeout: number,
  ) =>
    new Promise<void>((resolve, reject) => {
      const deadline = performance.now() + timeout;
      const finish = (matched: boolean) => {
        clearTimeout(timer);
        onAcknowledgedBatch = undefined;
        if (matched) resolve();
        else reject(new Error(`No matching browser evidence acknowledged within ${timeout} ms`));
      };
      const timer = setTimeout(() => finish(false), timeout);
      onAcknowledgedBatch = (batch) => {
        if (performance.now() >= deadline) finish(false);
        else if (batch.some(predicate)) finish(true);
      };
      onAcknowledgedBatch(records);
    });
  const retain = (kind: string, data: unknown) => {
    try {
      appendFileSync(path, `${JSON.stringify({ kind, nodeAt: Date.now(), data })}\n`, {
        encoding: 'utf8',
        flush: true,
      });
      return true;
    } catch (error) {
      errors.push(String(error));
      return false;
    }
  };
  writeFileSync(path, '', { encoding: 'utf8', flush: true });
  retain('start', {
    wallModelLimitMs: 250,
    publicationLimitMs: 50,
    acquisitionMs: long ? 6 * long.phaseMs + 1000 : 22_000,
    probeOverhead: 'UNKNOWN_NONZERO',
  });
  await page.exposeBinding('__realtime682Batch', (_, batch: Realtime682Record[]) => {
    if (errors.length) throw new Error('Baseline journal failed; no ACK');
    try {
      if (!Array.isArray(batch) || batch.length === 0 || batch.length > 256)
        throw new Error('Invalid baseline batch');
      for (const [index, row] of batch.entries()) {
        if (row.sequence !== acknowledged + index + 1 || !Number.isFinite(row.at))
          throw new Error('Baseline journal sequence gap');
      }
      const originals = batch
        .map((data) => `${JSON.stringify({ kind: 'browser', nodeAt: Date.now(), data })}\n`)
        .join('');
      appendFileSync(path, originals, { encoding: 'utf8', flush: true });
      for (const row of batch) {
        records.push(row);
        if (long) {
          if (records.length > 2048) records.splice(0, records.length - 2048);
          long.observe(row);
        }
      }
      acknowledged = batch.at(-1)!.sequence;
      onAcknowledgedBatch?.(batch);
      return acknowledged;
    } catch (error) {
      errors.push(String(error));
      throw error;
    }
  });
  const recordLimit = long ? Math.ceil(((6 * long.phaseMs + 30_000) / 1000) * 500) + 1000 : 30_000;
  if (long)
    retain('long-journal-contract', {
      recordLimit,
      retainedNodeRecords: 2048,
      pendingBrowserRecords: 10_000,
      batchLimit: 256,
    });
  await page.addInitScript((recordLimit: number) => {
    type Row = { sequence: number; kind: string; at: number; [key: string]: unknown };
    const host = window as unknown as Window & {
      __realtime682Batch: (rows: Row[]) => Promise<number>;
      __realtime682StopRecording: () => void;
      __realtime682ShortCapture: (sampleInFrame: boolean) => void;
      __realtime682Flush: () => Promise<{
        sent: number;
        acknowledged: number;
        dropped: number;
        errors: string[];
      }>;
    };
    let accepting = true;
    host.__realtime682StopRecording = () => {
      accepting = false;
    };
    let sequence = 0,
      acknowledged = 0,
      dropped = 0;
    const pending: Row[] = [],
      errors: string[] = [];
    let flight: Promise<void> | null = null;
    const flush = (): Promise<void> => {
      if (flight) return flight;
      if (!pending.length) return Promise.resolve();
      const batch = pending.slice(0, 256);
      flight = host
        .__realtime682Batch(batch)
        .then((ack) => {
          if (ack !== batch.at(-1)!.sequence) throw new Error('Invalid Node ACK');
          pending.splice(0, batch.length);
          acknowledged = ack;
        })
        .catch((error) => {
          errors.push(String(error));
        })
        .finally(() => {
          flight = null;
        });
      return flight;
    };
    const push = (kind: string, data: Record<string, unknown>) => {
      if (!accepting) return;
      if (pending.length >= 10_000 || sequence >= recordLimit) {
        dropped++;
        return;
      }
      pending.push({ sequence: ++sequence, kind, at: performance.now(), ...structuredClone(data) });
      queueMicrotask(() => {
        void flush();
      });
    };
    host.__realtime682Flush = async () => {
      const target = sequence;
      while (acknowledged < target && errors.length === 0) await flush();
      return { sent: target, acknowledged, dropped, errors: [...errors] };
    };
    const requests = new Map<string, { at: number; generation: number; source: string }>();
    const OriginalWorker = window.Worker;
    window.Worker = new Proxy(OriginalWorker, {
      construct(target, args, newTarget) {
        const worker = Reflect.construct(target, args, newTarget) as Worker;
        if ((args[1] as WorkerOptions | undefined)?.name !== 'asa-electronics-simulation')
          return worker;
        const post = worker.postMessage.bind(worker);
        worker.postMessage = ((...values: unknown[]) => {
          const request = values[0] as {
            kind: string;
            requestId: string;
            generationId: number;
            requestedHorizonMicroseconds: number;
            inputEvents?: unknown;
            document?: SchematicDocument;
          };
          if (request.kind === 'advance') {
            const source = String(
              request.document?.components.find((row) => row.id === 'uno')?.stateProperties?.[
                'arduinoSource'
              ] ?? '',
            );
            requests.set(request.requestId, {
              at: performance.now(),
              generation: request.generationId,
              source,
            });
            push('request', {
              id: request.requestId,
              generation: request.generationId,
              source,
              horizon: request.requestedHorizonMicroseconds,
              inputs: request.inputEvents ?? [],
            });
          }
          Reflect.apply(post, worker, values);
        }) as Worker['postMessage'];
        worker.addEventListener('message', (event: MessageEvent) => {
          const response = event.data as {
            ok: boolean;
            kind?: string;
            code?: string;
            requestId: string;
            generationId: number;
            advance?: SimulationTimedAdvancePayload;
            metrics?: { computeMs: number };
          };
          const request = requests.get(response.requestId);
          if (!request) return;
          requests.delete(response.requestId);
          push('response', {
            id: response.requestId,
            generation: response.generationId,
            requestGeneration: request.generation,
            source: request.source,
            requestAt: request.at,
            ok: response.ok,
            code: response.code ?? null,
            computeMs: response.metrics?.computeMs ?? null,
            advance: response.advance
              ? {
                  executionStatus: response.advance.executionStatus,
                  requestedHorizonMicroseconds: response.advance.requestedHorizonMicroseconds,
                  committedHorizonMicroseconds: response.advance.committedHorizonMicroseconds,
                  result: response.advance.result,
                  ledTemporal: response.advance.ledTemporal ?? null,
                  serial: response.advance.serial,
                  diagnostics: response.advance.diagnostics,
                }
              : null,
          });
        });
        return worker;
      },
    });
    const loaded = new WeakMap<Element, { href: string; at: number }>();
    const href = (element: Element) =>
      element.getAttribute('href') ??
      element.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ??
      '';
    const invalidate = (entries: MutationRecord[]) => {
      for (const entry of entries)
        if (entry.target instanceof SVGImageElement) loaded.delete(entry.target);
    };
    const mutations = new MutationObserver(invalidate);
    mutations.observe(document, { attributes: true, attributeFilter: ['href'], subtree: true });
    document.addEventListener(
      'load',
      (event) => {
        const element = event.target;
        if (element instanceof SVGImageElement) {
          // A mutation queued before this genuine load must not erase that load
          // later merely because MutationObserver delivery follows the event.
          invalidate(mutations.takeRecords());
          loaded.set(element, { href: href(element), at: performance.now() });
          push('load', { href: href(element) });
        }
      },
      true,
    );
    document.addEventListener(
      'error',
      (event) => {
        if (event.target instanceof SVGImageElement) {
          loaded.delete(event.target);
          push('image-error', { href: href(event.target) });
        }
      },
      true,
    );
    const buttonPointers = new Set<number>();
    for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'input', 'submit', 'click'])
      document.addEventListener(
        type,
        (event) => {
          const target = event.target as Element | null;
          const component = target
            ?.closest('[data-component-id]')
            ?.getAttribute('data-component-id');
          const monitor = target?.closest('.arduino-serial-monitor');
          const control = target?.closest('button');
          const pointer = event as PointerEvent;
          const release = type === 'pointerup' || type === 'pointercancel';
          const trackedRelease = release && buttonPointers.has(pointer.pointerId);
          if (type === 'pointerdown' && component === 'button-682' && event.isTrusted)
            buttonPointers.add(pointer.pointerId);
          if (component === 'button-682' || monitor || control || trackedRelease) {
            push('input', {
              type,
              trusted: event.isTrusted,
              pointerOrigin: trackedRelease || component === 'button-682' ? 'button-682' : null,
              pointerId: type.startsWith('pointer') ? pointer.pointerId : null,
              buttons: type.startsWith('pointer') ? pointer.buttons : null,
              rawTarget: {
                tag: target?.tagName ?? null,
                id: target?.id ?? null,
                className: target?.getAttribute('class') ?? null,
                component: component ?? null,
                stage: Boolean(target?.closest('.workbench-stage')),
              },
              value: monitor && target instanceof HTMLInputElement ? target.value : null,
              controlLabel:
                control?.getAttribute('aria-label') ??
                control?.getAttribute('title') ??
                control?.textContent?.trim() ??
                null,
              target:
                component === 'button-682'
                  ? component
                  : monitor
                    ? 'serial'
                    : (control?.textContent?.trim() ??
                      (target?.closest('.workbench-stage') ? 'stage' : null)),
            });
          }
          if (release) buttonPointers.delete(pointer.pointerId);
        },
        true,
      );
    const visible = (element: Element | null | undefined) => {
      if (!element?.isConnected) return false;
      const box = element.getBoundingClientRect();
      if (!(
        box.width > 0 &&
        box.height > 0 &&
        box.left >= 0 &&
        box.top >= 0 &&
        box.right <= innerWidth &&
        box.bottom <= innerHeight
      ))
        return false;
      for (let node: Element | null = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (
          style.display === 'none' ||
          style.visibility !== 'visible' ||
          Number(style.opacity) === 0
        )
          return false;
      }
      return true;
    };
    let capturingShortCycles = false;
    let sampleInFrame = false;
    let previous: { at: number; leds: unknown[] } | null = null;
    host.__realtime682ShortCapture = (short) => {
      capturingShortCycles = true;
      if (short !== sampleInFrame) previous = null;
      sampleInFrame = short;
    };
    let monitorSignature = '';
    let renderTaskPending = false;
    let renderTaskEpoch = 0;
    let shortFrame: { epoch: number; sample: { at: number; leds: unknown[] } } | null = null;
    const sampleRenderedOpportunity = () => {
      invalidate(mutations.takeRecords());
      const monitor = document.querySelector('.arduino-serial-output');
      const serial = {
        texts: [...(monitor?.querySelectorAll(':scope > div') ?? [])].map((row) => row.textContent),
        visible: visible(monitor),
      };
      if (JSON.stringify(serial) !== monitorSignature) {
        monitorSignature = JSON.stringify(serial);
        push('monitor', serial);
      }
      return {
        at: performance.now(),
        leds: ['led0', 'led1', 'led2'].map((id) => {
          const root = document.querySelector(`[data-component-id="${id}"]`);
          const visual = root?.querySelector('[data-led-brightness]');
          const image = root?.querySelector<SVGImageElement>('image[data-led-asset-active="true"]');
          const current = image ? loaded.get(image) : undefined;
          const box = image?.getBoundingClientRect();
          const stage = document.querySelector('.workbench-stage')?.getBoundingClientRect();
          return {
            id,
            brightness: visual ? Number(visual.getAttribute('data-led-brightness')) : null,
            href: image ? href(image) : null,
            loadedAt: current?.href === (image ? href(image) : null) ? current.at : null,
            visible:
              visible(image) &&
              !!box &&
              !!stage &&
              box.left >= stage.left &&
              box.top >= stage.top &&
              box.right <= stage.right &&
              box.bottom <= stage.bottom,
          };
        }),
      };
    };
    const paint = () => {
      // The observer may run before the product RAF callback. Its immediate
      // timestamp is diagnostic only, never a sampled native vector.
      push('raf-snapshot', { rafAt: performance.now(), epoch: renderTaskEpoch + 1 });
      if (renderTaskPending && capturingShortCycles)
        push('render-opportunity-missed', { epoch: renderTaskEpoch });
      if (previous)
        push('paint', {
          witnessAt: previous.at,
          witnessKind: sampleInFrame ? 'native-raf' : 'render-opportunity-task',
          ...(sampleInFrame ? { witnessEpoch: renderTaskEpoch } : {}),
          leds: previous.leds,
        });
      previous = null;
      const epoch = ++renderTaskEpoch;
      renderTaskPending = true;
      // Keep the post-render sample in the journal even when the short-cycle
      // witness comes from the rendering callback itself.
      setTimeout(() => {
        if (epoch !== renderTaskEpoch) {
          if (capturingShortCycles) push('render-opportunity-late', { epoch });
          return;
        }
        renderTaskPending = false;
        const taskSample = sampleRenderedOpportunity();
        push('render-task-snapshot', taskSample);
        if (sampleInFrame) {
          if (shortFrame?.epoch === epoch) previous = shortFrame.sample;
          else push('render-opportunity-missed', { epoch });
          shortFrame = null;
          // The product schedules its next RAF during this frame. Register our
          // read afterwards and sample inside that same next callback batch.
          // A Worker delivery between paint and this timer belongs to a later frame.
          requestAnimationFrame(() => {
            if (renderTaskEpoch === epoch + 1)
              shortFrame = { epoch: epoch + 1, sample: sampleRenderedOpportunity() };
          });
        } else previous = taskSample;
      }, 0);
      requestAnimationFrame(paint);
    };
    requestAnimationFrame(paint);
  }, recordLimit);
  const barrier = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const status = await Promise.race([
        page.evaluate(() =>
          (
            window as unknown as {
              __realtime682Flush: () => Promise<{
                sent: number;
                acknowledged: number;
                dropped: number;
                errors: string[];
              }>;
            }
          ).__realtime682Flush(),
        ),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Node ACK barrier incomplete after 1500 ms')),
            1500,
          );
        }),
      ]);
      if (!retain('ack-barrier', status)) throw new Error('Baseline journal retention failed');
      if (
        status.dropped ||
        status.errors.length ||
        status.sent > status.acknowledged ||
        status.acknowledged > acknowledged
      )
        throw new Error('Incomplete baseline journal');
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const finish = async () => {
    if (!long) throw new Error('Only the prospective long journal may stop recording');
    await page.evaluate(() =>
      (
        window as unknown as { __realtime682StopRecording: () => void }
      ).__realtime682StopRecording(),
    );
    await barrier();
  };
  return { records, retain, barrier, finish, errors, waitForAcknowledgedRecord };
}

function realtime682Fixture(source: string, button: boolean): SchematicDocument {
  let document: SchematicDocument = {
    schemaVersion: 4,
    components: [],
    connections: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    simulation: { running: false, maxIterations: 24 },
  };
  for (const [type, id, x, y] of [
    ['arduino-uno', 'uno', 230, 230],
    ['resistor-axial', 'r0', 680, 200],
    ['led-5mm', 'led0', 680, 330],
    ['resistor-axial', 'r1', 820, 200],
    ['led-5mm', 'led1', 820, 330],
    ['resistor-axial', 'r2', 960, 200],
    ['led-5mm', 'led2', 960, 330],
    ...(button ? [['button-tactile-6mm', 'button-682', 900, 520]] : []),
  ] as Array<[string, string, number, number]>)
    document = addComponentToDocument(document, type, { x, y }, id).document;
  document.components = document.components.map((row) =>
    row.id === 'uno'
      ? {
          ...row,
          stateProperties: {
            ...row.stateProperties,
            arduinoSource: source,
            arduinoWorkspace: '',
            arduinoCodeMode: 'text',
            arduinoSerialOpen: true,
            arduinoBaudRate: 9600,
          },
        }
      : row.id.startsWith('r')
        ? { ...row, value: 330 }
        : row,
  );
  for (let index = 0; index < 3; index++)
    document.connections.push(
      {
        id: `out-${index}`,
        from: { componentId: 'uno', terminal: `d${13 - index}` as 'd13' },
        to: { componentId: `r${index}`, terminal: 'lead-1' },
      },
      {
        id: `load-${index}`,
        from: { componentId: `r${index}`, terminal: 'lead-2' },
        to: { componentId: `led${index}`, terminal: 'anode' },
      },
      {
        id: `ground-${index}`,
        from: { componentId: `led${index}`, terminal: 'cathode' },
        to: { componentId: 'uno', terminal: 'power-gnd-1' },
      },
    );
  if (button)
    document.connections.push(
      {
        id: 'button-input',
        from: { componentId: 'uno', terminal: 'd2' },
        to: { componentId: 'button-682', terminal: 'SW-A1' },
      },
      {
        id: 'button-ground',
        from: { componentId: 'button-682', terminal: 'SW-B1' },
        to: { componentId: 'uno', terminal: 'power-gnd-1' },
      },
    );
  return document;
}

test.describe('Issue 682 acknowledged native realtime baseline', () => {
  let pool: ReturnType<typeof e2eAdminPool>;
  let cookies: import('@playwright/test').Cookie[];
  test.beforeAll(async ({ browser, baseURL }, info) => {
    pool = e2eAdminPool();
    const context = await browser.newContext(baseURL === undefined ? {} : { baseURL });
    try {
      const page = await context.newPage();
      await isolateOptionalMaxSdk(context);
      await loginWithOrganization(
        page,
        await seedTeacher(pool, `realtime-682-${info.workerIndex}`),
      );
      cookies = await context.cookies();
    } finally {
      await context.close();
    }
  });
  test.afterAll(async () => pool.end());
  for (const mode of [
    'delays',
    'button-serial',
    'short20',
    'short30',
    'short50',
    'short100',
    'long1000',
    'long5000',
    'long10000',
    'long20000',
  ] as const)
    test(`${mode}: strict real time and acknowledged native evidence`, async ({ page }, info) => {
      const shortMs = mode.startsWith('short') ? Number(mode.slice(5)) : null;
      const longMs = mode.startsWith('long') ? Number(mode.slice(4)) : null;
      const phaseMs = shortMs ?? longMs;
      if (longMs !== null) test.setTimeout(6 * longMs + 30_000);
      const source =
        phaseMs !== null
          ? `void setup(){pinMode(13,OUTPUT);}void loop(){digitalWrite(13,HIGH);delay(${phaseMs});digitalWrite(13,LOW);delay(${phaseMs});}`
          : mode === 'delays'
            ? `void setup(){pinMode(13,OUTPUT);pinMode(12,OUTPUT);pinMode(11,OUTPUT);digitalWrite(12,LOW);digitalWrite(11,LOW);digitalWrite(13,HIGH);delay(30);digitalWrite(13,LOW);delay(1000);digitalWrite(13,HIGH);delay(20000);digitalWrite(13,LOW);}void loop(){delay(20000);}`
            : `void setup(){pinMode(13,OUTPUT);pinMode(12,OUTPUT);pinMode(11,OUTPUT);pinMode(2,INPUT_PULLUP);Serial.begin(9600);}void loop(){if(digitalRead(2)==LOW){digitalWrite(13,HIGH);}else{digitalWrite(13,LOW);}if(Serial.available()>0){int received=Serial.read();Serial.println(received);digitalWrite(11,received==65);}delay(30);}`;
      const longAudit = longMs === null ? null : createRealtime682LongAudit(longMs, source);
      const journalPath = info.outputPath('realtime-682-native.jsonl');
      const journal = await realtime682Journal(
        page,
        journalPath,
        longMs === null ? undefined : { phaseMs: longMs, observe: longAudit!.accept },
      );
      let primary: unknown,
        failed = false,
        held = false;
      const responses = () =>
        journal.records.filter(
          (row) =>
            row.kind === 'response' &&
            row.source === source &&
            (row.advance as SimulationTimedAdvancePayload | null)?.executionStatus === 'ready',
        );
      const latest = (id: string) =>
        (
          responses().at(-1)?.advance as SimulationTimedAdvancePayload | undefined
        )?.result?.components.find((row) => row.componentId === id)?.brightness ?? -1;
      const nativeLevel = (index: number) => {
        const led = (
          journal.records.findLast((row) => row.kind === 'paint')?.leds as
            | Array<{ brightness: number | null; loadedAt: number | null; visible: boolean }>
            | undefined
        )?.[index];
        return led?.visible && led.loadedAt !== null && Number.isFinite(led.brightness)
          ? Number(led.brightness! > 0)
          : -1;
      };
      try {
        await isolateOptionalMaxSdk(page.context());
        await page.context().addCookies(cookies);
        await page.setViewportSize({ width: 1600, height: 1000 });
        await page.goto('/#/home');
        const origin = new URL(page.url()).origin;
        const created = await page.request.post('/api/projects', {
          headers: { origin, 'idempotency-key': crypto.randomUUID() },
          data: {
            scope: 'personal',
            classroomId: null,
            module: 'electronics',
            title: `Realtime682 ${mode}`,
          },
        });
        expect(created.status()).toBe(201);
        const id = ((await created.json()) as { project: { id: string } }).project.id;
        const read = async () => {
          const result = await page.request.get(`/api/projects/${id}`);
          expect(result.status()).toBe(200);
          return (await result.json()) as {
            draft: { document: SchematicDocument; revision: number };
          };
        };
        const initial = await read();
        const fixture = realtime682Fixture(
          'void setup(){}void loop(){delay(100);}',
          mode === 'button-serial',
        );
        const seed = await page.request.put(`/api/projects/${id}/draft`, {
          headers: { origin },
          data: {
            document: fixture,
            baseRevision: initial.draft.revision,
            mutationId: crypto.randomUUID(),
          },
        });
        expect(seed.status()).toBe(200);
        const before = await read();
        await page.goto(`/#/home/${id}`);
        await page.getByRole('button', { name: 'Открыть редактор кода', exact: true }).click();
        await page.locator('.arduino-source-editor textarea').fill(source);
        const savedResponse = page.waitForResponse(
          (row) =>
            new URL(row.url()).pathname === `/api/projects/${id}/draft` &&
            row.request().method() === 'PUT',
        );
        await page.getByRole('button', { name: 'Сохранить проект', exact: true }).click();
        expect((await savedResponse).status()).toBe(200);
        const saved = await read();
        journal.retain('saved', { before, saved, source });
        expect(saved.draft.revision).toBe(before.draft.revision + 1);
        expect(saved.draft.document).toEqual({
          ...before.draft.document,
          components: before.draft.document.components.map((row) =>
            row.id === 'uno'
              ? { ...row, stateProperties: { ...row.stateProperties, arduinoSource: source } }
              : row,
          ),
        });
        await page.getByRole('button', { name: 'Закрыть редактор кода', exact: true }).click();
        await page.getByRole('button', { name: 'Подогнать проект', exact: true }).click();
        const board = await part(page, 'uno').boundingBox(),
          stage = await page.locator('.workbench-stage').boundingBox();
        expect(
          board &&
            stage &&
            Object.values(board).every(Number.isFinite) &&
            board.x >= stage.x &&
            board.y >= stage.y &&
            board.x + board.width <= stage.x + stage.width &&
            board.y + board.height <= stage.y + stage.height,
        ).toBe(true);
        if (phaseMs !== null) {
          const intervals = await page.evaluate(async () => {
            const frames: number[] = [];
            for (let index = 0; index < 31; index++)
              frames.push(await new Promise<number>((resolve) => requestAnimationFrame(resolve)));
            return frames.slice(1).map((at, index) => at - frames[index]!);
          });
          const ordered = [...intervals].sort((a, b) => a - b);
          const median = (ordered[14]! + ordered[15]!) / 2,
            p95 = ordered[28]!;
          journal.retain('short-calibration', {
            intervals,
            median,
            p95,
            nominalFrameMs: 1000 / 60,
          });
          expect(median, 'INFRASTRUCTURE: pre-Start RAF median').toBeGreaterThanOrEqual(15);
          expect(median, 'INFRASTRUCTURE: pre-Start RAF median').toBeLessThanOrEqual(18);
          expect(p95, 'INFRASTRUCTURE: pre-Start RAF p95').toBeLessThanOrEqual(20);
        }
        await journal.barrier();
        if (phaseMs !== null)
          await page.evaluate(
            (short) =>
              (
                window as unknown as { __realtime682ShortCapture: (short: boolean) => void }
              ).__realtime682ShortCapture(short),
            shortMs !== null,
          );
        const startAt = await page.evaluate(() => performance.now());
        journal.retain('start-action', { source, at: startAt });
        await page.getByRole('button', { name: 'Начать моделирование', exact: true }).click();
        if (longMs !== null && longAudit) {
          // The new long budget measures actual wall time. A model horizon alone
          // cannot end acquisition; seven following-RAF native witnesses must arrive.
          await expect.poll(() => longAudit.state().h0, { timeout: 5000 }).not.toBeNull();
          const h0 = longAudit.state().h0!;
          const deadline = h0 + 6 * longMs + 1000;
          const remaining = await page.evaluate(
            (deadline) => deadline - performance.now(),
            deadline,
          );
          expect(remaining).toBeGreaterThan(0);
          await journal.waitForAcknowledgedRecord(
            () => longAudit.hasSevenNativeFrontsBefore(deadline),
            remaining,
          );
          await journal.barrier();
          journal.retain('long-stop-action', { at: await page.evaluate(() => performance.now()) });
          await page.getByRole('button', { name: 'Остановить моделирование', exact: true }).click();
          await expect(
            page.getByRole('button', { name: 'Начать моделирование', exact: true }),
          ).toBeVisible();
          journal.retain('long-stop-ui', { visible: true });
          await journal.finish();
          const report = await readRealtime682LongAudit(journalPath, longMs, source);
          journal.retain('long-cycle-result', {
            longMs,
            report,
            retainedNodeRecords: journal.records.length,
          });
          expect(report.errors).toEqual([]);
          expect(report.errorCount).toBe(0);
          expect(journal.records.length).toBeLessThanOrEqual(2048);
          expect(journal.errors).toEqual([]);
          journal.retain('complete', { mode });
        } else {
          if (shortMs !== null) {
            await expect
              .poll(
                () =>
                  (responses().at(-1)?.advance as SimulationTimedAdvancePayload | undefined)
                    ?.committedHorizonMicroseconds ?? 0,
              )
              .toBeGreaterThanOrEqual(shortMs * 22_000 + 1000);
          } else if (mode === 'delays') {
            let finalLowResponseAt: number | undefined;
            await journal.waitForAcknowledgedRecord((row) => {
              if (
                finalLowResponseAt === undefined &&
                row.kind === 'response' &&
                row.source === source
              ) {
                const advance = row.advance as SimulationTimedAdvancePayload | null;
                if (
                  advance?.executionStatus === 'ready' &&
                  advance.committedHorizonMicroseconds >= 21_031_000 &&
                  advance.result?.components.find((led) => led.componentId === 'led0')
                    ?.brightness === 0
                )
                  finalLowResponseAt = row.at;
              }
              if (
                row.kind !== 'paint' ||
                finalLowResponseAt === undefined ||
                typeof row.witnessAt !== 'number' ||
                !Number.isFinite(row.witnessAt) ||
                row.witnessAt < finalLowResponseAt
              )
                return false;
              const [led] = row.leds as Array<{
                brightness: number | null;
                loadedAt: number | null;
                visible: boolean;
              }>;
              return led?.visible === true && Number.isFinite(led.loadedAt) && led.brightness === 0;
            }, 22_000);
          } else {
            await expect.poll(() => latest('led0')).toBe(0);
            const box = await part(page, 'button-682').boundingBox();
            const buttonStage = await page.locator('.workbench-stage').boundingBox();
            journal.retain('button-geometry', { box, stage: buttonStage });
            expect(
              box &&
                buttonStage &&
                Object.values(box).every(Number.isFinite) &&
                box.x >= buttonStage.x &&
                box.y >= buttonStage.y &&
                box.x + box.width <= buttonStage.x + buttonStage.width &&
                box.y + box.height <= buttonStage.y + buttonStage.height,
            ).toBe(true);
            const point = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
            const buttonHit = await page.evaluate(
              ({ x, y }) =>
                document
                  .elementFromPoint(x, y)
                  ?.closest('[data-component-id]')
                  ?.getAttribute('data-component-id'),
              point,
            );
            journal.retain('button-hit', { point, componentId: buttonHit });
            expect(buttonHit).toBe('button-682');
            await page.mouse.move(point.x, point.y);
            await page.mouse.down();
            held = true;
            await expect.poll(() => latest('led0')).toBeGreaterThan(0);
            await expect.poll(() => nativeLevel(0)).toBe(1);
            await page.mouse.up();
            held = false;
            await expect.poll(() => latest('led0')).toBe(0);
            await expect.poll(() => nativeLevel(0)).toBe(0);
            await page.getByRole('button', { name: 'Открыть редактор кода', exact: true }).click();
            await page
              .getByRole('textbox', { name: 'Сообщение в последовательный порт', exact: true })
              .fill('A');
            await page.getByRole('button', { name: 'Отпр.', exact: true }).click();
            await expect
              .poll(() => {
                const monitor = journal.records.findLast((row) => row.kind === 'monitor');
                return monitor?.visible
                  ? (monitor.texts as string[]).map((value) => value.trim())
                  : null;
              })
              .toEqual(['65']);
            await expect(page.locator('.arduino-serial-output > div')).toHaveText(['65']);
            await expect.poll(() => latest('led2')).toBeGreaterThan(0);
            await expect.poll(() => nativeLevel(2)).toBe(1);
          }
          await journal.barrier(); // All assertions below use acknowledged Node originals.
          const ready = responses();
          expect(ready.length).toBeGreaterThan(0);
          const groups: Array<{ at: number; levels: string }> = [];
          // Check every acknowledged record, but create a Playwright assertion step only
          // on failure: thousands of successful steps otherwise consume the live test budget.
          for (const row of journal.records.filter(
            (row) => row.kind === 'response' && row.source === source,
          )) {
            const advance = row.advance as SimulationTimedAdvancePayload | null;
            if (row.ok !== true) expect(row.ok).toBe(true);
            if (!Object.is(row.generation, row.requestGeneration))
              expect(row.generation).toBe(row.requestGeneration);
            if (!Number.isFinite(row.computeMs)) expect(Number.isFinite(row.computeMs)).toBe(true);
            if (advance?.executionStatus === 'fault')
              expect(advance.executionStatus).not.toBe('fault');
            if (advance?.executionStatus === 'yielded') {
              if (advance.result !== null) expect(advance.result).toBeNull();
              continue;
            }
            if (advance?.result?.solved !== true) expect(advance?.result?.solved).toBe(true);
            if (advance?.result?.quality?.passed !== true)
              expect(advance?.result?.quality?.passed).toBe(true);
            if (!Array.isArray(advance?.diagnostics) || advance.diagnostics.length !== 0)
              expect(advance?.diagnostics).toEqual([]);
            if (
              !Object.is(
                advance?.committedHorizonMicroseconds,
                advance?.requestedHorizonMicroseconds,
              )
            )
              expect(advance?.committedHorizonMicroseconds).toBe(
                advance?.requestedHorizonMicroseconds,
              );
            const levels = ['led0', 'led1', 'led2']
              .map((id) =>
                Number(
                  (advance!.result!.components.find((item) => item.componentId === id)
                    ?.brightness ?? 0) > 0,
                ),
              )
              .join(',');
            if (groups.at(-1)?.levels !== levels) groups.push({ at: row.at, levels });
          }
          const paint = journal.records.filter(
            (row) => row.kind === 'paint' && Number(row.witnessAt) >= ready[0]!.at,
          );
          expect(paint.length).toBeGreaterThan(0);
          for (const row of paint) {
            const group = groups.findLast((group) => group.at <= Number(row.witnessAt));
            if (!group || Number(row.witnessAt) - group.at <= 50) continue;
            const leds = row.leds as Array<{
              brightness: number;
              loadedAt: number | null;
              visible: boolean;
            }>;
            const loaded = leds.every((led) => led.visible && led.loadedAt !== null);
            if (!loaded) expect(loaded).toBe(true);
            const paintedLevels = leds.map((led) => Number(led.brightness > 0)).join(',');
            if (paintedLevels !== group.levels) expect(paintedLevels).toBe(group.levels);
          }
          if (shortMs !== null) {
            const h0 = ready[0]!;
            expect(
              journal.records.filter(
                (row) =>
                  ['render-opportunity-missed', 'render-opportunity-late'].includes(row.kind) &&
                  row.at >= h0.at,
              ),
            ).toEqual([]);
            expect(h0.at - startAt).toBeLessThanOrEqual(5000);
            expect((h0.advance as SimulationTimedAdvancePayload).committedHorizonMicroseconds).toBe(
              0,
            );
            const electrical: ShortCycleEdge[] = [];
            let onBrightness: number | undefined;
            for (const row of ready)
              for (const sample of (
                row.advance as SimulationTimedAdvancePayload
              ).ledTemporal!.components.find((led) => led.componentId === 'led0')!.samples) {
                if (sample.brightness > 0) onBrightness ??= Math.round(sample.brightness);
                if (electrical.at(-1)?.high !== sample.brightness > 0)
                  electrical.push({ at: sample.atMicroseconds, high: sample.brightness > 0 });
              }
            const native: ShortCycleEdge[] = [];
            let seenHigh = false;
            for (const row of paint) {
              const led = (
                row.leds as Array<{ brightness: number; loadedAt: number | null; visible: boolean }>
              )[0]!;
              seenHigh ||= led.brightness > 0;
              if (seenHigh) {
                if (!led.visible) expect(led.visible).toBe(true);
                if (led.loadedAt === null) expect(led.loadedAt).not.toBeNull();
                if (!Number.isFinite(led.brightness))
                  expect(Number.isFinite(led.brightness)).toBe(true);
                if (led.brightness > 0 && led.brightness !== onBrightness)
                  expect(led.brightness).toBe(onBrightness);
              }
              const high = led.brightness > 0;
              if (native.at(-1)?.high !== high) native.push({ at: Number(row.witnessAt), high });
            }
            const render =
              shortMs === 30
                ? {
                    opportunities: journal.records
                      .filter((row) => row.kind === 'raf-snapshot')
                      .map((row) => ({ at: Number(row.rafAt), epoch: Number(row.epoch) })),
                    samples: paint
                      .filter((row) => row.witnessKind === 'native-raf')
                      .map((row) => ({
                        at: Number(row.witnessAt),
                        epoch: Number(row.witnessEpoch),
                      })),
                  }
                : undefined;
            const report = realtime682ShortCycleAudit(
              shortMs,
              h0.at,
              electrical,
              native,
              10,
              render,
            );
            journal.retain('short-cycle-result', { shortMs, h0, report });
            expect(report.shown[0]!.at - h0.at).toBeLessThanOrEqual(50);
            expect(report.errors).toEqual([]);
          } else if (mode === 'delays') {
            const first = ready[0]!,
              last = ready.at(-1)!;
            const startUs = (first.advance as SimulationTimedAdvancePayload)
              .committedHorizonMicroseconds;
            const modelMs =
              ((last.advance as SimulationTimedAdvancePayload).committedHorizonMicroseconds -
                startUs) /
              1000;
            journal.retain('clock-result', { modelMs, wallMs: last.at - first.at, groups });
            expect(startUs).toBe(0);
            expect(modelMs).toBeGreaterThanOrEqual(21_031);
            expect(Math.abs(modelMs - (last.at - first.at))).toBeLessThanOrEqual(250);
            const edges: Array<{ at: number; high: boolean }> = [];
            for (const row of ready)
              for (const sample of (
                row.advance as SimulationTimedAdvancePayload
              ).ledTemporal!.components.find(
                (led: { componentId: string }) => led.componentId === 'led0',
              )!.samples)
                if (edges.at(-1)?.high !== sample.brightness > 0)
                  edges.push({ at: sample.atMicroseconds, high: sample.brightness > 0 });
            const high = edges.findIndex((edge) => edge.high);
            const actual = edges.slice(high, high + 4);
            expect(actual.map((edge) => edge.high)).toEqual([true, false, true, false]);
            const visible: Array<{ at: number; high: boolean }> = [];
            for (const row of paint) {
              const high = (row.leds as Array<{ brightness: number }>)[0]!.brightness > 0;
              if (visible.at(-1)?.high !== high) visible.push({ at: Number(row.witnessAt), high });
            }
            const shown = visible.slice(visible.findIndex((edge) => edge.high));
            expect(shown.slice(0, 4).map((edge) => edge.high)).toEqual([true, false, true, false]);
            for (const [index, ms] of [30, 1000, 20_000].entries()) {
              expect(actual[index + 1]!.at - actual[index]!.at).toBe(ms * 1000 + 2);
              expect(Math.abs(shown[index + 1]!.at - shown[index]!.at - ms)).toBeLessThanOrEqual(
                250,
              );
            }
          } else {
            expect(realtime682ButtonRelease(journal.records)).toBe(true);
            expect(
              journal.records.some(
                (row) =>
                  row.kind === 'input' &&
                  row.type === 'submit' &&
                  row.target === 'serial' &&
                  row.trusted,
              ),
            ).toBe(true);
            const beforeReset = responses().at(-1)!;
            journal.retain('reset-boundary', {
              generation: beforeReset.generation,
              sequence: beforeReset.sequence,
            });
            await page.getByTestId('arduino-reset-button').click();
            await expect(page.locator('.arduino-serial-output > div')).toHaveCount(0);
            await expect
              .poll(() => {
                const fresh = responses().find(
                  (row) =>
                    row.sequence > beforeReset.sequence &&
                    row.generation !== beforeReset.generation,
                );
                const advance = fresh?.advance as SimulationTimedAdvancePayload | undefined;
                return fresh &&
                  fresh.generation === fresh.requestGeneration &&
                  advance?.committedHorizonMicroseconds === 0
                  ? advance.result?.components.find((row) => row.componentId === 'led2')?.brightness
                  : null;
              })
              .toBe(0);
            await expect.poll(() => nativeLevel(2)).toBe(0);
          }
          await page.getByRole('button', { name: 'Остановить моделирование', exact: true }).click();
          await expect(
            page.getByRole('button', { name: 'Начать моделирование', exact: true }),
          ).toBeVisible();
          await journal.barrier();
          journal.retain('complete', { mode });
        }
      } catch (error) {
        failed = true;
        primary = error;
        journal.retain('primary-error', String(error));
      } finally {
        journal.retain('node-final', {
          failed,
          retainedNodeRecords: journal.records.length,
          acknowledgedRecords: longAudit?.state().sequence ?? journal.records.length,
          errors: journal.errors,
          completion: failed ? 'FAIL_OR_INCOMPLETE' : 'COMPLETE',
        });
        if (held && !page.isClosed()) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              page.mouse.up(),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('Optional release incomplete')), 500);
              }),
            ]);
          } catch (error) {
            journal.retain('secondary-release-error', String(error));
          } finally {
            if (timer) clearTimeout(timer);
          }
        }
        if (!page.isClosed())
          await page
            .screenshot({ path: info.outputPath('realtime-682.png'), timeout: 500 })
            .catch((error) => journal.retain('optional-png-error', String(error)));
      }
      if (failed) throw primary;
      if (journal.errors.length) throw new Error('Baseline retention incomplete');
    });
});

const ID = '10000000-0000-4000-8000-000000000001';
const touchVideoTest = test.extend({
  hasTouch: true,
  viewport: { width: 390, height: 844 },
  video: 'on',
});
const wireVideoTest = test.extend({ video: 'on' });
test.beforeEach(async ({ page }, info) => {
  if (!/R3 native matrix|R3 cancellation/.test(info.title)) return;
  await page.addInitScript(() => {
    const events: unknown[] = [];
    (window as unknown as { inputProbe: unknown[] }).inputProbe = events;
    for (const type of [
      'pointerdown',
      'pointerup',
      'pointercancel',
      'gotpointercapture',
      'lostpointercapture',
      'touchstart',
      'touchend',
      'touchcancel',
      'click',
      'blur',
    ]) {
      window.addEventListener(
        type,
        (event) => {
          const pointer = event as PointerEvent;
          const target = event.target instanceof Element ? event.target : null;
          if (events.length === 256) events.shift();
          events.push({
            type,
            t: Math.round(performance.now()),
            id: pointer.pointerId,
            x: pointer.clientX,
            y: pointer.clientY,
            defaultPrevented: event.defaultPrevented,
            target: target?.getAttribute('class'),
            terminal: target?.getAttribute('data-terminal-id'),
            label: target?.closest('[aria-label]')?.getAttribute('aria-label'),
            touches: (event as TouchEvent).touches?.length,
          });
        },
        true,
      );
    }
  });
});
test.afterEach(async ({ page }, info) => {
  if (!/R3 native matrix|R3 cancellation/.test(info.title) || info.status === 'passed') return;
  if (page.isClosed()) return;
  await info.attach('native-input-failure', {
    body: JSON.stringify(
      await page.evaluate(() => (window as unknown as { inputProbe: unknown[] }).inputProbe),
    ),
    contentType: 'application/json',
  });
});

for (const [variant, holeCount] of [
  ['breadboard-small', 170],
  ['breadboard-medium', 420],
  ['breadboard-large', 882],
] as const) {
  test(`BREADBOARD_PROFILE ${variant} built-editor interaction phases`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.addInitScript(() => {
      const longTasks: number[] = [];
      (window as unknown as { breadboardLongTasks: number[] }).breadboardLongTasks = longTasks;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) longTasks.push(entry.duration);
      }).observe({ entryTypes: ['longtask'] });
    });
    const document = addComponentToDocument(
      {
        schemaVersion: 4,
        components: [],
        connections: [],
        viewport: { x: 0, y: 0, zoom: 1 },
        simulation: { running: false, maxIterations: 24 },
      },
      variant,
      { x: 450, y: 410 },
      'board',
    ).document;
    let snapFixture = addComponentToDocument(
      document,
      'resistor-axial',
      { x: 250, y: 300 },
      'resistor',
    ).document;
    const board = snapFixture.components.find((component) => component.id === 'board')!;
    const resistor = snapFixture.components.find((component) => component.id === 'resistor')!;
    const origin = productionBreadboard(variant)!.holes.find((hole) => hole.id === 'J1')!;
    const target = componentPointPosition(board, board.position, origin)!;
    const pin = terminalPosition(resistor, resistor.position, 'lead-1')!;
    snapFixture = moveComponentInDocument(snapFixture, 'resistor', {
      x: resistor.position.x + target.x - pin.x,
      y: resistor.position.y + target.y - pin.y,
    });
    for (let iteration = 0; iteration < 5; iteration += 1)
      snapComponentToBreadboard(snapFixture, 'resistor');
    const snapMs: number[] = [];
    for (let iteration = 0; iteration < 50; iteration += 1) {
      const snapAt = performance.now();
      const result = snapComponentToBreadboard(snapFixture, 'resistor');
      snapMs.push(performance.now() - snapAt);
      expect(
        Object.keys(result.components.find((item) => item.id === 'resistor')?.holeBindings ?? {}),
      ).toHaveLength(2);
    }
    const mountedAt = performance.now();
    await openEditor(page, document);
    const mountMs = performance.now() - mountedAt;
    const idleDom = await page.locator('.workbench-canvas *').count();
    await expect(page.locator('.workbench-breadboard-hole-hit')).toHaveCount(holeCount);
    const samples: { startMs: number; moveMs: number; dropMs: number; dragDom: number }[] = [];
    for (let iteration = 0; iteration < 5; iteration += 1) {
      const grab = await part(page, 'board')
        .locator('.workbench-part')
        .evaluate((element) => {
          const box = element.getBoundingClientRect();
          return { x: box.x + box.width * 0.7, y: box.y + 2 };
        });
      await page.mouse.move(grab.x, grab.y);
      const startAt = performance.now();
      await page.mouse.down();
      await page.mouse.move(grab.x + 7, grab.y + 5);
      await frames(page);
      const startMs = performance.now() - startAt;
      const dragDom = await page.locator('.workbench-canvas *').count();
      const moveAt = performance.now();
      await page.mouse.move(grab.x + 77, grab.y + 45, { steps: 12 });
      await frames(page);
      const moveMs = performance.now() - moveAt;
      const dropAt = performance.now();
      await page.mouse.up();
      await frames(page);
      const dropMs = performance.now() - dropAt;
      samples.push({ startMs, moveMs, dropMs, dragDom });
      await page.getByRole('button', { name: /Отменить/ }).click();
      await frames(page);
    }
    const longTasks = await page.evaluate(
      () => (window as unknown as { breadboardLongTasks: number[] }).breadboardLongTasks,
    );
    console.log(
      'BREADBOARD_PROFILE ' +
        JSON.stringify({ variant, holeCount, mountMs, idleDom, samples, snapMs, longTasks }),
    );
  });
}

test('BREADBOARD_PROFILE large board with a rigid two-pin part', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const sdkUrl = 'https://st.max.ru/js/max-web-app.js';
  const startedAt = performance.now();
  let navigation: 'initial' | 'reopen' = 'initial';
  const sdkRequests = new Map<
    Request,
    {
      id: number;
      navigation: 'initial' | 'reopen';
      requestedMs: number;
      heldMs?: number;
      responseStatus?: number;
      finishedMs?: number;
      failedMs?: number;
      failure?: string;
    }
  >();
  const assetPaths = [
    catalogEntry('breadboard-large')!.asset,
    catalogEntry('resistor-axial')!.asset,
  ];
  const assetResponses: { navigation: string; path: string; status: number; atMs: number }[] = [];
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('request', (request) => {
    if (request.url() === sdkUrl)
      sdkRequests.set(request, {
        id: sdkRequests.size + 1,
        navigation,
        requestedMs: performance.now() - startedAt,
      });
  });
  page.on('response', (response) => {
    const sdk = sdkRequests.get(response.request());
    if (sdk) sdk.responseStatus = response.status();
    const path = new URL(response.url()).pathname;
    if (assetPaths.includes(path))
      assetResponses.push({
        navigation,
        path,
        status: response.status(),
        atMs: performance.now() - startedAt,
      });
  });
  page.on('requestfinished', (request) => {
    const sdk = sdkRequests.get(request);
    if (sdk) sdk.finishedMs = performance.now() - startedAt;
  });
  page.on('requestfailed', (request) => {
    const sdk = sdkRequests.get(request);
    if (sdk) {
      sdk.failedMs = performance.now() - startedAt;
      const failure = request.failure();
      if (failure) sdk.failure = failure.errorText;
    }
  });
  await page.route(sdkUrl, async (route) => {
    const sdk = sdkRequests.get(route.request());
    if (sdk) sdk.heldMs = performance.now() - startedAt;
    // Keep this exact external request genuinely pending. Navigation/context
    // teardown owns its cancellation; no SDK response or capability is invented.
    await new Promise<void>(() => {
      // Intentionally unresolved for this request's browser lifetime.
    });
  });
  await page.addInitScript(() => {
    const loads: { componentId: string; path: string; atMs: number }[] = [];
    (window as unknown as { breadboardOwnerImageLoads: typeof loads }).breadboardOwnerImageLoads =
      loads;
    // Resource load paths stop at Document, so capture there rather than Window.
    window.document.addEventListener(
      'load',
      (event) => {
        const image = event.target;
        if (!(image instanceof SVGImageElement)) return;
        const componentId = image
          .closest('[data-testid="schematic-component"]')
          ?.getAttribute('data-component-id');
        if (componentId !== 'board') return;
        loads.push({
          componentId,
          path: new URL(image.href.baseVal, window.document.baseURI).pathname,
          atMs: performance.now(),
        });
      },
      true,
    );
  });
  const observeReadiness = async (phase: string) => {
    const browser = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
      return {
        atMs: performance.now(),
        readyState: window.document.readyState,
        domContentLoadedEndMs: nav.domContentLoadedEventEnd,
        loadEndMs: nav.loadEventEnd,
        components: Array.from(
          window.document.querySelectorAll('[data-testid="schematic-component"]'),
        ).map((component) => ({
          id: component.getAttribute('data-component-id'),
          hitMask: component.getAttribute('data-hit-mask-status'),
          holeBindings: component.getAttribute('data-hole-bindings'),
          ownerImageErrors: component.querySelectorAll(
            '[data-testid="owner-image-error"], [data-testid="owner-svg-error"]',
          ).length,
        })),
        holes: window.document.querySelectorAll('.workbench-breadboard-hole-hit').length,
        ownerImageLoads: (
          window as unknown as {
            breadboardOwnerImageLoads: { componentId: string; path: string; atMs: number }[];
          }
        ).breadboardOwnerImageLoads,
      };
    });
    const receipt = {
      phase,
      navigation,
      elapsedMs: performance.now() - startedAt,
      browser,
      sdkRequests: Array.from(sdkRequests.values(), (sdk) => ({ ...sdk })),
      assetResponses: assetResponses.map((response) => ({ ...response })),
    };
    console.log('BREADBOARD_READINESS ' + JSON.stringify(receipt));
    return receipt;
  };
  const requireProductionReady = async () => {
    // Commit navigation admits the app, but never an unready placeholder/mask.
    await observeReadiness('application-mounted-before-asset-assertions');
    await expect(part(page, 'board')).toHaveAttribute('data-hit-mask-status', 'ready');
    await expect(part(page, 'resistor')).toHaveAttribute('data-hit-mask-status', 'ready');
    await expect
      .poll(async () =>
        page.evaluate(() =>
          (
            window as unknown as { breadboardOwnerImageLoads: { path: string }[] }
          ).breadboardOwnerImageLoads.map((load) => load.path),
        ),
      )
      .toContain(assetPaths[0]);
    const receipt = await observeReadiness('production-ready-before-assertions');
    const pending = receipt.sdkRequests.filter((sdk) => sdk.navigation === navigation);
    expect(pending).toHaveLength(1);
    expect(pending[0].heldMs).toBeDefined();
    expect(pending[0].responseStatus).toBeUndefined();
    expect(pending[0].finishedMs).toBeUndefined();
    expect(pending[0].failedMs).toBeUndefined();
    expect(receipt.browser.loadEndMs).toBe(0);
    expect(receipt.browser.domContentLoadedEndMs).toBe(0);
    for (const path of assetPaths)
      expect(
        receipt.assetResponses.some(
          (response) =>
            response.navigation === navigation && response.path === path && response.status === 200,
        ),
      ).toBe(true);
    expect(receipt.browser.components).toHaveLength(2);
    expect(receipt.browser.components.every((component) => component.ownerImageErrors === 0)).toBe(
      true,
    );
    return receipt;
  };
  let document = addComponentToDocument(
    {
      schemaVersion: 4,
      components: [],
      connections: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      simulation: { running: false, maxIterations: 24 },
    },
    'breadboard-large',
    { x: 450, y: 410 },
    'board',
  ).document;
  document = addComponentToDocument(
    document,
    'resistor-axial',
    { x: 250, y: 300 },
    'resistor',
  ).document;
  const board = document.components.find((component) => component.id === 'board')!;
  const resistor = document.components.find((component) => component.id === 'resistor')!;
  const origin = productionBreadboard('breadboard-large')!.holes.find((hole) => hole.id === 'J1')!;
  const target = componentPointPosition(board, board.position, origin)!;
  const pin = terminalPosition(resistor, resistor.position, 'lead-1')!;
  document = snapComponentToBreadboard(
    moveComponentInDocument(document, 'resistor', {
      x: resistor.position.x + target.x - pin.x,
      y: resistor.position.y + target.y - pin.y,
    }),
    'resistor',
  );
  expect(
    Object.keys(document.components.find((item) => item.id === 'resistor')?.holeBindings ?? {}),
  ).toHaveLength(2);
  const mountedAt = performance.now();
  const { readDocument, readEditorDocument, errors } = await openEditor(
    page,
    document,
    'commit',
    async () => {
      await observeReadiness('navigation-commit-before-component-assertion');
    },
  );
  await requireProductionReady();
  const mountMs = performance.now() - mountedAt;
  await expect(page.locator('.workbench-breadboard-hole-hit')).toHaveCount(882);
  await expect(part(page, 'resistor')).toHaveAttribute('data-hole-bindings', '2');
  const idleDom = await page.locator('.workbench-canvas *').count();
  const samples: { startMs: number; moveMs: number; dropMs: number; dragDom: number }[] = [];
  for (let iteration = 0; iteration < 5; iteration += 1) {
    const grab = await part(page, 'board')
      .locator('.workbench-part')
      .evaluate((element) => {
        const box = element.getBoundingClientRect();
        return { x: box.x + box.width * 0.7, y: box.y + 2 };
      });
    await page.mouse.move(grab.x, grab.y);
    const startAt = performance.now();
    await page.mouse.down();
    await page.mouse.move(grab.x + 7, grab.y + 5);
    await frames(page);
    const startMs = performance.now() - startAt;
    const dragDom = await page.locator('.workbench-canvas *').count();
    const moveAt = performance.now();
    await page.mouse.move(grab.x + 77, grab.y + 45, { steps: 12 });
    await frames(page);
    const moveMs = performance.now() - moveAt;
    const dropAt = performance.now();
    await page.mouse.up();
    await frames(page);
    const dropMs = performance.now() - dropAt;
    await expect(part(page, 'resistor')).toHaveAttribute('data-hole-bindings', '2');
    samples.push({ startMs, moveMs, dropMs, dragDom });
    await page.getByRole('button', { name: /Отменить/ }).click();
    await frames(page);
  }
  const beforeReopen = await readEditorDocument();
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await expect
    .poll(() => readDocument().components.find((item) => item.id === 'resistor')?.holeBindings)
    .toEqual(beforeReopen.components.find((item) => item.id === 'resistor')?.holeBindings);
  await expect.poll(() => readDocument()).toEqual(beforeReopen);
  navigation = 'reopen';
  await page.reload({ waitUntil: 'commit' });
  await observeReadiness('reload-commit-before-component-assertion');
  await expect(page.getByTestId('schematic-component')).toHaveCount(2);
  const reopened = await requireProductionReady();
  const previousSdk = reopened.sdkRequests.find((sdk) => sdk.navigation === 'initial')!;
  expect(previousSdk.failedMs).toBeDefined();
  expect(previousSdk.failure).toBe('net::ERR_ABORTED');
  expect(previousSdk.responseStatus).toBeUndefined();
  expect(previousSdk.finishedMs).toBeUndefined();
  await expect.poll(readEditorDocument).toEqual(beforeReopen);
  await expect(part(page, 'resistor')).toHaveAttribute('data-hole-bindings', '2');
  await expect(page.locator('.workbench-breadboard-hole-hit')).toHaveCount(882);
  await observeReadiness('profile-complete-before-final-assertions');
  expect(errors).toEqual([]);
  expect(consoleErrors).toEqual([]);
  console.log(
    'BREADBOARD_PROFILE ' +
      JSON.stringify({
        variant: 'breadboard-large-rigid-2pin',
        holeCount: 882,
        mountMs,
        mountMetric:
          'commit-navigation-plus-production-asset-readiness; not global-load or school T3',
        idleDom,
        samples,
      }),
  );
});

for (const zoom of [0.8, 1.35]) {
  test(`rigid two-pin part detaches from one breadboard at ${zoom} zoom`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    let document = addComponentToDocument(
      {
        schemaVersion: 4,
        components: [],
        connections: [],
        viewport: { x: 0, y: 0, zoom },
        simulation: { running: false, maxIterations: 24 },
      },
      'breadboard-medium',
      { x: 450, y: 410 },
      'board',
    ).document;
    document = addComponentToDocument(
      document,
      'resistor-axial',
      { x: 250, y: 300 },
      'resistor',
    ).document;
    const board = document.components.find((item) => item.id === 'board')!;
    const resistor = document.components.find((item) => item.id === 'resistor')!;
    const hole = productionBreadboard('breadboard-medium')!.holes.find((item) => item.id === 'J1')!;
    const holePosition = componentPointPosition(board, board.position, hole)!;
    const pinPosition = terminalPosition(resistor, resistor.position, 'lead-1')!;
    document = snapComponentToBreadboard(
      moveComponentInDocument(document, 'resistor', {
        x: resistor.position.x + holePosition.x - pinPosition.x,
        y: resistor.position.y + holePosition.y - pinPosition.y,
      }),
      'resistor',
    );
    document.connections = [
      {
        id: 'wire',
        from: { componentId: 'resistor', terminal: 'lead-2' },
        to: { componentId: 'board', terminal: 'A1' },
        vertices: [],
      },
    ];
    const initialPart = document.components.find((item) => item.id === 'resistor')!;
    expect(Object.keys(initialPart.holeBindings ?? {})).toHaveLength(2);
    const initialBindings = structuredClone(initialPart.holeBindings);
    const initialWire = structuredClone(document.connections[0]);
    const boardHole = terminalKey('board', initialBindings!['lead-1']!.holeId);
    const resistorLead = terminalKey('resistor', 'lead-1');
    const wireEnd = terminalKey('resistor', 'lead-2');
    const boardEnd = terminalKey('board', 'A1');
    expect(buildNetlist(document).nodeOf.get(resistorLead)).toBe(
      buildNetlist(document).nodeOf.get(boardHole),
    );

    const { readDocument, readEditorDocument } = await openEditor(page, document);
    const editorPart = async () =>
      (await readEditorDocument()).components.find((item) => item.id === 'resistor')!;
    const originalBox = (await part(page, 'resistor').boundingBox())!;
    await expect(part(page, 'resistor')).toHaveAttribute('data-hole-bindings', '2');

    // Cancellation changes the visual preview, but leaves the document and bindings intact.
    const cancelGrab = await pointOnBody(page, 'resistor');
    await page.mouse.move(cancelGrab.x, cancelGrab.y);
    await page.mouse.down();
    await page.mouse.move(cancelGrab.x, cancelGrab.y - 80, { steps: 8 });
    await frames(page);
    expect((await part(page, 'resistor').boundingBox())!.y).toBeLessThan(originalBox.y - 30);
    expect((await editorPart()).holeBindings).toEqual(initialBindings);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await frames(page);
    expect((await editorPart()).holeBindings).toEqual(initialBindings);

    const grab = await pointOnBody(page, 'resistor');
    const boardBox = (await part(page, 'board').boundingBox())!;
    // At low zoom, dropping directly above the first hole puts this narrow
    // resistor beneath the canvas zoom controls after reload. Keep the drop
    // beyond the board in an exposed area so remount uses a real pointer grab.
    const dropX = zoom < 1 ? boardBox.x + boardBox.width + 80 : grab.x;
    const dropY = boardBox.y - 70;
    expect(dropY).toBeGreaterThan(0);
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(dropX, dropY, { steps: 15 });
    await frames(page);
    expect((await part(page, 'resistor').boundingBox())!.y).toBeLessThan(originalBox.y - 30);
    expect((await editorPart()).holeBindings).toEqual(initialBindings);
    await page.mouse.up();
    await expect(part(page, 'resistor')).toHaveAttribute('data-hole-bindings', '0');
    const detached = structuredClone(await readEditorDocument());
    expect(detached.components.find((item) => item.id === 'resistor')?.holeBindings).toEqual({});
    expect(detached.components.map((item) => item.id)).toEqual(
      document.components.map((item) => item.id),
    );
    expect(detached.connections).toEqual([initialWire]);
    const detachedNets = buildNetlist(detached);
    expect(detachedNets.nodeOf.get(resistorLead)).not.toBe(detachedNets.nodeOf.get(boardHole));
    expect(detachedNets.nodeOf.get(wireEnd)).toBe(detachedNets.nodeOf.get(boardEnd));

    await page.getByRole('button', { name: /Отменить/ }).click();
    await expect(part(page, 'resistor')).toHaveAttribute('data-hole-bindings', '2');
    expect((await editorPart()).holeBindings).toEqual(initialBindings);
    await page.getByRole('button', { name: /Повторить/ }).click();
    await expect(part(page, 'resistor')).toHaveAttribute('data-hole-bindings', '0');
    expect((await editorPart()).position).toEqual(
      detached.components.find((item) => item.id === 'resistor')?.position,
    );

    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect
      .poll(() => readDocument().components.find((item) => item.id === 'resistor')?.holeBindings)
      .toEqual({});
    await page.reload();
    await expect(part(page, 'resistor')).toHaveAttribute('data-hole-bindings', '0');
    expect((await editorPart()).holeBindings).toEqual({});
    const detachedBox = (await part(page, 'resistor').boundingBox())!;
    const remountGrab = await pointOnBody(page, 'resistor');
    await page.mouse.move(remountGrab.x, remountGrab.y);
    await page.mouse.down();
    await page.mouse.move(
      remountGrab.x + originalBox.x - detachedBox.x,
      remountGrab.y + originalBox.y - detachedBox.y,
      { steps: 15 },
    );
    await page.mouse.up();
    await expect(part(page, 'resistor')).toHaveAttribute('data-hole-bindings', '2');
    expect((await editorPart()).holeBindings).toEqual(initialBindings);
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect
      .poll(() => readDocument().components.find((item) => item.id === 'resistor')?.holeBindings)
      .toEqual(initialBindings);
    await page.reload();
    await expect(part(page, 'resistor')).toHaveAttribute('data-hole-bindings', '2');
    const reopened = await readEditorDocument();
    expect(reopened.connections).toEqual([initialWire]);
    expect(reopened.components.map((item) => item.id)).toEqual(
      document.components.map((item) => item.id),
    );
    expect(reopened.components.find((item) => item.id === 'resistor')?.holeBindings).toEqual(
      initialBindings,
    );
    const reopenedNets = buildNetlist(reopened);
    expect(reopenedNets.nodeOf.get(resistorLead)).toBe(reopenedNets.nodeOf.get(boardHole));
    expect(reopenedNets.nodeOf.get(wireEnd)).toBe(reopenedNets.nodeOf.get(boardEnd));
  });
}

test('large breadboard restores hole controls after board drag', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const document = addComponentToDocument(
    {
      schemaVersion: 4,
      components: [],
      connections: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      simulation: { running: false, maxIterations: 24 },
    },
    'breadboard-large',
    { x: 450, y: 410 },
    'board',
  ).document;
  await openEditor(page, document);
  const hole = wireTerminal(page, 'board', 'J1');
  const grab = await part(page, 'board')
    .locator('.workbench-part')
    .evaluate((element) => {
      const box = element.getBoundingClientRect();
      return { x: box.x + box.width * 0.7, y: box.y + 2 };
    });
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x + 7, grab.y + 5);
  await frames(page);
  // Drag hides the hit layer, preserving all accessible targets and their identity.
  const before = await hole.elementHandle();
  await expect(hole).toBeHidden();
  await page.mouse.move(grab.x + 77, grab.y + 45, { steps: 12 });
  await page.mouse.up();
  await frames(page);
  await expect(hole).toBeVisible();
  expect(await hole.evaluate((node, previous) => node === previous, before)).toBe(true);
  await hole.focus();
  await page.keyboard.press('Enter');
  await expect(boardMarker(page, 'board', 'J1')).toHaveClass(/pending/);
});

test.describe('interaction: document integrity', () => {
  test('board carries mounted parts in one undoable move', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    let doc = addComponentToDocument(
      documentFixture(),
      'potentiometer',
      { x: 500, y: 500 },
      'pot',
    ).document;
    const board = doc.components.find((p) => p.id === 'board')!;
    const pot = doc.components.find((p) => p.id === 'pot')!;
    const hole = productionBreadboard('breadboard-medium')!.holes.find((h) => h.id === 'J8')!;
    const target = componentPointPosition(board, board.position, hole)!;
    const pin = terminalPosition(pot, pot.position, 'terminal-1')!;
    doc = snapComponentToBreadboard(
      moveComponentInDocument(doc, 'pot', {
        x: pot.position.x + target.x - pin.x,
        y: pot.position.y + target.y - pin.y,
      }),
      'pot',
    );
    await openEditor(page, doc);
    await expect(part(page, 'pot')).toHaveAttribute('data-hole-bindings', '3');
    const grab = await part(page, 'board')
      .locator('.workbench-part')
      .evaluate((el) => {
        const b = el.getBoundingClientRect();
        return { x: b.x + b.width * 0.7, y: b.y + 2 };
      });
    const original = await part(page, 'board').getAttribute('data-x');
    const mountedBefore = (await part(page, 'pot').boundingBox())!;
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + 75, grab.y + 40, { steps: 25 });
    await frames(page);
    const preview = (await part(page, 'pot').boundingBox())!;
    expect(preview.x - mountedBefore.x).toBeCloseTo(75, 0);
    await page.mouse.up();
    await expect(part(page, 'board')).not.toHaveAttribute('data-x', original!);
    await expect(part(page, 'pot')).toHaveAttribute('data-hole-bindings', '3');
    const after = (await part(page, 'pot').boundingBox())!;
    expect(after.x - mountedBefore.x).toBeCloseTo(75, 0);
    expect(after.y - mountedBefore.y).toBeCloseTo(40, 0);
    await page.getByRole('button', { name: /Отменить/ }).click();
    await expect(part(page, 'board')).toHaveAttribute('data-x', original!);
    await expect(part(page, 'pot')).toHaveAttribute('data-hole-bindings', '3');
  });

  test('one board carries a rigid wired part once with or without joint selection', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    let fixture = addComponentToDocument(
      documentFixture(),
      'resistor-axial',
      { x: 250, y: 300 },
      'mounted-resistor',
    ).document;
    const board = fixture.components.find((item) => item.id === 'board')!;
    const resistor = fixture.components.find((item) => item.id === 'mounted-resistor')!;
    const hole = productionBreadboard('breadboard-medium')!.holes.find((item) => item.id === 'J8')!;
    const target = componentPointPosition(board, board.position, hole)!;
    const pin = terminalPosition(resistor, resistor.position, 'lead-1')!;
    fixture = snapComponentToBreadboard(
      moveComponentInDocument(fixture, 'mounted-resistor', {
        x: resistor.position.x + target.x - pin.x,
        y: resistor.position.y + target.y - pin.y,
      }),
      'mounted-resistor',
    );
    const bindings = structuredClone(
      fixture.components.find((item) => item.id === 'mounted-resistor')!.holeBindings,
    );
    expect(Object.keys(bindings ?? {})).toHaveLength(2);
    fixture = {
      ...fixture,
      connections: [
        {
          id: 'rigid-external-wire',
          from: { componentId: 'mounted-resistor', terminal: 'lead-2' },
          to: { componentId: 'led', terminal: 'anode' },
          vertices: [],
        },
      ],
    };
    const original = structuredClone(fixture);
    const { readDocument, readEditorDocument, errors } = await openEditor(page, fixture);
    const wire = page.locator('[data-testid="schematic-wire"][data-wire-id="rigid-external-wire"]');
    const selectedIds = () =>
      page
        .locator('[data-testid="schematic-component"].workbench-component-selected')
        .evaluateAll((nodes) =>
          nodes.map((node) => (node as SVGElement).dataset['componentId']).sort(),
        );
    const boardGrab = () =>
      part(page, 'board')
        .locator('.workbench-part')
        .evaluate((element) => {
          const box = element.getBoundingClientRect();
          return { x: box.x + box.width * 0.7, y: box.y + 2 };
        });
    const assertTopology = (document: SchematicDocument) => {
      expect(document.components.map((item) => item.id)).toEqual(
        original.components.map((item) => item.id),
      );
      expect(document.connections).toEqual(original.connections);
      expect(
        document.components.find((item) => item.id === 'mounted-resistor')?.holeBindings,
      ).toEqual(bindings);
      const nets = buildNetlist(document);
      const mountedLead1 = terminalKey('mounted-resistor', 'lead-1');
      const mountedHole = terminalKey('board', bindings!['lead-1']!.holeId);
      const mountedLead2 = terminalKey('mounted-resistor', 'lead-2');
      const externalLed = terminalKey('led', 'anode');
      for (const key of [mountedLead1, mountedHole, mountedLead2, externalLed]) {
        expect(nets.nodeOf.has(key), `missing netlist terminal ${key}`).toBe(true);
      }
      expect(nets.nodeOf.get(mountedLead1)).toBe(nets.nodeOf.get(mountedHole));
      expect(nets.nodeOf.get(mountedLead2)).toBe(nets.nodeOf.get(externalLed));
    };
    const dragBoard = async () => {
      const before = structuredClone(await readEditorDocument());
      const beforeBoard = before.components.find((item) => item.id === 'board')!.position;
      const beforeResistor = before.components.find(
        (item) => item.id === 'mounted-resistor',
      )!.position;
      const beforeLed = before.components.find((item) => item.id === 'led')!.position;
      const beforeBox = (await part(page, 'mounted-resistor').boundingBox())!;
      const grab = await boardGrab();
      await page.mouse.move(grab.x, grab.y);
      await page.mouse.down();
      await page.mouse.move(grab.x + 60, grab.y + 30, { steps: 15 });
      await frames(page);
      const preview = (await part(page, 'mounted-resistor').boundingBox())!;
      expect(preview.x - beforeBox.x).toBeCloseTo(60, 0);
      expect(preview.y - beforeBox.y).toBeCloseTo(30, 0);
      const previewWire = await wire.getAttribute('d');
      expect(previewWire).toBeTruthy();
      expect(await readEditorDocument()).toEqual(before);
      await page.mouse.up();
      await expect
        .poll(
          async () =>
            (await readEditorDocument()).components.find((item) => item.id === 'board')?.position,
        )
        .not.toEqual(beforeBoard);
      const moved = structuredClone(await readEditorDocument());
      const movedBoard = moved.components.find((item) => item.id === 'board')!.position;
      const movedResistor = moved.components.find(
        (item) => item.id === 'mounted-resistor',
      )!.position;
      expect(movedResistor.x - beforeResistor.x).toBeCloseTo(movedBoard.x - beforeBoard.x, 3);
      expect(movedResistor.y - beforeResistor.y).toBeCloseTo(movedBoard.y - beforeBoard.y, 3);
      expect(moved.components.find((item) => item.id === 'led')!.position).toEqual(beforeLed);
      expect((await part(page, 'mounted-resistor').boundingBox())!.x).toBeCloseTo(preview.x, 0);
      const committedWire = await wire.getAttribute('d');
      expect(committedWire).toBeTruthy();
      expect(committedWire?.replace(/-?\d+(?:\.\d+)?/g, '#')).toBe(
        previewWire?.replace(/-?\d+(?:\.\d+)?/g, '#'),
      );
      const pathNumbers = (path: string | null) =>
        [...(path?.matchAll(/-?\d+(?:\.\d+)?/g) ?? [])].map((match) => Number(match[0]));
      const committedPoints = pathNumbers(committedWire);
      const previewPoints = pathNumbers(previewWire);
      expect(committedPoints).toHaveLength(previewPoints.length);
      committedPoints.forEach((value, index) =>
        expect(value).toBeCloseTo(previewPoints[index]!, 2),
      );
      assertTopology(moved);
      await page.getByRole('button', { name: /Отменить/ }).click();
      await expect.poll(readEditorDocument).toEqual(before);
      await page.getByRole('button', { name: /Повторить/ }).click();
      await expect.poll(readEditorDocument).toEqual(moved);
      return moved;
    };

    await dragBoard();
    await page.mouse.click((await boardGrab()).x, (await boardGrab()).y);
    await page.keyboard.down('Shift');
    const partGrab = await pointOnBody(page, 'mounted-resistor');
    await page.mouse.click(partGrab.x, partGrab.y);
    await page.keyboard.up('Shift');
    await expect.poll(selectedIds).toEqual(['board', 'mounted-resistor']);
    const final = await dragBoard();
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect.poll(readDocument).toEqual(final);
    await page.reload();
    await expect(part(page, 'mounted-resistor')).toHaveAttribute('data-hole-bindings', '2');
    const reopened = await readEditorDocument();
    expect(reopened).toEqual(final);
    assertTopology(reopened);
    expect(errors).toEqual([]);
  });

  test('wire bend previews without writing and commits only once', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const doc = documentFixture();
    doc.connections = [
      {
        id: 'test-wire',
        from: { componentId: 'led', terminal: 'cathode' },
        to: { componentId: 'battery', terminal: 'BAT+' },
        vertices: [{ x: 820, y: 280 }],
      },
    ];
    await openEditor(page, doc);
    const wire = page.getByTestId('schematic-wire');
    const bend = await page.locator('.workbench-canvas').evaluate((el) => {
      const p = new DOMPoint(820, 280).matrixTransform((el as SVGSVGElement).getScreenCTM()!);
      return { x: p.x, y: p.y };
    });
    // Select the wire away from its bend, so this isn't a double click on a vertex.
    const pathPoint = await page.getByTestId('wire-hit').evaluate((el) => {
      const path = el as SVGPathElement;
      const p = path
        .getPointAtLength(path.getTotalLength() * 0.25)
        .matrixTransform(path.getScreenCTM()!);
      return { x: p.x, y: p.y };
    });
    await page.mouse.click(pathPoint.x, pathPoint.y);
    const vertex = page.getByTestId('wire-vertex');
    await expect(vertex).toHaveCount(1);
    const original = await wire.getAttribute('d');
    const writes = await page.evaluate(
      () => (window as unknown as { draftWrites: number }).draftWrites,
    );
    await page.mouse.move(bend.x, bend.y);
    await page.mouse.down();
    await page.mouse.move(bend.x + 40, bend.y - 35, { steps: 20 });
    await frames(page);
    await expect(wire).not.toHaveAttribute('d', original!);
    expect(
      await page.evaluate(() => (window as unknown as { draftWrites: number }).draftWrites),
    ).toBe(writes);
    await page.mouse.up();
    expect(
      await page.evaluate(() => (window as unknown as { draftWrites: number }).draftWrites),
    ).toBe(writes + 1);
    await page.getByRole('button', { name: /Отменить/ }).click();
    await expect(wire).toHaveAttribute('d', original!);
  });

  test('a dragged wire vertex can be grabbed again promptly after Undo', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const doc = documentFixture();
    const originalVertex = { x: 820, y: 280 };
    doc.connections = [
      {
        id: 'repeated-vertex-drag-wire',
        from: { componentId: 'led', terminal: 'cathode' },
        to: { componentId: 'battery', terminal: 'BAT+' },
        vertices: [originalVertex],
      },
    ];
    const { readEditorDocument } = await openEditor(page, doc);
    const hit = page.getByTestId('wire-hit');
    const selectPoint = await hit.evaluate((element) => {
      const path = element as SVGPathElement;
      const point = path
        .getPointAtLength(path.getTotalLength() * 0.25)
        .matrixTransform(path.getScreenCTM()!);
      return { x: point.x, y: point.y };
    });
    await page.mouse.click(selectPoint.x, selectPoint.y);
    const vertex = page.getByTestId('wire-vertex');
    await expect(vertex).toHaveCount(1);
    const vertexCenter = async () => {
      const box = await vertex.boundingBox();
      if (!box) throw new Error('wire vertex is not visible');
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const start = await vertexCenter();

    // Keep the production 420 ms comparison inside its window regardless of
    // CI scheduling between Playwright commands. Pointer events still run in
    // the real built editor and commit/Undo the actual document.
    await page.evaluate(() => {
      const clock = Date.now;
      const fixed = clock();
      (window as unknown as { restoreVertexClock: () => void }).restoreVertexClock = () => {
        Date.now = clock;
      };
      Date.now = () => fixed;
    });
    await page.keyboard.down('Alt');
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 65, start.y + 35, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await expect
      .poll(async () => (await readEditorDocument()).connections[0]?.vertices?.[0])
      .not.toEqual(originalVertex);
    await page.getByRole('button', { name: /Отменить/ }).click();
    await expect
      .poll(async () => (await readEditorDocument()).connections[0]?.vertices)
      .toEqual([originalVertex]);
    await expect(vertex).toHaveCount(1);

    const restored = await vertexCenter();
    await page.keyboard.down('Alt');
    await page.mouse.move(restored.x, restored.y);
    await page.mouse.down();
    await expect(vertex).toHaveCount(1);
    await page.mouse.move(restored.x - 55, restored.y + 30, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await expect
      .poll(async () => (await readEditorDocument()).connections[0]?.vertices?.[0])
      .not.toEqual(originalVertex);
    await page.evaluate(() =>
      (window as unknown as { restoreVertexClock: () => void }).restoreVertexClock(),
    );
  });

  test('stationary double-click still removes a wire vertex', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const doc = documentFixture();
    doc.connections = [
      {
        id: 'stationary-double-click-wire',
        from: { componentId: 'led', terminal: 'cathode' },
        to: { componentId: 'battery', terminal: 'BAT+' },
        vertices: [{ x: 820, y: 280 }],
      },
    ];
    const { readEditorDocument } = await openEditor(page, doc);
    const hit = page.getByTestId('wire-hit');
    const selectPoint = await hit.evaluate((element) => {
      const path = element as SVGPathElement;
      const point = path
        .getPointAtLength(path.getTotalLength() * 0.25)
        .matrixTransform(path.getScreenCTM()!);
      return { x: point.x, y: point.y };
    });
    await page.mouse.click(selectPoint.x, selectPoint.y);
    const vertex = page.getByTestId('wire-vertex');
    await expect(vertex).toHaveCount(1);
    await vertex.dblclick();
    await expect(vertex).toHaveCount(0);
    await expect
      .poll(async () => (await readEditorDocument()).connections[0]?.vertices ?? [])
      .toEqual([]);
    await page.getByRole('button', { name: /Отменить/ }).click();
    await expect(vertex).toHaveCount(1);
    await expect
      .poll(async () => (await readEditorDocument()).connections[0]?.vertices)
      .toEqual([{ x: 820, y: 280 }]);
  });

  test('wire double-click is consecutive: intervening straighten and Undo break the click pair', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const doc = documentFixture();
    doc.connections = [
      {
        id: 'double-click-wire',
        from: { componentId: 'led', terminal: 'cathode' },
        to: { componentId: 'battery', terminal: 'BAT+' },
        vertices: [{ x: 820, y: 280 }],
      },
    ];
    const { readEditorDocument } = await openEditor(page, doc);
    const wireHit = page.getByTestId('wire-hit');
    const wire = page.getByTestId('schematic-wire');
    const pointAtQuarter = () =>
      wireHit.evaluate((element) => {
        const path = element as SVGPathElement;
        const point = path
          .getPointAtLength(path.getTotalLength() * 0.25)
          .matrixTransform(path.getScreenCTM()!);
        return { x: point.x, y: point.y };
      });

    const trueDoublePoint = await pointAtQuarter();
    await page.mouse.dblclick(trueDoublePoint.x, trueDoublePoint.y);
    await expect(page.getByTestId('wire-vertex')).toHaveCount(2);
    await expect
      .poll(async () => (await readEditorDocument()).connections[0]?.vertices?.length)
      .toBe(2);

    await page.getByRole('button', { name: /Отменить/ }).click();
    await expect(page.getByTestId('wire-vertex')).toHaveCount(1);
    await expect
      .poll(async () => (await readEditorDocument()).connections[0]?.vertices)
      .toEqual([{ x: 820, y: 280 }]);

    // First click establishes a possible pair, but the command and its Undo
    // replace the document twice. The next select is not a double-click even
    // when it lands at the same screen point well inside the old time window.
    const firstSelect = await pointAtQuarter();
    await page.mouse.click(firstSelect.x, firstSelect.y);
    const panel = page.getByTestId('wire-inspector-compact');
    await expect(panel).toBeVisible();
    await panel.getByRole('button', { name: 'Выпрямить провод', exact: true }).click();
    await expect(page.getByTestId('wire-vertex')).toHaveCount(0);
    await page.getByRole('button', { name: /Отменить/ }).click();
    await expect(page.getByTestId('wire-vertex')).toHaveCount(1);

    const beforeReselect = structuredClone(
      (await readEditorDocument()).connections[0]?.vertices ?? [],
    );
    const writesBeforeReselect = await page.evaluate(
      () => (window as unknown as { draftWrites: number }).draftWrites,
    );
    const secondSelect = await pointAtQuarter();
    await page.mouse.click(secondSelect.x, secondSelect.y);
    await expect(page.getByTestId('wire-vertex')).toHaveCount(1);
    await expect
      .poll(async () => (await readEditorDocument()).connections[0]?.vertices)
      .toEqual(beforeReselect);
    expect(
      await page.evaluate(() => (window as unknown as { draftWrites: number }).draftWrites),
    ).toBe(writesBeforeReselect);
    await expect(wire).toHaveAttribute('data-wire-id', 'double-click-wire');

    // A non-mutating pointer press between two wire presses must break the
    // double-click pair. Dispatch all three pointerdowns in one browser task so
    // the test stays inside the 420 ms product window even under parallel load.
    const pairPoint = await pointAtQuarter();
    const writesBeforeFocusPair = await page.evaluate(
      () => (window as unknown as { draftWrites: number }).draftWrites,
    );
    const interruptedPairDurationMs = await page.evaluate(({ x, y }) => {
      const wireHit = document.querySelector<SVGPathElement>(
        '[data-testid="wire-hit"][data-wire-id="double-click-wire"]',
      );
      const title = document.querySelector<HTMLInputElement>('.workbench-title-input');
      if (!wireHit || !title) throw new Error('Wire hit or project title input is missing');

      const press = (target: Element, pointerId: number): void => {
        target.dispatchEvent(
          new PointerEvent('pointerdown', {
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: y,
            pointerId,
            pointerType: 'mouse',
            button: 0,
            buttons: 1,
          }),
        );
      };

      // Break any sequence left by the preceding acceptance steps first.
      press(title, 71);
      const startedAt = performance.now();
      press(wireHit, 72);
      press(title, 73);
      press(wireHit, 74);
      return performance.now() - startedAt;
    }, pairPoint);
    expect(interruptedPairDurationMs).toBeLessThan(420);
    await expect(page.getByTestId('wire-vertex')).toHaveCount(1);
    expect((await readEditorDocument()).connections[0]?.vertices).toEqual(beforeReselect);
    expect(
      await page.evaluate(() => (window as unknown as { draftWrites: number }).draftWrites),
    ).toBe(writesBeforeFocusPair);
  });
});

function documentFixture(): SchematicDocument {
  let doc: SchematicDocument = {
    schemaVersion: 4,
    components: [],
    connections: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    simulation: { running: false, maxIterations: 24 },
  };
  for (const [type, id, x, y] of [
    ['breadboard-medium', 'board', 490, 410],
    ['led-5mm', 'led', 680, 300],
    ['battery-holder-aa-2', 'battery', 910, 520],
    ['arduino-uno', 'uno', 310, 650],
  ] as const)
    doc = addComponentToDocument(doc, type, { x, y }, id).document;
  return {
    ...doc,
    components: doc.components.map((part) =>
      part.id === 'uno'
        ? {
            ...part,
            stateProperties: {
              ...part.stateProperties,
              arduinoCodeMode: 'text',
              arduinoSource: 'void setup() {}\nvoid loop() {}',
              arduinoSerialOpen: false,
              arduinoBaudRate: 9600,
            },
          }
        : part,
    ),
  };
}

/** UI-only fixture: all API traffic intercepted. The real-API simulation suite is separate. */
async function expectAlignedCatalogCards(page: Page) {
  const metrics = await page.locator('.workbench-catalog-card').evaluateAll((cards) =>
    cards.map((card) => {
      const bounds = card.getBoundingClientRect();
      const label = card.querySelector<HTMLElement>('.workbench-catalog-name')!;
      const text = label.getBoundingClientRect();
      const art = card.querySelector('.workbench-catalog-art')!.getBoundingClientRect();
      return {
        bottom: Math.round(bounds.bottom - text.bottom),
        fits:
          text.height > 0 &&
          text.left >= bounds.left &&
          text.right <= bounds.right &&
          label.scrollWidth <= label.clientWidth + 1 &&
          text.top >= art.bottom + 2 &&
          art.height >= 24,
      };
    }),
  );
  expect(metrics.length).toBeGreaterThan(10);
  expect(metrics.every((item) => item.fits && item.bottom >= 4)).toBe(true);
  expect(new Set(metrics.map((item) => item.bottom)).size).toBe(1);
}

async function openEditor(
  page: Page,
  initial = documentFixture(),
  navigationWaitUntil: 'load' | 'domcontentloaded' | 'commit' = 'load',
  beforeReadyAssertion?: () => Promise<void>,
) {
  // This local project never signs in with MAX. A stalled deferred SDK
  // otherwise holds window.load before the first circuit interaction.
  await isolateOptionalMaxSdk(page.context());
  let doc = initial;
  let revision = 1;
  const user = { id: ID, displayName: 'Проверка интерфейса', email: 'interaction@example.test' };
  const requests: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const draft = () => ({
    projectId: ID,
    document: doc,
    revision,
    updatedAt: '2026-09-09T00:00:00Z',
  });
  await page.addInitScript(
    ({ prefix, projectId, userId }) => {
      const original = Storage.prototype.setItem;
      (window as unknown as { draftWrites: number }).draftWrites = 0;
      Storage.prototype.setItem = function (key, value) {
        const result = original.call(this, key, value);
        // One durable writer record is one local commit. Reload hints, mirrors
        // and byte acknowledgements are separate storage operations.
        if (
          this === window.localStorage &&
          key.startsWith(prefix) &&
          key.length > prefix.length &&
          !key.endsWith(':ack') &&
          this.getItem(key) === value
        ) {
          try {
            const draft = JSON.parse(value) as Record<string, unknown>;
            if (
              draft['schemaVersion'] === 3 &&
              draft['projectId'] === projectId &&
              draft['userId'] === userId &&
              draft['identityKind'] === 'account' &&
              draft['moduleKey'] === 'electronics' &&
              Number.isSafeInteger(draft['baseRevision']) &&
              typeof draft['document'] === 'object' &&
              draft['document'] !== null &&
              !Array.isArray(draft['document'])
            )
              (window as unknown as { draftWrites: number }).draftWrites++;
          } catch {
            // An invalid or unconfirmed write cannot prove a document commit.
          }
        }
        return result;
      };
    },
    {
      prefix: localProjectDraftKey(ID, user.id, 'account') + ':electronics-editor:',
      projectId: ID,
      userId: user.id,
    },
  );
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body: unknown;
    if (path === '/api/auth/me')
      body = {
        authenticated: true,
        user,
        account: user,
        capabilities: [],
        workspaces: [{ workspaceId: ID, kind: 'personal', title: 'Мои проекты', role: 'owner' }],
        activeWorkspace: { workspaceId: ID, kind: 'personal' },
        navigation: { classes: false, classroomManagement: false },
        timeZone: 'Europe/Moscow',
      };
    else if (path === '/api/projects/' + ID)
      body = {
        project: {
          id: ID,
          scope: 'personal',
          classroomId: null,
          moduleKey: 'electronics',
          title: 'Проверка перемещения',
          status: 'active',
          createdAt: '2026-09-09T00:00:00Z',
          updatedAt: '2026-09-09T00:00:00Z',
          preview: null,
          snapshotRevision: null,
          copiedFrom: null,
        },
        draft: draft(),
        versions: [],
        result: null,
      };
    else if (path === '/api/projects/' + ID + '/draft') {
      doc = route.request().postDataJSON().document;
      revision++;
      requests.push(path);
      body = { draft: draft(), result: null };
    } else if (path === '/api/learning/projects/' + ID + '/context') {
      body = { state: 'not_learning', projectId: ID };
    } else if (path === '/api/account/avatar') body = { avatarDataUrl: null };
    else if (path.endsWith('/status')) body = { available: false };
    else if (path.endsWith('/me')) body = { authenticated: false, administrator: false };
    else body = { items: [], total: 0 };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  await page.goto('/projects/' + ID + '/electronics/edit', { waitUntil: navigationWaitUntil });
  if (beforeReadyAssertion) await beforeReadyAssertion();
  await expect(page.getByTestId('schematic-component')).toHaveCount(initial.components.length);
  // The mock server changes only after PUT /draft. Interaction checks use the
  // browser's synchronously written local draft until an explicit server save.
  const readEditorDocument = async (): Promise<SchematicDocument> => {
    const local = await page.evaluate(
      ({ projectId, userId }) => {
        const raw = localStorage.getItem(
          `asa-project-local-draft:user:account:${encodeURIComponent(userId)}:${encodeURIComponent(projectId)}`,
        );
        if (raw === null) return null;
        const record = JSON.parse(raw) as Record<string, unknown>;
        if (
          record['schemaVersion'] !== 3 ||
          record['identityKind'] !== 'account' ||
          record['userId'] !== userId ||
          record['projectId'] !== projectId ||
          record['moduleKey'] !== 'electronics' ||
          !Number.isSafeInteger(record['baseRevision']) ||
          typeof record['updatedAt'] !== 'string' ||
          typeof record['document'] !== 'object' ||
          record['document'] === null ||
          Array.isArray(record['document'])
        ) {
          throw new Error('Interaction fixture read an invalid attributed Electronics draft');
        }
        return record['document'] as SchematicDocument;
      },
      { projectId: ID, userId: user.id },
    );
    return local ?? doc;
  };
  return { requests, errors, readDocument: () => doc, readEditorDocument };
}

const part = (page: Page, id: string) =>
  page.locator('[data-testid="schematic-component"][data-component-id="' + id + '"]');

for (const width of [1440, 1024, 390, 320]) {
  test(`Arduino workspace messages: repeated native menu and reopen at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const savedPrograms = JSON.parse(
      readFileSync(
        resolve(
          process.cwd(),
          'apps/web/src/electronics/testing/arduino-preservation-865-oracles.json',
        ),
        'utf8',
      ),
    ) as { name: string; source: string; workspace: string }[];
    const savedProgram = savedPrograms.find(({ name }) => name === 'hats');
    if (!savedProgram) throw new Error('The saved Arduino hats program is missing');
    const before = { source: savedProgram.source, workspace: savedProgram.workspace };
    const fixture = documentFixture();
    const initial = {
      ...fixture,
      components: fixture.components.map((component) =>
        component.id === 'uno'
          ? {
              ...component,
              stateProperties: {
                ...component.stateProperties,
                arduinoCodeMode: 'blocks',
                arduinoSource: before.source,
                arduinoWorkspace: before.workspace,
              },
            }
          : component,
      ),
    } as SchematicDocument;
    const { requests, errors, readEditorDocument } = await openEditor(page, initial);
    const draftWriteCount = () =>
      page.evaluate(() => (window as unknown as { draftWrites: number }).draftWrites);
    const initialDraftWrites = await draftWriteCount();
    await page.getByRole('button', { name: 'Открыть редактор кода', exact: true }).click();
    const code = page.getByRole('region', { name: 'Редактор кода Arduino' });
    await expect(code).toBeVisible();
    const background = code.locator('.blocklyMainBackground');
    await expect(background).toBeVisible();
    const openWorkspaceMenu = async () => {
      const box = await background.boundingBox();
      if (!box) throw new Error('Arduino workspace has no visible background');
      // The flyout covers the left side of the SVG. Click the uncovered area
      // relative to the background so Playwright waits for the panel to settle.
      await background.click({ button: 'right', position: { x: box.width - 25, y: 35 } });
    };
    const readProgram = async () => {
      const doc = await readEditorDocument();
      const state = doc.components.find((component) => component.id === 'uno')!.stateProperties!;
      return { source: state.arduinoSource, workspace: state.arduinoWorkspace };
    };
    await expect.poll(async () => (await readProgram()).source).toContain('void setup()');
    expect(await readProgram()).toEqual(before);
    for (let attempt = 0; attempt < 3; attempt++) {
      await openWorkspaceMenu();
      const menu = page.locator('.blocklyContextMenu');
      await expect(menu).toBeVisible();
      await expect(menu.getByText(/^Удалить \d+ блоки$/)).toBeVisible();
      const box = await menu.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
    }
    expect(await readProgram()).toEqual(before);
    await page
      .getByRole('button', {
        name: width >= 1024 ? 'Закрыть редактор кода' : 'Закрыть панель кода',
        exact: true,
      })
      .click();
    await page.getByRole('button', { name: 'Открыть редактор кода', exact: true }).click();
    await openWorkspaceMenu();
    await expect(
      page.locator('.blocklyContextMenu').getByText(/^Удалить \d+ блоки$/),
    ).toBeVisible();
    await page.screenshot({ path: `reports/interactions/arduino-workspace-messages-${width}.png` });
    await page.keyboard.press('Escape');
    expect(await readProgram()).toEqual(before);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    expect(requests).toEqual([]);
    expect(await draftWriteCount()).toBe(initialDraftWrites);
    expect(errors).toEqual([]);
  });
}
const frames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
async function pointOnBody(page: Page, id: string) {
  return part(page, id)
    .locator('.workbench-part')
    .evaluate((element) => {
      const box = element.getBoundingClientRect();
      const component = element.closest<SVGElement>('[data-testid="schematic-component"]');
      const componentId = component?.dataset['componentId'];
      const terminalOverlay = componentId
        ? document.querySelector<SVGGElement>(
            '[data-testid="component-terminal-overlay"][data-component-id="' + componentId + '"]',
          )
        : null;
      const terminalRects = terminalOverlay
        ? [
            ...terminalOverlay.querySelectorAll<SVGGraphicsElement>('[data-terminal-component-id]'),
          ].map((terminal) => terminal.getBoundingClientRect())
        : [];

      // Pick a point the browser can actually deliver to the component body.
      // Geometry alone is insufficient on compact landscape layouts: an inspector
      // can cover the body, and enlarged R2 terminal targets can cover a lead.
      const fractions = [0.5, 0.35, 0.65, 0.2, 0.8] as const;
      for (const ry of fractions) {
        for (const rx of fractions) {
          const point = { x: box.x + box.width * rx, y: box.y + box.height * ry };
          const overlapsTerminal = terminalRects.some(
            (terminal) =>
              point.x >= terminal.left - 1 &&
              point.x <= terminal.right + 1 &&
              point.y >= terminal.top - 1 &&
              point.y <= terminal.bottom + 1,
          );
          if (overlapsTerminal) continue;
          const topmost = document.elementFromPoint(point.x, point.y);
          if (!topmost) continue;
          if (topmost.closest('.workbench-inspector')) continue;
          if (topmost.closest('[data-terminal-component-id][data-terminal-id]')) continue;
          const topComponent = topmost.closest<SVGElement>('[data-testid="schematic-component"]');
          if (
            topComponent?.dataset['componentId'] === component?.dataset['componentId'] ||
            topmost.classList.contains('workbench-grid-hit')
          ) {
            return point;
          }
        }
      }
      throw new Error('No exposed component-body point is reachable without crossing a terminal');
    });
}

test.describe('asset recovery in the built editor', () => {
  test('one failed mask request recovers two LEDs without enlarging their hit area', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const ledAsset = catalogEntry('led-5mm')!.asset;
    await page.addInitScript((asset) => {
      const NativeImage = window.Image;
      let failed = false;
      window.Image = new Proxy(NativeImage, {
        construct(target, args) {
          const image = Reflect.construct(target, args) as HTMLImageElement;
          const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!;
          Object.defineProperty(image, 'src', {
            get: () => src.get!.call(image) as string,
            set(value: string) {
              const url = new URL(value, location.href);
              if (!failed && url.pathname === asset && image.decoding !== 'async') {
                failed = true;
                url.searchParams.set('__asset_recovery_mask', '1');
                src.set!.call(image, url.href);
              } else src.set!.call(image, value);
            },
          });
          return image;
        },
      });
    }, ledAsset);
    let failedMaskRequests = 0;
    await page.route(
      (url) => url.searchParams.has('__asset_recovery_mask'),
      async (route) => {
        failedMaskRequests += 1;
        await route.abort('failed');
      },
    );
    let doc = documentFixture();
    doc = addComponentToDocument(doc, 'led-5mm', { x: 790, y: 300 }, 'led-twin').document;
    const { readDocument, requests, errors } = await openEditor(page, doc);
    const initial = readDocument();
    const writes = await page.evaluate(
      () => (window as unknown as { draftWrites: number }).draftWrites,
    );
    await expect.poll(() => failedMaskRequests).toBe(1);
    await expect(part(page, 'battery')).toHaveAttribute('data-hit-mask-status', 'ready');
    await expect(part(page, 'led').locator('image.workbench-led-asset').first()).toHaveAttribute(
      'href',
      /\.svg$/,
    );
    expect(
      await page.evaluate(
        (asset) =>
          new Promise<boolean>((resolve) => {
            const image = document.createElement('img');
            image.onload = () => resolve(true);
            image.onerror = () => resolve(false);
            image.src = asset;
          }),
        ledAsset,
      ),
    ).toBe(true);
    const at = await pointOnBody(page, 'led');
    await expect
      .poll(
        async () => {
          await page.mouse.click(at.x, at.y);
          return part(page, 'led').getAttribute('class');
        },
        { timeout: 10_000 },
      )
      .toContain('selected');
    await expect(part(page, 'led-twin')).toHaveAttribute('data-hit-mask-status', 'ready');
    const twinPoint = await pointOnBody(page, 'led-twin');
    await page.mouse.click(twinPoint.x, twinPoint.y);
    await expect(part(page, 'led-twin')).toHaveClass(/workbench-component-selected/);
    const batteryPoint = await pointOnBody(page, 'battery');
    await page.mouse.click(batteryPoint.x, batteryPoint.y);
    await expect(part(page, 'battery')).toHaveClass(/workbench-component-selected/);
    const ledBox = await part(page, 'led').locator('.workbench-part').boundingBox();
    if (!ledBox) throw new Error('Missing LED body');
    await page.mouse.click(ledBox.x + 1, ledBox.y + 1);
    await expect(part(page, 'led')).not.toHaveClass(/workbench-component-selected/);
    expect(readDocument()).toEqual(initial);
    expect(requests).toHaveLength(0);
    expect(
      await page.evaluate(() => (window as unknown as { draftWrites: number }).draftWrites),
    ).toBe(writes);
    const originalX = await part(page, 'led').getAttribute('data-x');
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x + 35, at.y + 15, { steps: 8 });
    await page.mouse.up();
    await expect(part(page, 'led')).not.toHaveAttribute('data-x', originalX!);
    expect(errors).toEqual([]);
  });

  test('terminal mask failure recovers quietly with a fresh URL and the same selectable component', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const asset = catalogEntry('led-5mm')!.asset;
    await page.addInitScript((maskAsset) => {
      const NativeImage = window.Image;
      window.Image = new Proxy(NativeImage, {
        construct(target, args) {
          const image = Reflect.construct(target, args) as HTMLImageElement;
          const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!;
          Object.defineProperty(image, 'src', {
            get: () => src.get!.call(image) as string,
            set(value: string) {
              const url = new URL(value, location.href);
              if (url.pathname === maskAsset && image.decoding !== 'async') {
                url.searchParams.set('__asset_recovery_mask', '1');
                src.set!.call(image, url.href);
              } else src.set!.call(image, value);
            },
          });
          return image;
        },
      });
    }, asset);
    let unavailable = true;
    const maskUrls: string[] = [];
    await page.route(
      (url) => url.pathname === asset && url.searchParams.has('__asset_recovery_mask'),
      async (route) => {
        maskUrls.push(route.request().url());
        if (unavailable) await route.abort('failed');
        else await route.continue();
      },
    );
    const doc = documentFixture();
    const { readDocument, requests, errors } = await openEditor(page, doc);
    const initial = readDocument();
    await expect(part(page, 'led')).toHaveAttribute('data-hit-mask-status', 'failed', {
      timeout: 10_000,
    });
    expect(maskUrls).toHaveLength(3);
    unavailable = false;
    await expect(part(page, 'led')).toHaveAttribute('data-hit-mask-status', 'ready', {
      timeout: 20_000,
    });
    expect(new URL(maskUrls[3]!).searchParams.get('asa-mask-cycle')).toBe('1');
    const at = await pointOnBody(page, 'led');
    await page.mouse.click(at.x, at.y);
    await expect(part(page, 'led')).toHaveClass(/workbench-component-selected/);
    expect(readDocument()).toEqual(initial);
    expect(requests).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  test('failed interactive SVG text restores stage and catalog controls without reload', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const asset = catalogEntry('signal-generator')!.asset;
    let textRequests = 0;
    await page.route(
      (url) => url.pathname === asset,
      async (route) => {
        if (route.request().resourceType() === 'fetch') {
          textRequests += 1;
          if (textRequests === 1) {
            await route.abort('failed');
            return;
          }
        }
        await route.continue();
      },
    );
    const doc = addComponentToDocument(
      documentFixture(),
      'signal-generator',
      { x: 790, y: 450 },
      'generator',
    ).document;
    const { readDocument, requests, errors, readEditorDocument } = await openEditor(page, doc);
    const initial = readDocument();
    const writes = await page.evaluate(
      () => (window as unknown as { draftWrites: number }).draftWrites,
    );
    await expect(part(page, 'generator').getByTestId('signal-generator-runtime')).toBeVisible({
      timeout: 10_000,
    });
    await expect(
      page
        .locator(
          '.workbench-catalog-card[data-family-id="signal-generator"] [data-testid="signal-generator-runtime"]',
        )
        .first(),
    ).toBeVisible();
    expect(textRequests).toBe(2);
    expect(readDocument()).toEqual(initial);
    expect(requests).toHaveLength(0);
    expect(
      await page.evaluate(() => (window as unknown as { draftWrites: number }).draftWrites),
    ).toBe(writes);
    await part(page, 'generator')
      .locator('.workbench-signal-generator-square')
      .dispatchEvent('pointerdown', { pointerId: 1 });
    await expect
      .poll(
        async () =>
          (await readEditorDocument()).components.find((component) => component.id === 'generator')
            ?.stateProperties?.['waveform'],
      )
      .toBe('square');
    expect(errors).toEqual([]);
  });

  test('invalid SVG content reaches a terminal fallback, then online re-arms mounted consumers', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const asset = catalogEntry('signal-generator')!.asset;
    let textRequests = 0;
    await page.route(
      (url) => url.pathname === asset,
      async (route) => {
        if (route.request().resourceType() !== 'fetch') return route.continue();
        textRequests += 1;
        if (textRequests <= 3) {
          await route.fulfill({
            status: 200,
            contentType: 'text/html',
            body: '<html>not an SVG</html>',
          });
        } else await route.continue();
      },
    );
    const doc = addComponentToDocument(
      documentFixture(),
      'signal-generator',
      { x: 790, y: 450 },
      'generator',
    ).document;
    const { readDocument, requests, errors } = await openEditor(page, doc);
    const initial = readDocument();
    await expect(part(page, 'generator').locator('[data-owner-svg-status="failed"]')).toBeVisible({
      timeout: 10_000,
    });
    expect(textRequests).toBe(3);
    await page.waitForTimeout(800);
    expect(textRequests).toBe(3);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(part(page, 'generator').getByTestId('signal-generator-runtime')).toBeVisible({
      timeout: 10_000,
    });
    await expect(
      page
        .locator(
          '.workbench-catalog-card[data-family-id="signal-generator"] [data-testid="signal-generator-runtime"]',
        )
        .first(),
    ).toBeVisible();
    expect(textRequests).toBe(4);
    expect(readDocument()).toEqual(initial);
    expect(requests).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  test('terminal interactive SVG failure recovers quietly and its instrument controls work', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 1000 });
    const asset = catalogEntry('signal-generator')!.asset;
    let textRequests = 0;
    await page.route(
      (url) => url.pathname === asset,
      async (route) => {
        if (route.request().resourceType() !== 'fetch') return route.continue();
        textRequests += 1;
        if (textRequests <= 6) await route.abort('failed');
        else await route.continue();
      },
    );
    const doc = addComponentToDocument(
      documentFixture(),
      'signal-generator',
      { x: 790, y: 450 },
      'generator',
    ).document;
    const { readDocument, requests, errors, readEditorDocument } = await openEditor(page, doc);
    const initial = readDocument();
    await expect(part(page, 'generator').getByTestId('owner-svg-error')).toBeVisible({
      timeout: 10_000,
    });
    expect(textRequests).toBe(3);
    // One complete quiet recovery cycle still fails. The next cycle must
    // recover without online/focus/visibility events or a page reload.
    const runtime = part(page, 'generator').getByTestId('signal-generator-runtime');
    await expect(runtime).toBeVisible({ timeout: 30_000 });
    expect(textRequests).toBeGreaterThanOrEqual(7);
    await expect(
      page
        .locator(
          '.workbench-catalog-card[data-family-id="signal-generator"] [data-testid="signal-generator-runtime"]',
        )
        .first(),
    ).toBeVisible();
    expect(readDocument()).toEqual(initial);
    const beforeControl = await readEditorDocument();
    await runtime.locator('.workbench-signal-generator-square').dispatchEvent('pointerdown', {
      pointerId: 1,
    });
    await expect
      .poll(
        async () =>
          (await readEditorDocument()).components.find((component) => component.id === 'generator')
            ?.stateProperties?.['waveform'],
      )
      .toBe('square');
    const afterControl = await readEditorDocument();
    expect(afterControl.components.map(({ id, position }) => ({ id, position }))).toEqual(
      beforeControl.components.map(({ id, position }) => ({ id, position })),
    );
    expect(afterControl.connections).toEqual(beforeControl.connections);
    expect(afterControl.simulation.running).toBe(beforeControl.simulation.running);
    expect(requests).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  test('temporary HTTP 404 recovers after all quick cycles through a sparse HEAD probe', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 1000 });
    const asset = catalogEntry('signal-generator')!.asset;
    let unavailable = true;
    let textRequests = 0;
    let headRequests = 0;
    let textAtFirstHead = 0;
    let textAtSecondHead = 0;
    await page.route(
      (url) => url.pathname === asset,
      async (route) => {
        if (route.request().method() === 'HEAD') {
          headRequests += 1;
          if (unavailable) {
            // HEAD begins only after the mounted consumers exhaust their three
            // quick cycles. A shared stage/catalog source can add GETs, so the
            // total is bounded rather than tied to one exact interleaving.
            textAtFirstHead = textRequests;
            await route.fulfill({ status: 404, body: '' });
            unavailable = false;
          } else {
            if (headRequests === 2) textAtSecondHead = textRequests;
            await route.continue();
          }
          return;
        }
        if (route.request().resourceType() !== 'fetch') return route.continue();
        textRequests += 1;
        if (unavailable) await route.fulfill({ status: 404, body: 'temporarily missing' });
        else await route.continue();
      },
    );
    const doc = addComponentToDocument(
      documentFixture(),
      'signal-generator',
      { x: 790, y: 450 },
      'generator',
    ).document;
    const { readDocument, requests, errors } = await openEditor(page, doc);
    const initial = readDocument();
    const knownAsset = catalogEntry('led-5mm')!.asset;
    expect(
      await page.evaluate(
        async (url) => (await fetch(url, { method: 'HEAD', cache: 'no-store' })).status,
        knownAsset,
      ),
    ).toBe(200);
    await expect(part(page, 'generator').getByTestId('owner-svg-error')).toBeVisible();
    await expect.poll(() => headRequests, { timeout: 150_000 }).toBeGreaterThanOrEqual(1);
    expect(textAtFirstHead).toBeGreaterThanOrEqual(12);
    expect(textAtFirstHead).toBeLessThanOrEqual(18);
    await expect(part(page, 'generator').getByTestId('signal-generator-runtime')).toBeVisible({
      timeout: 90_000,
    });
    expect(headRequests).toBeGreaterThanOrEqual(2);
    // The editor's minute snapshot also fetches the SVG to inline its bytes.
    // One such GET can land between two 30–60 s HEAD probes; the late recovery
    // itself must wait for the successful second HEAD before rearming.
    expect(textAtSecondHead).toBeGreaterThanOrEqual(textAtFirstHead);
    expect(textAtSecondHead).toBeLessThanOrEqual(textAtFirstHead + 1);
    expect(textRequests).toBeGreaterThan(textAtSecondHead);
    expect(textRequests).toBeLessThanOrEqual(textAtSecondHead + 3);
    expect(readDocument()).toEqual(initial);
    expect(requests).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  test('confirmed permanent HTTP 404 remains visible and stops late probes', async ({ page }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 1440, height: 1000 });
    const asset = catalogEntry('multimeter')!.asset;
    let textRequests = 0;
    let headRequests = 0;
    let textAtFirstHead = 0;
    let textAtSecondHead = 0;
    await page.route(
      (url) => url.pathname === asset,
      async (route) => {
        if (route.request().method() === 'HEAD') {
          headRequests += 1;
          if (headRequests === 1) textAtFirstHead = textRequests;
          if (headRequests === 2) textAtSecondHead = textRequests;
          await route.fulfill({ status: 404, body: '' });
          return;
        }
        if (route.request().resourceType() !== 'fetch') return route.continue();
        textRequests += 1;
        await route.fulfill({ status: 404, body: 'missing' });
      },
    );
    const doc = addComponentToDocument(
      documentFixture(),
      'multimeter',
      { x: 790, y: 450 },
      'meter',
    ).document;
    const { readDocument, requests, errors } = await openEditor(page, doc);
    const initial = readDocument();
    await expect(part(page, 'meter').getByTestId('owner-svg-error')).toBeVisible();
    await expect.poll(() => headRequests, { timeout: 210_000 }).toBe(2);
    expect(textAtFirstHead).toBeGreaterThanOrEqual(12);
    expect(textAtFirstHead).toBeLessThanOrEqual(18);
    // Snapshot rasterisation may issue one ordinary GET between the two
    // spaced HEAD requests, independently of asset recovery.
    expect(textAtSecondHead).toBeGreaterThanOrEqual(textAtFirstHead);
    expect(textAtSecondHead).toBeLessThanOrEqual(textAtFirstHead + 1);
    // A live late listener would send another HEAD within 60 s. The confirmed
    // 404 must stop that timer while the visible error remains honest.
    await page.waitForTimeout(65_000);
    expect(headRequests).toBe(2);
    // Snapshot capture runs once a minute, so at most two captures can fetch
    // the same SVG in this 65 s observation window.
    expect(textRequests).toBeLessThanOrEqual(textAtSecondHead + 2);
    await expect(part(page, 'meter').getByTestId('owner-svg-error')).toBeVisible();
    expect(readDocument()).toEqual(initial);
    expect(requests).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  test('a permanently missing interactive SVG stops retrying and keeps honest failure state', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const asset = catalogEntry('multimeter')!.asset;
    let textRequests = 0;
    let imageResponses = 0;
    page.on('response', (response) => {
      if (
        new URL(response.url()).pathname === asset &&
        response.request().resourceType() === 'image' &&
        response.status() === 200
      ) {
        imageResponses += 1;
      }
    });
    await page.route(
      (url) => url.pathname === asset,
      async (route) => {
        if (route.request().resourceType() !== 'fetch') return route.continue();
        textRequests += 1;
        await route.fulfill({ status: 404, body: 'missing' });
      },
    );
    const doc = addComponentToDocument(
      documentFixture(),
      'multimeter',
      { x: 790, y: 450 },
      'meter',
    ).document;
    const { readDocument, requests, errors } = await openEditor(page, doc);
    const initial = readDocument();
    await expect(part(page, 'meter').locator('[data-owner-svg-status="failed"]')).toBeVisible({
      timeout: 10_000,
    });
    const visibleError = part(page, 'meter').getByRole('status', {
      name: 'Изображение детали не загрузилось',
    });
    await expect(visibleError).toBeVisible();
    await expect(visibleError).toHaveAttribute('data-testid', 'owner-svg-error');
    await expect(visibleError.locator('text')).toHaveText('Ошибка изображения');
    const card = page.locator('.workbench-catalog-card[data-family-id="multimeter"]');
    await card.scrollIntoViewIfNeeded();
    await expect(
      card.getByRole('status', { name: 'Изображение детали не загрузилось' }),
    ).toBeVisible();
    await expect.poll(() => imageResponses).toBeGreaterThan(0);
    expect(textRequests).toBe(3);
    await page.waitForTimeout(800);
    expect(textRequests).toBe(3);
    expect(readDocument()).toEqual(initial);
    expect(requests).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  test('a hung SVG text request times out and restores existing instrument controls', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const asset = catalogEntry('signal-generator')!.asset;
    let textRequests = 0;
    await page.route(
      (url) => url.pathname === asset,
      async (route) => {
        if (route.request().resourceType() !== 'fetch') return route.continue();
        textRequests += 1;
        if (textRequests === 1) {
          await new Promise((resolve) => setTimeout(resolve, 4_000));
          try {
            await route.abort('failed');
          } catch {
            /* The browser timed out first. */
          }
        } else await route.continue();
      },
    );
    const doc = addComponentToDocument(
      documentFixture(),
      'signal-generator',
      { x: 790, y: 450 },
      'generator',
    ).document;
    const { readDocument, requests, errors, readEditorDocument } = await openEditor(page, doc);
    const initial = readDocument();
    await expect(part(page, 'generator').getByTestId('signal-generator-runtime')).toBeVisible({
      timeout: 12_000,
    });
    expect(textRequests).toBe(2);
    expect(readDocument()).toEqual(initial);
    expect(requests).toHaveLength(0);
    const runtime = part(page, 'generator').getByTestId('signal-generator-runtime');
    const outputBefore = await runtime.getAttribute('data-output-enabled');
    await runtime
      .locator('.workbench-signal-generator-power')
      .first()
      .dispatchEvent('pointerdown', {
        pointerId: 1,
      });
    await expect(runtime).toHaveAttribute(
      'data-output-enabled',
      outputBefore === 'true' ? 'false' : 'true',
    );
    await expect
      .poll(
        async () =>
          (await readEditorDocument()).components.find((component) => component.id === 'generator')
            ?.stateProperties?.['outputEnabled'],
      )
      .toBe(outputBefore !== 'true');
    expect(errors).toEqual([]);
  });

  test('a bad HTTP body for the current LED state image recovers in the mounted stage', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const doc = documentFixture();
    doc.components = doc.components.map((component) =>
      component.id === 'led'
        ? { ...component, stateProperties: { ...component.stateProperties, ledFault: 'burned' } }
        : component,
    );
    let badBodies = 0;
    let retries = 0;
    await page.route(
      (url) => url.pathname.endsWith('/led_red_burned.svg'),
      async (route) => {
        const url = new URL(route.request().url());
        if (url.searchParams.has('asa-image-retry')) retries += 1;
        if (
          route.request().resourceType() === 'image' &&
          !url.searchParams.has('asa-image-retry') &&
          badBodies === 0
        ) {
          badBodies += 1;
          await route.fulfill({
            status: 200,
            contentType: 'text/html',
            body: '<html>bad image</html>',
          });
        } else await route.continue();
      },
    );
    const { readDocument, requests, errors } = await openEditor(page, doc);
    const initial = readDocument();
    const writes = await page.evaluate(
      () => (window as unknown as { draftWrites: number }).draftWrites,
    );
    await expect(part(page, 'led').locator('image.workbench-led-asset').first()).toHaveAttribute(
      'href',
      /asa-image-retry=0/,
      { timeout: 10_000 },
    );
    expect(badBodies).toBe(1);
    expect(retries).toBeGreaterThanOrEqual(1);
    expect(readDocument()).toEqual(initial);
    expect(requests).toHaveLength(0);
    expect(
      await page.evaluate(() => (window as unknown as { draftWrites: number }).draftWrites),
    ).toBe(writes);
    expect(errors).toEqual([]);
  });

  test('terminal ordinary image failure recovers quietly with a fresh URL', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const asset = catalogEntry('battery-holder-aa-2')!.asset;
    let unavailable = true;
    const imageUrls: string[] = [];
    await page.route(
      (url) => url.pathname === asset,
      async (route) => {
        if (route.request().resourceType() !== 'image') return route.continue();
        imageUrls.push(route.request().url());
        if (unavailable) await route.fulfill({ status: 503, body: 'temporarily unavailable' });
        else await route.continue();
      },
    );
    const doc = addComponentToDocument(
      documentFixture(),
      'battery-holder-aa-2',
      { x: 790, y: 450 },
      'holder',
    ).document;
    const { readDocument, requests, errors } = await openEditor(page, doc);
    const initial = readDocument();
    await expect(part(page, 'holder').getByTestId('owner-image-error')).toBeVisible({
      timeout: 10_000,
    });
    const firstCycle = imageUrls.filter(
      (href) => new URL(href).searchParams.get('asa-image-cycle') === '1',
    );
    expect(firstCycle.length).toBeGreaterThan(0);
    unavailable = false;
    await expect(part(page, 'holder').locator('[data-owner-image-status="failed"]')).toHaveCount(
      0,
      {
        timeout: 20_000,
      },
    );
    await expect(part(page, 'holder').locator('image').first()).toHaveAttribute(
      'href',
      /asa-image-cycle=2/,
    );
    expect(readDocument()).toEqual(initial);
    expect(requests).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  test('a failed catalog owner image recovers without placing or saving a component', async ({
    page,
  }, info) => {
    const assetPath = catalogEntry('battery-holder-aa-2')!.asset;
    const rawPath = info.outputPath('ordinary-image-recovery-native.jsonl');
    const retentionErrors: string[] = [];
    let dropped = 0;
    let retained = 0;
    let primary: unknown;
    let hasPrimary = false;
    let editorSnapshot: (() => unknown) | undefined;
    let browserSnapshot: unknown;
    const errorText = (error: unknown) =>
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    writeFileSync(rawPath, '', 'utf8');
    const retain = (kind: string, data: unknown) => {
      if (retained++ >= 10000) {
        dropped++;
        return;
      }
      try {
        appendFileSync(rawPath, `${JSON.stringify({ kind, nodeAt: Date.now(), data })}\n`, 'utf8');
      } catch (error) {
        retentionErrors.push(errorText(error));
      }
    };
    retain('start', {
      asset: assetPath,
      limitations: {
        ReactHandlerAndPrivateCache: 'UNKNOWN',
        parserCloneOtherRealmBeforeObservation: 'NOT_OBSERVED',
        mutationTime: 'observer delivery',
        creationFunctionIdentity: 'CHANGED',
        timingInterference: 'UNKNOWN_NONZERO',
        transport: 'microtask batch outside native callbacks',
      },
    });
    const requestIds = new WeakMap<Request, number>();
    let nextRequest = 0;
    const relevantRequest = (request: Request) => new URL(request.url()).pathname === assetPath;
    const onRequest = (request: Request) => {
      if (!relevantRequest(request)) return;
      const id = ++nextRequest;
      requestIds.set(request, id);
      retain('request', {
        id,
        url: request.url(),
        resource: request.resourceType(),
        method: request.method(),
      });
    };
    const onResponse = (response: import('@playwright/test').Response) => {
      if (relevantRequest(response.request()))
        retain('response', {
          id: requestIds.get(response.request()) ?? 'UNKNOWN',
          url: response.url(),
          status: response.status(),
        });
    };
    const onFinished = (request: Request) => {
      if (relevantRequest(request))
        retain('requestfinished', {
          id: requestIds.get(request) ?? 'UNKNOWN',
          timing: request.timing(),
        });
    };
    const onFailed = (request: Request) => {
      if (relevantRequest(request))
        retain('requestfailed', {
          id: requestIds.get(request) ?? 'UNKNOWN',
          failure: request.failure(),
          timing: request.timing(),
        });
    };
    page.on('request', onRequest);
    page.on('response', onResponse);
    page.on('requestfinished', onFinished);
    page.on('requestfailed', onFailed);
    try {
      await page.exposeBinding('__recoveryNativeBatch', (_, batch: unknown) =>
        retain('browser-batch', batch),
      );
      await page.addInitScript((asset: string) => {
        const apply = Reflect.apply;
        const ids = new WeakMap<Node, number>();
        const eventIds = new WeakMap<Event, number>();
        const lastRoots = new WeakMap<Element, Element>();
        const listening = new WeakSet<Element>();
        let nextId = 0,
          nextEventId = 0,
          sequence = 0,
          dropped = 0,
          sent = 0;
        const entries: unknown[] = [];
        const deliveryErrors: string[] = [];
        const installationErrors: string[] = [];
        let pending = false;
        const id = (node: Node) => {
          let value = ids.get(node);
          if (!value) {
            value = ++nextId;
            ids.set(node, value);
          }
          return value;
        };
        const href = (node: Element) =>
          node.getAttribute('href') ?? node.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
        const relevant = (node: Element) => {
          if (node.namespaceURI !== 'http://www.w3.org/2000/svg' || node.localName !== 'image')
            return false;
          try {
            const value = href(node);
            return !!value && new URL(value, document.baseURI).pathname === asset;
          } catch {
            return false;
          }
        };
        // Native callbacks only retain small immutable data. Binding/serialization
        // runs in a separate microtask; its timing interference remains unknown.
        const flush = () => {
          if (pending || sent === entries.length) return;
          pending = true;
          queueMicrotask(() => {
            const end = entries.length;
            const batch = entries.slice(sent, end);
            try {
              const sink = (
                window as unknown as { __recoveryNativeBatch: (batch: unknown) => Promise<void> }
              ).__recoveryNativeBatch;
              void sink(batch).then(
                () => {
                  sent = end;
                  pending = false;
                  flush();
                },
                (error) => {
                  deliveryErrors.push(String(error));
                  pending = false;
                },
              );
            } catch (error) {
              deliveryErrors.push(String(error));
              pending = false;
            }
          });
        };
        const emit = (kind: string, data: unknown) => {
          if (entries.length >= 5000) {
            dropped++;
            return;
          }
          entries.push({ sequence: ++sequence, at: performance.now(), kind, data });
          flush();
        };
        const rootOf = (node: Element) => {
          const root =
            node.closest('.workbench-catalog-card, [data-component-id], .workbench-stage') ??
            lastRoots.get(node);
          if (root) lastRoots.set(node, root);
          return root;
        };
        const state = (node: Element) => {
          const root = rootOf(node);
          return {
            imageId: id(node),
            connected: node.isConnected,
            href: href(node),
            root: root
              ? {
                  id: id(root),
                  connected: root.isConnected,
                  kind: root.matches('.workbench-catalog-card') ? 'catalog' : 'stage',
                  family: root.getAttribute('data-family-id'),
                  component: root.getAttribute('data-component-id'),
                  failed: !!root.querySelector('[data-owner-image-status="failed"]'),
                  badges: [...root.querySelectorAll('[role="status"]')].map((badge) => ({
                    id: id(badge),
                    label: badge.getAttribute('aria-label'),
                    text: badge.textContent,
                  })),
                }
              : 'UNKNOWN',
          };
        };
        const native = (delivery: string, event: Event) => {
          const node = event.target;
          if (!(node instanceof Element) || !relevant(node)) return;
          let eventId = eventIds.get(event);
          if (!eventId) {
            eventId = ++nextEventId;
            eventIds.set(event, eventId);
          }
          const root = rootOf(node);
          emit('native', {
            eventId,
            delivery,
            phase: event.eventPhase,
            type: event.type,
            trusted: event.isTrusted,
            imageId: id(node),
            connected: node.isConnected,
            href: href(node),
            rootId: root ? id(root) : 'UNKNOWN',
          });
        };
        const attach = (node: Element) => {
          if (listening.has(node)) return;
          node.addEventListener('error', (event) => native('direct', event), { passive: true });
          node.addEventListener('load', (event) => native('direct', event), { passive: true });
          listening.add(node);
        };
        const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'createElementNS');
        const original = descriptor?.value as Document['createElementNS'] | undefined;
        let wrapper: Document['createElementNS'] | undefined;
        let installationCount = 0;
        try {
          if (!descriptor || typeof original !== 'function')
            throw new Error('Original createElementNS descriptor unavailable');
          wrapper = function (this: Document, ...args: Parameters<Document['createElementNS']>) {
            // Never catch the original call: original receiver/args/return/throw
            // propagate unchanged. Only observer failures are isolated.
            const result = apply(original, this, args) as Element;
            try {
              if (
                result.namespaceURI === 'http://www.w3.org/2000/svg' &&
                result.localName === 'image'
              ) {
                attach(result);
                emit('creation-image', {
                  imageId: id(result),
                  connected: result.isConnected,
                  hrefBeforeCaller: href(result),
                });
              }
            } catch (error) {
              installationErrors.push(`attach: ${String(error)}`);
            }
            return result;
          } as Document['createElementNS'];
          Object.defineProperty(Document.prototype, 'createElementNS', {
            ...descriptor,
            value: wrapper,
          });
          installationCount++;
        } catch (error) {
          installationErrors.push(String(error));
        }
        emit('creation-install', {
          installationCount,
          replacementCount: installationCount,
          originalFunctionId: 'captured-original-1',
          wrapperFunctionId: 'observer-wrapper-2',
          sameFunction: original === wrapper,
          originalName: original?.name,
          originalLength: original?.length,
          wrapperName: wrapper?.name,
          wrapperLength: wrapper?.length,
          installed: Document.prototype.createElementNS === wrapper,
          descriptor: descriptor
            ? {
                configurable: descriptor.configurable,
                enumerable: descriptor.enumerable,
                writable: descriptor.writable,
              }
            : 'NOT_AVAILABLE',
          timingInterference: 'UNKNOWN_NONZERO',
          errors: [...installationErrors],
        });
        document.addEventListener('error', (event) => native('document-capture', event), {
          capture: true,
          passive: true,
        });
        document.addEventListener('load', (event) => native('document-capture', event), {
          capture: true,
          passive: true,
        });
        const images = (node: Node): Element[] =>
          node instanceof Element
            ? [
                ...(node.namespaceURI === 'http://www.w3.org/2000/svg' && node.localName === 'image'
                  ? [node]
                  : []),
                ...[...node.querySelectorAll('image')].filter(
                  (image) => image.namespaceURI === 'http://www.w3.org/2000/svg',
                ),
              ]
            : [];
        const observe = (image: Element, reason: string) => {
          attach(image);
          if (relevant(image)) emit(reason, state(image));
        };
        new MutationObserver((mutations) => {
          try {
            for (const mutation of mutations) {
              if (mutation.type === 'childList') {
                for (const node of mutation.addedNodes)
                  for (const image of images(node)) observe(image, 'added-delivery');
                for (const node of mutation.removedNodes)
                  for (const image of images(node))
                    if (relevant(image)) emit('removed-delivery', state(image));
              }
              const target =
                mutation.target instanceof Element
                  ? mutation.target
                  : mutation.target.parentElement;
              if (!target) continue;
              if (relevant(target) && mutation.attributeName === 'href')
                observe(target, 'href-delivery');
              const root = rootOf(target);
              const affected = relevant(target)
                ? [target]
                : root
                  ? images(root).filter(relevant)
                  : [];
              for (const image of affected)
                emit('mutation-delivery', {
                  type: mutation.type,
                  attribute: mutation.attributeName,
                  oldValue: mutation.oldValue,
                  targetId: id(target),
                  state: state(image),
                });
            }
          } catch (error) {
            deliveryErrors.push(`mutation: ${String(error)}`);
          }
        }).observe(document, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeOldValue: true,
          attributeFilter: ['href', 'data-owner-image-status', 'role', 'aria-label'],
        });
        (
          window as unknown as { __recoveryNativeSnapshot: () => unknown }
        ).__recoveryNativeSnapshot = () => ({
          entries,
          sent,
          pending,
          dropped,
          deliveryErrors,
          installationErrors,
          installationCount,
          replacementDetected: Document.prototype.createElementNS !== wrapper,
          current: [...document.querySelectorAll('image')].filter(relevant).map(state),
          limitations: {
            parserCloneOtherRealmBeforeObservation: 'NOT_OBSERVED',
            ReactHandlerAndPrivateCache: 'UNKNOWN',
            mutationTime: 'delivery',
            timingInterference: 'UNKNOWN_NONZERO',
          },
        });
      }, assetPath);
      await page.setViewportSize({ width: 1440, height: 1000 });
      const asset = catalogEntry('battery-holder-aa-2')!.asset;
      let failures = 0;
      await page.route(
        (url) => url.pathname === asset,
        async (route) => {
          const url = new URL(route.request().url());
          if (
            route.request().resourceType() === 'image' &&
            !url.searchParams.has('asa-image-retry')
          ) {
            failures += 1;
            await route.fulfill({ status: 404, body: 'temporarily unavailable' });
          } else await route.continue();
        },
      );
      const empty: SchematicDocument = {
        schemaVersion: 4,
        components: [],
        connections: [],
        viewport: { x: 0, y: 0, zoom: 1 },
        simulation: { running: false, maxIterations: 24 },
      };
      const { readDocument, requests, errors } = await openEditor(page, empty);
      editorSnapshot = () => ({ initial: empty, current: readDocument(), requests, errors });
      retain('editor-initial', editorSnapshot());
      const card = page.locator('.workbench-catalog-card[data-family-id="battery-holder-aa"]');
      await card.scrollIntoViewIfNeeded();
      await expect(card.locator('image')).toHaveAttribute('href', /asa-image-retry=0/, {
        timeout: 10_000,
      });
      expect(failures).toBeGreaterThanOrEqual(1);
      expect(readDocument()).toEqual(empty);
      expect(requests).toHaveLength(0);
      expect(errors).toEqual([]);
    } catch (error) {
      hasPrimary = true;
      primary = error;
      retain('primary-error', errorText(error));
    } finally {
      // Durable Node originals precede all optional browser awaits, on PASS/FAIL.
      try {
        retain('editor-final', editorSnapshot?.() ?? 'NOT_AVAILABLE');
      } catch (error) {
        retentionErrors.push(`editor-final: ${errorText(error)}`);
      }
      retain('node-final', {
        dropped,
        retentionErrors,
        primary: hasPrimary ? errorText(primary) : null,
      });
      const supplemental = async (kind: string, action: () => Promise<unknown>) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const value = await Promise.race([
            action(),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(new Error('Supplement NOT_AVAILABLE after bounded capture')),
                1000,
              );
            }),
          ]);
          retain(kind, value);
          return value;
        } catch (error) {
          retentionErrors.push(`${kind}: ${errorText(error)}`);
          retain('secondary-error', { kind, error: errorText(error) });
          return 'NOT_AVAILABLE';
        } finally {
          if (timer) clearTimeout(timer);
        }
      };
      browserSnapshot = await supplemental('browser-final', () =>
        page.evaluate(
          () =>
            (
              window as unknown as { __recoveryNativeSnapshot?: () => unknown }
            ).__recoveryNativeSnapshot?.() ?? 'NOT_AVAILABLE',
        ),
      );
      await supplemental('native-png', async () => {
        const path = info.outputPath('ordinary-image-recovery-native.png');
        await page.screenshot({ path, timeout: 900 });
        return path;
      });
      retain('final', { dropped, retentionErrors });
      await supplemental('attachment', () =>
        info.attach('ordinary-image-recovery-native', {
          path: rawPath,
          contentType: 'application/x-ndjson',
        }),
      );
      page.off('request', onRequest);
      page.off('response', onResponse);
      page.off('requestfinished', onFinished);
      page.off('requestfailed', onFailed);
    }
    const issues = browserSnapshot as {
      dropped?: number;
      deliveryErrors?: string[];
      installationErrors?: string[];
      installationCount?: number;
      replacementDetected?: boolean;
    };
    if (hasPrimary) throw primary;
    if (
      dropped ||
      retentionErrors.length ||
      browserSnapshot === 'NOT_AVAILABLE' ||
      issues.dropped ||
      issues.deliveryErrors?.length ||
      issues.installationErrors?.length ||
      issues.installationCount !== 1 ||
      issues.replacementDetected
    )
      throw new Error(
        `Incomplete recovery observation: ${JSON.stringify({ dropped, retentionErrors, issues })}`,
      );
  });

  test('ordinary image commit-gap error reaches stage and catalog before native delivery', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const asset = catalogEntry('battery-holder-aa-2')!.asset;
    await page.addInitScript((asset) => {
      const observed = new WeakSet<Element>();
      const events: { consumer: string; trusted: boolean }[] = [];
      (window as unknown as { inducedImageErrors: unknown[] }).inducedImageErrors = events;
      // React calls this instrumentation hook after restoring event delivery
      // and before flushing passive effects, including synchronous commits.
      // This is deliberately induced delivery, not a native race reproduction.
      (
        window as unknown as {
          __REACT_DEVTOOLS_GLOBAL_HOOK__: {
            supportsFiber: boolean;
            inject: () => number;
            onCommitFiberRoot: () => void;
          };
        }
      ).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
        supportsFiber: true,
        inject: () => 1,
        onCommitFiberRoot: () => {
          for (const image of document.querySelectorAll('image')) {
            if (image.getAttribute('href') !== asset || observed.has(image)) continue;
            observed.add(image);
            const event = new Event('error');
            events.push({
              consumer: image.closest('.workbench-catalog-card') ? 'catalog' : 'stage',
              trusted: event.isTrusted,
            });
            image.dispatchEvent(event);
          }
        },
      };
    }, asset);
    const release: (() => void)[] = [];
    await page.route(
      (url) => url.pathname === asset,
      async (route) => {
        if (route.request().resourceType() !== 'image') return route.continue();
        if (!new URL(route.request().url()).searchParams.has('asa-image-retry'))
          await new Promise<void>((resolve) => release.push(resolve));
        await route.fulfill({ status: 404, body: 'missing' });
      },
    );
    const doc = addComponentToDocument(
      documentFixture(),
      'battery-holder-aa-2',
      { x: 790, y: 450 },
      'holder',
    ).document;
    const { readDocument, requests, errors } = await openEditor(page, doc, 'domcontentloaded');
    const initial = readDocument();
    try {
      await expect(
        part(page, 'holder').getByRole('status', { name: 'Изображение детали не загрузилось' }),
      ).toBeVisible({ timeout: 10_000 });
      const card = page.locator('.workbench-catalog-card[data-family-id="battery-holder-aa"]');
      await card.scrollIntoViewIfNeeded();
      await expect(
        card.getByRole('status', { name: 'Изображение детали не загрузилось' }),
      ).toBeVisible();
      const induced = await page.evaluate(
        () =>
          (window as unknown as { inducedImageErrors: { consumer: string; trusted: boolean }[] })
            .inducedImageErrors,
      );
      expect(induced.some((event) => event.consumer === 'stage')).toBe(true);
      expect(induced.some((event) => event.consumer === 'catalog')).toBe(true);
      expect(induced.every((event) => !event.trusted)).toBe(true);
      expect(readDocument()).toEqual(initial);
      expect(requests).toHaveLength(0);
      expect(errors).toEqual([]);
    } finally {
      for (const resolve of release) resolve();
    }
  });
  test('a permanently missing ordinary image shows an accessible failure on stage and catalog', async ({
    page,
  }, info) => {
    const observedAsset = catalogEntry('battery-holder-aa-2')!.asset;
    const rawPath = info.outputPath('ordinary-image-native.jsonl');
    const records: unknown[] = [];
    const retentionErrors: string[] = [];
    let dropped = 0;
    let primary: unknown;
    let hasPrimary = false;
    let checkpoint = 'pre-app';
    let browserSnapshot: unknown;
    let editorSnapshot: (() => unknown) | undefined;
    const errorText = (error: unknown) =>
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    const retain = (kind: string, data: unknown) => {
      const record = { kind, nodeAt: Date.now(), checkpoint, data };
      if (records.length >= 10_000) {
        dropped += 1;
        return;
      }
      records.push(record);
      try {
        appendFileSync(rawPath, `${JSON.stringify(record)}\n`, 'utf8');
      } catch (error) {
        retentionErrors.push(errorText(error));
      }
    };
    writeFileSync(rawPath, '', 'utf8');
    retain('start', {
      asset: observedAsset,
      limitations: {
        detachedBeforeObservation: 'NOT_OBSERVED',
        React: 'UNKNOWN',
        hooks: 'UNKNOWN',
        sharedPromiseAndCache: 'UNKNOWN',
        mutationTime: 'observer delivery',
        overhead: 'UNKNOWN',
      },
    });
    const requestIds = new WeakMap<Request, number>();
    let nextRequest = 0;
    const relevant = (request: Request) => new URL(request.url()).pathname === observedAsset;
    const onRequest = (request: Request) => {
      if (!relevant(request)) return;
      const id = ++nextRequest;
      requestIds.set(request, id);
      retain('request', {
        id,
        url: request.url(),
        method: request.method(),
        resource: request.resourceType(),
      });
    };
    const onResponse = (response: import('@playwright/test').Response) => {
      const request = response.request();
      if (relevant(request))
        retain('response', {
          id: requestIds.get(request) ?? 'UNKNOWN',
          url: response.url(),
          status: response.status(),
        });
    };
    const onFailed = (request: Request) => {
      if (relevant(request))
        retain('requestfailed', {
          id: requestIds.get(request) ?? 'UNKNOWN',
          url: request.url(),
          failure: request.failure(),
        });
    };
    page.on('request', onRequest);
    page.on('response', onResponse);
    page.on('requestfailed', onFailed);
    try {
      await page.exposeBinding('__ordinaryImageNativeRecord', (_, data: unknown) =>
        retain('browser', data),
      );
      await page.addInitScript((asset) => {
        const ids = new WeakMap<Node, number>();
        const eventIds = new WeakMap<Event, number>();
        let nextEventId = 0;
        const lastRoot = new WeakMap<Element, Element>();
        const listening = new WeakSet<Element>();
        let sequence = 0;
        let nextId = 0;
        let dropped = 0;
        const entries: unknown[] = [];
        const deliveryErrors: string[] = [];
        const id = (node: Node) => {
          let value = ids.get(node);
          if (!value) {
            value = ++nextId;
            ids.set(node, value);
          }
          return value;
        };
        const relevant = (node: Element) => {
          if (node.namespaceURI !== 'http://www.w3.org/2000/svg' || node.localName !== 'image')
            return false;
          const href =
            node.getAttribute('href') ??
            node.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
          try {
            return !!href && new URL(href, document.baseURI).pathname === asset;
          } catch {
            return false;
          }
        };
        const snapshot = (node: Element) => {
          const root =
            node.closest('.workbench-catalog-card, [data-component-id], .workbench-stage') ??
            lastRoot.get(node);
          if (root) lastRoot.set(node, root);
          const href =
            node.getAttribute('href') ??
            node.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
          let cycle: string | null = null;
          let retry: string | null = null;
          try {
            const url = new URL(href ?? '', document.baseURI);
            cycle = url.searchParams.get('asa-image-cycle');
            retry = url.searchParams.get('asa-image-retry');
          } catch {
            /* An invalid href remains recorded verbatim. */
          }
          return {
            id: id(node),
            connected: node.isConnected,
            href,
            cycle,
            retry,
            root: root
              ? {
                  id: id(root),
                  connected: root.isConnected,
                  kind: root.matches('.workbench-catalog-card') ? 'catalog' : 'stage',
                  family: root.getAttribute('data-family-id'),
                  component: root.getAttribute('data-component-id'),
                  failed: root.querySelectorAll('[data-owner-image-status="failed"]').length,
                  badges: [...root.querySelectorAll('[role="status"]')].map((badge) => ({
                    id: id(badge),
                    label: badge.getAttribute('aria-label'),
                    text: badge.textContent,
                  })),
                }
              : 'UNKNOWN',
          };
        };
        const emit = (kind: string, data: unknown) => {
          if (entries.length >= 5_000) {
            dropped += 1;
            return;
          }
          const entry = { sequence: ++sequence, at: performance.now(), kind, data };
          entries.push(entry);
          const binding = (
            window as unknown as { __ordinaryImageNativeRecord: (entry: unknown) => Promise<void> }
          ).__ordinaryImageNativeRecord;
          try {
            void binding(entry).catch((error) => deliveryErrors.push(String(error)));
          } catch (error) {
            deliveryErrors.push(String(error));
          }
        };
        const native = (delivery: string, event: Event) => {
          const target = event.target;
          if (!(target instanceof Element) || !relevant(target)) return;
          let eventId = eventIds.get(event);
          if (!eventId) {
            eventId = ++nextEventId;
            eventIds.set(event, eventId);
          }
          emit('native', {
            eventId,
            delivery,
            phase: event.eventPhase,
            type: event.type,
            trusted: event.isTrusted,
            target: snapshot(target),
            path: event
              .composedPath()
              .filter((node): node is Node => node instanceof Node)
              .map(id),
          });
        };
        document.addEventListener('error', (event) => native('document-capture', event), true);
        document.addEventListener('load', (event) => native('document-capture', event), true);
        const images = (node: Node): Element[] => {
          if (!(node instanceof Element)) return [];
          return [
            ...(node.namespaceURI === 'http://www.w3.org/2000/svg' && node.localName === 'image'
              ? [node]
              : []),
            ...[...node.querySelectorAll('image')].filter(
              (image) => image.namespaceURI === 'http://www.w3.org/2000/svg',
            ),
          ];
        };
        const observe = (image: Element, reason: string) => {
          const state = snapshot(image);
          if (relevant(image)) emit(reason, state);
          if (!listening.has(image)) {
            listening.add(image);
            image.addEventListener('error', (event) => native('direct', event));
            image.addEventListener('load', (event) => native('direct', event));
          }
        };
        new MutationObserver((mutations) => {
          for (const mutation of mutations) {
            if (mutation.type === 'childList') {
              for (const node of mutation.addedNodes)
                for (const image of images(node)) observe(image, 'added-observed');
              for (const node of mutation.removedNodes)
                for (const image of images(node))
                  if (relevant(image)) emit('removed-observed', snapshot(image));
            }
            const target =
              mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
            if (!target) continue;
            const root = target.closest(
              '.workbench-catalog-card, [data-component-id], .workbench-stage',
            );
            if (relevant(target) && mutation.attributeName === 'href')
              observe(target, 'href-observed');
            const affected = relevant(target)
              ? [target]
              : root
                ? images(root).filter(relevant)
                : [];
            for (const image of affected)
              emit('mutation-delivery', {
                type: mutation.type,
                attribute: mutation.attributeName,
                oldValue: mutation.oldValue,
                targetId: id(target),
                state: snapshot(image),
              });
          }
        }).observe(document, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeOldValue: true,
          attributeFilter: ['href', 'data-owner-image-status', 'role', 'aria-label'],
        });
        (
          window as unknown as { __ordinaryImageNativeSnapshot: () => unknown }
        ).__ordinaryImageNativeSnapshot = () => ({
          entries,
          dropped,
          deliveryErrors,
          current: [...document.querySelectorAll('image')].filter(relevant).map(snapshot),
          limitations: {
            detachedBeforeObservation: 'NOT_OBSERVED',
            ReactHooksAndSharedCache: 'UNKNOWN',
            mutationTime: 'delivery',
            overhead: 'UNKNOWN',
          },
        });
      }, observedAsset);
      checkpoint = 'original-case';
      retain('checkpoint', checkpoint);
      await page.setViewportSize({ width: 1440, height: 1000 });
      const asset = catalogEntry('battery-holder-aa-2')!.asset;
      let imageRequests = 0;
      let ordinaryImageRequests = 0;
      await page.route(
        (url) => url.pathname === asset,
        async (route) => {
          const request = route.request();
          if (request.resourceType() !== 'image') return route.continue();
          const params = new URL(request.url()).searchParams;
          // The first alpha-mask attempt can use the same unmarked asset URL.
          // Only explicitly tagged mask work belongs to the separate mask clock.
          const maskAttempt =
            !params.has('asa-image-retry') &&
            !params.has('asa-image-cycle') &&
            (params.has('asa-mask-retry') || params.has('asa-mask-cycle'));
          imageRequests += 1;
          if (!maskAttempt) ordinaryImageRequests += 1;
          await route.fulfill({ status: 404, body: 'missing' });
        },
      );
      const doc = addComponentToDocument(
        documentFixture(),
        'battery-holder-aa-2',
        { x: 790, y: 450 },
        'holder',
      ).document;
      const { readDocument, requests, errors } = await openEditor(page, doc);
      const initial = readDocument();
      editorSnapshot = () => ({ initial, current: readDocument(), requests, errors });
      retain('editor-initial', editorSnapshot());
      const holder = part(page, 'holder');
      const stageError = holder.getByRole('status', {
        name: 'Изображение детали не загрузилось',
      });
      await expect(stageError).toBeVisible({ timeout: 10_000 });
      await expect(stageError).toHaveAttribute('data-testid', 'owner-image-error');
      await expect(holder.locator('[data-owner-image-status="failed"]')).toBeVisible();
      const card = page.locator('.workbench-catalog-card[data-family-id="battery-holder-aa"]');
      await card.scrollIntoViewIfNeeded();
      await expect(
        card.getByRole('status', { name: 'Изображение детали не загрузилось' }),
      ).toBeVisible();
      const ordinaryRequestsAtFailure = ordinaryImageRequests;
      retain('ordinary-image-quiet-start', { ordinaryImageRequests, imageRequests });
      // The display badges and the separately prepared hit mask settle at
      // different times. Check quietness at both terminal boundaries.
      await Promise.all([
        page.waitForTimeout(800).then(() => {
          expect(ordinaryImageRequests, 'ordinary image requests after both badges').toBe(
            ordinaryRequestsAtFailure,
          );
        }),
        (async () => {
          await expect(holder).toHaveAttribute('data-hit-mask-status', 'failed');
          const requestsAtFailure = imageRequests;
          retain('ordinary-image-and-mask-quiet-start', { ordinaryImageRequests, imageRequests });
          await page.waitForTimeout(800);
          expect(imageRequests, 'all image requests after display and mask failure').toBe(
            requestsAtFailure,
          );
        })(),
      ]);
      // Keep the combined network budget, including hit-mask attempts.
      expect(imageRequests).toBeLessThanOrEqual(7);
      expect(readDocument()).toEqual(initial);
      expect(requests).toHaveLength(0);
      expect(errors).toEqual([]);
    } catch (error) {
      hasPrimary = true;
      primary = error;
      retain('primary-error', errorText(error));
    } finally {
      checkpoint = 'finally-node-first';
      try {
        retain('editor-final', editorSnapshot?.() ?? 'NOT_AVAILABLE');
      } catch (error) {
        retentionErrors.push(`editor-final: ${errorText(error)}`);
      }
      retain('checkpoint', {
        checkpoint,
        dropped,
        retentionErrors,
        primary: hasPrimary ? errorText(primary) : null,
      });
      if (hasPrimary) {
        retain('supplements-skipped', {
          reason: 'primary-error',
          snapshot: 'NOT_AVAILABLE',
          dom: 'NOT_AVAILABLE',
          png: 'NOT_AVAILABLE',
          attachment: 'NOT_AVAILABLE',
          dropped,
          retentionErrors,
        });
      } else {
        const supplemental = async (kind: string, action: () => Promise<unknown>) => {
          try {
            const value = await action();
            retain(kind, value);
            return value;
          } catch (error) {
            retentionErrors.push(`${kind}: ${errorText(error)}`);
            retain('secondary-error', { kind, error: errorText(error) });
            return 'NOT_AVAILABLE';
          }
        };
        browserSnapshot = await supplemental('browser-final', () =>
          page.evaluate(
            () =>
              (
                window as unknown as { __ordinaryImageNativeSnapshot?: () => unknown }
              ).__ordinaryImageNativeSnapshot?.() ?? 'NOT_AVAILABLE',
          ),
        );
        await supplemental('dom-final', () => page.content());
        await supplemental('native-png', async () => {
          const path = info.outputPath('ordinary-image-native.png');
          await page.screenshot({ path });
          return path;
        });
        retain('final', { browserSnapshot, dropped, retentionErrors });
        await supplemental('attachment', () =>
          info.attach('ordinary-image-native', {
            path: rawPath,
            contentType: 'application/x-ndjson',
          }),
        );
      }
      page.off('request', onRequest);
      page.off('response', onResponse);
      page.off('requestfailed', onFailed);
    }
    const browserIssues = browserSnapshot as
      { dropped?: number; deliveryErrors?: string[] } | undefined;
    if (browserIssues?.dropped || browserIssues?.deliveryErrors?.length)
      retentionErrors.push(`Browser retention incomplete: ${JSON.stringify(browserIssues)}`);
    if (hasPrimary) throw primary;
    if (retentionErrors.length || dropped || browserSnapshot === 'NOT_AVAILABLE')
      throw new Error(
        `Incomplete passive evidence: ${JSON.stringify({ retentionErrors, dropped, browserSnapshot })}`,
      );
  });

  test('a late ordinary image error stays visible after shared permanent recovery stops', async ({
    page,
  }, testInfo) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 1440, height: 1000 });
    const asset = catalogEntry('battery-holder-aa-2')!.asset;
    let headRequests = 0;
    let recoveryRequests = 0;
    const headResponses: { status: number; at: number }[] = [];
    page.on('response', (response) => {
      if (new URL(response.url()).pathname === asset && response.request().method() === 'HEAD')
        headResponses.push({ status: response.status(), at: Date.now() });
    });
    // Test-only observation of the browser's actual error ingress; no synthetic
    // delivery or production recovery state is exposed or changed.
    await page.addInitScript((targetAsset) => {
      const errors: { target: Element; trusted: boolean; at: number }[] = [];
      (window as unknown as { __asaLateImageErrors: typeof errors }).__asaLateImageErrors = errors;
      window.addEventListener(
        'error',
        (event) => {
          if (
            event.target instanceof Element &&
            event.target.tagName.toLowerCase() === 'image' &&
            event.target.getAttribute('href') === targetAsset
          )
            errors.push({ target: event.target, trusted: event.isTrusted, at: performance.now() });
        },
        true,
      );
    }, asset);
    await page.route(
      (url) => url.pathname === asset,
      async (route) => {
        const request = route.request();
        if (request.method() === 'HEAD') {
          headRequests += 1;
          return route.fulfill({ status: 404, body: '' });
        }
        if (request.resourceType() !== 'image') return route.continue();
        if (new URL(request.url()).searchParams.has('asa-image-retry')) recoveryRequests += 1;
        await route.fulfill({ status: 404, body: 'missing' });
      },
    );
    const doc = addComponentToDocument(
      documentFixture(),
      'battery-holder-aa-2',
      { x: 790, y: 450 },
      'holder',
    ).document;
    const { readDocument, readEditorDocument, requests, errors } = await openEditor(page, doc);
    const initial = structuredClone(readDocument());
    const initialEditor = structuredClone(await readEditorDocument());
    const a = part(page, 'holder');
    const aImage = await a.locator('image[href="' + asset + '"]').elementHandle();
    if (!aImage) throw new Error('Missing retained stage image');
    const category = page.getByRole('combobox', { name: 'Категория компонентов' });
    // The power shelf includes every holder. Observe the same physical asset on both shelves.
    const card = page.locator(
      '.workbench-catalog-card[data-family-id="battery-holder-aa"][data-selected-variant="battery-holder-aa-2"]',
    );
    const oldCatalogImage = await card.locator('image').elementHandle();
    if (!oldCatalogImage) throw new Error('Missing original catalog image');
    await expect(a.getByRole('status', { name: 'Изображение детали не загрузилось' })).toBeVisible({
      timeout: 10_000,
    });
    await category.selectOption('semiconductors');
    await expect(category).toHaveValue('semiconductors');
    await expect(card).toHaveCount(0);
    expect(await oldCatalogImage.evaluate((image) => image.isConnected)).toBe(false);
    expect(await aImage.evaluate((image) => image.isConnected)).toBe(true);
    const secondResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === asset &&
        response.request().method() === 'HEAD' &&
        headRequests >= 2,
      { timeout: 210_000 },
    );
    await expect.poll(() => headRequests, { timeout: 210_000 }).toBe(2);
    expect((await secondResponse).status()).toBe(404);
    expect(headResponses).toHaveLength(2);
    expect(headResponses.every((response) => response.status === 404)).toBe(true);
    expect(headResponses[1]!.at - headResponses[0]!.at).toBeGreaterThanOrEqual(30_000);
    const recoveryAtConfirmation = recoveryRequests;
    expect(recoveryAtConfirmation).toBe(12);
    // Received HEAD headers are transport evidence, not an exposed internal
    // permanent-state witness. The real lifecycle unit regression proves that
    // terminal branch; this built editor case checks the student's observables.
    await category.selectOption('power');
    await expect(category).toHaveValue('power');
    await expect(card).toHaveCount(1);
    await expect(card).toHaveAttribute('data-selected-variant', 'battery-holder-aa-2');
    await card.scrollIntoViewIfNeeded();
    const bImage = await card.locator('image').elementHandle();
    if (!bImage) throw new Error('Missing fresh catalog image');
    expect(await oldCatalogImage.evaluate((old, fresh) => old !== fresh, bImage)).toBe(true);
    await expect
      .poll(() =>
        bImage.evaluate((image) =>
          (
            window as unknown as {
              __asaLateImageErrors: { target: Element; trusted: boolean }[];
            }
          ).__asaLateImageErrors.some((event) => event.target === image && event.trusted),
        ),
      )
      .toBe(true);
    const bNativeErrors = await bImage.evaluate((image) =>
      (
        window as unknown as {
          __asaLateImageErrors: { target: Element; trusted: boolean; at: number }[];
        }
      ).__asaLateImageErrors
        .filter((event) => event.target === image)
        .map((event) => ({ trusted: event.trusted, at: event.at, connected: image.isConnected })),
    );
    await expect(
      card.getByRole('status', { name: 'Изображение детали не загрузилось' }),
    ).toBeVisible({ timeout: 5_000 });
    await expect(card.locator('[data-owner-image-status="failed"]')).toBeVisible();
    await page.waitForTimeout(65_000);
    await expect(
      card.getByRole('status', { name: 'Изображение детали не загрузилось' }),
    ).toBeVisible();
    await expect(
      a.getByRole('status', { name: 'Изображение детали не загрузилось' }),
    ).toBeVisible();
    expect(await aImage.evaluate((image) => image.isConnected)).toBe(true);
    expect(headRequests).toBe(2);
    expect(recoveryRequests).toBe(recoveryAtConfirmation);
    const final = readDocument();
    const finalEditor = await readEditorDocument();
    expect(final).toEqual(initial);
    expect(finalEditor).toEqual(initialEditor);
    expect(requests).toHaveLength(0);
    expect(errors).toEqual([]);
    await testInfo.attach('late-ordinary-image-regression', {
      body: JSON.stringify({
        headResponses,
        recoveryRequests,
        bNativeErrors,
        initial,
        final,
        initialEditor,
        finalEditor,
      }),
      contentType: 'application/json',
    });
    // Plain image GETs from other asset consumers are not recovery-query or
    // HEAD traffic, and this test makes no global zero-network claim.
  });

  test('a failed rotated DO-35 image keeps its error badge inside the visible component', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const asset = catalogEntry('diode-do35')!.asset;
    await page.route(
      (url) => url.pathname === asset,
      async (route) => {
        if (route.request().resourceType() === 'image')
          await route.fulfill({ status: 404, body: 'missing' });
        else await route.continue();
      },
    );
    const empty: SchematicDocument = {
      schemaVersion: 4,
      components: [],
      connections: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      simulation: { running: false, maxIterations: 24 },
    };
    const doc = addComponentToDocument(
      empty,
      'diode-do35',
      { x: 720, y: 420 },
      'failed-diode',
    ).document;
    const { readDocument, requests, errors } = await openEditor(page, doc);
    const diode = part(page, 'failed-diode');
    const visual = diode.locator('svg.workbench-production-visual');
    const badge = diode.getByRole('status', { name: 'Изображение детали не загрузилось' });
    await expect(diode.locator('image[data-owner-image-status="failed"]')).toHaveAttribute(
      'transform',
      /rotate\(90\)/,
      { timeout: 10_000 },
    );
    await expect(badge).toBeVisible();
    await expect(badge).toHaveAttribute('data-testid', 'owner-image-error');
    const label = badge.locator('text');
    await expect(label).toHaveText('!');
    await expect(label).toBeVisible();
    const outer = (await visual.boundingBox())!;
    const error = (await badge.boundingBox())!;
    const text = (await label.boundingBox())!;
    expect(error.x).toBeGreaterThanOrEqual(outer.x - 1);
    expect(error.y).toBeGreaterThanOrEqual(outer.y - 1);
    expect(error.x + error.width).toBeLessThanOrEqual(outer.x + outer.width + 1);
    expect(error.y + error.height).toBeLessThanOrEqual(outer.y + outer.height + 1);
    expect(text.x).toBeGreaterThanOrEqual(outer.x - 1);
    expect(text.x + text.width).toBeLessThanOrEqual(outer.x + outer.width + 1);
    expect(await badge.evaluate((element) => getComputedStyle(element).pointerEvents)).toBe('none');
    expect(readDocument()).toEqual(doc);
    expect(requests).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  test('late instrument text cannot restore an unmounted stage component', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const asset = catalogEntry('signal-generator')!.asset;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let heldRequests = 0;
    await page.route(
      (url) => url.pathname === asset,
      async (route) => {
        if (route.request().resourceType() === 'fetch' && heldRequests++ === 0) await held;
        await route.continue();
      },
    );
    const doc = addComponentToDocument(
      documentFixture(),
      'signal-generator',
      { x: 790, y: 450 },
      'generator',
    ).document;
    const { requests, errors, readEditorDocument } = await openEditor(page, doc);
    await part(page, 'generator').locator('.workbench-part').focus();
    await page.keyboard.press('Enter');
    await expect(part(page, 'generator')).toHaveClass(/workbench-component-selected/);
    await page.keyboard.press('Delete');
    await expect(part(page, 'generator')).toHaveCount(0);
    await expect
      .poll(async () =>
        (await readEditorDocument()).components.some((component) => component.id === 'generator'),
      )
      .toBe(false);
    const afterDelete = await readEditorDocument();
    const writes = await page.evaluate(
      () => (window as unknown as { draftWrites: number }).draftWrites,
    );
    const savedRequests = requests.length;
    release();
    await expect(
      page
        .locator(
          '.workbench-catalog-card[data-family-id="signal-generator"] [data-testid="signal-generator-runtime"]',
        )
        .first(),
    ).toBeVisible({ timeout: 10_000 });
    await expect(part(page, 'generator')).toHaveCount(0);
    expect(await readEditorDocument()).toEqual(afterDelete);
    expect(requests).toHaveLength(savedRequests);
    expect(
      await page.evaluate(() => (window as unknown as { draftWrites: number }).draftWrites),
    ).toBe(writes);
    expect(errors).toEqual([]);
  });
});

test.describe('interaction: electronics input and responsive layout', () => {
  test('drag follows the pointer, writes only on release, and Escape restores without saving', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const { errors } = await openEditor(page);
    const component = part(page, 'battery');
    const start = await pointOnBody(page, 'battery');
    const originalX = await component.getAttribute('data-x');
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    const writes = await page.evaluate(
      () => (window as unknown as { draftWrites: number }).draftWrites,
    );
    const before = await component.boundingBox();
    await page.mouse.move(start.x + 95, start.y + 55, { steps: 30 });
    await frames(page);
    const moving = await component.boundingBox();
    expect(moving!.x - before!.x).toBeCloseTo(95, 0);
    expect(moving!.y - before!.y).toBeCloseTo(55, 0);
    expect(await component.getAttribute('data-x')).toBe(originalX);
    expect(
      await page.evaluate(() => (window as unknown as { draftWrites: number }).draftWrites),
    ).toBe(writes);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await component.getAttribute('data-x')).toBe(originalX);
    expect(
      await page.evaluate(() => (window as unknown as { draftWrites: number }).draftWrites),
    ).toBe(writes);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 25, start.y + 20);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.mouse.up();
    await expect(component).toHaveAttribute('data-x', originalX!);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 95, start.y + 55, { steps: 30 });
    await page.mouse.up();
    await expect(component).not.toHaveAttribute('data-x', originalX!);
    const end = await component.boundingBox();
    expect(end!.x - before!.x).toBeCloseTo(95, 0);
    expect(
      await page.evaluate(() => (window as unknown as { draftWrites: number }).draftWrites),
    ).toBe(writes + 1);
    await page.getByRole('button', { name: /Отменить/ }).click();
    await expect(component).toHaveAttribute('data-x', originalX!);
    expect(errors).toEqual([]);
  });

  for (const [width, height] of [
    [390, 844],
    [844, 390],
    [768, 1024],
    [2560, 1440],
    [3840, 2160],
  ]) {
    test('layout ' + width + 'x' + height, async ({ page }) => {
      await page.setViewportSize({ width: width!, height: height! });
      const { errors } = await openEditor(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width!,
      );
      const shell = page.locator('.workbench-shell');
      const box = await shell.boundingBox();
      expect(box!.height).toBeLessThanOrEqual(height! + 1);
      await page.getByRole('button', { name: 'Открыть редактор кода', exact: true }).click();
      const code = page.getByRole('region', { name: 'Редактор кода Arduino' });
      await expect(code).toBeVisible();
      await expect
        .poll(async () => {
          const cb = await code.boundingBox();
          return cb ? cb.y + cb.height : Infinity;
        })
        .toBeLessThanOrEqual(height! + 1);
      await page.screenshot({ path: 'reports/interactions/code-' + width + 'x' + height + '.png' });
      if (width! <= 980) {
        const stage = await page.locator('.workbench-stage').boundingBox();
        expect(stage!.height).toBeGreaterThan(100);
        if (width! > height! && height! <= 550) {
          const grip = page.getByRole('separator', { name: 'Изменить ширину редактора кода' });
          await expect(grip).toHaveAttribute('aria-orientation', 'vertical');
          const start = await locatorCenter(grip);
          await page.mouse.move(start.x, start.y);
          await page.mouse.down();
          await page.mouse.move(start.x - 100, start.y, { steps: 6 });
          await page.mouse.up();
          await expect
            .poll(async () => (await page.locator('.workbench-stage').boundingBox())?.width)
            .toBeLessThan(stage!.width - 50);
          await grip.dblclick();
          await expect(grip).toHaveAttribute('aria-valuenow', '50');
          await page.getByRole('button', { name: 'Закрыть редактор кода', exact: true }).click();
        } else {
          await page.getByRole('button', { name: 'Развернуть код', exact: true }).click();
          await expect(shell).toHaveClass(/code-expanded/);
          await page.getByRole('button', { name: 'Закрыть панель кода', exact: true }).click();
          await expect(shell).not.toHaveClass(/code-expanded/);
          await expect(page.locator('.workbench-stage')).toBeVisible();
          await page.getByRole('button', { name: 'Открыть редактор кода', exact: true }).click();
          await page.getByRole('button', { name: 'Код на половину экрана', exact: true }).click();
          await page.getByRole('button', { name: 'Закрыть панель кода', exact: true }).click();
        }
        await expect(page.locator('.workbench-library')).not.toHaveClass(/collapsed/);
        const grid = page.locator('.workbench-catalog-grid');
        expect(await grid.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
        expect(await grid.evaluate((el) => getComputedStyle(el).touchAction)).toBe(
          'pan-x pinch-zoom',
        );
        const overflowingArt = await grid.locator('.workbench-catalog-art').evaluateAll(
          (items) =>
            items.filter((item) => {
              const visual = item.querySelector('.workbench-production-visual');
              if (!visual) return false;
              return (
                visual.getBoundingClientRect().bottom > item.getBoundingClientRect().bottom + 1
              );
            }).length,
        );
        expect(overflowingArt).toBe(0);
      }
      await page.screenshot({
        path: 'reports/interactions/layout-' + width + 'x' + height + '.png',
      });
      expect(errors).toEqual([]);
    });
  }
});

touchVideoTest.describe('interaction: native touch', () => {
  touchVideoTest(
    'one-finger pan and two-finger pinch use the same screen coordinates',
    async ({ page, context }) => {
      await isolateOptionalMaxSdk(context);
      const { errors } = await openEditor(page);
      const session = await context.newCDPSession(page);
      const send = (
        type: 'touchStart' | 'touchMove' | 'touchEnd',
        points: { id: number; x: number; y: number }[],
      ) => session.send('Input.dispatchTouchEvent', { type, touchPoints: points });
      const stage = page.locator('.workbench-canvas');
      const project = async (x: number, y: number) =>
        stage.evaluate(
          (el, p) => {
            const point = new DOMPoint(p.x, p.y).matrixTransform(
              (el as SVGSVGElement).getScreenCTM()!,
            );
            return { x: point.x, y: point.y };
          },
          { x, y },
        );
      const origin = await project(800, 750);
      await send('touchStart', [{ id: 1, x: 120, y: 650 }]);
      await send('touchMove', [{ id: 1, x: 165, y: 675 }]);
      await send('touchEnd', []);
      const panned = await project(800, 750);
      expect(panned.x - origin.x).toBeCloseTo(45, 0);
      expect(panned.y - origin.y).toBeCloseTo(25, 0);
      const before = await stage.evaluate((el) => {
        const matrix = (el as SVGSVGElement).getScreenCTM()!;
        const anchor = new DOMPoint(170, 600).matrixTransform(matrix.inverse());
        return { a: matrix.a, x: anchor.x, y: anchor.y };
      });
      await send('touchStart', [
        { id: 1, x: 120, y: 600 },
        { id: 2, x: 220, y: 600 },
      ]);
      await send('touchMove', [
        { id: 1, x: 100, y: 615 },
        { id: 2, x: 250, y: 615 },
      ]);
      await send('touchEnd', []);
      const after = await project(before.x, before.y);
      expect(after.x).toBeCloseTo(175, 0);
      expect(after.y).toBeCloseTo(615, 0);
      const scale = await stage.evaluate((el) => (el as SVGSVGElement).getScreenCTM()!.a);
      expect(scale / before.a).toBeCloseTo(1.5, 2);
      expect(errors).toEqual([]);
    },
  );

  touchVideoTest(
    'R3 shelf scroll stays native and one upward finger drag places exactly one part',
    async ({ page, context }) => {
      await openEditor(page);
      const shelf = page.locator('.workbench-catalog-grid');
      // The schematic can mount before its lazy catalog. Native CDP input has
      // no locator auto-wait, so first prove that the actual gesture surface exists.
      await expect(shelf).toBeVisible();
      await expect(shelf.getByRole('button', { name: 'Резистор', exact: true })).toBeVisible();
      await expect
        .poll(() =>
          shelf.evaluate((el) => {
            const box = el.getBoundingClientRect();
            return (
              el.scrollWidth - el.clientWidth > 100 &&
              box.left <= 340 &&
              box.right > 340 &&
              box.top <= 775 &&
              box.bottom > 775
            );
          }),
        )
        .toBe(true);
      const session = await context.newCDPSession(page);
      const send = (
        type: 'touchStart' | 'touchMove' | 'touchEnd',
        points: { id: number; x: number; y: number }[],
      ) => session.send('Input.dispatchTouchEvent', { type, touchPoints: points });

      await send('touchStart', [{ id: 1, x: 340, y: 775 }]);
      for (let x = 310; x >= 70; x -= 30) await send('touchMove', [{ id: 1, x, y: 775 }]);
      await send('touchEnd', []);
      await expect.poll(() => shelf.evaluate((el) => el.scrollLeft)).toBeGreaterThan(100);
      await expect(page.getByTestId('catalog-placement-preview')).toHaveCount(0);
      await expect(page.getByTestId('schematic-component')).toHaveCount(4);

      await shelf.evaluate((el) => {
        el.scrollLeft = 0;
      });
      const card = page.getByRole('button', { name: 'Резистор', exact: true });
      await card.scrollIntoViewIfNeeded();
      const cardBox = await card.boundingBox();
      const stageBox = await page.locator('.workbench-stage').boundingBox();
      if (!cardBox || !stageBox) throw new Error('Expected visible mobile shelf and stage');
      const start = {
        x: cardBox.x + cardBox.width / 2,
        y: cardBox.y + cardBox.height / 2,
      };
      const drop = {
        x: stageBox.x + stageBox.width * 0.55,
        y: stageBox.y + stageBox.height * 0.55,
      };

      await send('touchStart', [{ id: 2, ...start }]);
      await send('touchMove', [{ id: 2, x: start.x, y: start.y - 12 }]);
      await expect(page.getByTestId('catalog-placement-preview')).toBeVisible();
      for (let step = 1; step <= 6; step += 1) {
        const ratio = step / 6;
        await send('touchMove', [
          {
            id: 2,
            x: start.x + (drop.x - start.x) * ratio,
            y: start.y - 12 + (drop.y - (start.y - 12)) * ratio,
          },
        ]);
      }
      const preview = page.getByTestId('catalog-placement-preview');
      const previewBox = await preview.boundingBox();
      if (!previewBox) throw new Error('Expected component preview during direct touch drag');
      expect(previewBox.x + previewBox.width / 2).toBeCloseTo(drop.x, 0);
      expect(previewBox.y + previewBox.height / 2).toBeCloseTo(drop.y, 0);
      await page.screenshot({ path: 'reports/interactions/r3-touch-drag-preview.png' });
      await send('touchEnd', []);

      await expect(page.getByTestId('schematic-component')).toHaveCount(5);
      await expect(page.getByTestId('catalog-placement-preview')).toHaveCount(0);
      await expect(page.locator('.workbench-library')).toHaveClass(/collapsed/);
      const resistor = page.locator(
        '[data-testid="schematic-component"][data-component-type="resistor-axial"]',
      );
      await expect(resistor).toHaveCount(1);
      await expect(resistor).toBeVisible();
      await page.screenshot({ path: 'reports/interactions/r3-touch-direct-placement.png' });
    },
  );
});

test.describe('interaction: catalog and carrier', () => {
  test('large catalog preview stays opaque and anchored across the canvas edge', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openEditor(page);
    const card = page.getByRole('button', { name: 'Батарейный отсек AA', exact: true });
    await card.scrollIntoViewIfNeeded();
    const box = (await card.boundingBox())!;
    const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x - 5, start.y);
    const preview = page.getByTestId('catalog-placement-preview');
    await expect(preview).toBeVisible();
    const initial = (await preview.boundingBox())!;
    expect(await preview.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
    await page.mouse.move(80, 200, { steps: 25 });
    await frames(page);
    const edge = (await preview.boundingBox())!;
    expect(edge.width).toBeCloseTo(initial.width, 1);
    expect(edge.x + edge.width / 2).toBeCloseTo(80, 0);
    expect(edge.y + edge.height / 2).toBeCloseTo(200, 0);
    await page.screenshot({ path: 'reports/interactions/catalog-edge.png' });
    await page.mouse.up();
    await expect(page.getByTestId('schematic-component')).toHaveCount(5);
    await expect(preview).toHaveCount(0);
    const placed = page
      .locator('[data-component-type="battery-holder-aa-2"][data-testid="schematic-component"]')
      .last();
    const placedBox = (await placed.boundingBox())!;
    // Stored placements round world units and selection strokes extend the visible bounds.
    expect(Math.abs(placedBox.x - edge.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(placedBox.y - edge.y)).toBeLessThanOrEqual(2);
  });

  test('fit includes the large board and panning does not change project positions', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openEditor(page);
    await page.getByRole('button', { name: 'Подогнать проект', exact: true }).click();
    const stage = (await page.locator('.workbench-canvas').boundingBox())!;
    for (const id of ['board', 'led', 'battery', 'uno']) {
      const bounds = (await part(page, id).boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(stage.x - 1);
      expect(bounds.y).toBeGreaterThanOrEqual(stage.y - 1);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(stage.x + stage.width + 1);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(stage.y + stage.height + 1);
    }
  });
});

const wireTerminal = (page: Page, componentId: string, terminalId: string) =>
  page
    .locator(`[data-terminal-component-id="${componentId}"][data-terminal-id="${terminalId}"]`)
    .first();

const boardMarker = (page: Page, boardId: string, hole: string) =>
  page.locator(
    '[data-testid="component-terminal-overlay"][data-component-id="' +
      boardId +
      '"] [data-marker-hole="' +
      hole +
      '"]',
  );

async function locatorCenter(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('Expected visible wire interaction target');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function pathScreenPoint(locator: Locator, ratio = 1) {
  return locator.evaluate((element, positionRatio) => {
    const path = element as SVGPathElement;
    const point = path
      .getPointAtLength(path.getTotalLength() * positionRatio)
      .matrixTransform(path.getScreenCTM()!);
    return { x: point.x, y: point.y };
  }, ratio);
}

function wiredDocument(): SchematicDocument {
  const doc = documentFixture();
  doc.connections = [
    {
      id: 'acceptance-wire',
      from: { componentId: 'led', terminal: 'cathode' },
      to: { componentId: 'battery', terminal: 'BAT+' },
      vertices: [],
    },
  ];
  return doc;
}

function componentCenterInDocument(document: SchematicDocument, componentId: string) {
  const component = document.components.find((item) => item.id === componentId);
  if (!component) throw new Error('Missing crossing component ' + componentId);
  const entry = catalogEntry(component);
  if (!entry) throw new Error('Missing catalog entry for ' + componentId);
  const size = renderedSize(entry, component.rotation ?? 0);
  return {
    x: component.position.x + size.width / 2,
    y: component.position.y + size.height / 2,
  };
}

function layeredCrossingDocument(): SchematicDocument {
  let document = documentFixture();
  document = addComponentToDocument(
    document,
    'resistor-axial',
    { x: 720, y: 650 },
    'cross-resistor',
  ).document;
  document = addComponentToDocument(
    document,
    'regulated-power-supply',
    { x: 1100, y: 180 },
    'cross-psu',
  ).document;
  const crossingVertices = (componentId: string) => {
    const center = componentCenterInDocument(document, componentId);
    const halfSpan = componentId === 'uno' || componentId === 'cross-psu' ? 20 : 80;
    return [
      { x: center.x - halfSpan, y: center.y },
      { x: center.x + halfSpan, y: center.y },
    ];
  };
  return {
    ...document,
    connections: [
      {
        id: 'uno-cross',
        from: { componentId: 'led', terminal: 'cathode' },
        to: { componentId: 'battery', terminal: 'BAT+' },
        vertices: crossingVertices('uno'),
        color: '#e3212b',
      },
      {
        id: 'psu-cross',
        from: { componentId: 'led', terminal: 'cathode' },
        to: { componentId: 'battery', terminal: 'BAT+' },
        vertices: crossingVertices('cross-psu'),
        color: '#9234c4',
      },
      {
        id: 'battery-cross',
        from: { componentId: 'led', terminal: 'anode' },
        to: { componentId: 'battery', terminal: 'BAT-' },
        vertices: crossingVertices('battery'),
        color: '#21a4b8',
      },
      {
        id: 'led-cross',
        from: { componentId: 'battery', terminal: 'BAT-' },
        to: { componentId: 'led', terminal: 'anode' },
        vertices: crossingVertices('led'),
        color: '#149447',
      },
      {
        id: 'resistor-cross',
        from: { componentId: 'led', terminal: 'cathode' },
        to: { componentId: 'battery', terminal: 'BAT-' },
        vertices: crossingVertices('cross-resistor'),
        color: '#2457d6',
      },
      {
        id: 'board-cross',
        from: { componentId: 'battery', terminal: 'BAT+' },
        to: { componentId: 'led', terminal: 'anode' },
        vertices: crossingVertices('board'),
        color: '#e38b21',
      },
    ],
  };
}

// F2 real persistence observer: public requests/responses only. Expected documents
// are admitted before actions; neither request nor server bodies become the oracle.
function f2Canonical(document: SchematicDocument) {
  const parsed = parseElectronicsDocument(document);
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error(parsed.message);
  expect(parsed.document).toEqual(document);
  expect(normalizeLoadedDocument(document)).toEqual(document);
  return document;
}

function f2LedgerHealthy(
  rows: {
    body: { document: SchematicDocument; baseRevision: number; mutationId: string };
    phase: string;
    acknowledgements: number;
    status?: number;
    revision?: number;
    document?: SchematicDocument;
  }[],
  admitted: SchematicDocument[],
  initialRevision: number,
) {
  const ids = new Set<string>();
  let revision = initialRevision;
  for (const row of rows) {
    if (
      !admitted.some((expected) => isDeepStrictEqual(expected, row.body.document)) ||
      !row.body.mutationId ||
      ids.has(row.body.mutationId) ||
      row.body.baseRevision !== revision ||
      row.acknowledgements !== 1 ||
      row.status !== 200 ||
      row.revision !== revision + 1 ||
      !isDeepStrictEqual(row.document, row.body.document)
    )
      return false;
    ids.add(row.body.mutationId);
    revision++;
  }
  return true;
}

function f2ObserveLoadedDocument(localKey: string) {
  const stringify = JSON.stringify;
  const setItem = Storage.prototype.setItem;
  const state = {
    candidate: null as unknown,
    saved: null as unknown,
    errors: [] as string[],
  };
  Object.defineProperty(window, 'f2LoadedDocument', { value: state });
  JSON.stringify = new Proxy(stringify, {
    apply(target, receiver, args) {
      const result = Reflect.apply(target, receiver, args);
      try {
        const value = args[0];
        if (
          value &&
          value.schemaVersion === 4 &&
          Array.isArray(value.components) &&
          Array.isArray(value.connections) &&
          value.viewport &&
          value.simulation
        ) {
          state.candidate = {
            document: JSON.parse(Reflect.apply(stringify, JSON, [value])),
            href: location.href,
            stack: new Error().stack ?? null,
          };
        }
      } catch (error) {
        state.errors.push(String(error));
      }
      return result;
    },
  });
  Storage.prototype.setItem = new Proxy(setItem, {
    apply(target, receiver, args) {
      const result = Reflect.apply(target, receiver, args);
      if (
        receiver === sessionStorage &&
        args[0] === `${localKey}:electronics-editor:` &&
        args[1] === 'saved'
      ) {
        state.saved = state.candidate;
      }
      return result;
    },
  });
}

async function f2RealEditor(page: Page, fixture: SchematicDocument, input: string) {
  f2Canonical(fixture);
  mkdirSync('reports/interactions', { recursive: true });
  const path = `reports/interactions/f2-real-${input}.jsonl`;
  writeFileSync(path, '', { encoding: 'utf8', flush: true });
  let sequence = 0;
  const retentionErrors: string[] = [];
  const journal = (kind: string, data: unknown) => {
    try {
      appendFileSync(
        path,
        `${JSON.stringify({ sequence: ++sequence, kind, nodeAt: Date.now(), data })}\n`,
        { encoding: 'utf8', flush: true },
      );
    } catch (error) {
      retentionErrors.push(String(error));
    }
  };
  const requireRetention = () => expect(retentionErrors).toEqual([]);
  const errors: string[] = [];
  page.on('pageerror', (error) => {
    errors.push(error.message);
    journal('pageerror', error.message);
  });
  try {
    await page.goto('/#/home');
    const origin = new URL(page.url()).origin;
    const created = await page.context().request.post('/api/projects', {
      headers: { origin, 'idempotency-key': crypto.randomUUID() },
      data: {
        scope: 'personal',
        classroomId: null,
        module: 'electronics',
        title: `F2 real ${input}`,
      },
    });
    expect(created.status()).toBe(201);
    const { project } = (await created.json()) as { project: { id: string } };
    const server = async (target = page) => {
      const reply = await target.context().request.get(`/api/projects/${project.id}`);
      const body = (await reply.json()) as {
        draft: { document: SchematicDocument; revision: number };
      };
      journal('server-get', { status: reply.status(), body });
      expect(reply.status()).toBe(200);
      return body.draft;
    };
    const initial = await server();
    const seeded = await page.context().request.put(`/api/projects/${project.id}/draft`, {
      headers: { origin },
      data: { document: fixture, baseRevision: initial.revision, mutationId: crypto.randomUUID() },
    });
    journal('fixture-seed', { status: seeded.status(), body: await seeded.json(), fixture });
    expect(seeded.status()).toBe(200);
    const baseline = await server();
    expect(baseline.document).toEqual(fixture);
    expect(baseline.revision).toBe(initial.revision + 1);
    const me = await page.context().request.get('/api/auth/me');
    expect(me.status()).toBe(200);
    const identity = (await me.json()) as { user: { id: string } };
    const localKey = localProjectDraftKey(project.id, identity.user.id, 'account');
    const storage = async (target: Page) =>
      target.evaluate(
        (key) => ({
          local: Object.entries(localStorage).filter(([name]) => name.startsWith(key)),
          session: Object.entries(sessionStorage).filter(([name]) => name.startsWith(key)),
        }),
        localKey,
      );
    const admitted = [structuredClone(fixture)];
    const admit = (document: SchematicDocument) => {
      f2Canonical(document);
      admitted.push(structuredClone(document));
      journal('admitted', document);
    };
    type Row = Parameters<typeof f2LedgerHealthy>[0][number];
    const rows: Row[] = [];
    const requests = new Map<Request, Row>();
    const pending: Promise<void>[] = [];
    const finished = new Map<Request, () => void>();
    const failures: string[] = [];
    let phase = 'native-edit';
    page.on('request', (request) => {
      if (
        request.method() !== 'PUT' ||
        new URL(request.url()).pathname !== `/api/projects/${project.id}/draft`
      )
        return;
      try {
        const body = request.postDataJSON() as Row['body'];
        const row: Row = { body, phase, acknowledgements: 0 };
        rows.push(row);
        requests.set(request, row);
        pending.push(new Promise<void>((resolve) => finished.set(request, resolve)));
        journal('put-request', row);
        if (!admitted.some((expected) => isDeepStrictEqual(expected, body.document)))
          failures.push('Unadmitted PUT document');
      } catch (error) {
        failures.push(String(error));
      }
    });
    page.on('response', (response) => {
      if (
        response.request().method() !== 'PUT' ||
        new URL(response.url()).pathname !== `/api/projects/${project.id}/draft`
      )
        return;
      const row = requests.get(response.request());
      if (!row) {
        failures.push('Orphan PUT response');
        journal('orphan-response', response.url());
        return;
      }
      void (async () => {
        try {
          const body = (await response.json()) as {
            draft: { document: SchematicDocument; revision: number };
          };
          row.acknowledgements++;
          row.status = response.status();
          row.revision = body.draft?.revision;
          row.document = body.draft?.document;
          journal('put-acknowledged', row);
        } catch (error) {
          failures.push(String(error));
          journal('response-error', String(error));
        } finally {
          finished.get(response.request())?.();
        }
      })();
    });
    page.on('requestfailed', (request) => {
      if (requests.has(request)) {
        failures.push(`PUT failed: ${request.failure()?.errorText}`);
        journal('put-failed', request.failure());
        finished.get(request)?.();
      }
    });
    const settle = async () => {
      await frames(page);
      await Promise.all(pending);
      journal('ledger', { rows, admitted, failures });
      requireRetention();
      expect(failures).toEqual([]);
      expect(f2LedgerHealthy(rows, admitted, baseline.revision)).toBe(true);
    };
    await page.addInitScript(f2ObserveLoadedDocument, localKey);
    const readEditorDocument = async (target = page): Promise<SchematicDocument> => {
      const record = await target.evaluate((key) => {
        const raw = localStorage.getItem(key);
        return raw === null ? null : JSON.parse(raw);
      }, localKey);
      journal('local-document', record);
      requireRetention();
      if (record !== null) {
        expect(record).toMatchObject({
          schemaVersion: 3,
          identityKind: 'account',
          userId: identity.user.id,
          projectId: project.id,
          moduleKey: 'electronics',
        });
        expect(Number.isSafeInteger(record.baseRevision)).toBe(true);
        return record.document as SchematicDocument;
      }
      // Public serialization observes the actual document passed to load's history
      // initialization. The subsequent fixture-scoped saved hint fences that load.
      // This is per realm, never the source page's expected/acknowledged document.
      const observed = await target.evaluate(
        () =>
          (
            window as unknown as {
              f2LoadedDocument: {
                saved: { document: SchematicDocument; href: string; stack: string | null } | null;
                errors: string[];
              };
            }
          ).f2LoadedDocument,
      );
      journal('loaded-document', observed);
      requireRetention();
      expect(observed.errors).toEqual([]);
      expect(observed.saved).not.toBeNull();
      if (!observed.saved) throw new Error('Missing actual loaded document observation');
      const loadedURL = new URL(observed.saved.href);
      const expectedView = {
        kind: 'editor' as const,
        projectId: project.id,
        moduleKey: 'electronics' as const,
        returnTo: { kind: 'home' as const },
      };
      const expectedURL = new URL(creatorViewToHref(expectedView), origin);
      journal('loaded-document-route', { observed: loadedURL.href, expected: expectedURL.href });
      expect(loadedURL.origin).toBe(origin);
      expect(loadedURL.href).toBe(expectedURL.href);
      expect(creatorViewFromLocation(loadedURL)).toEqual(expectedView);
      return observed.saved.document;
    };
    await page.addInitScript((key) => {
      (window as unknown as { f2PreApp: unknown }).f2PreApp = {
        local: Object.entries(localStorage).filter(([name]) => name.startsWith(key)),
        session: Object.entries(sessionStorage).filter(([name]) => name.startsWith(key)),
      };
    }, localKey);
    const beforeNavigation = new URL(page.url());
    const declaredNavigation = new URL(`/?f2-realm=${project.id}#/home/${project.id}`, origin);
    journal('declared-document-navigation', {
      before: beforeNavigation.href,
      after: declaredNavigation.href,
    });
    expect(declaredNavigation.pathname + declaredNavigation.search).not.toBe(
      beforeNavigation.pathname + beforeNavigation.search,
    );
    await page.goto(declaredNavigation.href, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('schematic-component')).toHaveCount(fixture.components.length);
    const preApp = await page.evaluate(() => (window as unknown as { f2PreApp: unknown }).f2PreApp);
    journal('initial-preapp', preApp);
    expect(preApp).toEqual({ local: [], session: [] });
    journal('initial-storage', await storage(page));
    expect(await storage(page)).toEqual({
      local: [],
      session: [[`${localKey}:electronics-editor:`, 'saved']],
    });
    return {
      project,
      origin,
      localKey,
      storage,
      journal,
      requireRetention,
      errors,
      rows,
      admitted,
      admit,
      settle,
      server,
      readEditorDocument,
      requireComplete: () => {
        requireRetention();
        expect(failures).toEqual([]);
        expect(f2LedgerHealthy(rows, admitted, baseline.revision)).toBe(true);
        expect(rows.filter((row) => row.phase === 'intended-save')).toHaveLength(1);
        expect(rows.filter((row) => row.phase === 'after-save')).toHaveLength(0);
      },
      finalSave: async (expected: SchematicDocument) => {
        await settle();
        const before = await server();
        expect(before.revision).toBe(baseline.revision + rows.length);
        const index = rows.length;
        phase = 'intended-save';
        await page.evaluate(installNativeSaveInputObserver);
        const response = page.waitForResponse(
          (reply) =>
            reply.request().method() === 'PUT' &&
            new URL(reply.url()).pathname === `/api/projects/${project.id}/draft`,
        );
        const save = page.getByRole('button', { name: 'Сохранить проект', exact: true });
        if (input === 'touch') {
          const box = await save.boundingBox();
          expect(box).not.toBeNull();
          if (!box) throw new Error('Native Save has no visible bounds');
          const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          expect(
            await page.evaluate(
              ({ x, y }) =>
                document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label'),
              point,
            ),
          ).toBe('Сохранить проект');
          const session = await page.context().newCDPSession(page);
          try {
            await session.send('Input.dispatchTouchEvent', {
              type: 'touchStart',
              touchPoints: [{ id: 1, ...point }],
            });
            await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          } finally {
            await session.detach();
          }
        } else await save.click();
        const nativeSave = await page.evaluate(
          () => (window as unknown as { f2SaveInput: unknown }).f2SaveInput,
        );
        journal('native-save', nativeSave);
        expect(nativeSave).toEqual({
          trusted: true,
          pointerType: input,
          ariaLabel: 'Сохранить проект',
          saveButton: true,
        });
        await response;
        await settle();
        journal('intended-save', { index, rows: rows.slice(index), expected });
        expect(rows.slice(index)).toHaveLength(1);
        expect(rows[index].phase).toBe('intended-save');
        expect(rows[index].body.document).toEqual(expected);
        expect(rows[index].body.baseRevision).toBe(before.revision);
        expect(rows[index].revision).toBe(before.revision + 1);
        const saved = await server();
        expect(saved.document).toEqual(expected);
        expect(saved.revision).toBe(before.revision + 1);
        phase = 'after-save';
        return saved;
      },
    };
  } catch (error) {
    // The caller has not received the helper yet: retain its primary error here.
    journal('helper-primary-error', {
      message: String(error),
      stack: error instanceof Error ? error.stack : null,
    });
    throw error;
  }
}

wireVideoTest.describe('interaction: natural precise wire routing', () => {
  wireVideoTest(
    'R2 TERMINAL/HIT/ENDPOINT geometry scales at 0.5/1/2/4 and keeps one centre',
    async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      const doc = wiredDocument();
      doc.components = doc.components.map((item) =>
        item.id === 'led' ? { ...item, rotation: 45 } : item,
      );
      await openEditor(page, doc);

      type Sample = {
        hit: number;
        dot: number;
        breadboardHit: number;
        breadboardDot: number;
        endpointHit: number;
        endpointVisible: number;
      };
      const samples = new Map<number, Sample>();
      const centerOf = (box: { x: number; y: number; width: number; height: number }) => ({
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
      });

      for (const zoom of [0.5, 1, 2, 4]) {
        await page.evaluate(
          ({ id, zoomLevel }) => {
            const center = { x: 800, y: 420 };
            localStorage.setItem(
              `asa-electronics-viewport:${id}`,
              JSON.stringify({
                x: center.x - 1600 / (2 * zoomLevel),
                y: center.y - 980 / (2 * zoomLevel),
                zoom: zoomLevel,
              }),
            );
          },
          { id: ID, zoomLevel: zoom },
        );
        await page.reload();
        await expect(page.getByTestId('schematic-component')).toHaveCount(doc.components.length);

        const wirePath = page.getByTestId('wire-hit').first();
        const wirePoint = await pathScreenPoint(wirePath, 0.5);
        await page.mouse.click(wirePoint.x, wirePoint.y);
        await expect(page.getByTestId('wire-endpoint')).toHaveCount(2);

        const componentHit = wireTerminal(page, 'led', 'cathode');
        const componentDot = componentHit.locator('..').locator('.workbench-terminal-dot');
        const breadboardHit = wireTerminal(page, 'board', 'J20');
        await breadboardHit.focus();
        const breadboardDot = boardMarker(page, 'board', 'J20').locator(
          '.workbench-contact-square',
        );
        await expect(breadboardDot).toHaveCount(1);
        const endpoint = page.getByTestId('wire-endpoint').first();
        const endpointVisible = page.getByTestId('wire-endpoint-visible').first();
        const [hitBox, dotBox, boardHitBox, boardDotBox, endpointBox, endpointVisibleBox] =
          await Promise.all([
            componentHit.boundingBox(),
            componentDot.boundingBox(),
            breadboardHit.boundingBox(),
            breadboardDot.boundingBox(),
            endpoint.boundingBox(),
            endpointVisible.boundingBox(),
          ]);
        if (
          !hitBox ||
          !dotBox ||
          !boardHitBox ||
          !boardDotBox ||
          !endpointBox ||
          !endpointVisibleBox
        ) {
          throw new Error(`Expected visible R2 geometry at zoom ${zoom}`);
        }
        const hitCenter = centerOf(hitBox);
        const dotCenter = centerOf(dotBox);
        const boardHitCenter = centerOf(boardHitBox);
        const boardDotCenter = centerOf(boardDotBox);
        const endpointCenter = centerOf(endpointBox);
        const endpointVisibleCenter = centerOf(endpointVisibleBox);
        expect(
          Math.hypot(hitCenter.x - dotCenter.x, hitCenter.y - dotCenter.y),
        ).toBeLessThanOrEqual(0.5);
        expect(
          Math.hypot(boardHitCenter.x - boardDotCenter.x, boardHitCenter.y - boardDotCenter.y),
        ).toBeLessThanOrEqual(0.5);
        expect(
          Math.hypot(hitCenter.x - endpointCenter.x, hitCenter.y - endpointCenter.y),
        ).toBeLessThanOrEqual(0.5);
        expect(
          Math.hypot(
            endpointCenter.x - endpointVisibleCenter.x,
            endpointCenter.y - endpointVisibleCenter.y,
          ),
        ).toBeLessThanOrEqual(0.5);
        expect(await componentHit.evaluate((element) => element.localName)).toBe('rect');
        expect(Number(await componentHit.getAttribute('width'))).toBeCloseTo(9.2, 4);
        expect(Number(await componentHit.getAttribute('rx'))).toBe(1.6);
        expect(await breadboardHit.evaluate((element) => element.localName)).toBe('rect');
        expect(Number(await breadboardHit.getAttribute('width'))).toBeCloseTo(9.2, 4);
        expect(Number(await componentDot.getAttribute('width'))).toBe(8);
        expect(Number(await endpoint.getAttribute('r'))).toBe(5);
        expect(Number(await endpointVisible.getAttribute('r'))).toBe(4);
        // SVG bounding boxes may omit painted strokes, but the collision
        // bounds must never extend beyond the drawn marker plus its outline.
        expect(hitBox.width - dotBox.width).toBeLessThanOrEqual(1.4 * zoom);
        expect(endpointBox.width - endpointVisibleBox.width).toBeLessThanOrEqual(2.2 * zoom);

        samples.set(zoom, {
          hit: hitBox.width,
          dot: dotBox.width,
          breadboardHit: boardHitBox.width,
          breadboardDot: boardDotBox.width,
          endpointHit: endpointBox.width,
          endpointVisible: endpointVisibleBox.width,
        });
        if (zoom === 1 || zoom === 2 || zoom === 4) {
          await page.screenshot({
            path: 'reports/interactions/f1-marker-zoom-' + zoom + 'x.png',
          });
        }
      }

      const base = samples.get(1)!;
      for (const zoom of [0.5, 1, 2, 4]) {
        const sample = samples.get(zoom)!;
        for (const key of [
          'hit',
          'dot',
          'breadboardHit',
          'breadboardDot',
          'endpointHit',
          'endpointVisible',
        ] as const) {
          expect(sample[key] / base[key]).toBeCloseTo(zoom, 1);
        }
      }

      // The rounded-rect terminal target covers the painted square corners
      // without the former circular halo. The endpoint circle stays painted-size.
      await page.keyboard.press('Escape');
      const edgeTerminal = wireTerminal(page, 'led', 'cathode');
      const edgeTerminalBox = await edgeTerminal.boundingBox();
      if (!edgeTerminalBox) throw new Error('Missing terminal hit geometry for edge acceptance');
      const terminalEdgePoint = {
        x: edgeTerminalBox.x + edgeTerminalBox.width - 1,
        y: edgeTerminalBox.y + edgeTerminalBox.height / 2,
      };
      await page.mouse.move(terminalEdgePoint.x, terminalEdgePoint.y);
      await page.mouse.down();
      await expect(page.locator('.workbench-wire-preview')).toHaveCount(1);
      await page.mouse.up();
      await page.keyboard.press('Escape');

      const edgeWirePoint = await pathScreenPoint(page.getByTestId('wire-hit').first(), 0.5);
      await page.mouse.click(edgeWirePoint.x, edgeWirePoint.y);
      const endpointHit = page.getByTestId('wire-endpoint').first();
      const endpointVisible = page.getByTestId('wire-endpoint-visible').first();
      const edgeEndpointBox = await endpointHit.boundingBox();
      if (!edgeEndpointBox) throw new Error('Missing endpoint hit geometry for edge acceptance');
      const endpointEdgePoint = {
        x: edgeEndpointBox.x + edgeEndpointBox.width - 1,
        y: edgeEndpointBox.y + edgeEndpointBox.height / 2,
      };
      await page.mouse.move(endpointEdgePoint.x, endpointEdgePoint.y);
      await page.mouse.down();
      await frames(page);
      const movedVisible = await locatorCenter(endpointVisible);
      expect(
        Math.hypot(movedVisible.x - endpointEdgePoint.x, movedVisible.y - endpointEdgePoint.y),
      ).toBeLessThanOrEqual(1);
      await page.keyboard.press('Escape');
      await page.mouse.up();
    },
  );

  wireVideoTest.describe('F2 real persistence', () => {
    let pool: ReturnType<typeof e2eAdminPool>;
    let cookies: import('@playwright/test').Cookie[];
    wireVideoTest.beforeAll(async ({ browser, baseURL }, info) => {
      pool = e2eAdminPool();
      const context = await browser.newContext(baseURL ? { baseURL } : {});
      try {
        const login = await context.newPage();
        await loginWithOrganization(login, await seedTeacher(pool, `f2-auth-${info.workerIndex}`));
        cookies = await context.cookies();
      } finally {
        await context.close();
      }
    });
    wireVideoTest.afterAll(async () => pool.end());
    for (const input of ['mouse', 'touch'] as const) {
      wireVideoTest(
        `F2 SVG layering: native ${input} wires above breadboard/Uno/PSU and below battery/LED/resistor/terminals`,
        async ({ page, browser }) => {
          // Three real wire crossings, negative hit cases, native input, Save and
          // reopen form one full F2 journey; measured mouse/touch each take ~56s.
          // Scope this finite budget to F2 only, leaving every other test unchanged.
          wireVideoTest.setTimeout(90_000);
          await page.setViewportSize(
            input === 'touch' ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
          );
          await page.context().addCookies(cookies);
          const fixture = f2Canonical(layeredCrossingDocument());
          let expected = structuredClone(fixture);
          const real = await f2RealEditor(page, fixture, input);
          const { readEditorDocument, errors } = real;
          const ready = async () => {
            await expect(page.getByTestId('schematic-component')).toHaveCount(
              fixture.components.length,
            );
            for (const component of fixture.components)
              await expect(part(page, component.id)).toHaveAttribute(
                'data-hit-mask-status',
                'ready',
              );
          };
          await ready();
          await page.getByRole('button', { name: 'Подогнать проект', exact: true }).click();
          const session = input === 'touch' ? await page.context().newCDPSession(page) : null;
          if (session) await session.send('Emulation.setTouchEmulationEnabled', { enabled: true });
          await page.evaluate(() => {
            const probe = window as unknown as {
              layeringDown: { trusted: boolean; pointerType: string; testId: string | null } | null;
            };
            probe.layeringDown = null;
            window.addEventListener(
              'pointerdown',
              (event) => {
                probe.layeringDown = {
                  trusted: event.isTrusted,
                  pointerType: event.pointerType,
                  testId: (event.target as Element).getAttribute('data-testid'),
                };
              },
              true,
            );
          });
          const press = async (from: { x: number; y: number }, to = from) => {
            const targetTestId = await page.evaluate(
              ({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('data-testid') ?? null,
              from,
            );
            await page.evaluate(() => {
              (window as unknown as { layeringDown: unknown }).layeringDown = null;
            });
            if (session) {
              await session.send('Input.dispatchTouchEvent', {
                type: 'touchStart',
                touchPoints: [{ ...from, id: 1 }],
              });
              if (to.x !== from.x || to.y !== from.y)
                await session.send('Input.dispatchTouchEvent', {
                  type: 'touchMove',
                  touchPoints: [{ ...to, id: 1 }],
                });
              await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            } else {
              await page.mouse.move(from.x, from.y);
              await page.mouse.down();
              if (to.x !== from.x || to.y !== from.y)
                await page.mouse.move(to.x, to.y, { steps: 6 });
              await page.mouse.up();
            }
            await frames(page);
            const actual = await page.evaluate(
              () => (window as unknown as { layeringDown: unknown }).layeringDown,
            );
            real.journal('native-pointer', { from, to, actual, targetTestId });
            expect(actual).toEqual({ trusted: true, pointerType: input, testId: targetTestId });
          };
          const screenPoint = async (point: { x: number; y: number }) =>
            page.locator('.workbench-canvas').evaluate((element, world) => {
              const point = new DOMPoint(world.x, world.y).matrixTransform(
                (element as SVGSVGElement).getScreenCTM()!,
              );
              return { x: point.x, y: point.y };
            }, point);
          const owner = async (point: { x: number; y: number }) =>
            page.evaluate(({ x, y }) => {
              const top = document.elementFromPoint(x, y);
              return {
                wire: top?.closest('[data-wire-id]')?.getAttribute('data-wire-id') ?? null,
                component:
                  top?.closest('[data-component-id]')?.getAttribute('data-component-id') ?? null,
                terminal:
                  top?.closest('[data-terminal-id]')?.getAttribute('data-terminal-id') ?? null,
                testId: top?.getAttribute('data-testid') ?? null,
              };
            }, point);
          let primaryError: unknown;
          try {
            // Native owner-image hits may reach a wire handler. Its alpha-aware
            // foreground arbitration must still select the painted component.
            for (const [componentId, wireId] of [
              ['battery', 'battery-cross'],
              ['led', 'led-cross'],
              ['cross-resistor', 'resistor-cross'],
            ] as const) {
              const point = await screenPoint(componentCenterInDocument(fixture, componentId));
              const hit = await owner(point);
              expect(hit.terminal).toBeNull();
              expect(hit.component === componentId || hit.wire === wireId).toBe(true);
              await press(point);
              await expect(part(page, componentId)).toHaveClass(/workbench-component-selected/);
              await expect(page.getByTestId('wire-inspector-compact')).toHaveCount(0);
              await expect(page.getByTestId('wire-endpoint')).toHaveCount(0);
              expect(await readEditorDocument()).toEqual(fixture);
              await page.keyboard.press('Escape');
            }
            for (const [componentId, wireId] of [
              ['uno', 'uno-cross'],
              ['cross-psu', 'psu-cross'],
              ['board', 'board-cross'],
            ] as const) {
              const center = componentCenterInDocument(fixture, componentId);
              const point = await screenPoint(center);
              expect(await owner(point)).toMatchObject({ wire: wireId, terminal: null });
              await press(point);
              await expect(page.getByTestId('wire-endpoint')).toHaveCount(2);
              await expect(page.getByTestId('wire-endpoint').first()).toHaveAttribute(
                'data-wire-id',
                wireId,
              );
              await expect(part(page, componentId)).not.toHaveClass(/workbench-component-selected/);
              const vertex = page
                .locator(`[data-testid="wire-vertex"][data-wire-id="${wireId}"]`)
                .first();
              const vertexCenter = await locatorCenter(vertex);
              const from = { x: Math.round(vertexCenter.x), y: Math.round(vertexCenter.y) };
              real.journal('vertex-grab-quantization', {
                vertexCenter,
                from,
                delta: { x: 27, y: 19 },
              });
              expect(await owner(from)).toMatchObject({ wire: wireId, testId: 'wire-vertex' });
              const before = structuredClone(expected);
              expect(await readEditorDocument()).toEqual(before);
              const oldVertices = before.connections.find((wire) => wire.id === wireId)!.vertices!;
              const to = { x: from.x + 27, y: from.y + 19 };
              // Independent expected endpoint from the public pointer transform and
              // the declared gesture, including the existing soft-assist hysteresis.
              const geometry = await page
                .locator('.workbench-canvas')
                .evaluate((node, projectId) => {
                  const rect = node.getBoundingClientRect();
                  const viewport = JSON.parse(
                    localStorage.getItem(`asa-electronics-viewport:${projectId}`)!,
                  );
                  return {
                    rect: {
                      left: rect.left,
                      top: rect.top,
                      width: rect.width,
                      height: rect.height,
                    },
                    viewport,
                  };
                }, real.project.id);
              expect(geometry.viewport).not.toBeNull();
              const wire = before.connections.find((item) => item.id === wireId)!;
              const previousComponent = before.components.find(
                (item) => item.id === wire.from.componentId,
              )!;
              const previous = terminalPositionInDocument(
                before,
                previousComponent,
                wire.from.terminal,
              )!;
              const next = wire.vertices![1];
              const asScreen = (point: { x: number; y: number }) =>
                worldToClient(point, geometry.rect, geometry.viewport, STAGE_WIDTH, STAGE_HEIGHT);
              let assist: Parameters<typeof resolveWireVertexAssist>[3] = null;
              let destination = next;
              const steps = input === 'touch' ? 1 : 6;
              for (let index = 1; index <= steps; index++) {
                const screen = {
                  x: from.x + ((to.x - from.x) * index) / steps,
                  y: from.y + ((to.y - from.y) * index) / steps,
                };
                const resolved = resolveWireVertexAssist(
                  asScreen(previous),
                  asScreen(next),
                  screen,
                  assist,
                );
                assist = resolved.target;
                destination = assist
                  ? assist === 'previous-x-next-y'
                    ? { x: previous.x, y: next.y }
                    : { x: next.x, y: previous.y }
                  : clientToWorld(
                      screen.x,
                      screen.y,
                      geometry.rect,
                      geometry.viewport,
                      STAGE_WIDTH,
                      STAGE_HEIGHT,
                    );
              }
              expected = {
                ...before,
                connections: before.connections.map((item) =>
                  item.id === wireId
                    ? { ...item, vertices: [destination, ...item.vertices!.slice(1)] }
                    : item,
                ),
              };
              real.admit(expected);
              real.journal('declared-drag', { wireId, from, to, geometry, destination, expected });
              await press(from, to);
              await expect
                .poll(
                  async () =>
                    (await readEditorDocument()).connections.find((wire) => wire.id === wireId)!
                      .vertices,
                )
                .not.toEqual(oldVertices);
              const after = await readEditorDocument();
              real.journal('drag-document', after);
              expect(after).toEqual(expected);
              expect(after.components).toEqual(fixture.components);
              expect(after.connections).toHaveLength(fixture.connections.length);
              for (const wire of before.connections) {
                const changed = after.connections.find((item) => item.id === wire.id)!;
                if (wire.id === wireId) {
                  expect({ ...changed, vertices: wire.vertices }).toEqual(wire);
                  expect(changed.vertices).toHaveLength(oldVertices.length);
                  expect(changed.vertices![1]).toEqual(oldVertices[1]);
                } else expect(changed).toEqual(wire);
              }
              const moved = await locatorCenter(vertex);
              expect(moved.x).toBeCloseTo(to.x, 0);
              expect(moved.y).toBeCloseTo(to.y, 0);
              await page.keyboard.press('Escape');
              if (componentId !== 'board') {
                // A body press away from the cable must not select any wire.
                // Breadboard holes have their own terminal interaction contract.
                // Use the existing bounded alpha-aware body point helper. The
                // actual native pointer press and selection assertion below remain
                // the oracle; an exposed grid pixel cannot silently pass them.
                const bodyPoint = await pointOnBody(page, componentId);
                expect(await owner(bodyPoint)).toMatchObject({
                  wire: null,
                  terminal: null,
                });
                await press(bodyPoint);
                await expect(part(page, componentId)).toHaveClass(/workbench-component-selected/);
                await expect(page.getByTestId('wire-inspector-compact')).toHaveCount(0);
                await expect(page.getByTestId('wire-endpoint')).toHaveCount(0);
                expect(await readEditorDocument()).toEqual(after);
                await page.keyboard.press('Escape');
              }
            }
            const routed = structuredClone(expected);
            expect(await readEditorDocument()).toEqual(routed);
            for (const componentId of ['uno', 'cross-psu', 'battery', 'led']) {
              const terminal = page
                .locator(`[data-terminal-component-id="${componentId}"]`)
                .first();
              const point = await locatorCenter(terminal);
              expect((await owner(point)).terminal).toBe(
                await terminal.getAttribute('data-terminal-id'),
              );
              await press(point);
              await expect(page.locator('.workbench-wire-preview')).toHaveCount(1);
              await page.keyboard.press('Escape');
              await expect(page.locator('.workbench-wire-preview')).toHaveCount(0);
              expect(await readEditorDocument()).toEqual(routed);
            }
            // Existing runtime power slider must remain usable under crossing wires.
            const slider = part(page, 'cross-psu').locator(
              '.workbench-regulated-supply-power-slider',
            );
            const sliderPoint = await locatorCenter(slider);
            const controlHit = await page.evaluate(({ x, y }) => {
              const hit = document.elementFromPoint(x, y);
              const control = document
                .elementsFromPoint(x, y)
                .find(
                  (element) =>
                    element.matches('rect.workbench-regulated-supply-power-switch') &&
                    element.closest('[data-component-id]')?.getAttribute('data-component-id') ===
                      'cross-psu',
                );
              const runtime = control?.closest('.workbench-regulated-supply-runtime');
              const output = runtime?.getAttribute('data-output-enabled');
              return {
                top: {
                  tag: hit?.tagName,
                  class: hit?.getAttribute('class'),
                  wire: hit?.getAttribute('data-wire-id'),
                },
                slider: !!runtime && (output === 'true' || output === 'false'),
                component:
                  control?.closest('[data-component-id]')?.getAttribute('data-component-id') ??
                  null,
                output,
              };
            }, sliderPoint);
            real.journal('psu-slider-hit', { sliderPoint, controlHit });
            expect(controlHit).toMatchObject({ slider: true, component: 'cross-psu' });
            expected = {
              ...expected,
              components: expected.components.map((component) =>
                component.id === 'cross-psu'
                  ? {
                      ...component,
                      state: !component.stateProperties?.['outputEnabled'],
                      stateProperties: {
                        ...component.stateProperties,
                        outputEnabled: !component.stateProperties?.['outputEnabled'],
                      },
                    }
                  : component,
              ),
            };
            real.admit(expected);
            await press(sliderPoint);
            await expect(
              part(page, 'cross-psu').getByTestId('regulated-power-supply-runtime'),
            ).toHaveAttribute(
              'data-output-enabled',
              String(
                expected.components.find((component) => component.id === 'cross-psu')!
                  .stateProperties!['outputEnabled'],
              ),
            );
            await expect(page.getByTestId('wire-endpoint')).toHaveCount(0);
            expect(await readEditorDocument()).toEqual(expected);
            const saved = await real.finalSave(expected);
            const paths = await page.getByTestId('schematic-wire').evaluateAll((nodes) =>
              nodes.map((node) => ({
                id: node.getAttribute('data-wire-id'),
                d: node.getAttribute('d'),
              })),
            );
            const fresh = await browser.newContext({
              baseURL: real.origin,
              viewport:
                input === 'touch' ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
              hasTouch: input === 'touch',
            });
            let freshError: unknown;
            try {
              await fresh.addCookies(await page.context().cookies());
              const state = await fresh.storageState();
              real.journal('fresh-storage-state', state.origins);
              expect(state.origins).toEqual([]);
              await fresh.addInitScript(f2ObserveLoadedDocument, real.localKey);
              await fresh.addInitScript((key) => {
                (window as unknown as { f2PreApp: unknown }).f2PreApp = {
                  local: Object.entries(localStorage).filter(([name]) => name.startsWith(key)),
                  session: Object.entries(sessionStorage).filter(([name]) => name.startsWith(key)),
                };
              }, real.localKey);
              const reopened = await fresh.newPage();
              reopened.on('pageerror', (error) => {
                errors.push(error.message);
                real.journal('reopen-pageerror', error.message);
              });
              await reopened.goto(`/#/home/${real.project.id}`, { waitUntil: 'domcontentloaded' });
              await expect(reopened.getByTestId('schematic-component')).toHaveCount(
                expected.components.length,
              );
              const preApp = await reopened.evaluate(
                () => (window as unknown as { f2PreApp: unknown }).f2PreApp,
              );
              const postLoad = await real.storage(reopened);
              const server = await real.server(reopened);
              real.journal('fresh-reopen', { preApp, postLoad, server, expected });
              expect(preApp).toEqual({ local: [], session: [] });
              expect(postLoad).toEqual({
                local: [],
                session: [[`${real.localKey}:electronics-editor:`, 'saved']],
              });
              expect(server).toEqual(saved);
              expect(await readEditorDocument(reopened)).toEqual(expected);
              for (const component of expected.components) {
                await expect(part(reopened, component.id)).toHaveAttribute(
                  'data-x',
                  String(component.position.x),
                );
                await expect(part(reopened, component.id)).toHaveAttribute(
                  'data-y',
                  String(component.position.y),
                );
                await expect(part(reopened, component.id)).toHaveAttribute(
                  'data-hit-mask-status',
                  'ready',
                );
              }
              await reopened.getByRole('button', { name: 'Подогнать проект', exact: true }).click();
              expect(
                await reopened.getByTestId('schematic-wire').evaluateAll((nodes) =>
                  nodes.map((node) => ({
                    id: node.getAttribute('data-wire-id'),
                    d: node.getAttribute('d'),
                  })),
                ),
              ).toEqual(paths);
              await expect(
                part(reopened, 'cross-psu').getByTestId('regulated-power-supply-runtime'),
              ).toHaveAttribute(
                'data-output-enabled',
                String(
                  expected.components.find((component) => component.id === 'cross-psu')!
                    .stateProperties!['outputEnabled'],
                ),
              );
              await reopened.screenshot({
                path: `reports/interactions/f2-real-reopened-${input}.png`,
              });
            } catch (error) {
              freshError = error;
            }
            try {
              await fresh.close();
            } catch (error) {
              freshError ??= error;
            }
            if (freshError) throw freshError;
            await real.settle();
            real.journal('accepted-before-close', { saved, expected, rows: real.rows, errors });
            expect(errors).toEqual([]);
            await page.screenshot({ path: `reports/interactions/f2-scene-layering-${input}.png` });
          } catch (error) {
            primaryError = error;
            try {
              real.journal('primary-failure', String(error));
            } catch {
              /* Preserve the primary failure. */
            }
          }
          try {
            await session?.detach();
          } catch (error) {
            primaryError ??= error;
          }
          try {
            await page.context().close();
          } catch (error) {
            primaryError ??= error;
          }
          if (primaryError) throw primaryError;
          real.journal('complete', { expected, rows: real.rows, errors, contextsClosed: true });
          real.requireComplete();
        },
      );
    }
  });

  wireVideoTest(
    'R1_SOFT_WIRE_ASSIST + FREE_EXIT + ALT_DISABLE + CLICK_CLICK_CONNECT',
    async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await openEditor(page);
      const source = wireTerminal(page, 'led', 'cathode');
      const target = wireTerminal(page, 'battery', 'BAT+');
      const sourcePoint = await locatorCenter(source);

      await page.mouse.click(sourcePoint.x, sourcePoint.y);
      const preview = page.locator('.workbench-wire-preview');
      const guide = page.getByTestId('wire-alignment-guide');
      const guideLength = () =>
        guide.evaluate((element) => {
          const line = element as SVGLineElement;
          const style = getComputedStyle(line);
          if (
            style.display === 'none' ||
            style.visibility === 'hidden' ||
            Number(style.opacity) <= 0 ||
            style.stroke === 'none' ||
            Number.parseFloat(style.strokeWidth) <= 0
          )
            return 0;
          const matrix = line.getScreenCTM();
          if (!matrix) return 0;
          const from = new DOMPoint(line.x1.baseVal.value, line.y1.baseVal.value).matrixTransform(
            matrix,
          );
          const to = new DOMPoint(line.x2.baseVal.value, line.y2.baseVal.value).matrixTransform(
            matrix,
          );
          return Math.hypot(to.x - from.x, to.y - from.y);
        });
      await expect(preview).toHaveCount(1);

      const enter = { x: sourcePoint.x + 120, y: sourcePoint.y + 5 };
      await page.mouse.move(enter.x, enter.y);
      await frames(page);
      await expect(guide).toHaveCount(1);
      expect(await guideLength()).toBeGreaterThan(160);
      let previewEnd = await pathScreenPoint(preview);
      expect(previewEnd.x).toBeCloseTo(enter.x, 0);
      expect(previewEnd.y).toBeCloseTo(sourcePoint.y, 0);
      await page.screenshot({ path: 'reports/interactions/r1-soft-wire-guide.png' });

      const hysteresis = { x: sourcePoint.x + 120, y: sourcePoint.y + 9 };
      await page.mouse.move(hysteresis.x, hysteresis.y);
      await frames(page);
      await expect(guide).toHaveCount(1);
      expect(await guideLength()).toBeGreaterThan(160);
      previewEnd = await pathScreenPoint(preview);
      expect(previewEnd.y).toBeCloseTo(sourcePoint.y, 0);

      const exit = { x: sourcePoint.x + 120, y: sourcePoint.y + 12 };
      await page.mouse.move(exit.x, exit.y);
      await frames(page);
      await expect(guide).toHaveCount(0);
      previewEnd = await pathScreenPoint(preview);
      expect(previewEnd.x).toBeCloseTo(exit.x, 0);
      expect(previewEnd.y).toBeCloseTo(exit.y, 0);

      const verticalEnter = { x: sourcePoint.x + 5, y: sourcePoint.y - 120 };
      await page.mouse.move(verticalEnter.x, verticalEnter.y);
      await frames(page);
      await expect(guide).toHaveCount(1);
      expect(await guideLength()).toBeGreaterThan(160);
      previewEnd = await pathScreenPoint(preview);
      expect(previewEnd.x).toBeCloseTo(sourcePoint.x, 0);
      expect(previewEnd.y).toBeCloseTo(verticalEnter.y, 0);
      await page.screenshot({ path: 'reports/interactions/r1-soft-wire-guide-vertical.png' });

      const verticalExit = { x: sourcePoint.x + 12, y: sourcePoint.y - 120 };
      await page.mouse.move(verticalExit.x, verticalExit.y);
      await frames(page);
      await expect(guide).toHaveCount(0);
      previewEnd = await pathScreenPoint(preview);
      expect(previewEnd.x).toBeCloseTo(verticalExit.x, 0);
      expect(previewEnd.y).toBeCloseTo(verticalExit.y, 0);

      const diagonal = { x: sourcePoint.x + 120, y: sourcePoint.y + 40 };
      await page.mouse.move(diagonal.x, diagonal.y);
      await frames(page);
      previewEnd = await pathScreenPoint(preview);
      expect(previewEnd.x).toBeCloseTo(diagonal.x, 0);
      expect(previewEnd.y).toBeCloseTo(diagonal.y, 0);

      await page.keyboard.down('Alt');
      const disabled = { x: sourcePoint.x + 120, y: sourcePoint.y + 4 };
      await page.mouse.move(disabled.x, disabled.y);
      await frames(page);
      await expect(guide).toHaveCount(0);
      previewEnd = await pathScreenPoint(preview);
      expect(previewEnd.y).toBeCloseTo(disabled.y, 0);
      await page.keyboard.up('Alt');

      const cancelGuide = { x: sourcePoint.x + 120, y: sourcePoint.y + 4 };
      await page.mouse.move(cancelGuide.x, cancelGuide.y);
      await frames(page);
      await expect(guide).toHaveCount(1);
      await page.keyboard.press('Escape');
      await expect(preview).toHaveCount(0);
      await expect(guide).toHaveCount(0);
      await expect(page.getByTestId('schematic-wire')).toHaveCount(0);

      await page.mouse.click(sourcePoint.x, sourcePoint.y);
      await expect(preview).toHaveCount(1);
      const targetPoint = await locatorCenter(target);
      await page.mouse.click(targetPoint.x, targetPoint.y);
      await expect(page.getByTestId('schematic-wire')).toHaveCount(1);
      await expect(preview).toHaveCount(0);
      await expect(guide).toHaveCount(0);
      await page.screenshot({ path: 'reports/interactions/r1-click-click-connected.png' });
    },
  );

  wireVideoTest('DRAG_CONNECT + NO_DOUBLE_COMMIT', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openEditor(page);
    const sourcePoint = await locatorCenter(wireTerminal(page, 'led', 'cathode'));
    const targetPoint = await locatorCenter(wireTerminal(page, 'battery', 'BAT+'));
    const writes = await page.evaluate(
      () => (window as unknown as { draftWrites: number }).draftWrites,
    );

    await page.mouse.move(sourcePoint.x, sourcePoint.y);
    await page.mouse.down();
    await page.mouse.move(targetPoint.x, targetPoint.y, { steps: 12 });
    await expect(wireTerminal(page, 'battery', 'BAT+').locator('..')).toHaveClass(/drop-target/);
    await page.mouse.up();

    await expect(page.getByTestId('schematic-wire')).toHaveCount(1);
    await expect(page.locator('.workbench-wire-preview')).toHaveCount(0);
    expect(
      await page.evaluate(() => (window as unknown as { draftWrites: number }).draftWrites),
    ).toBe(writes + 1);
    await page.waitForTimeout(20);
    await expect(page.locator('.workbench-wire-preview')).toHaveCount(0);
    await page.screenshot({ path: 'reports/interactions/wire-drag-connect.png' });
  });

  wireVideoTest(
    'R2 dense breadboard resolver highlights and records the nearest eligible terminal',
    async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await openEditor(page);
      const sourcePoint = await locatorCenter(wireTerminal(page, 'battery', 'BAT+'));
      const j20 = wireTerminal(page, 'board', 'J20');
      const j21 = wireTerminal(page, 'board', 'J21');
      const j20Point = await locatorCenter(j20);
      const j21Point = await locatorCenter(j21);
      const targetPoint = {
        x: j20Point.x + (j21Point.x - j20Point.x) * 0.35,
        y: j20Point.y + (j21Point.y - j20Point.y) * 0.35,
      };

      await page.mouse.move(sourcePoint.x, sourcePoint.y);
      await page.mouse.down();
      await page.mouse.move(targetPoint.x, targetPoint.y, { steps: 12 });
      await expect(boardMarker(page, 'board', 'J20')).toHaveClass(/drop-target/);
      await expect(boardMarker(page, 'board', 'J21').and(page.locator('.drop-target'))).toHaveCount(
        0,
      );
      await expect(page.locator('.workbench-breadboard-terminal.drop-target')).toHaveCount(1);
      await page.mouse.up();

      await expect(page.getByTestId('schematic-wire')).toHaveCount(1);
      const targetEndpoint = page.locator('[data-testid="wire-endpoint"][data-wire-endpoint="to"]');
      await expect(targetEndpoint).toBeVisible();
      const endpointPoint = await locatorCenter(targetEndpoint);
      expect(
        Math.hypot(endpointPoint.x - j20Point.x, endpointPoint.y - j20Point.y),
      ).toBeLessThanOrEqual(0.5);
      await page.screenshot({ path: 'reports/interactions/r2-dense-terminal-resolver.png' });
    },
  );

  wireVideoTest('DRAG_RELEASE_EMPTY creates no connection or draft residue', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openEditor(page);
    const sourcePoint = await locatorCenter(wireTerminal(page, 'led', 'cathode'));
    const writes = await page.evaluate(
      () => (window as unknown as { draftWrites: number }).draftWrites,
    );

    await page.mouse.move(sourcePoint.x, sourcePoint.y);
    await page.mouse.down();
    await page.mouse.move(sourcePoint.x + 180, sourcePoint.y + 120, { steps: 10 });
    await page.mouse.up();

    await expect(page.getByTestId('schematic-wire')).toHaveCount(0);
    await expect(page.locator('.workbench-wire-preview')).toHaveCount(0);
    expect(
      await page.evaluate(() => (window as unknown as { draftWrites: number }).draftWrites),
    ).toBe(writes);
  });

  wireVideoTest(
    'R1 SHIFT_ORTHOGONAL + EXPLICIT_90_MODE keep every saved segment orthogonal',
    async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await openEditor(page);
      const source = wireTerminal(page, 'led', 'cathode');
      const target = wireTerminal(page, 'battery', 'BAT+');
      const sourcePoint = await locatorCenter(source);
      const targetPoint = await locatorCenter(target);

      const assertSavedRouteOrthogonal = async () => {
        const vertices = await page.getByTestId('wire-vertex').evaluateAll((nodes) =>
          nodes.map((node) => {
            const box = node.getBoundingClientRect();
            return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          }),
        );
        const route = [await locatorCenter(source), ...vertices, await locatorCenter(target)];
        for (let index = 1; index < route.length; index += 1) {
          const previous = route[index - 1]!;
          const current = route[index]!;
          expect(
            Math.min(Math.abs(current.x - previous.x), Math.abs(current.y - previous.y)),
          ).toBeLessThanOrEqual(1);
        }
        const targetEndpoint = page.locator(
          '[data-testid="wire-endpoint"][data-wire-endpoint="to"]',
        );
        const endpointPoint = await locatorCenter(targetEndpoint);
        const exactTarget = await locatorCenter(target);
        expect(
          Math.hypot(endpointPoint.x - exactTarget.x, endpointPoint.y - exactTarget.y),
        ).toBeLessThanOrEqual(0.5);
      };

      await page.mouse.click(sourcePoint.x, sourcePoint.y);
      await page.keyboard.down('Shift');
      const shiftedPointer = { x: sourcePoint.x + 110, y: sourcePoint.y + 38 };
      await page.mouse.move(shiftedPointer.x, shiftedPointer.y);
      await frames(page);
      const shiftedEnd = await pathScreenPoint(page.locator('.workbench-wire-preview'));
      expect(
        Math.min(Math.abs(shiftedEnd.x - sourcePoint.x), Math.abs(shiftedEnd.y - sourcePoint.y)),
      ).toBeLessThan(2);
      await page.mouse.click(targetPoint.x, targetPoint.y);
      await page.keyboard.up('Shift');
      await expect(page.getByTestId('schematic-wire')).toHaveCount(1);
      await expect(page.getByTestId('wire-vertex')).toHaveCount(1);
      await assertSavedRouteOrthogonal();
      await page.screenshot({ path: 'reports/interactions/r1-shift-orthogonal.png' });

      await page.getByRole('button', { name: /Отменить/ }).click();
      await expect(page.getByTestId('schematic-wire')).toHaveCount(0);
      const mode = page.getByRole('button', {
        name: 'Автоматическая прокладка провода под 90 градусов',
      });
      await mode.click();
      await expect(mode).toHaveAttribute('aria-pressed', 'true');

      await page.mouse.click(sourcePoint.x, sourcePoint.y);
      const freePointer = { x: sourcePoint.x + 105, y: sourcePoint.y + 34 };
      await page.mouse.move(freePointer.x, freePointer.y);
      await frames(page);
      const orthogonalEnd = await pathScreenPoint(page.locator('.workbench-wire-preview'));
      expect(
        Math.min(
          Math.abs(orthogonalEnd.x - sourcePoint.x),
          Math.abs(orthogonalEnd.y - sourcePoint.y),
        ),
      ).toBeLessThan(2);
      await page.mouse.click(targetPoint.x, targetPoint.y);
      await expect(page.getByTestId('schematic-wire')).toHaveCount(1);
      await expect(page.getByTestId('wire-vertex')).toHaveCount(1);
      await assertSavedRouteOrthogonal();
      const geometry = await page.getByTestId('schematic-wire').getAttribute('d');
      await mode.click();
      await expect(mode).toHaveAttribute('aria-pressed', 'false');
      await mode.click();
      await expect(mode).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('schematic-wire')).toHaveAttribute('d', geometry!);
      await assertSavedRouteOrthogonal();
      await page.screenshot({ path: 'reports/interactions/r1-mode90-orthogonal.png' });
      await page.getByRole('button', { name: /Отменить/ }).click();
      await expect(page.getByTestId('schematic-wire')).toHaveCount(0);

      // Free, Shift, free: the temporary lock must not project the earlier diagonal.
      await mode.click();
      await expect(mode).toHaveAttribute('aria-pressed', 'false');
      await page.mouse.click(sourcePoint.x, sourcePoint.y);
      const bend = { x: sourcePoint.x + 108, y: sourcePoint.y - 66 };
      await page.mouse.click(bend.x, bend.y);
      await page.keyboard.down('Shift');
      await page.mouse.click(bend.x + 76, bend.y - 25);
      await page.keyboard.up('Shift');
      await page.mouse.click(targetPoint.x, targetPoint.y);
      const corners = page.getByTestId('wire-vertex');
      await expect(corners).toHaveCount(2);
      const first = await locatorCenter(corners.first());
      const second = await locatorCenter(corners.last());
      expect(Math.hypot(first.x - bend.x, first.y - bend.y)).toBeLessThan(2);
      expect(Math.abs(second.y - first.y)).toBeLessThan(1);
      expect(second.x - first.x).toBeGreaterThan(70);
    },
  );

  wireVideoTest(
    'F3 bend soft-lock enters, holds, exits; Alt stays free; Shift is strict; Undo/Redo restore the bend',
    async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      const fixture = wiredDocument();
      fixture.connections[0] = {
        ...fixture.connections[0]!,
        vertices: [{ x: 790, y: 430 }],
      };
      const fromComponent = fixture.components.find((item) => item.id === 'led')!;
      const toComponent = fixture.components.find((item) => item.id === 'battery')!;
      const previous = terminalPositionInDocument(
        fixture,
        fromComponent,
        fixture.connections[0]!.from.terminal,
      )!;
      const next = terminalPositionInDocument(
        fixture,
        toComponent,
        fixture.connections[0]!.to.terminal,
      )!;
      const canonical = { x: previous.x, y: next.y };
      const alternate = { x: next.x, y: previous.y };
      const { readEditorDocument } = await openEditor(page, fixture);
      await page
        .getByRole('button', {
          name: '\u041f\u043e\u0434\u043e\u0433\u043d\u0430\u0442\u044c \u043f\u0440\u043e\u0435\u043a\u0442',
          exact: true,
        })
        .click();

      const wireHit = page.getByTestId('wire-hit').first();
      const selectPoint = await pathScreenPoint(wireHit, 0.5);
      await page.mouse.click(selectPoint.x, selectPoint.y);
      const vertex = page.getByTestId('wire-vertex').first();
      await expect(vertex).toBeVisible();
      // D4 is specifically committed-wire cable management, not new-wire
      // drafting: the route already exists and no creation preview is active.
      expect((await readEditorDocument()).connections[0]?.vertices).toEqual([{ x: 790, y: 430 }]);
      await expect(page.locator('.workbench-wire-preview')).toHaveCount(0);
      const guide = page.getByTestId('wire-alignment-guide');
      const previousClient = await locatorCenter(wireTerminal(page, 'led', 'cathode'));
      const nextClient = await locatorCenter(wireTerminal(page, 'battery', 'BAT+'));
      const canonicalClient = { x: previousClient.x, y: nextClient.y };

      const resetByUndo = async () => {
        await page
          .getByRole('button', { name: /\u041e\u0442\u043c\u0435\u043d\u0438\u0442\u044c/ })
          .click();
        await expect
          .poll(async () => (await readEditorDocument()).connections[0]?.vertices?.[0])
          .toEqual({ x: 790, y: 430 });
      };

      let start = await locatorCenter(vertex);
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(canonicalClient.x + 5, canonicalClient.y + 3);
      await frames(page);
      await expect(guide).toHaveCount(2);
      const enteredHandle = await locatorCenter(vertex);
      expect(
        Math.hypot(enteredHandle.x - canonicalClient.x, enteredHandle.y - canonicalClient.y),
      ).toBeLessThanOrEqual(2);
      await page.mouse.move(canonicalClient.x + 10, canonicalClient.y);
      await frames(page);
      await expect(guide).toHaveCount(2);
      const heldHandle = await locatorCenter(vertex);
      expect(
        Math.hypot(heldHandle.x - canonicalClient.x, heldHandle.y - canonicalClient.y),
      ).toBeLessThanOrEqual(2);
      await page.screenshot({ path: 'reports/interactions/d4-committed-bend-soft-lock.png' });
      await page.mouse.up();
      await expect
        .poll(async () => (await readEditorDocument()).connections[0]?.vertices?.[0])
        .toEqual(canonical);
      await page.screenshot({ path: 'reports/interactions/f3-bend-soft-lock.png' });
      await resetByUndo();
      await page
        .getByRole('button', { name: /\u041f\u043e\u0432\u0442\u043e\u0440\u0438\u0442\u044c/ })
        .click();
      await expect
        .poll(async () => (await readEditorDocument()).connections[0]?.vertices?.[0])
        .toEqual(canonical);
      await resetByUndo();

      start = await locatorCenter(vertex);
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(canonicalClient.x + 5, canonicalClient.y + 3);
      await frames(page);
      await expect(guide).toHaveCount(2);
      const releasedPointer = { x: canonicalClient.x + 14, y: canonicalClient.y };
      await page.mouse.move(releasedPointer.x, releasedPointer.y);
      await frames(page);
      await expect(guide).toHaveCount(0);
      const releasedHandle = await locatorCenter(vertex);
      expect(
        Math.hypot(releasedHandle.x - releasedPointer.x, releasedHandle.y - releasedPointer.y),
      ).toBeLessThanOrEqual(2);
      await page.mouse.up();
      await expect
        .poll(async () => (await readEditorDocument()).connections[0]?.vertices?.[0])
        .not.toEqual(canonical);
      await resetByUndo();

      start = await locatorCenter(vertex);
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.keyboard.down('Alt');
      const freePointer = { x: canonicalClient.x + 42, y: canonicalClient.y + 31 };
      await page.mouse.move(freePointer.x, freePointer.y);
      await frames(page);
      await expect(guide).toHaveCount(0);
      const freeHandle = await locatorCenter(vertex);
      expect(
        Math.hypot(freeHandle.x - freePointer.x, freeHandle.y - freePointer.y),
      ).toBeLessThanOrEqual(2);
      await page.screenshot({ path: 'reports/interactions/d1-bend-handle-follows-pointer.png' });
      await page.mouse.up();
      await page.keyboard.up('Alt');
      await expect
        .poll(async () => (await readEditorDocument()).connections[0]?.vertices?.[0])
        .not.toEqual(canonical);
      await resetByUndo();

      start = await locatorCenter(vertex);
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.keyboard.down('Shift');
      await page.mouse.move(canonicalClient.x + 46, canonicalClient.y + 31);
      await frames(page);
      await expect(guide).toHaveCount(0);
      await page.mouse.up();
      await page.keyboard.up('Shift');
      await expect
        .poll(async () => {
          const point = (await readEditorDocument()).connections[0]?.vertices?.[0];
          return Boolean(
            point &&
            ((point.x === canonical.x && point.y === canonical.y) ||
              (point.x === alternate.x && point.y === alternate.y)),
          );
        })
        .toBe(true);
      await resetByUndo();
    },
  );

  wireVideoTest(
    'R4 compact external wire panel keeps primary actions small and removes duplicate 90°',
    async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      const fixture = wiredDocument();
      fixture.connections[0] = { ...fixture.connections[0]!, color: '#E3212B' };
      await openEditor(page, fixture);

      const wirePath = page.getByTestId('wire-hit').first();
      const wirePoint = await pathScreenPoint(wirePath, 0.5);
      await page.mouse.click(wirePoint.x, wirePoint.y);

      const panel = page.locator('.workbench-inspector.wire-selected');
      const compact = page.getByTestId('wire-inspector-compact');
      await expect(panel).toHaveAttribute('aria-label', 'Параметры выбранного провода');
      await expect(compact).toBeVisible();
      await expect(compact.locator('.workbench-wire-swatches button')).toHaveCount(6);
      await expect(panel.locator('.workbench-inspector-heading')).toHaveCount(0);
      await expect(compact.getByRole('button', { name: /90°/ })).toHaveCount(0);
      await expect(compact.getByRole('button', { name: 'Выпрямить провод' })).toBeVisible();
      await expect(compact.getByRole('button', { name: 'Удалить провод' })).toBeVisible();
      await expect(
        compact.locator('.workbench-wire-more > summary[aria-label="Ещё действия с проводом"]'),
      ).toBeVisible();

      const panelBox = await panel.boundingBox();
      if (!panelBox) throw new Error('Expected external selected-wire panel');
      expect(panelBox.width).toBeLessThanOrEqual(296);
      expect(panelBox.height).toBeLessThanOrEqual(48);
      const panelStyle = await panel.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          borderWidth: style.borderTopWidth,
          borderRadius: style.borderTopLeftRadius,
          boxShadow: style.boxShadow,
        };
      });
      expect(panelStyle.borderWidth).toBe('1px');
      expect(Number.parseFloat(panelStyle.borderRadius)).toBeGreaterThanOrEqual(7);
      expect(panelStyle.boxShadow).not.toBe('none');

      const swatchStyle = await compact
        .locator('.workbench-wire-swatches button')
        .first()
        .evaluate((element) => {
          const style = getComputedStyle(element);
          return {
            radius: style.borderRadius,
            cursor: style.cursor,
            userSelect: style.userSelect,
          };
        });
      expect(Number.parseFloat(swatchStyle.radius)).toBeGreaterThanOrEqual(5);
      expect(swatchStyle.cursor).toBe('pointer');
      expect(swatchStyle.userSelect).toBe('none');

      const panelControlStyles = await compact
        .locator('button, .workbench-wire-more > summary')
        .evaluateAll((elements) =>
          elements.map((element) => {
            const style = getComputedStyle(element);
            return {
              caretColor: style.caretColor,
              cursor: style.cursor,
              userSelect: style.userSelect,
              editable: (element as HTMLElement).isContentEditable,
            };
          }),
        );
      expect(panelControlStyles.length).toBeGreaterThan(8);
      for (const style of panelControlStyles) {
        expect(['transparent', 'rgba(0, 0, 0, 0)']).toContain(style.caretColor);
        expect(style.cursor).toBe('pointer');
        expect(style.userSelect).toBe('none');
        expect(style.editable).toBe(false);
      }

      const deleteIcon = compact.locator(
        '.workbench-wire-compact-actions > button.workbench-wire-delete svg.workbench-delete-icon',
      );
      await expect(deleteIcon).toBeVisible();
      const deleteIconBox = await deleteIcon.boundingBox();
      expect(deleteIconBox?.width).toBeGreaterThanOrEqual(18);
      expect(deleteIconBox?.width).toBeLessThanOrEqual(20);
      const actionDivider = await compact
        .locator('.workbench-wire-compact-actions')
        .evaluate((element) => getComputedStyle(element).borderLeftWidth);
      expect(actionDivider).toBe('1px');

      const libraryBox = await page.locator('.workbench-library').boundingBox();
      if (!libraryBox) throw new Error('Expected desktop component library');
      expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(libraryBox.x - 4);

      const firstSwatch = compact.locator('.workbench-wire-swatches button').first();
      await expect(firstSwatch).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('.workbench-wire-color summary')).toHaveAttribute(
        'aria-description',
        'Красный',
      );
      await firstSwatch.click();
      await expect(firstSwatch).toHaveAttribute('aria-pressed', 'true');
      await expect(firstSwatch).toBeFocused();
      expect(await page.evaluate(() => getSelection()?.toString() ?? '')).toBe('');
      await page.keyboard.press('Tab');
      const secondSwatch = compact.locator('.workbench-wire-swatches button').nth(1);
      await expect(secondSwatch).toBeFocused();
      const keyboardFocus = await secondSwatch.evaluate((element) => {
        const style = getComputedStyle(element);
        return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth };
      });
      expect(keyboardFocus.outlineStyle).not.toBe('none');
      expect(Number.parseFloat(keyboardFocus.outlineWidth)).toBeGreaterThanOrEqual(2);
      const selectedWire = page.getByTestId('schematic-wire');
      const beforeColour = await selectedWire.getAttribute('stroke');
      await compact.locator('.workbench-wire-swatches button:not(.active)').first().click();
      await expect.poll(() => selectedWire.getAttribute('stroke')).not.toBe(beforeColour);

      await compact.locator('.workbench-wire-more > summary').click();
      await expect(compact.getByRole('button', { name: 'Переподключить начало' })).toBeVisible();
      await expect(compact.getByRole('button', { name: 'Переподключить конец' })).toBeVisible();
      await page.screenshot({ path: 'reports/interactions/r4-wire-panel-desktop.png' });
      await page.screenshot({ path: 'reports/interactions/d1-trash-desktop.png' });
      await expect(compact.locator('.workbench-extra-colors button')).toHaveCount(6);
      await compact.getByRole('button', { name: 'Цвет провода: Оранжевый' }).click();
      await expect(selectedWire).toHaveAttribute('stroke', '#ed701c');
      const picker = page.locator('.workbench-wire-color');
      const summary = picker.locator('summary');
      await expect(summary).toHaveAttribute('aria-description', 'Оранжевый');
      await summary.click();
      const colors = picker.getByRole('menuitemradio');
      await expect(colors).toHaveCount(12);
      await summary.press('ArrowDown');
      await expect(picker.locator('[aria-checked=true]')).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await expect(colors.nth(7)).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(summary).toBeFocused();
      await expect(picker).not.toHaveAttribute('open', '');
      await expect(selectedWire).toHaveAttribute('stroke', '#ed701c');
      await summary.press('End');
      await page.keyboard.press('Enter');
      await expect(selectedWire).toHaveAttribute('stroke', '#ffffff');
      await summary.click();
      await page.locator('.workbench-wire-style').click();
      await expect(picker).not.toHaveAttribute('open', '');
    },
  );

  wireVideoTest(
    'R4 mobile wire panel stays inside the stage with 44px primary targets',
    async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await openEditor(page, wiredDocument());
      const componentShelf = page.locator('.workbench-library');
      await expect(componentShelf).not.toHaveClass(/collapsed/);
      await page.locator('.workbench-library-collapse').click();
      await expect(componentShelf).toHaveClass(/collapsed/);
      const wirePoint = await pathScreenPoint(page.getByTestId('wire-hit').first(), 0.5);
      await page.mouse.click(wirePoint.x, wirePoint.y);

      const panel = page.locator('.workbench-inspector.wire-selected');
      const compact = page.getByTestId('wire-inspector-compact');
      await expect(panel).toBeVisible();
      const box = await panel.boundingBox();
      if (!box) throw new Error('Expected mobile selected-wire panel');
      expect(box.x).toBeGreaterThanOrEqual(7);
      expect(box.x + box.width).toBeLessThanOrEqual(383);
      expect(box.height).toBeLessThanOrEqual(112);
      for (const target of await compact.locator('.workbench-wire-swatches button').all()) {
        const targetBox = await target.boundingBox();
        expect(targetBox?.width).toBeGreaterThanOrEqual(44);
        expect(targetBox?.height).toBeGreaterThanOrEqual(44);
      }
      for (const target of await compact
        .locator('.workbench-wire-compact-actions > button')
        .all()) {
        const targetBox = await target.boundingBox();
        expect(targetBox?.width).toBeGreaterThanOrEqual(44);
        expect(targetBox?.height).toBeGreaterThanOrEqual(44);
      }
      const mobileDeleteIcon = compact.locator(
        '.workbench-wire-compact-actions > button.workbench-wire-delete svg.workbench-delete-icon',
      );
      await expect(mobileDeleteIcon).toBeVisible();
      const mobileDeleteIconBox = await mobileDeleteIcon.boundingBox();
      expect(mobileDeleteIconBox?.width).toBeGreaterThanOrEqual(19);
      expect(mobileDeleteIconBox?.width).toBeLessThanOrEqual(21);
      const library = page.locator('.workbench-library');
      const libraryBox = await library.boundingBox();
      if (!libraryBox) throw new Error('Expected mobile component shelf');
      expect(box.y + box.height).toBeLessThanOrEqual(libraryBox.y - 4);
      await page.screenshot({ path: 'reports/interactions/r4-wire-panel-mobile.png' });
      await page.screenshot({ path: 'reports/interactions/d1-trash-mobile.png' });
    },
  );
});

test.describe('owner follow-up: edit mode, multi-select, clipboard and physical shortcuts', () => {
  test('E5/E6 multi-select, group move and clipboard preserve internal wiring', async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const baseFixture = documentFixture();
    const ordinaryFixture = {
      ...baseFixture,
      components: baseFixture.components.filter((item) => ['led', 'battery'].includes(item.id)),
    };
    let fixture = addComponentToDocument(
      ordinaryFixture,
      'resistor-axial',
      { x: 1060, y: 300 },
      'group-resistor',
    ).document;
    fixture = {
      ...fixture,
      connections: [
        {
          id: 'internal-wire',
          from: { componentId: 'led', terminal: 'cathode' },
          to: { componentId: 'battery', terminal: 'BAT+' },
          color: '#149447',
          vertices: [{ x: 860, y: 340 }],
        },
        {
          id: 'external-wire',
          from: { componentId: 'battery', terminal: 'BAT-' },
          to: { componentId: 'group-resistor', terminal: 'lead-2' },
          color: '#2c62c9',
          vertices: [{ x: 1020, y: 500 }],
        },
      ],
    };
    const { readDocument, readEditorDocument } = await openEditor(page, fixture);
    await page
      .getByRole('button', {
        name: '\u041f\u043e\u0434\u043e\u0433\u043d\u0430\u0442\u044c \u043f\u0440\u043e\u0435\u043a\u0442',
        exact: true,
      })
      .click();

    const clickBody = async (id: string, shift = false) => {
      let at: { x: number; y: number };
      try {
        at = await pointOnBody(page, id);
      } catch (error) {
        if (!shift) throw error;
        // Compact parts can be completely covered by their retained R2 terminal
        // hit targets. Shift-click the real terminal surface in that case; the
        // controller must arbitrate it as additive component selection while no
        // wire/reconnect interaction is active.
        const terminal = page
          .locator('[data-terminal-component-id="' + id + '"][data-terminal-id]')
          .first();
        await expect(terminal).toBeVisible();
        at = await locatorCenter(terminal);
      }
      if (shift) await page.keyboard.down('Shift');
      await page.mouse.click(at.x, at.y);
      if (shift) await page.keyboard.up('Shift');
    };
    const selectedIds = () =>
      page
        .locator('[data-testid="schematic-component"].workbench-component-selected')
        .evaluateAll((nodes) =>
          nodes.map((node) => (node as SVGElement).dataset['componentId']).sort(),
        );

    await clickBody('led');
    await clickBody('battery', true);
    await expect.poll(selectedIds).toEqual(['battery', 'led']);
    await expect(
      page.getByText('\u0412\u044b\u0431\u0440\u0430\u043d\u043e: 2', { exact: true }),
    ).toBeVisible();
    await expect(page.getByTestId('component-compact-properties')).toHaveCount(0);

    await clickBody('battery', true);
    await expect.poll(selectedIds).toEqual(['led']);
    await clickBody('battery', true);
    await expect.poll(selectedIds).toEqual(['battery', 'led']);

    const beforeMove = structuredClone(await readEditorDocument());
    const ledBefore = beforeMove.components.find((item) => item.id === 'led')!.position;
    const resistorBefore = beforeMove.components.find(
      (item) => item.id === 'group-resistor',
    )!.position;
    const batteryBefore = beforeMove.components.find((item) => item.id === 'battery')!.position;
    const grab = await pointOnBody(page, 'led');
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + 42, grab.y + 28, { steps: 12 });
    await frames(page);
    await page.mouse.up();
    await expect
      .poll(
        async () =>
          (await readEditorDocument()).components.find((item) => item.id === 'led')?.position,
      )
      .not.toEqual(ledBefore);
    const moved = structuredClone(await readEditorDocument());
    const ledMoved = moved.components.find((item) => item.id === 'led')!.position;
    const batteryMoved = moved.components.find((item) => item.id === 'battery')!.position;
    expect(batteryMoved.x - batteryBefore.x).toBeCloseTo(ledMoved.x - ledBefore.x, 3);
    expect(batteryMoved.y - batteryBefore.y).toBeCloseTo(ledMoved.y - ledBefore.y, 3);
    expect(moved.components.find((item) => item.id === 'group-resistor')!.position).toEqual(
      resistorBefore,
    );

    await page
      .getByRole('button', { name: /\u041e\u0442\u043c\u0435\u043d\u0438\u0442\u044c/ })
      .click();
    await expect
      .poll(
        async () =>
          (await readEditorDocument()).components.find((item) => item.id === 'led')?.position,
      )
      .toEqual(ledBefore);
    await expect
      .poll(
        async () =>
          (await readEditorDocument()).components.find((item) => item.id === 'battery')?.position,
      )
      .toEqual(batteryBefore);

    await clickBody('battery');
    const ledBox = await part(page, 'led').boundingBox();
    const resistorBox = await part(page, 'group-resistor').boundingBox();
    const stageBox = await page.locator('.workbench-stage').boundingBox();
    if (!ledBox || !resistorBox || !stageBox) throw new Error('Missing group selection bounds');
    const start = {
      x: Math.max(stageBox.x + 8, Math.min(ledBox.x, resistorBox.x) - 18),
      y: Math.max(stageBox.y + 8, Math.min(ledBox.y, resistorBox.y) - 18),
    };
    const end = {
      x: Math.min(
        stageBox.x + stageBox.width - 8,
        Math.max(ledBox.x + ledBox.width, resistorBox.x + resistorBox.width) + 18,
      ),
      y: Math.min(
        stageBox.y + stageBox.height - 8,
        Math.max(ledBox.y + ledBox.height, resistorBox.y + resistorBox.height) + 18,
      ),
    };
    await page.keyboard.down('Shift');
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 10 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await expect.poll(selectedIds).toEqual(['battery', 'group-resistor', 'led']);

    const session = await context.newCDPSession(page);
    const physicalKey = async (
      code: string,
      key: string,
      options: { ctrl?: boolean; shift?: boolean } = {},
    ) => {
      const virtualCodes: Record<string, number> = {
        KeyA: 65,
        KeyC: 67,
        KeyD: 68,
        KeyR: 82,
        KeyV: 86,
        KeyY: 89,
        KeyZ: 90,
        Delete: 46,
        Backspace: 8,
        Escape: 27,
        Space: 32,
      };
      const virtual = virtualCodes[code] ?? 0;
      const modifiers = (options.ctrl ? 2 : 0) | (options.shift ? 8 : 0);
      await session.send('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        code,
        key,
        modifiers,
        windowsVirtualKeyCode: virtual,
        nativeVirtualKeyCode: virtual,
      });
      await session.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        code,
        key,
        modifiers,
        windowsVirtualKeyCode: virtual,
        nativeVirtualKeyCode: virtual,
      });
    };

    await clickBody('led');
    await clickBody('battery', true);
    await expect.poll(selectedIds).toEqual(['battery', 'led']);
    const originalComponentCount = (await readEditorDocument()).components.length;
    const originalConnectionCount = (await readEditorDocument()).connections.length;
    expect(
      (await readEditorDocument()).connections.some(
        (wire) =>
          new Set([wire.from.componentId, wire.to.componentId]).size === 2 &&
          [wire.from.componentId, wire.to.componentId].includes('led') &&
          [wire.from.componentId, wire.to.componentId].includes('battery'),
      ),
    ).toBe(true);

    await physicalKey('KeyC', 'c', { ctrl: true });
    await physicalKey('KeyV', 'v', { ctrl: true });
    await expect
      .poll(async () => (await readEditorDocument()).components.length)
      .toBe(originalComponentCount + 2);
    await expect
      .poll(async () => (await readEditorDocument()).connections.length)
      .toBe(originalConnectionCount + 1);
    const firstPaste = structuredClone(await readEditorDocument());
    const pastedIds = firstPaste.components
      .map((item) => item.id)
      .filter((id) => !fixture.components.some((source) => source.id === id));
    expect(new Set(pastedIds).size).toBe(2);
    const copiedWire = firstPaste.connections.find(
      (wire) => !fixture.connections.some((source) => source.id === wire.id),
    );
    expect(copiedWire).toBeDefined();
    expect(copiedWire?.from.componentId).not.toBe('battery');
    expect(copiedWire?.to.componentId).not.toBe('battery');

    await physicalKey('KeyZ', 'z', { ctrl: true });
    await expect
      .poll(async () => (await readEditorDocument()).components.length)
      .toBe(originalComponentCount);
    await physicalKey('KeyZ', 'z', { ctrl: true, shift: true });
    await expect
      .poll(async () => (await readEditorDocument()).components.length)
      .toBe(originalComponentCount + 2);

    await page.screenshot({ path: 'reports/interactions/e5-e6-multiselect-copy-paste.png' });

    const expectedComponents = (await readEditorDocument()).components.length;
    const expectedConnections = (await readEditorDocument()).connections.length;
    const expectedDocument = await readEditorDocument();
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect.poll(() => readDocument().components.length).toBe(expectedComponents);
    expect(readDocument().connections).toEqual(expectedDocument.connections);
    await page.reload();
    await expect(page.getByTestId('schematic-component')).toHaveCount(expectedComponents);
    await expect(page.getByTestId('schematic-wire')).toHaveCount(expectedConnections);
  });

  test('E7/E8 physical-code edit commands remain layout-independent and protect text fields', async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const { readEditorDocument } = await openEditor(page, documentFixture());
    await page
      .getByRole('button', {
        name: '\u041f\u043e\u0434\u043e\u0433\u043d\u0430\u0442\u044c \u043f\u0440\u043e\u0435\u043a\u0442',
        exact: true,
      })
      .click();

    const session = await context.newCDPSession(page);
    const physicalKey = async (
      code: string,
      key: string,
      options: { ctrl?: boolean; shift?: boolean } = {},
    ) => {
      const virtualCodes: Record<string, number> = {
        KeyA: 65,
        KeyD: 68,
        KeyR: 82,
        KeyZ: 90,
        Delete: 46,
        Backspace: 8,
        Escape: 27,
      };
      const virtual = virtualCodes[code] ?? 0;
      const modifiers = (options.ctrl ? 2 : 0) | (options.shift ? 8 : 0);
      await session.send('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        code,
        key,
        modifiers,
        windowsVirtualKeyCode: virtual,
        nativeVirtualKeyCode: virtual,
      });
      await session.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        code,
        key,
        modifiers,
        windowsVirtualKeyCode: virtual,
        nativeVirtualKeyCode: virtual,
      });
    };

    const selectBattery = async () => {
      const point = await pointOnBody(page, 'battery');
      await page.mouse.click(point.x, point.y);
      await expect(part(page, 'battery')).toHaveClass(/workbench-component-selected/);
    };

    await selectBattery();
    const rotationBefore =
      (await readEditorDocument()).components.find((item) => item.id === 'battery')?.rotation ?? 0;
    await physicalKey('KeyR', '\u043a');
    await expect
      .poll(
        async () =>
          (await readEditorDocument()).components.find((item) => item.id === 'battery')?.rotation ??
          0,
      )
      .not.toBe(rotationBefore);
    await physicalKey('KeyZ', 'z', { ctrl: true });
    await expect
      .poll(
        async () =>
          (await readEditorDocument()).components.find((item) => item.id === 'battery')?.rotation ??
          0,
      )
      .toBe(rotationBefore);

    const countBeforeDelete = (await readEditorDocument()).components.length;
    await selectBattery();
    await physicalKey('Delete', 'Delete');
    await expect
      .poll(async () => (await readEditorDocument()).components.length)
      .toBe(countBeforeDelete - 1);
    await physicalKey('KeyZ', 'z', { ctrl: true });
    await expect
      .poll(async () => (await readEditorDocument()).components.length)
      .toBe(countBeforeDelete);

    await selectBattery();
    await physicalKey('Backspace', 'Backspace');
    await expect
      .poll(async () => (await readEditorDocument()).components.length)
      .toBe(countBeforeDelete - 1);
    await physicalKey('KeyZ', 'z', { ctrl: true });
    await expect
      .poll(async () => (await readEditorDocument()).components.length)
      .toBe(countBeforeDelete);

    await physicalKey('KeyA', 'a', { ctrl: true });
    const selectedComponentIds = () =>
      page
        .locator('[data-testid="schematic-component"].workbench-component-selected')
        .evaluateAll((nodes) =>
          [...new Set(nodes.map((node) => (node as SVGElement).dataset['componentId']))]
            .filter((id): id is string => Boolean(id))
            .sort(),
        );
    await expect
      .poll(selectedComponentIds)
      .toEqual((await readEditorDocument()).components.map((component) => component.id).sort());
    await physicalKey('Escape', 'Escape');
    await expect.poll(selectedComponentIds).toEqual([]);

    const title = page.getByRole('textbox', {
      name: '\u041d\u0430\u0437\u0432\u0430\u043d\u0438\u0435 \u043f\u0440\u043e\u0435\u043a\u0442\u0430',
      exact: true,
    });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await title.fill('ABC');
    await title.selectText();
    await page.keyboard.press('Control+c');
    await page.keyboard.press('End');
    await page.keyboard.press('Control+v');
    await expect(title).toHaveValue('ABCABC');
    const countBeforeTextKeys = (await readEditorDocument()).components.length;
    await physicalKey('KeyD', '\u0432', { ctrl: true });
    expect((await readEditorDocument()).components.length).toBe(countBeforeTextKeys);
    await page.keyboard.press('Backspace');
    await expect(title).toHaveValue('ABCAB');
    await page.keyboard.press('Space');
    await page.keyboard.type('X');
    await expect(title).toHaveValue('ABCAB X');
    expect((await readEditorDocument()).components.length).toBe(countBeforeTextKeys);
    await page.screenshot({ path: 'reports/interactions/e7-e8-shortcuts-editable.png' });
  });

  wireVideoTest(
    'E2 running simulation locks existing structure; only catalog pickup exits the mode',
    async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      let fixture = addComponentToDocument(
        documentFixture(),
        'button-tactile-6mm',
        { x: 1070, y: 420 },
        'runtime-button',
      ).document;
      fixture = addComponentToDocument(
        fixture,
        'switch-spdt',
        { x: 1030, y: 610 },
        'runtime-switch',
      ).document;
      fixture = addComponentToDocument(
        fixture,
        'potentiometer',
        { x: 790, y: 610 },
        'runtime-pot',
      ).document;
      fixture = {
        ...fixture,
        connections: [
          ...fixture.connections,
          {
            id: 'simulation-lock-wire',
            from: { componentId: 'battery', terminal: 'BAT+' },
            to: { componentId: 'led', terminal: 'cathode' },
            color: '#149447',
            vertices: [{ x: 820, y: 430 }],
          },
        ],
      };
      const { readEditorDocument } = await openEditor(page, fixture);
      await page.getByRole('button', { name: 'Подогнать проект', exact: true }).click();

      const wireHit = page.locator('[data-testid="wire-hit"][data-wire-id="simulation-lock-wire"]');
      const wirePoint = await pathScreenPoint(wireHit, 0.5);
      await page.mouse.click(wirePoint.x, wirePoint.y);
      const vertex = page.locator(
        '[data-testid="wire-vertex"][data-wire-id="simulation-lock-wire"]',
      );
      await expect(vertex).toHaveCount(1);
      const vertexPoint = await locatorCenter(vertex);

      await page.getByRole('button', { name: 'Начать моделирование' }).click();
      const runningSimulation = page.getByRole('button', { name: 'Остановить моделирование' });
      await expect(runningSimulation).toBeVisible();
      await expect(runningSimulation).toHaveAttribute('aria-pressed', 'true');
      await expect(runningSimulation).toHaveAttribute('data-simulation-status', 'running');
      await page.mouse.move(0, 0);
      await frames(page);
      const runningStyle = await runningSimulation.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          background: style.backgroundColor,
          color: style.color,
          fontWeight: style.fontWeight,
        };
      });
      expect(runningStyle.background).toBe('rgb(20, 84, 118)');
      expect(runningStyle.background).not.toBe('rgb(180, 35, 24)');
      expect(runningStyle.color).toBe('rgb(255, 255, 255)');
      expect(Number.parseInt(runningStyle.fontWeight, 10)).toBeGreaterThanOrEqual(700);
      await page.screenshot({ path: 'reports/interactions/d2-simulation-running.png' });

      const batteryPosition = async () => {
        const item = (await readEditorDocument()).components.find(
          (component) => component.id === 'battery',
        );
        if (!item) throw new Error('Battery disappeared');
        return { ...item.position };
      };
      const baseline = structuredClone(await readEditorDocument());

      const batteryPoint = await pointOnBody(page, 'battery');
      await page.mouse.click(batteryPoint.x, batteryPoint.y);
      await expect(part(page, 'battery')).toHaveClass(/workbench-component-selected/);
      await expect(runningSimulation).toBeVisible();
      // The next wire colour is a tool preference. It must not change any live connection.
      const picker = page.locator('.workbench-wire-color');
      await picker.locator('summary').click();
      await picker.getByRole('menuitemradio', { name: 'Цвет провода: Голубой' }).click();
      await expect(picker.locator('summary')).toHaveAttribute('aria-description', 'Голубой');
      await expect(page.locator('.workbench-wire-style')).toBeDisabled();
      expect(await readEditorDocument()).toEqual(baseline);

      const beforeDrag = await batteryPosition();
      await page.mouse.move(batteryPoint.x, batteryPoint.y);
      await page.mouse.down();
      await page.mouse.move(batteryPoint.x + 80, batteryPoint.y + 50, { steps: 6 });
      await page.mouse.up();
      expect(await batteryPosition()).toEqual(beforeDrag);
      await expect(runningSimulation).toBeVisible();

      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Shift+ArrowDown');
      await page.keyboard.press('Control+c');
      await page.keyboard.press('Control+v');
      await page.keyboard.press('Control+d');
      await page.keyboard.press('KeyR');
      await page.keyboard.press('Delete');
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+Shift+z');
      expect(await readEditorDocument()).toEqual(baseline);
      await expect(runningSimulation).toBeVisible();

      await page.mouse.move(vertexPoint.x, vertexPoint.y);
      await page.mouse.down();
      await page.mouse.move(vertexPoint.x + 70, vertexPoint.y + 40, { steps: 5 });
      await page.mouse.up();
      expect(await readEditorDocument()).toEqual(baseline);
      await expect(runningSimulation).toBeVisible();

      const source = wireTerminal(page, 'battery', 'BAT+');
      const sourcePoint = await locatorCenter(source);
      await page.mouse.click(sourcePoint.x, sourcePoint.y);
      await expect(page.locator('.workbench-wire-preview')).toHaveCount(0);
      expect(await readEditorDocument()).toEqual(baseline);
      await expect(runningSimulation).toBeVisible();

      const buttonPoint = await pointOnBody(page, 'runtime-button');
      await page.mouse.move(buttonPoint.x, buttonPoint.y);
      await page.mouse.down();
      await expect(part(page, 'runtime-button')).toHaveClass(/workbench-component-actuator-active/);
      await expect(runningSimulation).toBeVisible();
      await page.mouse.up();

      const switchActuator = part(page, 'runtime-switch').getByTestId('spdt-actuator');
      await switchActuator.click();
      await expect(part(page, 'runtime-switch')).toHaveClass(/workbench-component-actuator-active/);
      await expect(runningSimulation).toBeVisible();

      const potPoint = await pointOnBody(page, 'runtime-pot');
      await page.mouse.click(potPoint.x, potPoint.y);
      await page.getByRole('button', { name: /Техническое состояние Потенциометр/ }).click();
      const slider = page.getByRole('slider', { name: 'Положение движка' });
      await expect(slider).toBeVisible();
      await slider.press('Home');
      await slider.press('End');
      await expect(runningSimulation).toBeVisible();
      expect(await readEditorDocument()).toEqual(baseline);

      const card = page.locator('.workbench-catalog-card[data-family-id="resistor"]');
      await card.scrollIntoViewIfNeeded();
      const cardPoint = await locatorCenter(card);
      const stage = await page.locator('.workbench-stage').boundingBox();
      if (!stage) throw new Error('Missing stage for catalog placement');
      const drop = { x: stage.x + stage.width * 0.55, y: stage.y + stage.height * 0.42 };
      const beforeCount = (await readEditorDocument()).components.length;
      await page.mouse.move(cardPoint.x, cardPoint.y);
      await page.mouse.down();
      await page.mouse.move(cardPoint.x - 10, cardPoint.y - 12, { steps: 2 });
      await expect(page.getByRole('button', { name: 'Начать моделирование' })).toBeVisible();
      await expect(page.getByTestId('catalog-placement-preview')).toHaveCount(1);
      await page.mouse.move(drop.x, drop.y, { steps: 10 });
      await page.mouse.up();
      await expect
        .poll(async () => (await readEditorDocument()).components.length)
        .toBe(beforeCount + 1);

      await page.getByRole('button', { name: 'Начать моделирование' }).click();
      await expect(page.getByRole('button', { name: 'Остановить моделирование' })).toBeVisible();
      await page.getByRole('button', { name: 'Остановить моделирование' }).click();
      await expect(page.getByRole('button', { name: 'Начать моделирование' })).toBeVisible();

      const unlockedPoint = await pointOnBody(page, 'battery');
      const unlockedBefore = await batteryPosition();
      await page.mouse.move(unlockedPoint.x, unlockedPoint.y);
      await page.mouse.down();
      await page.mouse.move(unlockedPoint.x + 55, unlockedPoint.y + 30, { steps: 6 });
      await page.mouse.up();
      await expect.poll(batteryPosition).not.toEqual(unlockedBefore);
    },
  );
});

for (const zoom of [1, 2, 4] as const) {
  wireVideoTest(
    'E3 full-stage H/V guide keeps constant screen treatment at zoom ' + zoom + 'x',
    async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      const fixture = documentFixture();
      const battery = fixture.components.find((component) => component.id === 'battery');
      if (!battery) throw new Error('Missing battery for guide acceptance');
      const sourceWorld = terminalPositionInDocument(fixture, battery, 'BAT+');
      if (!sourceWorld) throw new Error('Missing BAT+ world point for guide acceptance');
      fixture.viewport = {
        x: sourceWorld.x - 800 / zoom,
        y: sourceWorld.y - 490 / zoom,
        zoom,
      };
      await openEditor(page, fixture);
      const source = wireTerminal(page, 'battery', 'BAT+');
      const sourcePoint = await locatorCenter(source);
      await page.mouse.click(sourcePoint.x, sourcePoint.y);
      await expect(page.locator('.workbench-wire-preview')).toHaveCount(1);

      const stageBox = await page.locator('.workbench-stage').boundingBox();
      if (!stageBox) throw new Error('Missing guide stage bounds');
      const horizontalRoomRight = stageBox.x + stageBox.width - 30 - sourcePoint.x;
      const horizontalRoomLeft = sourcePoint.x - (stageBox.x + 30);
      const horizontalDirection = horizontalRoomRight >= horizontalRoomLeft ? 1 : -1;
      const horizontalDistance = Math.max(
        30,
        Math.min(90, horizontalDirection > 0 ? horizontalRoomRight : horizontalRoomLeft),
      );
      const horizontalTarget = {
        x: sourcePoint.x + horizontalDistance * horizontalDirection,
        y: sourcePoint.y + 2,
      };
      await page.mouse.move(horizontalTarget.x, horizontalTarget.y);
      await frames(page);
      const horizontal = page.getByTestId('wire-alignment-guide');
      await expect(horizontal).toHaveCount(1);
      await expect(horizontal).toHaveAttribute('data-guide-axis', 'horizontal');
      await expect(horizontal).toHaveAttribute('vector-effect', 'non-scaling-stroke');
      const hBox = await horizontal.boundingBox();
      if (!hBox) throw new Error('Missing guide bounds');
      expect(hBox.width).toBeGreaterThanOrEqual(stageBox.width - 3);
      const strokeWidth = await horizontal.evaluate((node) => getComputedStyle(node).strokeWidth);
      expect(Number.parseFloat(strokeWidth)).toBeCloseTo(1, 1);
      await page.screenshot({
        path: 'reports/interactions/e3-guide-horizontal-' + zoom + 'x.png',
      });

      await page.keyboard.press('Escape');
      await expect(page.getByTestId('wire-alignment-guide')).toHaveCount(0);
      await page.mouse.click(sourcePoint.x, sourcePoint.y);
      await expect(page.locator('.workbench-wire-preview')).toHaveCount(1);
      const verticalRoomDown = stageBox.y + stageBox.height - 30 - sourcePoint.y;
      const verticalRoomUp = sourcePoint.y - (stageBox.y + 30);
      const verticalDirection = verticalRoomDown >= verticalRoomUp ? 1 : -1;
      const verticalDistance = Math.max(
        30,
        Math.min(90, verticalDirection > 0 ? verticalRoomDown : verticalRoomUp),
      );
      const verticalTarget = {
        x: sourcePoint.x + 2,
        y: sourcePoint.y + verticalDistance * verticalDirection,
      };
      await page.mouse.move(verticalTarget.x, verticalTarget.y);
      await frames(page);
      const vertical = page.getByTestId('wire-alignment-guide');
      await expect(vertical).toHaveCount(1);
      await expect(vertical).toHaveAttribute('data-guide-axis', 'vertical');
      const vBox = await vertical.boundingBox();
      if (!vBox) throw new Error('Missing vertical guide bounds');
      expect(vBox.height).toBeGreaterThanOrEqual(stageBox.height - 3);
      await page.keyboard.down('Alt');
      await page.mouse.move(verticalTarget.x, verticalTarget.y);
      await frames(page);
      await expect(page.getByTestId('wire-alignment-guide')).toHaveCount(0);
      await page.keyboard.up('Alt');
      await page.keyboard.press('Escape');
    },
  );
}

for (const [width, height] of [
  [320, 568],
  [390, 844],
  [430, 932],
  [768, 1024],
  [568, 320],
  [844, 390],
  [932, 430],
  [1024, 768],
] as const) {
  touchVideoTest(
    `R3 native matrix ${width}x${height}: place, move, both wire gestures, Undo/Redo and panel`,
    async ({ page, context }) => {
      await page.setViewportSize({ width, height });
      const fixture = documentFixture();
      fixture.components = fixture.components
        .filter((item) => item.id !== 'board' && item.id !== 'uno')
        .map((item) =>
          item.id === 'led'
            ? { ...item, rotation: 45, stateProperties: { ...item.stateProperties, mirrorX: true } }
            : item,
        );
      const { errors, readEditorDocument } = await openEditor(page, fixture);
      const session = await context.newCDPSession(page);
      const send = (
        type: 'touchStart' | 'touchMove' | 'touchEnd',
        touchPoints: { id: number; x: number; y: number }[],
      ) => session.send('Input.dispatchTouchEvent', { type, touchPoints });
      const tap = async (locator: Locator) => {
        if (await locator.evaluate((element) => element instanceof SVGElement)) {
          // Dense terminal hit circles overlap by design. Send real screen input
          // and verify the resolver's recorded terminal identity below, not DOM order.
          const point = await locatorCenter(locator);
          await page.touchscreen.tap(point.x, point.y);
        } else {
          await locator.tap();
        }
      };
      const gesture = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
        await send('touchStart', [{ id: 1, ...from }]);
        for (let step = 1; step <= 8; step++)
          await send('touchMove', [
            {
              id: 1,
              x: from.x + ((to.x - from.x) * step) / 8,
              y: from.y + ((to.y - from.y) * step) / 8,
            },
          ]);
        await send('touchEnd', []);
      };
      const card = page.getByRole('button', { name: 'Резистор', exact: true });
      await card.scrollIntoViewIfNeeded();
      const start = await locatorCenter(card);
      const stage = await page.locator('.workbench-stage').boundingBox();
      if (!stage) throw new Error('Missing built stage');
      const drop = { x: stage.x + stage.width * 0.6, y: stage.y + stage.height * 0.5 };
      await send('touchStart', [{ id: 1, ...start }]);
      await send('touchMove', [{ id: 1, x: start.x, y: start.y - 14 }]);
      const preview = page.getByTestId('catalog-placement-preview');
      await expect(preview).toHaveCount(1);
      for (let step = 1; step <= 8; step++)
        await send('touchMove', [
          {
            id: 1,
            x: start.x + ((drop.x - start.x) * step) / 8,
            y: start.y - 14 + ((drop.y - start.y + 14) * step) / 8,
          },
        ]);
      await frames(page);
      const previewCenter = await locatorCenter(preview);
      expect(Math.hypot(previewCenter.x - drop.x, previewCenter.y - drop.y)).toBeLessThanOrEqual(1);
      await send('touchEnd', []);
      await expect(page.getByTestId('schematic-component')).toHaveCount(3);
      await expect(preview).toHaveCount(0);
      await tap(page.getByRole('button', { name: 'Подогнать проект', exact: true }));
      const resistor = page.locator(
        '[data-testid="schematic-component"][data-component-type="resistor-axial"]',
      );
      const resistorId = await resistor.getAttribute('data-component-id');
      if (!resistorId) throw new Error('Missing placed resistor identity');
      const grab = await pointOnBody(page, resistorId);
      const oldX = await resistor.getAttribute('data-x');
      const beforeTap = await readEditorDocument();
      const stageBefore = await page.locator('.workbench-canvas').getAttribute('viewBox');
      await gesture(grab, { x: grab.x + 4, y: grab.y + 3 });
      await frames(page);
      expect(await readEditorDocument()).toEqual(beforeTap);
      await expect(page.locator('.workbench-canvas')).toHaveAttribute('viewBox', stageBefore!);
      await gesture(grab, { x: grab.x + 18, y: grab.y + 20 });
      await expect(resistor).not.toHaveAttribute('data-x', oldX!);
      const movedX = await resistor.getAttribute('data-x');
      if (!movedX || movedX === oldX) throw new Error('Touch drag did not move the resistor body');
      await tap(page.getByRole('button', { name: 'Подогнать проект', exact: true }));
      const clearPoint = await page.locator('.workbench-stage').evaluate((stage) => {
        const box = stage.getBoundingClientRect();
        const componentBoxes = [
          ...document.querySelectorAll<SVGGraphicsElement>(
            '[data-testid="schematic-component"] .workbench-part',
          ),
        ].map((element) => element.getBoundingClientRect());
        // Chromium can retarget taps near an interactive edge to the nearest button.
        const tools = stage.querySelector('.workbench-stage-controls')?.getBoundingClientRect();
        for (const fy of [0.08, 0.18, 0.32, 0.5, 0.68, 0.82, 0.92]) {
          for (const fx of [0.08, 0.18, 0.32, 0.5, 0.68, 0.82, 0.92]) {
            const point = { x: box.left + box.width * fx, y: box.top + box.height * fy };
            const insideComponentBox = componentBoxes.some(
              (part) =>
                point.x >= part.left &&
                point.x <= part.right &&
                point.y >= part.top &&
                point.y <= part.bottom,
            );
            if (
              insideComponentBox ||
              (tools && point.x < tools.right + 24 && point.y < tools.bottom + 24)
            )
              continue;
            const topmost = document.elementFromPoint(point.x, point.y);
            if (topmost?.classList.contains('workbench-grid-hit')) return point;
          }
        }
        throw new Error('No exposed empty-canvas point is available after fit');
      });
      await page.touchscreen.tap(clearPoint.x, clearPoint.y);
      await expect(page.getByTestId('component-compact-properties')).toHaveCount(0);
      // Verify that the exposed terminals still receive native gestures after deselection.
      await frames(page);
      const source = wireTerminal(page, 'battery', 'BAT+');
      const target = wireTerminal(page, 'led', 'cathode');
      for (const terminal of [source, target]) {
        await expect
          .poll(() =>
            terminal.evaluate((node) => {
              const box = node.getBoundingClientRect();
              return (
                document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === node
              );
            }),
          )
          .toBe(true);
      }
      await gesture(await locatorCenter(source), await locatorCenter(target));
      await expect(page.getByTestId('schematic-wire')).toHaveCount(1);
      await expect(page.locator('.workbench-wire-preview')).toHaveCount(0);
      const undo = page.getByRole('button', { name: 'Отменить (Ctrl+Z)', exact: true });
      const redo = page.getByRole('button', {
        name: 'Повторить (Ctrl+Shift+Z)',
        exact: true,
      });
      await setEditToolsOpen(page, true, true);
      await expect(undo).toBeEnabled();
      if (width === 390 && height === 844) {
        const box = await undo.boundingBox();
        if (!box) throw new Error('Undo button is not visible');
        const centre = { id: 1, x: box.x + box.width / 2, y: box.y + box.height / 2 };
        const beforeCancelled = structuredClone(await readEditorDocument());
        const writesBeforeCancelled = await page.evaluate(
          () => (window as unknown as { draftWrites: number }).draftWrites,
        );
        // A swipe is not a command, even when the pointer returns to its start.
        await send('touchStart', [centre]);
        await send('touchMove', [{ ...centre, x: centre.x + 12 }]);
        await send('touchMove', [centre]);
        await send('touchEnd', []);
        // Implicit capture delivers a near-edge release to the original button;
        // release outside its rectangle still must not activate Undo.
        const edge = { id: 1, x: box.x + 1, y: centre.y };
        await send('touchStart', [edge]);
        await send('touchMove', [{ ...edge, x: box.x - 2 }]);
        await send('touchEnd', []);
        await send('touchStart', [centre]);
        await session.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
        // A second contact cancels the command gesture rather than turning the
        // first finger's later release into an unsolicited Undo.
        await send('touchStart', [centre]);
        await send('touchStart', [centre, { id: 2, x: centre.x + 44, y: centre.y }]);
        await send('touchEnd', []);
        await frames(page);
        expect(await readEditorDocument()).toEqual(beforeCancelled);
        expect(
          await page.evaluate(() => (window as unknown as { draftWrites: number }).draftWrites),
        ).toBe(writesBeforeCancelled);
        await expect(page.getByTestId('schematic-wire')).toHaveCount(1);
      }
      await undo.tap();
      await expect(page.getByTestId('schematic-wire')).toHaveCount(0);
      await expect(resistor).toHaveAttribute('data-x', movedX);
      expect((await readEditorDocument()).connections).toHaveLength(0);
      await expect(redo).toBeEnabled();
      await redo.tap();
      await expect(page.getByTestId('schematic-wire')).toHaveCount(1);
      await expect(resistor).toHaveAttribute('data-x', movedX);
      await undo.tap();
      await setEditToolsOpen(page, false, true);
      await expect(page.getByTestId('schematic-wire')).toHaveCount(0);
      if (width === 390 && height === 844) {
        await page.evaluate(() => {
          const probe = window as unknown as { batTapClicks: number };
          probe.batTapClicks = 0;
          window.addEventListener(
            'click',
            (event) => {
              if (
                event.target instanceof Element &&
                event.target.closest(
                  '[data-terminal-component-id="battery"][data-terminal-id="BAT+"]',
                )
              )
                probe.batTapClicks += 1;
            },
            { capture: true },
          );
        });
      }
      await tap(source);
      if (width === 390 && height === 844) {
        // The synthesized click follows touchend in a later browser task.
        // Keep the first terminal pending after that actual click has arrived.
        await expect
          .poll(async () =>
            page.evaluate(() => (window as unknown as { batTapClicks: number }).batTapClicks),
          )
          .toBe(1);
        await frames(page);
      }
      await expect(page.locator('.workbench-wire-preview')).toHaveCount(1);
      await tap(target);
      await expect(page.getByTestId('schematic-wire')).toHaveCount(1);
      await expect
        .poll(async () =>
          (await readEditorDocument()).connections.map((wire) => ({
            from: wire.from,
            to: wire.to,
          })),
        )
        .toEqual([
          {
            from: { componentId: 'battery', terminal: 'BAT+' },
            to: { componentId: 'led', terminal: 'cathode' },
          },
        ]);
      await setEditToolsOpen(page, true, true);
      await undo.tap();
      await expect(page.getByTestId('schematic-wire')).toHaveCount(0);
      await expect(resistor).toHaveAttribute('data-x', movedX);
      await redo.tap();
      await setEditToolsOpen(page, false, true);
      await expect(page.getByTestId('schematic-wire')).toHaveCount(1);
      await expect(resistor).toHaveAttribute('data-x', movedX);
      await expect
        .poll(async () =>
          (await readEditorDocument()).connections.map((wire) => ({
            from: wire.from,
            to: wire.to,
          })),
        )
        .toEqual([
          {
            from: { componentId: 'battery', terminal: 'BAT+' },
            to: { componentId: 'led', terminal: 'cathode' },
          },
        ]);
      const panel = page.locator('.workbench-inspector.wire-selected');
      const box = await panel.boundingBox();
      const zoom = await page.locator('.workbench-stage-controls').boundingBox();
      if (!box || !zoom) throw new Error('Missing panel or zoom controls');
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      expect(
        box.x >= zoom.x + zoom.width ||
          box.y >= zoom.y + zoom.height ||
          box.x + box.width <= zoom.x ||
          box.y + box.height <= zoom.y,
      ).toBe(true);
      await page.screenshot({ path: `reports/interactions/native-${width}x${height}.png` });
      expect(errors).toEqual([]);
    },
  );
}

touchVideoTest(
  'R3 cancellation: second finger, pointercancel, capture loss and blur leave no draft',
  async ({ page, context }) => {
    const { errors } = await openEditor(page);
    const card = page.getByRole('button', { name: 'Резистор', exact: true });
    await card.scrollIntoViewIfNeeded();
    const session = await context.newCDPSession(page);
    const send = (
      type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel',
      touchPoints: { id: number; x: number; y: number }[],
    ) => session.send('Input.dispatchTouchEvent', { type, touchPoints });
    for (const mode of ['second-finger', 'pointercancel', 'capture-loss', 'blur'] as const) {
      const start = await locatorCenter(card);
      const moving = { x: start.x, y: start.y - 24 };
      const writes = await page.evaluate(
        () => (window as unknown as { draftWrites: number }).draftWrites,
      );
      await card.evaluate((element) => {
        element.addEventListener(
          'pointerdown',
          (event) => {
            (element as HTMLElement).dataset['testPointerId'] = String(
              (event as PointerEvent).pointerId,
            );
          },
          { once: true },
        );
      });
      await send('touchStart', [{ id: 1, ...start }]);
      await send('touchMove', [{ id: 1, ...moving }]);
      await expect(page.getByTestId('catalog-placement-preview')).toHaveCount(1);
      if (mode === 'second-finger')
        await send('touchStart', [
          { id: 1, ...moving },
          { id: 2, x: 185, y: 300 },
        ]);
      else if (mode === 'pointercancel') await send('touchCancel', []);
      else if (mode === 'capture-loss')
        await card.evaluate((element) => {
          const owner = element.closest('article');
          const id = Number((element as HTMLElement).dataset['testPointerId']);
          if (!owner?.hasPointerCapture(id)) throw new Error('Card does not own actual capture');
          owner.releasePointerCapture(id);
        });
      else await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      if (mode === 'capture-loss')
        await send('touchMove', [{ id: 1, x: moving.x, y: moving.y - 1 }]);
      await expect(page.getByTestId('catalog-placement-preview')).toHaveCount(0);
      if (mode !== 'pointercancel') await send('touchEnd', []);
      await expect(page.getByTestId('schematic-component')).toHaveCount(4);
      expect(
        await page.evaluate(() => (window as unknown as { draftWrites: number }).draftWrites),
      ).toBe(writes);
    }
    expect(errors).toEqual([]);
  },
);

test.describe('owner D3-D6 acceptance', () => {
  test('D3 arrow nudge moves one component and a group with one undoable step per keypress', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const { readEditorDocument } = await openEditor(page, documentFixture());
    await page
      .getByRole('button', {
        name: '\u041f\u043e\u0434\u043e\u0433\u043d\u0430\u0442\u044c \u043f\u0440\u043e\u0435\u043a\u0442',
        exact: true,
      })
      .click();

    const selectBody = async (id: string, shift = false) => {
      const at = await pointOnBody(page, id);
      if (shift) await page.keyboard.down('Shift');
      await page.mouse.click(at.x, at.y);
      if (shift) await page.keyboard.up('Shift');
    };
    const position = async (id: string) => {
      const found = (await readEditorDocument()).components.find(
        (component) => component.id === id,
      );
      if (!found) throw new Error('Missing component ' + id);
      return { ...found.position };
    };

    await selectBody('battery');
    const batteryStart = await position('battery');
    // Drag the selected part under its own panel. Only the panel may move aside.
    const inspector = page.locator('.workbench-inspector.component-selected');
    const panel = await inspector.boundingBox();
    if (!panel) throw new Error('Inspector missing');
    const canvas = page.locator('.workbench-canvas');
    const beforeDrag = await canvas.getAttribute('viewBox');
    const body = await pointOnBody(page, 'battery');
    const drop = { x: panel.x + panel.width / 2, y: panel.y + panel.height / 2 };
    await page.mouse.move(body.x, body.y);
    await page.mouse.down();
    await page.mouse.move(drop.x, drop.y, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => position('battery')).not.toEqual(batteryStart);
    await expect(inspector).toBeVisible();
    await expect
      .poll(() =>
        inspector.evaluate((element, p) => {
          const area = element.getBoundingClientRect();
          return p.x < area.left || p.x > area.right || p.y < area.top || p.y > area.bottom;
        }, drop),
      )
      .toBe(true);
    expect(await canvas.getAttribute('viewBox')).toBe(beforeDrag);
    await page.keyboard.press('Control+z');
    await expect.poll(() => position('battery')).toEqual(batteryStart);
    await page.keyboard.press('ArrowRight');
    await expect
      .poll(async () => position('battery'))
      .toEqual({
        x: batteryStart.x + 5,
        y: batteryStart.y,
      });
    await page.keyboard.press('Shift+ArrowDown');
    await expect
      .poll(async () => position('battery'))
      .toEqual({
        x: batteryStart.x + 5,
        y: batteryStart.y + 20,
      });

    await page.keyboard.press('Control+z');
    await expect
      .poll(async () => position('battery'))
      .toEqual({
        x: batteryStart.x + 5,
        y: batteryStart.y,
      });
    await page.keyboard.press('Control+z');
    await expect.poll(async () => position('battery')).toEqual(batteryStart);
    await page.keyboard.press('Control+Shift+z');
    await page.keyboard.press('Control+Shift+z');
    await expect
      .poll(async () => position('battery'))
      .toEqual({
        x: batteryStart.x + 5,
        y: batteryStart.y + 20,
      });

    await selectBody('battery');
    await selectBody('led', true);
    const batteryGroupStart = await position('battery');
    const ledGroupStart = await position('led');
    await page.keyboard.press('ArrowLeft');
    await expect
      .poll(async () => position('battery'))
      .toEqual({
        x: batteryGroupStart.x - 5,
        y: batteryGroupStart.y,
      });
    await expect
      .poll(async () => position('led'))
      .toEqual({
        x: ledGroupStart.x - 5,
        y: ledGroupStart.y,
      });
    await page.keyboard.press('Control+z');
    await expect.poll(async () => position('battery')).toEqual(batteryGroupStart);
    await expect.poll(async () => position('led')).toEqual(ledGroupStart);

    const title = page.getByRole('textbox', {
      name: '\u041d\u0430\u0437\u0432\u0430\u043d\u0438\u0435 \u043f\u0440\u043e\u0435\u043a\u0442\u0430',
      exact: true,
    });
    await title.fill('Arrow field');
    const beforeEditableArrow = await position('battery');
    await page.keyboard.press('ArrowLeft');
    await frames(page);
    expect(await position('battery')).toEqual(beforeEditableArrow);
    await page.keyboard.press('ArrowRight');
    await frames(page);
    expect(await position('battery')).toEqual(beforeEditableArrow);

    await page.screenshot({ path: 'reports/interactions/d3-keyboard-nudge.png' });
  });

  test('D4 empty desktop ignores legacy local zoom, then normal persistence resumes', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    const empty: SchematicDocument = {
      schemaVersion: 4,
      components: [],
      connections: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      simulation: { running: false, maxIterations: 24 },
    };

    await page.addInitScript(
      ({ id }) => {
        const marker = 'asa-electronics-d4-legacy-zoom-seeded';
        if (sessionStorage.getItem(marker)) return;
        localStorage.setItem(
          'asa-electronics-viewport:' + id,
          JSON.stringify({ x: 0, y: 0, zoom: 1 }),
        );
        sessionStorage.setItem(marker, '1');
      },
      { id: ID },
    );

    const { readDocument } = await openEditor(page, empty);
    await expect(page.getByLabel('Масштаб 125 процентов')).toBeVisible();

    const card = page.locator('.workbench-catalog-card[data-family-id="battery-holder-aa"]');
    await card.scrollIntoViewIfNeeded();
    const cardPoint = await locatorCenter(card);
    const stage = await page.locator('.workbench-stage').boundingBox();
    if (!stage) throw new Error('Missing desktop stage');
    const drop = { x: stage.x + stage.width * 0.48, y: stage.y + stage.height * 0.5 };
    await page.mouse.move(cardPoint.x, cardPoint.y);
    await page.mouse.down();
    await page.mouse.move(drop.x, drop.y, { steps: 12 });
    await page.mouse.up();
    await expect(page.getByTestId('schematic-component')).toHaveCount(1);
    await expect(page.getByLabel('Масштаб 125 процентов')).toBeVisible();
    await page.screenshot({ path: 'reports/interactions/d4-initial-zoom-after.png' });

    await page.getByRole('button', { name: 'Увеличить масштаб', exact: true }).click();
    await expect(page.getByLabel('Масштаб 148 процентов')).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect.poll(() => readDocument().components.length).toBe(1);
    await page.reload();
    await expect(page.getByLabel('Масштаб 148 процентов')).toBeVisible();
    await expect(page.getByTestId('schematic-component')).toHaveCount(
      readDocument().components.length,
    );

    await page.evaluate(
      ({ id }) => {
        localStorage.setItem(
          'asa-electronics-viewport:' + id,
          JSON.stringify({ x: 0, y: 0, zoom: 1 }),
        );
      },
      { id: ID },
    );
    const mobilePage = await page.context().newPage();
    try {
      await mobilePage.setViewportSize({ width: 390, height: 844 });
      await openEditor(mobilePage, empty);
      const zoom = mobilePage.getByLabel('Масштаб 100 процентов');
      await expect(zoom).toHaveText('100%');
      await expect(zoom).toBeHidden();
      await expect(mobilePage.locator('.workbench-stage-controls button').first()).toBeVisible();
    } finally {
      await mobilePage.close();
    }
  });

  test('D5 mobile component shelf opens by default with vertical edge handle and opt-in search', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openEditor(page, documentFixture());

    const library = page.locator('.workbench-library');
    const handle = page.locator('.workbench-library-collapse');
    const handlePath = handle.locator('svg path');
    const category = page.getByRole('combobox', { name: 'Категория компонентов' });
    const searchToggle = page.getByRole('button', { name: 'Поиск компонентов' });
    const searchInput = page.getByPlaceholder('Поиск');

    await expect(library).not.toHaveClass(/collapsed/);
    await expect(handle).toHaveAttribute('aria-label', 'Свернуть библиотеку');
    await expect(handlePath).toHaveAttribute('d', 'm10 6 6 6-6 6');
    await expect(category).toHaveValue('all');
    await expect(searchToggle).toBeVisible();
    await expect(searchInput).toBeHidden();

    const handleBox = await handle.boundingBox();
    if (!handleBox) throw new Error('Missing compact mobile library handle');
    expect(handleBox.width).toBeLessThanOrEqual(40);
    expect(handleBox.height).toBeLessThanOrEqual(32);
    const openBox = await library.boundingBox();
    if (!openBox) throw new Error('Missing open mobile library');
    expect(openBox.height).toBeLessThanOrEqual(170);
    await expectAlignedCatalogCards(page);
    // A compact host can narrow the same mobile library to 192px.
    const narrow = await page.addStyleTag({
      content: '.workbench-library { width: 192px !important; }',
    });
    try {
      await expect(library).toHaveCSS('width', '192px');
      const firstThree = await library.locator('.workbench-catalog-add').evaluateAll((buttons) =>
        buttons.slice(0, 3).map((button) => {
          button.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
          const box = button.getBoundingClientRect();
          return button.contains(
            document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
          );
        }),
      );
      expect(firstThree).toEqual([true, true, true]);
    } finally {
      await narrow.evaluate((style) => style.remove());
      await library.locator('.workbench-catalog-grid').evaluate((grid) => grid.scrollTo(0, 0));
    }
    await category.selectOption('sensors');
    const sensors = library.locator('[data-family-id="ultrasonic-sensor"]');
    await expect(sensors).toHaveCount(2);
    await expect(sensors.nth(0)).toHaveAttribute('data-selected-variant', 'ultrasonic-sensor');
    await expect(sensors.nth(1)).toHaveAttribute('data-selected-variant', 'ultrasonic-hc-sr04');
    await category.selectOption('all');
    const openRotation = await handle.locator('svg').evaluate((element) => {
      const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
      return { a: Math.round(matrix.a), b: Math.round(matrix.b) };
    });
    expect(openRotation).toEqual({ a: 0, b: 1 });
    await page.screenshot({ path: 'reports/interactions/d5-mobile-panel-open.png' });

    await handle.click();
    await expect(library).toHaveClass(/collapsed/);
    await expect(handle).toHaveAttribute('aria-label', 'Открыть библиотеку');
    await expect(handlePath).toHaveAttribute('d', 'm14 6-6 6 6 6');
    const closedRotation = await handle.locator('svg').evaluate((element) => {
      const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
      return { a: Math.round(matrix.a), b: Math.round(matrix.b) };
    });
    expect(closedRotation).toEqual({ a: 0, b: 1 });

    await handle.click();
    await expect(library).not.toHaveClass(/collapsed/);
    await expect(category).toHaveValue('all');

    await searchToggle.click();
    await expect(searchInput).toBeVisible();
    await expect(searchInput).toBeFocused();
    await searchInput.fill('светодиод');
    await expect(page.getByRole('button', { name: 'Светодиод', exact: true })).toBeVisible();
  });

  test('mobile selected component inspector stays compact and fully operable', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openEditor(page, documentFixture());

    const library = page.locator('.workbench-library');
    await expect(library).not.toHaveClass(/collapsed/);
    await page.locator('.workbench-library-collapse').click();
    await expect(library).toHaveClass(/collapsed/);

    const placement = async () => {
      await frames(page);
      return {
        canvas: await page.locator('.workbench-canvas').boundingBox(),
        viewBox: await page.locator('.workbench-canvas').getAttribute('viewBox'),
        pin: await wireTerminal(page, 'battery', 'BAT+').boundingBox(),
      };
    };
    const position = await placement();
    const selectedPoint = await pointOnBody(page, 'battery');
    await page.mouse.click(selectedPoint.x, selectedPoint.y);

    const panel = page.locator('.workbench-inspector:not(.wire-selected)');
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute('aria-label', 'Параметры выделения');
    const disclosure = panel.locator('.workbench-properties-disclosure');
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    await disclosure.click();
    await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    await expect(panel.getByTestId('component-compact-properties')).toBeVisible();
    expect(await placement()).toEqual(position);
    const readings = panel.getByRole('button', { name: /Техническое состояние/ });
    const help = panel.getByRole('button', { name: /Справка о компоненте/ });
    await readings.click();
    await expect(readings).toHaveAttribute('aria-expanded', 'true');
    expect(await placement()).toEqual(position);
    await help.click();
    await expect(readings).toHaveAttribute('aria-expanded', 'false');
    await expect(panel.getByRole('region', { name: 'Справка' })).toBeVisible();
    expect(await placement()).toEqual(position);
    await help.click();
    expect(await placement()).toEqual(position);

    const panelBox = await panel.boundingBox();
    const stageBox = await page.locator('.workbench-stage').boundingBox();
    const headingBox = await panel.locator('.workbench-inspector-heading').boundingBox();
    const nameInput = panel.getByRole('textbox').first();
    const inputBox = await nameInput.boundingBox();
    if (!panelBox || !stageBox || !headingBox || !inputBox) {
      throw new Error('Missing mobile component inspector geometry');
    }

    expect(await panel.evaluate((element) => getComputedStyle(element).transitionDuration)).toBe(
      '0s',
    );
    expect(panelBox.width).toBeLessThanOrEqual(340);
    expect(panelBox.x).toBeGreaterThanOrEqual(0);
    expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(390);
    expect(panelBox.height).toBeLessThanOrEqual(844 * 0.42);
    expect(panelBox.y - stageBox.y).toBeGreaterThanOrEqual(stageBox.height / 2);
    expect(headingBox.height).toBeLessThanOrEqual(46);
    expect(inputBox.height).toBeLessThanOrEqual(36);

    await expect(panel.getByRole('button', { name: /Техническое состояние/ })).toBeVisible();
    await expect(panel.getByRole('button', { name: /Справка о компоненте/ })).toBeVisible();
    await expect(nameInput).toBeVisible();

    const horizontalOverflow = await panel
      .locator('input, select, button')
      .evaluateAll(visibleControlOverflow);
    expect(horizontalOverflow).toBe(false);

    await page.screenshot({ path: 'reports/interactions/mobile-component-inspector-compact.png' });

    await nameInput.focus();
    await page.keyboard.press('Escape');
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    await expect(nameInput).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);

    await test.step('landscape search remains clickable next to expanded component properties', async () => {
      await page.setViewportSize({ width: 844, height: 390 });
      const handle = page.locator('.workbench-library-collapse');
      if ((await handle.getAttribute('aria-expanded')) === 'true') await handle.click();
      await expect(handle).toHaveAttribute('aria-expanded', 'false');
      const battery = await pointOnBody(page, 'battery');
      await page.mouse.click(battery.x, battery.y);
      await expect(disclosure).toBeVisible();
      if ((await disclosure.getAttribute('aria-expanded')) === 'false') await disclosure.click();
      await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
      await handle.click();
      await page.getByRole('button', { name: 'Поиск компонентов', exact: true }).click();
      const search = page.getByRole('textbox', { name: 'Поиск компонентов', exact: true });
      // The collapse button used to cover the text caret in landscape only.
      await search.click({ position: { x: 12, y: 14 } });
      await expect(search).toBeFocused();
      await expect(handle).toHaveAttribute('aria-expanded', 'true');
      await page.getByRole('button', { name: 'Переключить на список' }).click();
      await expect(page.locator('.workbench-catalog-grid')).toHaveAttribute(
        'data-library-view',
        'list',
      );
    });
  });

  test('D6 component shelf opens on All and search/categories remain functional', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openEditor(page, documentFixture());

    const category = page.getByRole('combobox', { name: 'Категория компонентов' });
    await expect(category).toHaveValue('all');
    const cards = page.locator('.workbench-catalog-card');
    const allCount = await cards.count();
    expect(allCount).toBeGreaterThan(10);
    await expectAlignedCatalogCards(page);

    const types = () =>
      cards.evaluateAll((items) => items.map((item) => item.getAttribute('data-selected-variant')));
    await category.selectOption('prototyping');
    await expect(cards).toHaveCount(3);
    expect(await types()).toEqual(['breadboard-small', 'breadboard-medium', 'breadboard-large']);
    const boards = await cards.evaluateAll((items) =>
      items.map((item) => item.getBoundingClientRect()),
    );
    expect(new Set(boards.map((box) => box.top)).size).toBe(1);
    expect(boards[0]!.right).toBeLessThan(boards[1]!.left);
    expect(boards[1]!.right).toBeLessThan(boards[2]!.left);
    await category.selectOption('semiconductors');
    expect(await types()).toEqual(
      expect.arrayContaining([
        'transistor-npn',
        'transistor-pnp',
        'transistor-fet',
        'diode-do35',
        'diode-do41',
      ]),
    );
    await category.selectOption('basic');
    await expect(category).toHaveValue('basic');
    const basicCount = await cards.count();
    expect(basicCount).toBeGreaterThan(0);
    expect(basicCount).toBeLessThanOrEqual(allCount);

    await category.selectOption('power');
    await expect(category).toHaveValue('power');
    expect(await cards.count()).toBeGreaterThan(0);

    const toggle = page.getByRole('button', { name: 'Поиск компонентов', exact: true });
    const search = page.getByRole('textbox', { name: 'Поиск компонентов', exact: true });
    await expect(search).toBeHidden();
    await toggle.click();
    await expect(search).toBeFocused();
    await search.fill('резистор');
    await expect(page.getByRole('button', { name: 'Резистор', exact: true })).toBeVisible();
    expect(await cards.count()).toBeGreaterThan(0);
    await search.fill('HC SR04');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toHaveAttribute('data-family-id', 'ultrasonic-sensor');
    await expect(cards.first()).toHaveAttribute('data-selected-variant', 'ultrasonic-hc-sr04');
    const parts = page.getByTestId('schematic-component');
    const before = await parts.count();
    const start = await locatorCenter(cards.first());
    const drop = await locatorCenter(page.locator('.workbench-stage'));
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(drop.x, drop.y, { steps: 10 });
    await page.mouse.up();
    await expect(parts).toHaveCount(before + 1);
    await expect(parts.last()).toHaveAttribute('data-component-type', 'ultrasonic-hc-sr04');
    await page.keyboard.press('Control+z');
    await expect(parts).toHaveCount(before);
    await expect(search).toHaveValue('HC SR04');
    await search.press('Escape');
    await expect(toggle).toBeFocused();
    await expect(category).toHaveValue('power');
    await category.selectOption('all');
    await expect(cards).toHaveCount(allCount);
    await page.getByRole('button', { name: 'Переключить на список' }).click();
    await expect(cards.first().locator('small')).toBeVisible();
    const row = cards.first();
    await expect
      .poll(() =>
        row.evaluate((card) => {
          const description = card.querySelector('small')!.getBoundingClientRect();
          const bounds = card.getBoundingClientRect();
          return description.top >= bounds.top && description.bottom <= bounds.bottom;
        }),
      )
      .toBe(true);
    await page.getByRole('button', { name: 'Переключить на сетку' }).click();
    await expect(cards.first().locator('small')).toHaveCount(0);
    await page.screenshot({ path: 'reports/interactions/d6-all-components-default.png' });
  });
});

// Unlike openEditor above, these journeys use the real isolated API and server draft.
// The fixed centre of the battery holder's opaque owner-image body is used; no
// alpha-pixel/DOM-target search chooses a point that happens to pass the product.
test.describe('ELECTRONICS-E03 native field boundary real API', () => {
  test.use({ hasTouch: true });
  let pool: ReturnType<typeof e2eAdminPool>;
  let authCookies: import('@playwright/test').Cookie[];
  test.beforeAll(async ({ browser, baseURL }, info) => {
    pool = e2eAdminPool();
    const bootstrap = await browser.newContext({ baseURL });
    try {
      const loginPage = await bootstrap.newPage();
      const actor = await seedTeacher(pool, `field-auth-${info.workerIndex}`);
      await loginWithOrganization(loginPage, actor);
      authCookies = await bootstrap.cookies();
    } finally {
      await bootstrap.close();
    }
  });
  test.afterAll(async () => pool.end());

  for (const width of [1440, 1024, 390, 320]) {
    for (const [boundary, x, y] of [
      ['left', -5_000, 0],
      ['right', 6_000, 0],
      ['top', 0, -4_000],
      ['bottom', 0, 5_000],
      ['top-left', -5_000, -4_000],
      ['top-right', 6_000, -4_000],
      ['bottom-left', -5_000, 5_000],
      ['bottom-right', 6_000, 5_000],
    ] as const) {
      test(`${width} ${boundary}: native opaque grab, whole save and cookies-only reopen`, async ({
        page,
        browser,
      }, info) => {
        await isolateOptionalMaxSdk(page.context());
        await page.context().addCookies(authCookies);
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto('/#/home');
        await page.setViewportSize({ width, height: 900 });
        const origin = new URL(page.url()).origin;
        const created = await page.context().request.post('/api/projects', {
          headers: { origin, 'idempotency-key': crypto.randomUUID() },
          data: { scope: 'personal', classroomId: null, module: 'electronics', title: 'E03 field' },
        });
        expect(created.status()).toBe(201);
        const { project } = (await created.json()) as { project: { id: string } };
        const server = async (target: Page) => {
          const response = await target.context().request.get(`/api/projects/${project.id}`);
          expect(response.status()).toBe(200);
          return (await response.json()) as {
            draft: { document: SchematicDocument; revision: number };
          };
        };
        let fixture: SchematicDocument = {
          schemaVersion: 4,
          components: [],
          connections: [],
          viewport: { x: x - 800, y: y - 490, zoom: 1 },
          simulation: { running: false, maxIterations: 24 },
        };
        for (const [type, id, dx, dy] of [
          ['resistor-axial', 'field-resistor', 0, 0],
          ['battery-holder-aa-2', 'field-source', -130, 140],
          ['led-5mm', 'field-led', 140, 140],
          ['arduino-uno', 'field-uno', -130, -200],
        ] as const)
          fixture = addComponentToDocument(fixture, type, { x: x + dx, y: y + dy }, id).document;
        const sketch =
          'void setup() { pinMode(13, OUTPUT); }\nvoid loop() { digitalWrite(13, HIGH); delay(250); digitalWrite(13, LOW); delay(250); }';
        fixture = {
          ...fixture,
          components: fixture.components.map((component) =>
            component.id === 'field-uno'
              ? {
                  ...component,
                  stateProperties: {
                    ...component.stateProperties,
                    arduinoCodeMode: 'text',
                    arduinoSource: sketch,
                    arduinoSerialOpen: false,
                    arduinoBaudRate: 9600,
                  },
                }
              : component.id === 'field-resistor'
                ? { ...component, value: 220 }
                : component,
          ),
          connections: [
            {
              id: 'field-positive',
              from: { componentId: 'field-source', terminal: 'BAT+' },
              to: { componentId: 'field-resistor', terminal: 'lead-1' },
              color: '#e3212b',
              vertices: [{ x: x - 70, y: y - 70 }],
            },
            {
              id: 'field-load',
              from: { componentId: 'field-resistor', terminal: 'lead-2' },
              to: { componentId: 'field-led', terminal: 'anode' },
              color: '#149447',
              vertices: [],
            },
            {
              id: 'field-return',
              from: { componentId: 'field-led', terminal: 'cathode' },
              to: { componentId: 'field-source', terminal: 'BAT-' },
              color: '#2a3035',
              vertices: [{ x, y: y + 260 }],
            },
          ],
        };
        const initial = await server(page);
        const seeded = await page.context().request.put(`/api/projects/${project.id}/draft`, {
          headers: { origin },
          data: {
            document: fixture,
            baseRevision: initial.draft.revision,
            mutationId: crypto.randomUUID(),
          },
        });
        expect(seeded.status()).toBe(200);
        const baseline = await server(page);
        expect(baseline.draft.document).toEqual(fixture);
        const session = await page.context().request.get('/api/auth/me');
        expect(session.status()).toBe(200);
        const identity = (await session.json()) as { user: { id: string } };
        const draftKey = `asa-project-local-draft:user:account:${encodeURIComponent(identity.user.id)}:${encodeURIComponent(project.id)}`;
        const local = async (target: Page): Promise<SchematicDocument | null> =>
          target.evaluate((key) => {
            const raw = localStorage.getItem(key);
            return raw === null ? null : (JSON.parse(raw).document as SchematicDocument);
          }, draftKey);
        const observeInput = async (target: Page) => {
          const install = () => {
            if (Array.isArray((window as unknown as { fieldEvents?: unknown[] }).fieldEvents))
              return;
            const events: unknown[] = [];
            (window as unknown as { fieldEvents: unknown[] }).fieldEvents = events;
            for (const type of [
              'pointerdown',
              'pointermove',
              'pointerup',
              'gotpointercapture',
              'lostpointercapture',
              'pointercancel',
              'click',
            ])
              window.addEventListener(
                type,
                (event) => {
                  const pointer = event as PointerEvent;
                  const node = event.target instanceof Element ? event.target : null;
                  if (!node?.closest('.workbench-canvas')) return;
                  events.push({
                    type,
                    trusted: event.isTrusted,
                    atMs: performance.now(),
                    x: pointer.clientX,
                    y: pointer.clientY,
                    button: pointer.button,
                    buttons: pointer.buttons,
                    pointerId: pointer.pointerId,
                    pointerType: pointer.pointerType,
                    shift: pointer.shiftKey,
                    target: node.localName,
                    targetClass: node.getAttribute('class'),
                    path: event.composedPath().flatMap((item) =>
                      item instanceof Element
                        ? [
                            {
                              tag: item.localName,
                              class: item.getAttribute('class'),
                              componentId: item.getAttribute('data-component-id'),
                              testId: item.getAttribute('data-testid'),
                              pointerEvents: getComputedStyle(item).pointerEvents,
                            },
                          ]
                        : [],
                    ),
                    viewBox: node.closest('svg.workbench-canvas')?.getAttribute('viewBox'),
                  });
                },
                true,
              );
          };
          await target.addInitScript(install);
          // Hash navigation may retain this document; addInitScript alone then
          // never runs. Install the same read-only observer in the current one.
          await target.evaluate(install);
        };
        const receipts: unknown[] = [];
        const requests: unknown[] = [];
        page.on('request', (request) => {
          if (
            request.method() === 'PUT' &&
            new URL(request.url()).pathname === `/api/projects/${project.id}/draft`
          )
            requests.push(request.postDataJSON());
        });
        const capture = async (target: Page, phase: string, extra: unknown = null) => {
          const observed = await target.evaluate(() => ({
            viewBox: document.querySelector('.workbench-canvas')?.getAttribute('viewBox'),
            components: Array.from(
              document.querySelectorAll('[data-testid="schematic-component"]'),
            ).map((element) => ({
              id: element.getAttribute('data-component-id'),
              x: element.getAttribute('data-x'),
              y: element.getAttribute('data-y'),
              mask: element.getAttribute('data-hit-mask-status'),
              selected: element.classList.contains('workbench-component-selected'),
            })),
            events: (window as unknown as { fieldEvents: unknown[] }).fieldEvents,
            documentUrl: location.href,
            pageWidth: document.documentElement.scrollWidth,
            viewportWidth: innerWidth,
          }));
          receipts.push({ phase, extra, observed, local: await local(target) });
          const rawPath = info.outputPath('field-boundary.json');
          writeFileSync(
            rawPath,
            JSON.stringify({ width, boundary, fixture, baseline, requests, receipts }, null, 2),
          );
          await target.screenshot({ path: info.outputPath(`${phase}.png`), fullPage: true });
        };
        const grabbedId = 'field-source';
        const grabbedAsset = catalogEntry('battery-holder-aa-2')!.asset;
        const bodyPoint = async (target: Page) =>
          part(target, grabbedId)
            .locator('.workbench-part')
            .evaluate(async (element, asset) => {
              const body = element.querySelector<SVGRectElement>('.workbench-component-body-hit')!;
              const matrix = (element as SVGGraphicsElement).getScreenCTM();
              if (!matrix) throw new Error('Battery holder has no real screen CTM');
              const local = { x: body.width.baseVal.value / 2, y: body.height.baseVal.value / 2 };
              const point = new DOMPoint(local.x, local.y).matrixTransform(matrix);
              const hit = document.elementFromPoint(point.x, point.y);
              const stageMatrix = document
                .querySelector<SVGSVGElement>('.workbench-canvas')!
                .getScreenCTM()!;
              // A single fixed sample independently records this known body's
              // opacity. It does not search alpha pixels or change any DOM target.
              const image = new Image();
              image.src = asset;
              await image.decode();
              const canvas = document.createElement('canvas');
              canvas.width = image.naturalWidth;
              canvas.height = image.naturalHeight;
              const context = canvas.getContext('2d')!;
              context.drawImage(image, 0, 0, canvas.width, canvas.height);
              return {
                x: point.x,
                y: point.y,
                local,
                matrix: [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f],
                stageScale: stageMatrix.a,
                opaqueCentreAlpha: context.getImageData(
                  Math.floor(canvas.width / 2),
                  Math.floor(canvas.height / 2),
                  1,
                  1,
                ).data[3],
                assetSize: { width: canvas.width, height: canvas.height },
                target: hit?.localName,
                targetClass: hit?.getAttribute('class'),
                targetAncestry: (() => {
                  const ancestors = [];
                  for (let node = hit; node; node = node.parentElement)
                    ancestors.push({
                      tag: node.localName,
                      class: node.getAttribute('class'),
                      componentId: node.getAttribute('data-component-id'),
                      testId: node.getAttribute('data-testid'),
                      path: node.getAttribute('d'),
                      pointerEvents: getComputedStyle(node).pointerEvents,
                    });
                  return ancestors;
                })(),
                world: new DOMPoint(point.x, point.y)
                  .matrixTransform(stageMatrix.inverse())
                  .toJSON(),
              };
            }, grabbedAsset);
        const requireReady = async (target: Page) => {
          await expect(part(target, grabbedId)).toHaveAttribute('data-hit-mask-status', 'ready');
          await expect(target.getByTestId('schematic-component')).toHaveCount(4);
        };
        const drag = async (target: Page, phase: string, touch = false) => {
          const before = {
            x: Number(await part(target, grabbedId).getAttribute('data-x')),
            y: Number(await part(target, grabbedId).getAttribute('data-y')),
          };
          const point = await bodyPoint(target);
          const viewBox = await target.locator('.workbench-canvas').getAttribute('viewBox');
          await capture(target, `${phase}-before`, { before, point, viewBox, touch });
          // These checks prove that the opaque body is reachable through the
          // *actual* native SVG root, rather than through a terminal/wire/panel.
          expect(point.target).toBe('svg');
          expect(point.targetClass).toContain('workbench-canvas');
          expect(point.opaqueCentreAlpha).toBeGreaterThan(0);
          const eventStart = await target.evaluate(
            () => (window as unknown as { fieldEvents: unknown[] }).fieldEvents.length,
          );
          if (touch) {
            const cdp = await target.context().newCDPSession(target);
            try {
              await cdp.send('Input.dispatchTouchEvent', {
                type: 'touchStart',
                touchPoints: [{ x: point.x, y: point.y, id: 1 }],
              });
              await cdp.send('Input.dispatchTouchEvent', {
                type: 'touchMove',
                touchPoints: [{ x: point.x + 24, y: point.y + 18, id: 1 }],
              });
              await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            } finally {
              await cdp.detach();
            }
          } else {
            await target.mouse.move(point.x, point.y);
            await target.mouse.down();
            await target.mouse.move(point.x + 24, point.y + 18, { steps: 6 });
            await target.mouse.up();
          }
          await frames(target);
          const events = await target.evaluate(
            (offset) =>
              (
                window as unknown as {
                  fieldEvents: {
                    type: string;
                    trusted: boolean;
                    pointerType: string;
                    target: string;
                    targetClass: string | null;
                  }[];
                }
              ).fieldEvents.slice(offset),
            eventStart,
          );
          await capture(target, `${phase}-after`, { before, point, viewBox, touch, events });
          expect(events.length).toBeGreaterThan(0);
          expect(events.every((event) => event.trusted)).toBe(true);
          const down = events.findIndex((event) => event.type === 'pointerdown');
          const up = events.findIndex((event) => event.type === 'pointerup');
          expect(down).toBeGreaterThanOrEqual(0);
          expect(up).toBeGreaterThan(down);
          expect(events.slice(down + 1, up).some((event) => event.type === 'pointermove')).toBe(
            true,
          );
          expect(events[down].pointerType).toBe(touch ? 'touch' : 'mouse');
          expect(events[down].target).toBe('svg');
          expect(events[down].targetClass).toContain('workbench-canvas');
          await expect(part(target, grabbedId)).not.toHaveAttribute('data-x', String(before.x));
          await expect(target.locator('.workbench-canvas')).toHaveAttribute('viewBox', viewBox!);
          const expected = {
            x: before.x + Math.round((24 / point.stageScale) * 1000) / 1000,
            y: before.y + Math.round((18 / point.stageScale) * 1000) / 1000,
          };
          expect(Number(await part(target, grabbedId).getAttribute('data-x'))).toBeCloseTo(
            expected.x,
            4,
          );
          expect(Number(await part(target, grabbedId).getAttribute('data-y'))).toBeCloseTo(
            expected.y,
            4,
          );
          return expected;
        };
        await observeInput(page);
        await page.goto(`/#/home/${project.id}`);
        await requireReady(page);
        try {
          await page.getByRole('button', { name: 'Подогнать проект', exact: true }).click();
          const stage = await page.locator('.workbench-canvas').boundingBox();
          if (!stage) throw new Error('Stage is absent');
          const pan = { x: stage.x + stage.width * 0.25, y: stage.y + stage.height * 0.15 };
          const initialViewBox = await page.locator('.workbench-canvas').getAttribute('viewBox');
          await page.mouse.move(pan.x, pan.y);
          await page.mouse.down({ button: 'middle' });
          await page.mouse.move(pan.x + 12, pan.y + 8, { steps: 3 });
          await page.mouse.up({ button: 'middle' });
          await expect(page.locator('.workbench-canvas')).not.toHaveAttribute(
            'viewBox',
            initialViewBox!,
          );
          expect(((await local(page)) ?? fixture).components).toEqual(fixture.components);
          const zoomIn = page.getByRole('button', {
            name: 'Увеличить масштаб',
            exact: true,
            includeHidden: true,
          });
          const scale = () =>
            page
              .locator('.workbench-canvas')
              .evaluate((canvas) => (canvas as SVGSVGElement).getScreenCTM()!.a);
          const scaleBefore = await scale();
          const zoomFactor = 1.18;
          if (width <= 390) {
            await expect(zoomIn).toBeHidden();
            const centerX = stage.x + stage.width / 2;
            const centerY = stage.y + stage.height / 2;
            const halfSpan = 40;
            const touchPoints = (span: number) => [
              { id: 1, x: centerX - span, y: centerY },
              { id: 2, x: centerX + span, y: centerY },
            ];
            const cdp = await page.context().newCDPSession(page);
            try {
              await cdp.send('Input.dispatchTouchEvent', {
                type: 'touchStart',
                touchPoints: touchPoints(halfSpan),
              });
              await cdp.send('Input.dispatchTouchEvent', {
                type: 'touchMove',
                touchPoints: touchPoints(halfSpan * zoomFactor),
              });
              await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            } finally {
              await cdp.detach();
            }
          } else {
            await zoomIn.click();
          }
          await expect.poll(async () => (await scale()) / scaleBefore).toBeCloseTo(zoomFactor, 2);
          // The resistor legitimately has a native painted path. Keep Shift/
          // right-button controls on it, separate from the owner-image probe.
          const point = await part(page, 'field-resistor')
            .locator('.workbench-part')
            .evaluate((element) => {
              const body = element.querySelector<SVGRectElement>('.workbench-component-body-hit')!;
              const matrix = (element as SVGGraphicsElement).getScreenCTM()!;
              const point = new DOMPoint(
                body.width.baseVal.value / 2,
                body.height.baseVal.value / 2,
              ).matrixTransform(matrix);
              return { x: point.x, y: point.y };
            });
          await page.keyboard.down('Shift');
          await page.mouse.click(point.x, point.y);
          await page.keyboard.up('Shift');
          await expect(part(page, 'field-resistor')).toHaveClass(/workbench-component-selected/);
          expect(((await local(page)) ?? fixture).components).toEqual(fixture.components);
          await page.mouse.click(point.x, point.y, { button: 'right' });
          expect(((await local(page)) ?? fixture).components).toEqual(fixture.components);
          await page.keyboard.press('Escape');
          await expect(
            page.locator('[data-testid="schematic-component"].workbench-component-selected'),
          ).toHaveCount(0);
          expect((await local(page)) ?? fixture).toEqual(fixture);
          const moved = await drag(page, 'closed-panel-mouse');
          const expected = await local(page);
          expect(expected).not.toBeNull();
          expect(expected).toEqual({
            ...fixture,
            components: fixture.components.map((component) =>
              component.id === grabbedId
                ? { ...component, position: moved, holeBindings: {} }
                : component,
            ),
          });
          expect(expected!.connections).toEqual(fixture.connections);
          const response = page.waitForResponse(
            (reply) =>
              new URL(reply.url()).pathname === `/api/projects/${project.id}/draft` &&
              reply.request().method() === 'PUT',
          );
          await page.getByRole('button', { name: 'Сохранить проект', exact: true }).click();
          expect((await response).status()).toBe(200);
          const confirmed = await server(page);
          expect(confirmed.draft.revision).toBeGreaterThan(baseline.draft.revision);
          expect(confirmed.draft.document).toEqual(expected);
          await capture(page, 'saved', confirmed);
          const profile = await browser.newContext({
            baseURL: origin,
            viewport: { width, height: 900 },
            hasTouch: true,
          });
          try {
            await isolateOptionalMaxSdk(profile);
            await profile.addCookies(await page.context().cookies());
            const reopened = await profile.newPage();
            await observeInput(reopened);
            await reopened.goto(`/#/home/${project.id}`);
            await requireReady(reopened);
            expect(await local(reopened)).toBeNull();
            expect((await server(reopened)).draft.document).toEqual(confirmed.draft.document);
            for (const component of expected!.components) {
              await expect(part(reopened, component.id)).toHaveAttribute(
                'data-x',
                String(component.position.x),
              );
              await expect(part(reopened, component.id)).toHaveAttribute(
                'data-y',
                String(component.position.y),
              );
            }
            await reopened
              .getByRole('button', { name: 'Открыть редактор кода', exact: true })
              .click();
            await expect(reopened.getByLabel('Код Arduino C++', { exact: true })).toHaveValue(
              sketch,
            );
            await reopened.getByRole('button', { name: 'Подогнать проект', exact: true }).click();
            const movedAgain = await drag(reopened, 'open-panel-reopened', width <= 390);
            const final = await local(reopened);
            expect(final).toEqual({
              ...confirmed.draft.document,
              components: confirmed.draft.document.components.map((component) =>
                component.id === grabbedId ? { ...component, position: movedAgain } : component,
              ),
            });
            expect(final!.connections).toEqual(fixture.connections);
            expect(final!.components.find((component) => component.id === 'field-uno')).toEqual(
              fixture.components.find((component) => component.id === 'field-uno'),
            );
            await capture(reopened, 'complete', { confirmed, final });
          } finally {
            await profile.close();
          }
        } finally {
          await capture(page, 'initial-context-final');
          await info.attach('field-boundary', {
            path: info.outputPath('field-boundary.json'),
            contentType: 'application/json',
          });
        }
      });
    }
  }
});

test.describe('E07 saved legacy wire segments with the real API', () => {
  let legacyAdmin: ReturnType<typeof e2eAdminPool>;

  test.beforeAll(() => {
    legacyAdmin = e2eAdminPool();
  });
  test.afterAll(async () => {
    await legacyAdmin.end();
  });

  for (const input of ['mouse', 'touch'] as const) {
    test.describe(input, () => {
      test.use({ hasTouch: input === 'touch', viewport: { width: 1440, height: 1000 } });

      test('visible middle and last segments survive drag, Undo/Redo and save/reopen', async ({
        page,
        browser,
      }, testInfo) => {
        // Register before login: hash navigation does not create a new document.
        await page.addInitScript(() => {
          const events: unknown[] = [];
          Reflect.set(window, '__legacyWireInput538', events);
          for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'])
            document.addEventListener(
              type,
              (event) => {
                const pointer = event as PointerEvent;
                const target = event.target instanceof Element ? event.target : null;
                if (events.length === 128) events.shift();
                events.push({
                  type,
                  trusted: event.isTrusted,
                  pointerType: pointer.pointerType,
                  x: pointer.clientX,
                  y: pointer.clientY,
                  atMs: performance.now(),
                  targetClass: target?.getAttribute('class'),
                  wireId: target?.closest('[data-wire-id]')?.getAttribute('data-wire-id') ?? null,
                });
              },
              true,
            );
        });
        const account = await seedTeacher(legacyAdmin, `e07-${input}-${testInfo.workerIndex}`);
        await loginWithOrganization(page, account);
        const origin = new URL(page.url()).origin;
        const sessionResponse = await page.context().request.get('/api/auth/me', {
          headers: { origin },
        });
        expect(sessionResponse.status()).toBe(200);
        const session = (await sessionResponse.json()) as {
          authenticated: boolean;
          user: { id: string };
          account: { id: string };
        };
        expect(session.authenticated).toBe(true);
        expect(session.user?.id).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
        );
        expect(session.account?.id).toBe(session.user.id);
        const userId = session.user.id;
        const created = await page.context().request.post('/api/projects', {
          headers: { origin, 'idempotency-key': `legacy-wire-${crypto.randomUUID()}` },
          data: {
            scope: 'personal',
            classroomId: null,
            module: 'electronics',
            title: 'E07 legacy wire',
          },
        });
        expect(created.status()).toBe(201);
        const projectId = ((await created.json()) as { project: { id: string } }).project.id;
        let fixture: SchematicDocument = {
          schemaVersion: 4,
          components: [],
          connections: [],
          viewport: { x: 0, y: 0, zoom: 1 },
          simulation: { running: false, maxIterations: 24 },
        };
        fixture = addComponentToDocument(
          fixture,
          'battery-holder-aa-2',
          { x: 450, y: 300 },
          'source',
        ).document;
        fixture = addComponentToDocument(
          fixture,
          'resistor-axial',
          { x: 1000, y: 600 },
          'resistor',
        ).document;
        fixture = {
          ...fixture,
          connections: [
            {
              id: 'saved-legacy-wire',
              from: { componentId: 'source', terminal: 'BAT+' },
              to: { componentId: 'resistor', terminal: 'lead-1' },
              color: '#149447',
            },
          ],
        };
        type SavedDraft = { document: SchematicDocument; revision: number; updatedAt: string };
        const getDraft = async (target: Page): Promise<SavedDraft> => {
          const response = await target
            .context()
            .request.get(`/api/projects/${projectId}`, { headers: { origin } });
          expect(response.status()).toBe(200);
          return ((await response.json()) as { draft: SavedDraft }).draft;
        };
        const empty = await getDraft(page);
        const seeded = await page.context().request.put(`/api/projects/${projectId}/draft`, {
          headers: { origin },
          data: {
            document: fixture,
            baseRevision: empty.revision,
            mutationId: crypto.randomUUID(),
          },
        });
        expect(seeded.status()).toBe(200);
        const initial = await getDraft(page);
        expect(initial.document).toEqual(fixture);
        expect(initial.document.connections[0]).not.toHaveProperty('vertices');
        const netlist = buildNetlist(initial.document);
        const puts: unknown[] = [];
        page.on('request', (request) => {
          if (
            request.method() === 'PUT' &&
            new URL(request.url()).pathname === `/api/projects/${projectId}/draft`
          )
            puts.push(request.postDataJSON());
        });
        await page.goto(`/#/home/${projectId}`, { waitUntil: 'domcontentloaded' });
        await expect(page.locator('.workbench-stage')).toBeVisible();
        expect(
          await page.evaluate(() => Array.isArray(Reflect.get(window, '__legacyWireInput538'))),
          'The native-input observer must be installed before the first wire gesture',
        ).toBe(true);
        const output = testInfo.outputPath('electronics-legacy-wire-538');
        mkdirSync(output, { recursive: true });
        const phases: unknown[] = [];
        const localDocument = (target = page) =>
          target.evaluate(
            ({ projectId, userId }) => {
              const raw = localStorage.getItem(
                `asa-project-local-draft:user:account:${encodeURIComponent(userId)}:${encodeURIComponent(projectId)}`,
              );
              if (raw === null) return null;
              const record = JSON.parse(raw) as Record<string, unknown>;
              if (
                typeof record !== 'object' ||
                record === null ||
                Array.isArray(record) ||
                record['schemaVersion'] !== 3 ||
                record['identityKind'] !== 'account' ||
                record['userId'] !== userId ||
                record['projectId'] !== projectId ||
                record['moduleKey'] !== 'electronics' ||
                !Number.isSafeInteger(record['baseRevision']) ||
                typeof record['updatedAt'] !== 'string' ||
                typeof record['document'] !== 'object' ||
                record['document'] === null ||
                Array.isArray(record['document'])
              ) {
                throw new Error('E07 read an invalid attributed Electronics draft');
              }
              return record['document'] as SchematicDocument;
            },
            { projectId, userId },
          );
        const segments = (target = page) =>
          target.locator('[data-testid="wire-segment"][data-wire-id="saved-legacy-wire"]');
        const record = async (phase: string, target = page, server: SavedDraft | null = null) => {
          const local = await localDocument(target);
          phases.push({
            phase,
            localDocument: local,
            server,
            segments: await segments(target).evaluateAll((nodes) =>
              nodes.map((node) => ({
                index: node.getAttribute('data-wire-segment-index'),
                d: node.getAttribute('d'),
              })),
            ),
            vertices: await target.getByTestId('wire-vertex').evaluateAll((nodes) =>
              nodes.map((node) => ({
                x: Number(node.getAttribute('cx')),
                y: Number(node.getAttribute('cy')),
              })),
            ),
            inputObserverScope:
              target === page ? 'native-gesture-page' : 'fresh-context-without-input-observer',
            inputObserverInstalled: await target.evaluate(() =>
              Array.isArray(Reflect.get(window, '__legacyWireInput538')),
            ),
            input: await target.evaluate(() => Reflect.get(window, '__legacyWireInput538') ?? null),
            puts: structuredClone(puts),
          });
          writeFileSync(
            resolve(output, 'journey.json'),
            JSON.stringify(
              { input, projectId, originalOwnerDocumentAvailable: false, initial, phases },
              null,
              2,
            ) + '\n',
          );
          await target.screenshot({ path: resolve(output, `${phase}.png`) });
          return local;
        };
        await record('initial', page, initial);
        await expect(segments()).toHaveCount(3);
        await expect(page.getByTestId('wire-vertex')).toHaveCount(0);
        const nativeTouch = input === 'touch' ? await page.context().newCDPSession(page) : null;
        const drag = async (segmentIndex: number) => {
          // Grab the geometric midpoint of the visible segment, without searching
          // for a convenient pixel or sending events directly to a DOM element.
          const geometry = await segments()
            .nth(segmentIndex)
            .evaluate((element) => {
              const path = element as SVGPathElement;
              const matrix = path.getScreenCTM();
              if (!matrix) throw new Error('Saved wire has no screen transform');
              const start = path.getPointAtLength(0);
              const end = path.getPointAtLength(path.getTotalLength());
              const middle = path
                .getPointAtLength(path.getTotalLength() / 2)
                .matrixTransform(matrix);
              const horizontal = Math.abs(end.x - start.x) >= Math.abs(end.y - start.y);
              const drop = {
                x: middle.x + (horizontal ? 0 : 35),
                y: middle.y + (horizontal ? 35 : 0),
              };
              const worldStart = middle.matrixTransform(matrix.inverse());
              const worldEnd = new DOMPoint(drop.x, drop.y).matrixTransform(matrix.inverse());
              return {
                start: { x: start.x, y: start.y },
                end: { x: end.x, y: end.y },
                middle: { x: middle.x, y: middle.y },
                drop,
                delta: { x: worldEnd.x - worldStart.x, y: worldEnd.y - worldStart.y },
              };
            });
          const { middle, drop } = geometry;
          if (nativeTouch) {
            await nativeTouch.send('Input.dispatchTouchEvent', {
              type: 'touchStart',
              touchPoints: [{ id: 1, ...middle }],
            });
            for (let step = 1; step <= 5; step++)
              await nativeTouch.send('Input.dispatchTouchEvent', {
                type: 'touchMove',
                touchPoints: [
                  {
                    id: 1,
                    x: middle.x + ((drop.x - middle.x) * step) / 5,
                    y: middle.y + ((drop.y - middle.y) * step) / 5,
                  },
                ],
              });
            await nativeTouch.send('Input.dispatchTouchEvent', {
              type: 'touchEnd',
              touchPoints: [],
            });
          } else {
            await page.mouse.move(middle.x, middle.y);
            await page.mouse.down();
            await page.mouse.move(drop.x, drop.y, { steps: 5 });
            await page.mouse.up();
          }
          return geometry;
        };
        try {
          const middle = await drag(1);
          const afterMiddle = await record('middle-drag');
          const middleVertices = [middle.start, middle.end].map((point) => ({
            x: Math.round(point.x + middle.delta.x),
            y: Math.round(point.y + middle.delta.y),
          }));
          const middleDocument: SchematicDocument = {
            ...initial.document,
            connections: [{ ...initial.document.connections[0]!, vertices: middleVertices }],
          };
          expect(afterMiddle).toEqual(middleDocument);
          expect(buildNetlist(afterMiddle!)).toEqual(netlist);
          await expect(page.getByTestId('wire-vertex')).toHaveCount(2);
          await page.getByRole('button', { name: /Отменить/ }).click();
          const undone = await record('undo');
          expect(undone).toEqual(initial.document);
          await expect(segments()).toHaveCount(3);
          await expect(page.getByTestId('wire-vertex')).toHaveCount(0);
          await page.getByRole('button', { name: /Повторить/ }).click();
          expect(await record('redo')).toEqual(middleDocument);
          await expect(page.getByTestId('wire-vertex')).toHaveCount(2);
          const last = await drag(2);
          const afterLast = await record('last-drag');
          const lastVertices = [
            middleVertices[0]!,
            ...[last.start, last.end].map((point) => ({
              x: Math.round(point.x + last.delta.x),
              y: Math.round(point.y + last.delta.y),
            })),
          ];
          const expected: SchematicDocument = {
            ...initial.document,
            connections: [{ ...initial.document.connections[0]!, vertices: lastVertices }],
          };
          expect(afterLast).toEqual(expected);
          expect(buildNetlist(afterLast!)).toEqual(netlist);
          await expect(page.getByTestId('wire-vertex')).toHaveCount(3);
          const presses = await page.evaluate(() => {
            const events = Reflect.get(window, '__legacyWireInput538') as {
              type: string;
              trusted: boolean;
              pointerType: string;
              wireId: string | null;
            }[];
            return events.filter(
              (event) => event.type === 'pointerdown' && event.wireId === 'saved-legacy-wire',
            );
          });
          expect(presses).toHaveLength(2);
          expect(presses.every((press) => press.trusted && press.pointerType === input)).toBe(true);
          const savedResponse = page.waitForResponse(
            (response) =>
              response.request().method() === 'PUT' &&
              new URL(response.url()).pathname === `/api/projects/${projectId}/draft`,
          );
          await page.getByRole('button', { name: 'Сохранить проект', exact: true }).click();
          const saved = await savedResponse;
          expect(saved.status()).toBe(200);
          expect(
            (saved.request().postDataJSON() as { document: SchematicDocument }).document,
          ).toEqual(expected);
          const server = await getDraft(page);
          await record('saved', page, server);
          expect(server.document).toEqual(expected);
          expect(server.revision).toBe(initial.revision + 1);
          expect(puts).toHaveLength(1);
          await page.getByRole('button', { name: 'ASA Lab', exact: true }).click();
          await expect(page.locator('.workbench-stage')).toHaveCount(0);
          expect(puts).toHaveLength(1);
          const session = await page.context().storageState();
          const cleanContext = await browser.newContext({
            baseURL: origin,
            viewport: { width: 1440, height: 1000 },
            hasTouch: input === 'touch',
            storageState: { cookies: session.cookies, origins: [] },
          });
          try {
            const reopened = await cleanContext.newPage();
            const loadedResponse = reopened.waitForResponse(
              (response) =>
                response.request().method() === 'GET' &&
                new URL(response.url()).pathname === `/api/projects/${projectId}`,
            );
            await reopened.goto(`/#/home/${projectId}`, { waitUntil: 'domcontentloaded' });
            await expect(reopened.locator('.workbench-stage')).toBeVisible();
            const loaded = await loadedResponse;
            expect(loaded.status()).toBe(200);
            const reopenedServer = ((await loaded.json()) as { draft: SavedDraft }).draft;
            const reopenedLocal = await record(
              'reopened-without-local-storage',
              reopened,
              reopenedServer,
            );
            expect(reopenedServer.document).toEqual(expected);
            expect(reopenedServer.revision).toBe(server.revision);
            expect(reopenedServer.updatedAt).toBe(server.updatedAt);
            // null proves absence of a local fallback, not the mounted document.
            expect(reopenedLocal).toBeNull();
            expect(buildNetlist(reopenedServer.document)).toEqual(netlist);
            const reopenedWire = segments(reopened).first();
            const point = await reopenedWire.evaluate((element) => {
              const path = element as SVGPathElement;
              const screen = path
                .getPointAtLength(path.getTotalLength() / 2)
                .matrixTransform(path.getScreenCTM()!);
              return { x: screen.x, y: screen.y };
            });
            await reopened.mouse.click(point.x, point.y);
            await expect(reopened.getByTestId('wire-vertex')).toHaveCount(3);
            expect(
              await reopened.getByTestId('wire-vertex').evaluateAll((nodes) =>
                nodes.map((node) => ({
                  x: Number(node.getAttribute('cx')),
                  y: Number(node.getAttribute('cy')),
                })),
              ),
            ).toEqual(lastVertices);
            await record('reopened-visible-bends', reopened, reopenedServer);
          } finally {
            await cleanContext.close();
          }
        } finally {
          await nativeTouch?.detach();
        }
      });
    });
  }
});
