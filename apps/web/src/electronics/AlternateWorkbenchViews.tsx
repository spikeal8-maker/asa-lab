import { moduleDrawing, branches, CircuitSymbol, symbolOf } from './circuit-symbols';
import { useMemo } from 'react';
import type { SchematicDocument } from '../api';
import { catalogEntry } from './component-catalog';
import { isLineSensor, lineSensorType } from './line-sensor';
import type { ElectronicsWorkbenchController } from './use-electronics-workbench';
import { schematicLayout } from './schematic-layout';

// The SPST slider is closed on the left. A button closes when pressed.
function contactClosed(c: SchematicDocument['components'][number]) {
  return c.componentTypeId === 'switch-spst' ? c.state !== true : c.state === true;
}

export function SchematicView({
  document,
  controller,
}: {
  document: SchematicDocument;
  controller: ElectronicsWorkbenchController;
}) {
  const { drawing, paths } = useMemo(() => {
    const drawing = schematicLayout(document);
    return { drawing, paths: branches(drawing.rows) };
  }, [document]);
  const modules = drawing.rows.filter((r) => !symbolOf(r));
  const serial = new Map<string, number>();
  const ref = new Map(
    drawing.rows.map((r) => {
      const code = symbolOf(r) || 'A';
      const n = (serial.get(code) ?? 0) + 1;
      serial.set(code, n);
      return [r.component.id, code + n];
    }),
  );
  const width = Math.max(340, ...paths.map((path) => path.length * 100 + 80));
  let y = 10;
  const node = (n: number) => 'N' + (n + 1);
  const select = (id: string) => controller.selectComponent(id, false);
  function clickable(id: string) {
    return {
      tabIndex: 0,
      role: 'button',
      className: 'circuit-device',
      onClick: () => select(id),
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          select(id);
        }
      },
    };
  }
  function partValue(c: SchematicDocument['components'][number], kind: string) {
    return kind === 'R'
      ? c.value >= 1000
        ? c.value / 1000 + ' кОм'
        : c.value + ' Ом'
      : kind === 'GB'
        ? c.value + ' В'
        : kind === 'C'
          ? c.value + ' ' + (catalogEntry(c)?.unit ?? '')
          : kind === 'G'
            ? c.value + ' Гц'
            : '';
  }
  const hub = modules.length === 1 ? modules[0]?.component : undefined;
  const layout = hub ? moduleDrawing(paths, modules[0]!) : null;
  if (hub && layout) {
    const name = catalogEntry(hub)?.label ?? hub.name ?? hub.kind;
    return (
      <section
        className="workbench-alternate-view workbench-schematic-view"
        aria-label="Принципиальная схема"
      >
        <svg
          className="circuit-print"
          style={{ width: 320, height: layout.height }}
          viewBox={`0 0 320 ${layout.height}`}
          aria-label="Принципиальная схема"
        >
          <g {...clickable(hub.id)}>
            <text x="160" y="26">
              {ref.get(hub.id)} · {name}
            </text>
            <rect x="10" y="42" width="100" height={layout.height - 62} fill="white" />
          </g>
          {layout.nodes.map(({ net, pin, y, dot }, i) => (
            <g key={i} transform={`translate(0 ${y})`}>
              {pin ? (
                <>
                  <text x="98" y="4" style={{ textAnchor: 'end' }} fontSize="11">
                    {isLineSensor(hub) ? (catalogEntry(hub)?.terminals[pin]?.label ?? pin) : pin}
                  </text>
                  <path d="M110 0H212" />
                </>
              ) : (
                <path d="M192 0H212" />
              )}
              <text x="234" y="4">
                {node(net)}
              </text>
              {dot && <circle cx="192" r="3" fill="currentColor" />}
            </g>
          ))}
          {layout.parts.map(({ row, pin, y }) => {
            const c = row.component;
            const kind = symbolOf(row);
            return (
              <g {...clickable(c.id)} key={c.id} transform={`translate(192 ${y})`}>
                <title>{catalogEntry(c)?.label ?? c.name}</title>
                <path d="M0 -46V-30M0 30V46" />
                <CircuitSymbol
                  kind={kind}
                  closed={contactClosed(c)}
                  vertical
                  leadingPin={pin}
                  electrolytic={c.componentTypeId === 'electrolytic-capacitor'}
                />
                <text x="32" y="-3" style={{ textAnchor: 'start' }}>
                  {ref.get(c.id)}
                </text>
                <text x="32" y="15" style={{ textAnchor: 'start' }}>
                  {partValue(c, kind)}
                </text>
              </g>
            );
          })}
        </svg>
      </section>
    );
  }
  const lines = paths.map((path) => {
    const first = path[0]!,
      last = path[path.length - 1]!;
    const loop = first.left.net === last.right.net && first.left.net.ys.length === 2;
    const cy = y + 54;
    y += loop ? 130 : 106;
    const length = path.length * 100;
    return (
      <g key={first.row.component.id} transform={`translate(${(width - length) / 2} ${cy})`}>
        {path.map(({ row, left }, i) => {
          const c = row.component;
          const kind = symbolOf(row);
          const label = catalogEntry(c)?.label ?? c.name;
          const value = partValue(c, kind);
          return (
            <g key={c.id} {...clickable(c.id)} transform={`translate(${50 + 100 * i} 0)`}>
              <title>{label}</title>
              <rect x="-45" y="-50" width="90" height="88" fill="transparent" stroke="none" />
              <text y="-30">{ref.get(c.id)}</text>
              <text y={kind === 'G' ? 39 : 32}>{value}</text>
              <path d="M-50 0H-30M30 0H50" />
              <CircuitSymbol
                kind={kind}
                closed={contactClosed(c)}
                leadingPin={left.pin}
                electrolytic={c.componentTypeId === 'electrolytic-capacitor'}
              />
            </g>
          );
        })}
        {loop ? (
          <path d={`M0 0V52H${length}V0`} />
        ) : (
          <>
            <text x="-20" y="4">
              {node(first.left.net.index)}
            </text>
            <text x={length + 20} y="4">
              {node(last.right.net.index)}
            </text>
          </>
        )}
      </g>
    );
  });
  const devices = modules.map(({ component: c, pins }) => {
    const top = y + 30;
    const entry = catalogEntry(c);
    const label = (isLineSensor(c) && c.name) || entry?.label || c.name || c.kind;
    const height = Math.max(46, Math.ceil(pins.length / 2) * 26 + 18);
    y = top + height + 26;
    return (
      <g key={c.id} {...clickable(c.id)} transform={`translate(${width / 2} ${top})`}>
        <title>{label}</title>
        <text y="-12">
          {ref.get(c.id)} · {label.length > 36 ? label.slice(0, 34) + '…' : label}
        </text>
        <rect x="-104" width="208" height={height} fill="white" />
        {!pins.length && <text y="28">Нет подключений</text>}
        {entry?.asset && !entry.simulationSupported && (
          <g className="workbench-schematic-model-warning">
            <title>{entry.blockReason}</title>
            <circle cx="112" cy="-14" r="5" />
          </g>
        )}
        {pins.map(({ pin, net }, i) => {
          const side = i % 2 ? 1 : -1;
          return (
            <g key={pin} transform={`translate(0 ${22 + Math.floor(i / 2) * 26})`}>
              <path d={`M${104 * side} 0h${27 * side}`} />
              <text x={side * 150} y="4">
                {node(net.index)}
              </text>
              <text
                x={side * 94}
                y="4"
                style={{ textAnchor: side === 1 ? 'end' : 'start' }}
                fontSize="11"
              >
                {isLineSensor(c) ? (entry?.terminals[pin]?.label ?? pin) : pin}
              </text>
            </g>
          );
        })}
      </g>
    );
  });
  return (
    <section
      className="workbench-alternate-view workbench-schematic-view"
      aria-label="Принципиальная схема"
    >
      {!drawing.rows.length ? (
        <p>Добавьте компоненты на рабочее поле.</p>
      ) : (
        <svg
          className="circuit-print"
          style={{ width, height: y }}
          viewBox={`0 0 ${width} ${y}`}
          aria-label="Принципиальная схема"
        >
          {lines}
          {devices}
        </svg>
      )}
      {modules.length > 0 && drawing.nets.length > 0 ? (
        <p>Одинаковые обозначения N1, N2 и т. д. указывают на общие узлы.</p>
      ) : null}
    </section>
  );
}

export function BomView({ document }: { document: SchematicDocument }): JSX.Element {
  const rows = useMemo(() => {
    const grouped = new Map<string, { names: string[]; component: string; count: number }>();
    for (const component of document.components.filter((item) => item.kind !== 'wire')) {
      const entry = catalogEntry(component);
      const probe = lineSensorType(component);
      const model = probe ?? entry?.key ?? component.kind;
      const key = `${model}:${component.variantId ?? ''}:${component.value}`;
      const row = grouped.get(key);
      const name = component.name ?? entry?.label ?? component.kind;
      if (row) {
        row.count += 1;
        row.names.push(name);
      } else {
        const value =
          component.value && !isLineSensor(component)
            ? `${component.value} ${entry?.unit ?? ''}`.trim()
            : '';
        grouped.set(key, {
          names: [name],
          component: [value, (probe ? entry?.familyLabel : entry?.label) ?? component.kind]
            .filter(Boolean)
            .join(' '),
          count: 1,
        });
      }
    }
    return [...grouped.values()].sort((left, right) =>
      left.component.localeCompare(right.component, 'ru'),
    );
  }, [document]);
  return (
    <section
      className="workbench-alternate-view workbench-bom-view"
      aria-label="Список компонентов"
    >
      <div className="workbench-bom-card">
        <h2>Список компонентов</h2>
        <p>{rows.reduce((sum, row) => sum + row.count, 0)} компонентов в проекте</p>
        <table>
          <thead>
            <tr>
              <th>Имя</th>
              <th>Количество</th>
              <th>Компонент</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.component}:${row.names.join(':')}`}>
                <td>
                  {row.names.map((name, index) => (
                    <div key={index}>{name}</div>
                  ))}
                </td>
                <td>{row.count}</td>
                <td>{row.component}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
