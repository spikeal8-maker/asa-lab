import type { ElectronicsLedTemporalSample } from '@asa-lab/electronics/engine';

type Wave = readonly ElectronicsLedTemporalSample[];

// Three actual falling edges, with two complete dark/light cycles in between.
// Every emitting branch has to rise and fall with its peers. Independently
// driven channels, partial histories and ordinary static LEDs stay on the
// per-channel path. Only the prefix through the acknowledged cursor is used.
export interface DisplayScan {
  readonly start: number;
  readonly middle: number;
  readonly end: number;
  readonly previous: { rise: number; values: Record<string, number> };
  readonly latest: { rise: number; values: Record<string, number> };
}

export function measuredDisplayScan(
  waves: ReadonlyMap<string, Wave>,
  cursor: number,
  phaseLimit: number,
): DisplayScan | undefined {
  const falls = new Set<number>();
  for (const wave of waves.values()) {
    let count = 0;
    for (let i = wave.length - 1; i > 0; i--) {
      if (wave[i]!.brightness === 0 && wave[i - 1]!.brightness > 0) {
        falls.add(wave[i]!.atMicroseconds);
        if (++count === 3) break;
      }
    }
  }
  if (falls.size < 3) return;
  const sorted = [...falls].sort((a, b) => b - a);
  const end = sorted[0]!,
    middle = sorted[1]!,
    start = sorted[2]!;
  if (cursor - end >= phaseLimit) return;
  const latest = scanPulse(waves, middle, end, phaseLimit);
  const previous = scanPulse(waves, start, middle, phaseLimit);
  if (!latest || !previous) return;

  // Mixing masks at a transition produces segments that never lit together.
  // Keep the normal two-cycle mean for stable scans. At a change use only
  // the last completed, measured period, including its entire dark interval.
  const changed = [...waves.keys()].some(
    (name) => latest.values[name]! > 0 !== previous.values[name]! > 0,
  );
  for (const name of waves.keys()) {
    latest.values[name] = changed
      ? latest.values[name]! / (end - middle)
      : (previous.values[name]! + latest.values[name]!) / (end - start);
    previous.values[name] = previous.values[name]! / (middle - start);
  }
  return { start, middle, end, previous, latest };
}

function scanPulse(waves: ReadonlyMap<string, Wave>, start: number, end: number, limit: number) {
  let rise: number | undefined;
  let witnessed = false;
  const integrals: Record<string, number> = {};
  for (const [name, wave] of waves) {
    let i = wave.length - 1;
    while (i >= 0 && wave[i]!.atMicroseconds > end) i--;
    if (i < 0 || wave[i]!.brightness > 0) return;
    let sum = 0;
    let onset: number | undefined;
    for (; i > 0 && wave[i]!.atMicroseconds > start; i--) {
      const sample = wave[i - 1]!;
      if (sample.brightness === 0) continue;
      if (sample.atMicroseconds <= start || (onset ?? end) !== wave[i]!.atMicroseconds) return;
      onset = sample.atMicroseconds;
      sum += sample.brightness * (wave[i]!.atMicroseconds - onset);
    }
    if (wave[i]!.atMicroseconds > start || wave[i]!.brightness > 0) return;
    if (onset !== undefined) {
      if (rise !== undefined && onset !== rise) return;
      // Two unrelated pulses are not a common display gate. Each period
      // must have an emitter present at both falls, but a later digit
      // may use a different shared segment.
      if (wave[i]!.atMicroseconds === start && i > 0 && wave[i - 1]!.brightness > 0)
        witnessed = true;
      rise = onset;
    }
    integrals[name] = sum;
  }
  if (witnessed && rise !== undefined && rise - start < limit && end - rise < limit)
    return { rise, values: integrals };
  return undefined;
}

// In a multiplexed bank the long blank between two sweeps is directly
// observable. A new most-significant digit can otherwise be combined with
// the old units. Require the same non-overlapping order and unique longest
// blank twice. No pin numbers, digit patterns or component ordering enter it.
export function alignDisplayScans(
  scans: ReadonlyMap<string, DisplayScan>,
  output: Map<string, Readonly<Record<string, number>>>,
) {
  if (scans.size < 2 || scans.size !== output.size) return;
  const group = [...scans].sort((a, b) => a[1].end - b[1].end);
  const tail = group.at(-1)![1];
  let widest = 0,
    high = 0,
    second = 0,
    cut = 0;
  for (const [i, [, scan]] of group.entries()) {
    const left = i ? group[i - 1]![1] : tail;
    const before = scan.previous.rise - (i ? left.middle : left.start);
    const after = scan.latest.rise - (i ? left.end : left.middle);
    if (Math.min(before, after) < 0) return;
    const width = Math.min(before, after);
    if (width > widest) {
      second = Math.max(second, high);
      high = Math.max(before, after);
      widest = width;
      cut = i;
    } else second = Math.max(second, before, after);
  }
  if (widest <= second) return;
  // From cut onwards the latest pulses belong to an unfinished sweep.
  // Its preceding complete sweep ends at group[cut-1].end. That edge
  // and every digit's most recent fall already passed the freshness bound.
  // The earlier digits of the completed sweep can individually be older.
  if (cut > 0) {
    for (const [id, scan] of group.slice(cut)) output.set(id, scan.previous.values);
  }
}
