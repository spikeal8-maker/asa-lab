import { expect, it, vi } from 'vitest';
import { advanceElectronicsToHorizon, createElectronicsAdvanceSession } from '../engine';
import { ARDUINO_TEXT_COMMAND_SUPPORT } from '../domain/arduino-capabilities';
import { strictOwnedDocument } from '../domain/arduino-clock-admission';
import * as arduinoRuntime from '../domain/arduino-program-runtime';
import * as solver from '../domain/solver';
import { rawDisplayCircuit, RAW_DISPLAY_PINS } from './fixtures/raw-seven-segment';

function interactiveDisplay() {
  const doc = rawDisplayCircuit({
    source: `
    int input=0; int reply=0;
    void setup() {
      Serial.begin(9600); pinMode(2, INPUT_PULLUP);
      ${RAW_DISPLAY_PINS.map((p) => 'pinMode(' + p + ', OUTPUT);').join('')}
    }
    void loop() {
      input=digitalRead(2);
      if(Serial.available()){reply=Serial.read();Serial.println(reply);}
      ${RAW_DISPLAY_PINS.map((p) => 'digitalWrite(' + p + ',input);').join('')}
      Serial.print(input); delay(4);
    }`,
  });
  return {
    ...doc,
    components: [
      ...doc.components.map((c) => (c.id === 'uno' ? { ...c, pinIds: [...c.pinIds!, 'd2'] } : c)),
      {
        id: 'key',
        kind: 'button' as const,
        componentTypeId: 'button-tactile-6mm',
        value: 0,
        state: false,
        position: { x: 350, y: 200 },
        pinIds: ['SW-A1', 'SW-A2', 'SW-B1', 'SW-B2'],
        internalConnections: [
          ['SW-A1', 'SW-A2'],
          ['SW-B1', 'SW-B2'],
        ] as [string, string][],
      },
    ],
    connections: [
      ...doc.connections,
      {
        id: 'key-input',
        from: { componentId: 'uno', terminal: 'd2' },
        to: { componentId: 'key', terminal: 'SW-A1' },
      },
      {
        id: 'key-return',
        from: { componentId: 'uno', terminal: 'power-gnd-1' },
        to: { componentId: 'key', terminal: 'SW-B1' },
      },
    ],
  };
}

it('reuses only the private display layout while Serial, the pullup, heat and pins keep advancing', () => {
  const doc = interactiveDisplay();
  const first = {
    requestedHorizonMicroseconds: 25000,
    inputEvents: [
      { atMicroseconds: 8000, targetId: 'uno', operation: 'serialRx' as const, payload: 'Z' },
      { atMicroseconds: 12000, targetId: 'key', operation: 'state' as const, payload: true },
    ],
  };
  const normal = advanceElectronicsToHorizon(doc, first);
  if (normal.executionStatus !== 'ready') throw Error(JSON.stringify(normal.diagnostics));
  const second = {
    requestedHorizonMicroseconds: 51000,
    state: JSON.parse(JSON.stringify(normal.state)),
    inputEvents: [
      { atMicroseconds: 30000, targetId: 'key', operation: 'state' as const, payload: false },
    ],
  };
  const follow = advanceElectronicsToHorizon(doc, second);
  const prep = vi.spyOn(solver, 'prepareCircuitSolve');
  const runtime = vi.spyOn(arduinoRuntime, 'createOwnedClockedArduinoRuntime');
  try {
    expect(strictOwnedDocument(doc)).toBe(false);
    expect(strictOwnedDocument(doc, true)).toBe(false);
    for (const [request, expected, level] of [
      [first, normal, 0],
      [second, follow, 1],
    ] as const) {
      prep.mockClear();
      const session = createElectronicsAdvanceSession(doc, request);
      try {
        let result;
        do {
          result = session.step();
        } while (!result);
        expect(result).toStrictEqual(expected);
        if (result.executionStatus !== 'ready') throw Error('unexpected execution status');
        const physical = JSON.parse(result.state.continuation!.serializedState);
        expect(physical.boards[0].runtime.variables).toMatchObject({ input: level, reply: 90 });
        expect(physical.boards[0].runtime.serial.rx).toEqual([]);
        expect(result.observation.quality.passed).toBe(true);
        expect(runtime).not.toHaveBeenCalled();
        expect(prep).toHaveBeenCalledWith(expect.anything(), true);
      } finally {
        session.dispose();
      }
    }
  } finally {
    prep.mockRestore();
    runtime.mockRestore();
  }
});

it.each([
  'Serial.end()',
  'Serial.available(); Other.read()',
  'Serial /* gap */ .read()',
  'Servo motor; motor.read()',
])('keeps unverified member calls off the display shortcut: %s', (call) => {
  const doc = rawDisplayCircuit({
    source: 'void setup(){Serial.begin(9600);}void loop(){' + call + ';}',
  });
  expect(strictOwnedDocument(doc, true, true)).toBe(false);
});

it('keeps the loaded Serial sketch on the local path after an invalid edit', () => {
  const doc = interactiveDisplay();
  const first = advanceElectronicsToHorizon(doc, { requestedHorizonMicroseconds: 7000 });
  if (first.executionStatus !== 'ready') throw Error(JSON.stringify(first.diagnostics));
  const edited = {
    ...doc,
    components: doc.components.map((c) =>
      c.id === 'uno'
        ? {
            ...c,
            stateProperties: {
              ...c.stateProperties,
              arduinoSource: 'void setup(){}void loop(){int x= ;}',
            },
          }
        : c,
    ),
  };
  const request = { state: structuredClone(first.state), requestedHorizonMicroseconds: 14000 };
  const expected = advanceElectronicsToHorizon(edited, request);
  const prep = vi.spyOn(solver, 'prepareCircuitSolve');
  const session = createElectronicsAdvanceSession(edited, request);
  try {
    let result;
    do {
      result = session.step();
    } while (!result);
    expect(result).toStrictEqual(expected);
    if (result.executionStatus !== 'ready') throw Error(JSON.stringify(result.diagnostics));
    const board = JSON.parse(result.state.continuation!.serializedState).boards[0];
    expect(board.loadedSource).toContain('Serial.begin');
    expect(board.runtime.serial.begun).toBe(true);
    expect(prep).toHaveBeenCalledWith(expect.anything(), true);
  } finally {
    session.dispose();
    prep.mockRestore();
  }
});

it('does not execute Serial accessors when selecting the display path', () => {
  const support = ARDUINO_TEXT_COMMAND_SUPPORT;
  const desc = Object.getOwnPropertyDescriptor(support, 'Serial.print')!;
  const read = vi.fn(() => desc.value);
  const prep = vi.spyOn(solver, 'prepareCircuitSolve');
  try {
    Object.defineProperty(support, 'Serial.print', { configurable: true, get: read });
    const session = createElectronicsAdvanceSession(interactiveDisplay(), {
      requestedHorizonMicroseconds: 25000,
    });
    try {
      expect(read).not.toHaveBeenCalled();
      let result;
      do {
        result = session.step();
      } while (!result);
      expect(result.executionStatus).toBe('ready');
      expect(read).toHaveBeenCalled();
      expect(prep).not.toHaveBeenCalled();
    } finally {
      session.dispose();
    }
  } finally {
    Object.defineProperty(support, 'Serial.print', desc);
    prep.mockRestore();
  }
});

it('revokes display preparation on a changed Serial definition and does not promote it after restoration', () => {
  const support = ARDUINO_TEXT_COMMAND_SUPPORT['Serial.println'];
  const desc = Object.getOwnPropertyDescriptor(support, 'summary')!;
  const prep = vi.spyOn(solver, 'prepareCircuitSolve');
  const session = createElectronicsAdvanceSession(interactiveDisplay(), {
    requestedHorizonMicroseconds: 25000,
    maxEvents: 16,
  });
  try {
    expect(session.step()).toBeNull();
    expect(prep).toHaveBeenCalled();
    const before = prep.mock.calls.length;
    const read = vi.fn(() => desc.value);
    Object.defineProperty(support, 'summary', { get: read, configurable: true });
    expect(session.step()).toBeNull();
    expect(read).toHaveBeenCalled();
    Object.defineProperty(support, 'summary', desc);
    let result;
    do {
      result = session.step();
    } while (!result);
    expect(result.executionStatus).toBe('ready');
    expect(prep).toHaveBeenCalledTimes(before);
  } finally {
    session.dispose();
    Object.defineProperty(support, 'summary', desc);
    prep.mockRestore();
  }
});
