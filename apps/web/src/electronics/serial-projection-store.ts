import type { ElectronicsArduinoSerialProjection } from '@asa-lab/electronics/engine';

type Stream = ElectronicsArduinoSerialProjection & { readonly streamGeneration?: string };
type Boards = Readonly<Record<string, Stream>>;

function identical(a: Stream, b: Stream) {
  return (
    a === b ||
    (a.componentId === b.componentId &&
      a.streamGeneration === b.streamGeneration &&
      a.begun === b.begun &&
      a.baudRate === b.baudRate &&
      a.rxPendingBytes === b.rxPendingBytes &&
      a.tx.length === b.tx.length &&
      a.tx.every(({ sequence, atMicroseconds, text }, index) => {
        const other = b.tx[index]!;
        return (
          sequence === other.sequence &&
          atMicroseconds === other.atMicroseconds &&
          text === other.text
        );
      }))
  );
}

// Keep the exact newest projection for commands and diagnostics. The React
// snapshot retains its identity when another board or only model time changed.
export function createSerialProjectionStore() {
  let current: Boards = {};
  const snapshots = new Map<string, Stream>();
  const listeners = new Set<() => void>();
  return {
    read: () => current,
    monitor: (id: string) => snapshots.get(id),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish(next: Boards) {
      current = next;
      let changed = false;
      for (const id of snapshots.keys())
        if (!Object.hasOwn(next, id)) {
          snapshots.delete(id);
          changed = true;
        }
      for (const [id, value] of Object.entries(next)) {
        const prior = snapshots.get(id);
        if (prior && identical(prior, value)) continue;
        snapshots.set(id, value);
        changed = true;
      }
      if (changed) for (const listener of [...listeners]) listener();
    },
  };
}
