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
it('matches the independent unprepared clock across a wiper movement, including ADC inputs, KCL and heating', () => {
  const parsed = parseElectronicsDocument(
    JSON.parse(JSON.stringify(connected('breadboard-large'))),
  );
  if (!parsed.ok) throw Error(parsed.message);
  const request = {
    requestedHorizonMicroseconds: 12500,
    inputEvents: [{ ...events[0], atMicroseconds: 6000, payload: 0.1 }],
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
    const follow = { requestedHorizonMicroseconds: 24000, state: frame.state };
    const resumed = createElectronicsAdvanceSession(parsed.document, follow);
    try {
      let next;
      do {
        next = resumed.step();
      } while (!next);
      expect(next.executionStatus).toBe('ready');
      expect(next).toStrictEqual(advanceElectronicsToHorizon(parsed.document, follow));
    } finally {
      resumed.dispose();
    }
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
