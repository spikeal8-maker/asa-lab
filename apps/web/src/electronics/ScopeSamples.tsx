import { useLayoutEffect, useRef } from 'react';
import { calculateSimulationPreflight } from './live-simulation';
import type { SchematicComponent, SchematicDocument } from '../api';
import type { NativeOpticalPresentation } from './native-optical-presentation';

// Equivalent-time sampling. Preserve measured points only, never connect
// gaps or substitute the generator's nominal waveform for an observation.
export function samplePath(
  samples: ReadonlyMap<number, number>,
  periodUs: number,
  spanUs: number,
  volts: number,
) {
  const d: string[] = [];
  if (![spanUs, volts, periodUs].every((x) => Number.isFinite(x) && x > 0)) return '';
  const pixels = new Set<number>();
  for (const [phase, v] of samples) {
    for (
      let time = phase;
      time < spanUs;
      time += periodUs * Math.max(1, Math.ceil(spanUs / (periodUs * 402)))
    ) {
      const col = Math.round((402 * time) / spanUs);
      if (pixels.has(col)) continue;
      pixels.add(col);
      const y = Math.round(256 - (v / volts) * 40);
      if (y >= 56 && y <= 456) d.push('M' + (60 + col) + ' ' + y + 'h0.1');
    }
  }
  return d.join(' ');
}

export function ScopeSamples({
  port,
  circuit,
  component,
  width,
  height,
}: {
  port: NativeOpticalPresentation;
  circuit: SchematicDocument;
  component: SchematicComponent;
  width: number;
  height: number;
}) {
  const ref = useRef<SVGPathElement>(null);
  const props = component.stateProperties;
  const enabled = props?.['displayEnabled'] ?? component.state !== false;
  const volts = Number(props?.['voltsPerDivision'] ?? 1);
  const span = Number(props?.['timePerDivisionMs'] ?? 1) * 10000;
  useLayoutEffect(() => {
    const path = ref.current;
    if (!path || !enabled) return;
    // A fixed parallel resistance also leaves the directly measured sweep stationary.
    // Ask the existing model for one full sweep per configuration, never per frame.
    const sweep = instrumentSweep(circuit, component.id, volts);
    const points = new Map<number, number>();
    let last = -1,
      period = 0,
      amplitude: number | undefined,
      raf = 0;
    const clear = () => {
      points.clear();
      last = -1;
      path.removeAttribute('d');
    };
    function update() {
      const obs = port.getCommittedSnapshot();
      const r = obs?.result.solved ? port.resultMap(obs).get(component.id) : undefined;
      const v = r?.oscilloscopeInputVoltageVolt;
      const freq = r?.oscilloscopeFrequencyHz;
      if (
        !obs ||
        !freq ||
        freq <= 0 ||
        !Number.isFinite(freq) ||
        v === undefined ||
        !Number.isFinite(v) ||
        r?.oscilloscopeTrace?.length ||
        !Number.isFinite(span) ||
        span <= 0
      ) {
        clear();
        return;
      }
      if (sweep && sweep.frequency === freq && sweep.amplitude === r?.oscilloscopeAmplitudeVpp) {
        if (!path?.hasAttribute('d')) path?.setAttribute('d', sweep.d);
        return;
      }
      const time = obs.frame.atMicroseconds;
      if (last >= 0 && time - last > 1000000) clear();
      if (time < last || period !== 1000000 / freq || amplitude !== r?.oscilloscopeAmplitudeVpp)
        clear();
      if (last === time) return;
      period = 1000000 / freq;
      amplitude = r?.oscilloscopeAmplitudeVpp;
      last = time;
      // Keep a bounded, rolling set of phase bins. Drop oldest bins first.
      const phase = (Math.floor(((time % period) / period) * 400) * period) / 400;
      if (points.size >= 160) points.delete(points.keys().next().value!);
      points.delete(phase);
      points.set(phase, v);
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0;
          path?.setAttribute('d', samplePath(points, period, span, volts));
        });
    }
    update();
    const unsubscribe = port.subscribe(update);
    return () => {
      unsubscribe();
      cancelAnimationFrame(raf);
      clear();
    };
  }, [port, circuit, component.id, enabled, volts, span]);
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 545 566"
      pointerEvents="none"
      aria-hidden="true"
    >
      <path
        ref={ref}
        data-testid="scope-samples"
        stroke="#00653d"
        strokeWidth="5"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
}

export function instrumentSweep(doc: SchematicDocument, id: string, volts: number) {
  const generator = doc.components.find((c) => c.componentTypeId === 'signal-generator');
  const load = doc.components.find((c) => c.componentTypeId === 'resistor-axial');
  const pair = doc.components.length === 2 && doc.connections.length === 2;
  if (!pair) {
    // Limit this fast path to one fixed resistor across the same two nodes.
    // Reactive and switched circuits still use committed samples only.
    if (!generator || !load || doc.components.length !== 3 || doc.connections.length !== 4) return;
    const pins = new Map<string, string>();
    for (const { from, to } of doc.connections) {
      const [a, b] = from.componentId === generator.id ? [from, to] : [to, from];
      if (a.componentId !== generator.id || (a.terminal !== 'signal' && a.terminal !== 'ground'))
        return;
      pins.set(b.componentId + ':' + b.terminal, a.terminal);
    }
    const ends = [pins.get(load.id + ':lead-1'), pins.get(load.id + ':lead-2')];
    if (
      pins.get(id + ':signal') !== 'signal' ||
      pins.get(id + ':ground') !== 'ground' ||
      !ends.includes('signal') ||
      !ends.includes('ground')
    )
      return;
  }
  if (
    !generator ||
    !doc.components.some((c) => c.id === id && c.componentTypeId === 'oscilloscope') ||
    !(volts > 0)
  )
    return;
  const result = calculateSimulationPreflight(doc);
  const scope = result.components.find((c) => c.componentId === id);
  const trace = scope?.oscilloscopeTrace;
  if (!result.solved || !trace || trace.length < 2) return;
  const d = trace
    .map(
      ({ voltageVolt }, i) =>
        (i ? 'L' : 'M') +
        (60 + (i * 402) / (trace.length - 1)).toFixed(1) +
        ' ' +
        Math.min(456, Math.max(56, 256 - (voltageVolt / volts) * 40)).toFixed(1),
    )
    .join(' ');
  return { d, frequency: scope.oscilloscopeFrequencyHz, amplitude: scope.oscilloscopeAmplitudeVpp };
}
