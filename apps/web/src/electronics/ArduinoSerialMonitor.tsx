import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import type { createSerialProjectionStore } from './serial-projection-store';
import type { ElectronicsArduinoSerialProjection } from '@asa-lab/electronics/engine';

export interface ArduinoSerialMonitorProps {
  readonly open: boolean;
  readonly running: boolean;
  readonly boardId: string;
  readonly store?: ReturnType<typeof createSerialProjectionStore>;
  readonly serial?:
    (ElectronicsArduinoSerialProjection & { readonly streamGeneration?: string }) | undefined;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSend: (boardId: string, text: string) => void;
}

const noSubscription = () => () => {};
function Chevron(): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="m4 6 4 4 4-4" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function ArduinoSerialMonitor({
  open,
  running,
  boardId,
  serial: provided,
  store,
  onOpenChange,
  onSend,
}: ArduinoSerialMonitorProps): JSX.Element {
  // Only the monitor subscribes. Serial output never schedules a canvas render.
  const snapshot = () => (store ? store.monitor(boardId) : provided);
  const serial = useSyncExternalStore(store?.subscribe ?? noSubscription, snapshot, snapshot);
  const [input, setInput] = useState('');
  const [clearedThroughByBoard, setClearedThroughByBoard] = useState<
    Readonly<Record<string, { readonly sequence: number; readonly generation?: string }>>
  >({});
  const outputRef = useRef<HTMLDivElement>(null);
  const mark = clearedThroughByBoard[boardId];
  const clearedThrough =
    mark?.generation === serial?.streamGeneration ? (mark?.sequence ?? -1) : -1;
  const visibleGroups = useMemo(() => {
    const groups: { sequence: number; text: string }[] = [];
    for (const entry of serial?.tx ?? []) {
      if (entry.sequence <= clearedThrough || !entry.text) continue;
      const last = groups.at(-1);
      // Join fragments across a partial line. Let pre-wrap render embedded newlines
      // so the number of DOM nodes stays bounded by the number of TX entries.
      if (last && !last.text.endsWith('\n')) last.text += entry.text;
      else groups.push({ sequence: entry.sequence, text: entry.text });
    }
    return groups;
  }, [clearedThrough, serial?.tx]);
  const connected = running && serial?.begun;
  const status = !running ? 'Остановлен' : connected ? 'Подключён' : 'Ожидает Serial.begin';

  function send(event: FormEvent): void {
    event.preventDefault();
    if (!connected || !input) return;
    onSend(boardId, input);
    setInput('');
  }

  function clear(): void {
    const lastSequence = serial?.tx.at(-1)?.sequence;
    if (lastSequence === undefined) return;
    setClearedThroughByBoard((current) => ({
      ...current,
      [boardId]: {
        sequence: lastSequence,
        ...(serial?.streamGeneration === undefined ? {} : { generation: serial.streamGeneration }),
      },
    }));
  }

  useEffect(() => {
    if (serial?.begun) return;
    setClearedThroughByBoard((current) => {
      if (!(boardId in current)) return current;
      const next = { ...current };
      delete next[boardId];
      return next;
    });
  }, [boardId, serial?.begun]);

  useEffect(() => {
    const output = outputRef.current;
    // A scrollHeight read also lays out the whole newly mounted sketch.
    // Keep receiving TX while collapsed and catch up when it becomes visible.
    if (open && output) output.scrollTop = output.scrollHeight;
  }, [open, visibleGroups]);

  return (
    <section className={`arduino-serial-monitor${open ? ' open' : ''}`}>
      <button
        type="button"
        className="arduino-serial-title"
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
      >
        <span className="arduino-serial-icon" aria-hidden="true" />
        Монитор последовательного интерфейса
        <span className={`arduino-serial-status${connected ? ' running' : ''}`}>{status}</span>
        <Chevron />
      </button>
      <div className="arduino-serial-body" aria-hidden={!open}>
        <div className="arduino-serial-output" ref={outputRef} aria-live="polite">
          {visibleGroups.map(({ sequence, text }) => (
            <div key={sequence} style={{ whiteSpace: 'pre-wrap' }}>
              {text}
            </div>
          ))}
        </div>
        <form onSubmit={send}>
          <input
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder="Сообщение"
            aria-label="Сообщение в последовательный порт"
            disabled={!running}
          />
          <input
            readOnly
            aria-label="Скорость последовательного порта"
            value={serial?.baudRate === undefined ? '—' : `${serial.baudRate} бод`}
          />
          <button type="submit" disabled={!connected || !input}>
            Отпр.
          </button>
          <button type="button" onClick={clear}>
            Очист.
          </button>
        </form>
      </div>
    </section>
  );
}
