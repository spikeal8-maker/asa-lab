import { useEffect, useMemo, useState } from 'react';
import { parseElectronicsDocument, solveCircuit } from '@asa-lab/electronics';
import type { SchematicDocument } from '../api';
import {
  loadProductionLibrary,
  productionLibraryReady,
  productionCatalogEntry,
  type ProductionCatalogItem,
} from '../electronics/production-manifest-adapter';
import { physicalToWorld } from '../electronics/production-asset-contracts';
import { ProductionComponentVisual } from '../electronics/ProductionComponentVisual';
import {
  addComponentToDocument,
  connectTerminals,
  updateSelectionState,
} from '../electronics/workbench-document';

const components: Record<string, string> = {
  GB: 'battery-3v',
  R: 'resistor-axial',
  C: 'electrolytic-capacitor',
  VD: 'diode-do41',
  HL: 'led-5mm',
  SA: 'switch-spst',
  SB: 'button-tactile-6mm',
  M: 'dc-motor',
  G: 'signal-generator',
  BQ: 'piezo-disc',
  HA: 'piezo-passive-buzzer',
};
let loading: Promise<void> | undefined;
function load() {
  return (loading ??= loadProductionLibrary().finally(() => {
    loading = undefined;
  }));
}
const positions = {
  GB: [18, 46, 121],
  SA: [184, 64, 116],
  R: [482, 48, 29],
  HL: [336, 52, 74],
} as const;
type Part = keyof typeof positions;
const parts = Object.keys(positions) as Part[];
const wires = [
  ['GB', 'positive', 'SA', 'common', '#bc3428'],
  ['SA', 'throw-left', 'R', 'lead-1', '#7950ab'],
  ['R', 'lead-2', 'HL', 'anode', '#09745e'],
  ['HL', 'cathode', 'GB', 'negative', '#245184'],
] as const;
function lookup(code: string) {
  return productionCatalogEntry(components[code] ?? '');
}

// Use the workbench's pin coordinates, not positions guessed from the artwork.
function pin(part: Part, name: string) {
  const entry = lookup(part)!;
  const terminal = entry.terminals[name]!;
  const [x, y, w] = positions[part],
    scale = w / entry.physicalSizeMm.width;
  return {
    x: x + terminal.xMm * scale,
    y: y + terminal.yMm * scale,
    label: part + '1 · ' + terminal.label,
  };
}
function lampResult(closed: boolean, ohms: number) {
  let doc: SchematicDocument = {
    schemaVersion: 4,
    viewport: { x: 0, y: 0, zoom: 1 },
    components: [],
    connections: [],
    simulation: { running: false, maxIterations: 24 },
  };
  for (const code of parts) {
    const [x, y] = positions[code];
    doc = addComponentToDocument(doc, components[code]!, { x, y }, code).document;
  }
  doc = updateSelectionState(doc, { kind: 'component', id: 'SA', ids: ['SA'] }, !closed) ?? doc;
  doc = {
    ...doc,
    components: doc.components.map((c) => (c.id === 'R' ? { ...c, value: ohms } : c)),
  };
  for (const [a, from, b, to, color] of wires) {
    const result = connectTerminals(
      doc,
      { componentId: a, terminal: from },
      { componentId: b, terminal: to },
      a + '-' + b,
      color,
    );
    if (result.kind !== 'created') return;
    doc = result.document;
  }
  const parsed = parseElectronicsDocument(doc);
  if (!parsed.ok) return;
  const solution = solveCircuit(parsed.document);
  return solution.solved ? solution.components.find((c) => c.componentId === 'HL') : undefined;
}

function Artwork({
  entry,
  closed = false,
  brightness = 0,
  ohms = 330,
}: {
  entry: ProductionCatalogItem;
  closed?: boolean;
  brightness?: number;
  ohms?: number;
}) {
  const size = physicalToWorld(entry.physicalSizeMm);
  // SPST has two terminals. Its parent SVG has three. Use the same two-terminal
  // renderer and resistor colour bands as the actual workbench.
  if (entry.key === 'switch-spst' || entry.key === 'resistor-axial') {
    return (
      <ProductionComponentVisual
        entry={entry}
        {...size}
        visualState={closed ? 'off' : 'on'}
        component={{
          id: entry.key,
          kind: entry.kind,
          componentTypeId: entry.key,
          value: entry.key === 'resistor-axial' ? ohms : entry.defaultValue,
          state: !closed,
          stateProperties: entry.defaultStateProperties,
          position: { x: 0, y: 0 },
        }}
      />
    );
  }
  const src =
    entry.key === 'led-5mm'
      ? (entry.stateAssets['red:' + Math.round(brightness)] ?? entry.asset)
      : entry.asset;
  return <image {...size} href={src} />;
}

type Diagram = (props: { closed: boolean; lit: boolean; ohms: number }) => JSX.Element;
function Bench({ diagram: DiagramView }: { diagram: Diagram }) {
  const [schematic, setSchematic] = useState(false);
  const [closed, toggle] = useState(false),
    [step, choose] = useState<number | null>(null),
    [ohms, setOhms] = useState(330);
  const led = useMemo(() => lampResult(closed, ohms), [closed, ohms]);
  const connections = wires.map(([a, from, b, to, color], i) => {
    const start = pin(a, from),
      end = pin(b, to);
    const mid = ['V36H158V156H' + end.x, 'V138H174V18H' + end.x, 'V199H' + end.x, 'V226H' + end.x][
      i
    ];
    return { start, end, color, path: 'M' + start.x + ' ' + start.y + mid + 'V' + end.y };
  });
  const focus = step === null ? undefined : connections[step];
  return (
    <div className="kd-bench">
      <div className="kd-views">
        <button type="button" aria-pressed={!schematic} onClick={() => setSchematic(false)}>
          Детали
        </button>
        <button type="button" aria-pressed={schematic} onClick={() => setSchematic(true)}>
          Схема
        </button>
      </div>
      {schematic ? (
        <DiagramView closed={closed} lit={!!led?.lit} ohms={ohms} />
      ) : (
        <>
          <svg
            className="kd-board"
            viewBox="0 0 544 268"
            role="img"
            aria-label="Монтаж четырёх проводов. Слева батарея и выключатель, справа светодиод и резистор."
          >
            {parts.map((part) => {
              const entry = lookup(part)!,
                [x, y, width] = positions[part];
              const size = physicalToWorld(entry.physicalSizeMm);
              return (
                <g key={part} data-part={entry.key}>
                  <title>{entry.label}</title>
                  <g transform={'translate(' + x + ' ' + y + ') scale(' + width / size.width + ')'}>
                    <Artwork
                      entry={entry}
                      closed={closed}
                      brightness={led?.brightness ?? 0}
                      ohms={ohms}
                    />
                  </g>
                  <text
                    x={x + width / 2}
                    y="256"
                    fill="#16344d"
                    fontSize="19"
                    fontWeight="650"
                    textAnchor="middle"
                  >
                    {part}1
                  </text>
                </g>
              );
            })}
            {connections.map(({ start, end, color, path }, i) => (
              <g key={i} data-wire={i + 1} opacity={focus && step !== i ? 0.22 : 1}>
                <path
                  d={path}
                  stroke={color}
                  fill="none"
                  strokeWidth={step === i ? 6 : 4.5}
                  strokeLinejoin="round"
                />
                {[start, end].map((p, j) => (
                  <circle
                    key={j}
                    cx={p.x}
                    cy={p.y}
                    r={step === i ? 8 : 4.6}
                    fill={color}
                    stroke="white"
                    strokeWidth="2"
                  >
                    <title>{p.label}</title>
                  </circle>
                ))}
              </g>
            ))}
          </svg>
          <div className="kd-wires" aria-label="Выделить провод">
            <button type="button" aria-pressed={!focus} onClick={() => choose(null)}>
              Все
            </button>
            {connections.map(({ color }, i) => (
              <button
                type="button"
                key={i}
                aria-label={'Провод ' + (i + 1)}
                aria-pressed={i === step}
                onClick={() => choose(i)}
              >
                <span style={{ backgroundColor: color }} />
                {i + 1}
              </button>
            ))}
          </div>
          <div className="kd-endpoints" aria-live="polite">
            {focus ? (
              <>
                <b>{focus.start.label}</b> → <b>{focus.end.label}</b>
              </>
            ) : (
              'Выберите провод, чтобы увидеть оба контакта.'
            )}
          </div>
        </>
      )}
      <div className="kd-switches">
        <button type="button" onClick={() => toggle(!closed)}>
          {closed ? 'Разомкнуть' : 'Замкнуть'} SA1
        </button>
        <label>
          R1{' '}
          <select value={ohms} onChange={(e) => setOhms(Number(e.target.value))}>
            <option value={330}>330 Ом</option>
            <option value={680}>680 Ом</option>
          </select>
        </label>
      </div>
      <div className="kd-meter" aria-live="polite">
        {!led
          ? 'Не удалось рассчитать цепь.'
          : !closed
            ? 'Между контактами разрыв. Тока нет.'
            : (led.lit ? 'HL1 светится. ' : 'HL1 не светится. ') +
              'Ток ' +
              (Math.abs(led.current) * 1000).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) +
              ' мА'}
      </div>
    </div>
  );
}

export default function CircuitArtwork({ code, diagram }: { code?: string; diagram?: Diagram }) {
  const [ready, setReady] = useState(productionLibraryReady),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    if (ready || failed) return;
    let active = true;
    void load().then(
      () => {
        if (active) setReady(true);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [ready, failed]);
  if (failed)
    return (
      <button type="button" onClick={() => setFailed(false)}>
        Повторить загрузку деталей
      </button>
    );
  if (!ready) return <span role="status">Загружаем детали…</span>;
  if (!code)
    return diagram && parts.every((p) => lookup(p)) ? (
      <Bench diagram={diagram} />
    ) : (
      <p>Комплект деталей недоступен.</p>
    );
  const entry = lookup(code);
  if (!entry) return null;
  const { width, height } = physicalToWorld(entry.physicalSizeMm);
  return (
    <svg
      className="kd-device"
      role="img"
      data-part={entry.key}
      aria-label={entry.label}
      viewBox={'0 0 ' + width + ' ' + height}
    >
      <Artwork entry={entry} />
    </svg>
  );
}
