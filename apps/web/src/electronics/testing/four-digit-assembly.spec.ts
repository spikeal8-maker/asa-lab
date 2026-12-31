/* @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import * as ScratchBlocks from 'scratch-blocks';
import {
  createElectronicsAdvanceSession,
  advanceElectronicsToHorizon,
} from '@asa-lab/electronics/engine';
import { parseElectronicsDocument, resolveElectricalModelIdentity } from '@asa-lab/electronics';
import {
  configureProductionLibrary,
  type OwnerCatalogManifest,
} from '../production-manifest-adapter';
import { generateArduinoCode, registerArduinoBlocks } from '../arduino-blocks';
import { addComponentToDocument } from '../workbench-document';
import { assemblies, buildAssembly } from '../assemblies';

beforeAll(() => {
  configureProductionLibrary(
    JSON.parse(
      readFileSync('apps/web/public/assets/electronics/component-database/catalog.json', 'utf8'),
    ) as OwnerCatalogManifest,
  );
  registerArduinoBlocks();
});
function assembly() {
  return buildAssembly(
    {
      schemaVersion: 4,
      components: [],
      connections: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      simulation: { running: false, maxIterations: 24 },
    },
    assemblies.find((a) => a.id === 'four-digits')!,
  );
}
it('regenerates the runnable sketch from the saved editable blocks', () => {
  const board = assembly().components.find((c) => c.id === 'uno')!;
  const workspace = new ScratchBlocks.Workspace();
  try {
    ScratchBlocks.serialization.workspaces.load(
      JSON.parse(String(board.stateProperties?.arduinoWorkspace)),
      workspace,
    );
    const free = board.stateProperties?.arduinoInputPins as string[];
    const code = generateArduinoCode(workspace, free);
    expect(code).toBe(board.stateProperties?.arduinoSource);
    for (const pin of ['0', '1', '9', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5']) {
      expect(code).toContain('pinMode(' + pin + ', INPUT);');
    }
  } finally {
    workspace.dispose();
  }
});
function connected(board: string) {
  const d = assembly();
  if (!board) return d;
  const { document, component } = addComponentToDocument(d, board, { x: 450, y: 890 }, 'board');
  const [a, b] = component.internalConnections![0]!;
  const [c, e] = component.internalConnections!.find((pair) =>
    pair.every((h) => h !== a && h !== b),
  )!;
  const cathode = d.connections.find(
    (w) => w.from.componentId === 'digit0' && w.to.componentId === 'q0',
  )!;
  const wire = d.connections.find((w) => w.from.componentId === 'uno' && w.from.terminal === 'a0')!;
  return {
    ...document,
    connections: [
      ...d.connections.filter((w) => w !== wire && w !== cathode),
      { ...cathode, to: { componentId: 'board', terminal: c! } },
      { ...cathode, id: 'return-leg', from: { componentId: 'board', terminal: e! } },
      { ...wire, to: { componentId: 'board', terminal: a! } },
      { ...wire, id: 'bridge', from: { componentId: 'board', terminal: b! } },
    ],
  };
}
const events = [
  { targetId: 'pot', operation: 'wiperPosition', payload: 0, atMicroseconds: 35000 },
  { targetId: 'pot', operation: 'wiperPosition', payload: 1, atMicroseconds: 65000 },
  { targetId: 'key', operation: 'state', payload: true, atMicroseconds: 95000 },
  { targetId: 'pot', operation: 'wiperPosition', payload: 0, atMicroseconds: 135000 },
  { targetId: 'key', operation: 'state', payload: false, atMicroseconds: 165000 },
  { targetId: 'key', operation: 'state', payload: true, atMicroseconds: 205000 },
  { targetId: 'key', operation: 'state', payload: false, atMicroseconds: 235000 },
] as const;
const glyphs = [
  'abcdef',
  'bc',
  'abdeg',
  'abcdg',
  'bcfg',
  'acdfg',
  'acdefg',
  'abc',
  'abcdefg',
  'abcdfg',
];
it.each(['', 'breadboard-small', 'breadboard-medium', 'breadboard-large'])(
  'scans measured segment currents with a held button, release and second press on "%s"',
  (board) => {
    const parsed = parseElectronicsDocument(JSON.parse(JSON.stringify(connected(board))));
    if (!parsed.ok) throw Error(parsed.message);
    const session = createElectronicsAdvanceSession(
      parsed.document,
      { requestedHorizonMicroseconds: 255000, inputEvents: events },
      { observeSevenSegmentTemporal: true },
    );
    try {
      let x;
      do {
        x = session.step();
      } while (!x);
      expect(x.executionStatus).toBe('ready');
      if (x.executionStatus !== 'ready') throw Error(JSON.stringify(x.diagnostics));
      expect(x.observation.quality.passed).toBe(true);
      expect(x.observation.diagnostics.map((d) => d.code)).toEqual(['circuit_ok']);
      const digits = x.observation.ledTemporal!.sevenSegments!;
      expect(digits).toHaveLength(4);
      // Last complete scan per stable interval. Check actual currents, including
      // the disconnected decimal point, independently of program variables.
      const read = (at: number) =>
        digits
          .map((s) => {
            const glyph = s.branches
              .map((b, i) =>
                b.samples.some(
                  (f) =>
                    f.atMicroseconds >= at - 13000 && f.atMicroseconds < at && f.current > 0.001,
                )
                  ? 'abcdefgp'[i]
                  : '',
              )
              .join('');
            return glyphs.indexOf(glyph);
          })
          .join('');
      expect([32000, 63000, 93000, 129000, 163000, 202000, 234000, 255000].map(read)).toEqual([
        '0511',
        '0000',
        '1024',
        '0000',
        '1024',
        '1024',
        '0000',
        '0000',
      ]);
    } finally {
      session.dispose();
    }
  },
  20000,
);
it.each(['', 'breadboard-small', 'breadboard-medium', 'breadboard-large'])(
  'matches the independent unprepared clock for %s including wiper, button, ADC, KCL and heating',
  (board) => {
    const parsed = parseElectronicsDocument(JSON.parse(JSON.stringify(connected(board))));
    if (!parsed.ok) throw Error(parsed.message);
    const request = {
      requestedHorizonMicroseconds: 12500,
      inputEvents: [
        { ...events[0], atMicroseconds: 2500, payload: 0.1 },
        { ...events[2], atMicroseconds: 6000 },
        { ...events[0], atMicroseconds: 9000, payload: 0.75 },
        { ...events[4], atMicroseconds: 11000 },
      ],
    };
    const session = createElectronicsAdvanceSession(parsed.document, request);
    try {
      let frame;
      do {
        frame = session.step();
      } while (!frame);
      expect(frame.executionStatus).toBe('ready');
      expect(frame).toStrictEqual(advanceElectronicsToHorizon(parsed.document, request));
      if (frame.executionStatus !== 'ready') throw Error('Initial solve failed');
      // The next scan starts with a warm layout. A reversal swaps the
      // loaded digit outputs while the same components retain their heat.
      const reversal = {
        requestedHorizonMicroseconds: 24000,
        state: structuredClone(frame.state),
        inputEvents: [
          { ...events[1], atMicroseconds: 12501 },
          { ...events[0], atMicroseconds: 16400 },
          { ...events[1], atMicroseconds: 22001 },
        ],
      };
      const reversed = runScan(parsed.document, reversal);
      expect(reversed.executionStatus).toBe('ready');
      expect(reversed).toStrictEqual(advanceElectronicsToHorizon(parsed.document, reversal));
      const follow = { requestedHorizonMicroseconds: 24000, state: structuredClone(frame.state) };
      const resumed = createElectronicsAdvanceSession(parsed.document, follow);
      try {
        let next;
        do {
          next = resumed.step();
        } while (!next);
        expect(next.executionStatus).toBe('ready');
        expect(next).toStrictEqual(advanceElectronicsToHorizon(parsed.document, follow));
        // Repeat the same long continuation after disconnecting and restoring
        // a jumper in place. The full independent answer above remains the oracle.
        if (board) {
          const pin = parsed.document.connections.find((w) => w.id === 'return-leg')!.from;
          const original = pin.terminal;
          Object.assign(pin, { terminal: 'A2' });
          const changed = runScan(parsed.document, follow);
          expect(changed.executionStatus).toBe('fault');
          expect(changed).toStrictEqual(advanceElectronicsToHorizon(parsed.document, follow));
          Object.assign(pin, { terminal: original });
          expect(runScan(parsed.document, follow)).toStrictEqual(next);
        }
      } finally {
        resumed.dispose();
      }
    } finally {
      session.dispose();
    }
  },
  20000,
);

it.each([false, true])(
  'keeps live scans isolated across edits and returned observations (load on A0: %s)',
  (coupled) => {
    const d = connected('breadboard-small');
    const bridge = d.connections.find((w) => w.id === 'bridge')!;
    const added = addComponentToDocument(d, 'resistor-axial', { x: 200, y: 810 }, 'feedback');
    const parsed = parseElectronicsDocument(
      JSON.parse(
        JSON.stringify(
          coupled
            ? {
                ...added.document,
                components: added.document.components.map((c) =>
                  c.id === 'feedback' ? { ...c, value: 10000 } : c,
                ),
                connections: [
                  ...d.connections,
                  {
                    ...bridge,
                    id: 'to-input',
                    from: { componentId: 'uno', terminal: 'a0' },
                    to: { componentId: 'feedback', terminal: 'lead-1' },
                  },
                  {
                    ...bridge,
                    id: 'from-output',
                    from: { componentId: 'uno', terminal: 'd2' },
                    to: { componentId: 'feedback', terminal: 'lead-2' },
                  },
                ],
              }
            : d,
        ),
      ),
    );
    if (!parsed.ok) throw Error(parsed.message);
    const doc = { ...parsed.document, components: [...parsed.document.components].reverse() };
    let state: Parameters<typeof createElectronicsAdvanceSession>[1]['state'];
    for (const [i, event] of [undefined, events[0], events[2], events[1], events[4]].entries()) {
      const request = {
        requestedHorizonMicroseconds: (i + 1) * 12500,
        ...(state ? { state } : {}),
        ...(event ? { inputEvents: [{ ...event, atMicroseconds: i * 12500 + 7 }] } : {}),
      };
      const s = createElectronicsAdvanceSession(doc, request);
      try {
        let r;
        do {
          r = s.step();
        } while (!r);
        expect(r).toStrictEqual(advanceElectronicsToHorizon(doc, request));
        if (r.executionStatus !== 'ready') throw Error(JSON.stringify(r.diagnostics));
        state = structuredClone(r.state);
        // A view is free to mutate its own published rows. Future readings
        // must be independent even when a GPIO pattern repeats.
        const uno = r.observation.components.find((c) => c.componentId === 'uno')!;
        Object.assign(uno.terminalVoltages, { a0: 99 });
        (r.observation.nodes[0]!.terminals as string[]).push('foreign:pin');
        const digit = r.observation.components.find((c) => c.componentId === 'digit0')!;
        Object.assign(digit.branchCurrents!, { a: 42 });
      } finally {
        s.dispose();
      }
    }
  },
  30000,
);

function runScan(
  doc: Parameters<typeof createElectronicsAdvanceSession>[0],
  request: Parameters<typeof createElectronicsAdvanceSession>[1],
) {
  const session = createElectronicsAdvanceSession(doc, request);
  try {
    let out;
    do {
      out = session.step();
    } while (!out);
    return out;
  } finally {
    session.dispose();
  }
}

it('restores a fast sweep on 882 holes without losing button edges, ADC, heat or open pins', () => {
  const doc = connected('breadboard-large');
  // Exceed the history tail, with an independent button level on either
  // side of it. No live event may be skipped while reconstructing a prefix.
  const inputEvents = Array.from({ length: 70 }, (_, index) => ({
    ...events[0],
    atMicroseconds: 100 + index * 100,
    payload: index / 69,
  }));
  const request = {
    requestedHorizonMicroseconds: 7100,
    inputEvents: [{ ...events[2], atMicroseconds: 15 }, ...inputEvents],
  };
  const first = runScan(doc, request);
  expect(first).toStrictEqual(advanceElectronicsToHorizon(doc, request));
  if (first.executionStatus !== 'ready') throw Error(JSON.stringify(first.diagnostics));
  const restored = structuredClone(first.state);
  const follow = {
    state: restored,
    requestedHorizonMicroseconds: 15800,
    inputEvents: [
      { ...events[4], atMicroseconds: 7200 },
      { ...events[0], atMicroseconds: 7300, payload: 0.25 },
      { ...events[0], atMicroseconds: 7350, payload: 0.5 },
    ],
  };
  const expected = advanceElectronicsToHorizon(doc, follow);
  const result = runScan(doc, follow);
  expect(result).toStrictEqual(expected);
  if (result.executionStatus !== 'ready') throw Error(JSON.stringify(result.diagnostics));
  expect(result.observation.quality.passed).toBe(true);
  const board = result.observation.components.find((c) => c.componentId === 'board')!;
  expect(Object.keys(board.terminalVoltages)).toHaveLength(882);
  // Mutating the wire view must not poison the next private preparation.
  Object.assign(board.terminalVoltages, { A1: -99 });
  const terminals = result.observation.nodes.find((n) =>
    n.terminals.includes('board:A1'),
  )!.terminals;
  Object.assign(terminals, { 0: 'broken' });
  expect(runScan(doc, follow)).toStrictEqual(expected);
}, 30000);

it.each(['breadboard-small', 'breadboard-medium', 'breadboard-large'])(
  'publishes every hole on %s after internal scans and a wiper change within a step',
  (size) => {
    const doc = connected(size);
    const request = {
      requestedHorizonMicroseconds: 21_001,
      inputEvents: [
        { ...events[0], atMicroseconds: 3_500 },
        { ...events[1], atMicroseconds: 10_750 },
        { ...events[0], atMicroseconds: 19_500 },
      ],
    };
    const result = runScan(doc, request);
    // The public engine returns one batch at a time. The scan session
    // consumes all batches, including any queued input after a yield.
    let reference = advanceElectronicsToHorizon(doc, request);
    while (reference.executionStatus === 'yielded') {
      const previous = reference.committedHorizonMicroseconds;
      reference = advanceElectronicsToHorizon(doc, {
        requestedHorizonMicroseconds: request.requestedHorizonMicroseconds,
        state: reference.state,
      });
      expect(reference.committedHorizonMicroseconds).toBeGreaterThan(previous);
    }
    expect(result).toStrictEqual(reference);
    if (result.executionStatus !== 'ready') throw Error(JSON.stringify(result.diagnostics));
    const board = result.observation.components.find((c) => c.componentId === 'board')!;
    const part = doc.components.find((c) => c.id === 'board')!;
    for (const hole of part.internalConnections!.flat())
      expect(Number.isFinite(board.terminalVoltages[hole])).toBe(true);
    expect(result.observation.quality.passed).toBe(true);
  },
  20_000,
);

it('invalidates a warm scan when an existing breadboard jumper changes holes', () => {
  const doc = connected('breadboard-large');
  // Probe while digit 0 is actually selected on both sides of the edit.
  // Sampling another digit's slot would make an open cathode look correct.
  const observe = (request: Parameters<typeof createElectronicsAdvanceSession>[1]) => {
    const out = runScan(doc, request);
    expect(out).toStrictEqual(advanceElectronicsToHorizon(doc, request));
    if (out.executionStatus !== 'ready') throw Error(JSON.stringify(out.diagnostics));
    const part = out.observation.components.find((c) => c.componentId === 'digit0')!;
    return { state: out.state, current: Math.abs(part.current) };
  };
  const one = observe({ requestedHorizonMicroseconds: 1000 });
  expect(one.current).toBeGreaterThan(0.001);
  const jumper = doc.connections.find((w) => w.id === 'return-leg')!;
  const previous = jumper.from.terminal;
  Object.assign(jumper.from, { terminal: 'A2' });
  const follow = { state: structuredClone(one.state), requestedHorizonMicroseconds: 1500 };
  const stale = runScan(doc, follow);
  expect(stale).toStrictEqual(advanceElectronicsToHorizon(doc, follow));
  expect(stale.executionStatus).toBe('fault');
  expect(observe({ requestedHorizonMicroseconds: 1500 }).current).toBeLessThan(1e-6);
  Object.assign(jumper.from, { terminal: previous });
  expect(observe(follow).current).toBeGreaterThan(0.001);
});

it('opens a damaged resistor and keeps a disconnected cathode dark during a prepared scan', () => {
  const d = connected('breadboard-small');
  const parsed = parseElectronicsDocument({
    ...d,
    components: d.components.map((c) => (c.id === 'seg0' ? { ...c, value: 20 } : c)),
    connections: d.connections
      .filter((w) => w.id !== 'return-leg')
      .map((w) => {
        if (w.to.componentId === 'seg0')
          return { ...w, from: { componentId: 'uno', terminal: 'power-5v' } };
        if (w.from.componentId === 'seg0')
          return { ...w, to: { componentId: 'uno', terminal: 'power-gnd-1' } };
        return w;
      }),
  });
  if (!parsed.ok) throw Error(parsed.message);
  const initial = advanceElectronicsToHorizon(parsed.document, {
    requestedHorizonMicroseconds: 1000,
  });
  if (initial.executionStatus !== 'ready') throw Error(JSON.stringify(initial.diagnostics));
  const continuation = initial.state.continuation!;
  const restored = JSON.parse(continuation.serializedState);
  // Restore shortly before the destructive threshold. A hot path that skipped
  // damage or retained a failed conducting point would disagree with the reference.
  const resistor = restored.physicalState.thermal.find(
    (r: { componentId: string }) => r.componentId === 'seg0',
  );
  expect(resistor.accumulatedDamage).toBeGreaterThan(0);
  resistor.accumulatedDamage = 0.99;
  const request = {
    requestedHorizonMicroseconds: 16000,
    state: {
      ...initial.state,
      continuation: { ...continuation, serializedState: JSON.stringify(restored) },
    },
  };
  const session = createElectronicsAdvanceSession(parsed.document, request);
  try {
    let result;
    do {
      result = session.step();
    } while (!result);
    expect(result).toStrictEqual(advanceElectronicsToHorizon(parsed.document, request));
    if (result.executionStatus !== 'ready') throw Error(JSON.stringify(result.diagnostics));
    const parts = result.observation.components;
    expect(parts.find((c) => c.componentId === 'seg0')).toMatchObject({
      deviceHealth: 'failed_open',
      current: 0,
    });
    expect(parts.find((c) => c.componentId === 'digit0')?.current).toBeLessThan(1e-6);
    expect(result.observation.quality.passed).toBe(true);
  } finally {
    session.dispose();
  }
}, 20000);

it('revokes prepared points when the public transistor model changes between worker steps', () => {
  const parsed = parseElectronicsDocument(JSON.parse(JSON.stringify(assembly())));
  if (!parsed.ok) throw Error(parsed.message);
  const driver = parsed.document.components.find((c) => c.id === 'q0')!;
  const model = resolveElectricalModelIdentity(driver);
  const descriptor = Object.getOwnPropertyDescriptor(model, 'modelProfileVersion')!;
  const session = createElectronicsAdvanceSession(parsed.document, {
    requestedHorizonMicroseconds: 90000,
  });
  try {
    expect(session.step()).toBeFalsy();
    Object.defineProperty(model, 'modelProfileVersion', { ...descriptor, value: 999 });
    let final;
    do {
      final = session.step();
    } while (!final);
    expect(final.executionStatus).not.toBe('ready');
  } finally {
    Object.defineProperty(model, 'modelProfileVersion', descriptor);
    session.dispose();
  }
}, 20000);
