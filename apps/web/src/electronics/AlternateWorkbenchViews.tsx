import { useMemo, useSyncExternalStore } from 'react';
import type { SchematicDocument } from '../api';
import { catalogEntry } from './component-catalog';
import type { ElectronicsWorkbenchController } from './use-electronics-workbench';

import { schematicLayout } from './schematic-layout';

const viewportWidth = () => window.innerWidth;
function subscribeWidth(update: () => void) {
  window.addEventListener('resize', update);
  return () => window.removeEventListener('resize', update);
}

export function SchematicView({
  document,
  controller,
}: {
  document: SchematicDocument;
  controller: ElectronicsWorkbenchController;
}): JSX.Element {
  const layout = useMemo(() => schematicLayout(document), [document]);
  const available = useSyncExternalStore(subscribeWidth, viewportWidth, () => 1024);
  const compact = available <= 640;
  const edge = compact ? 192 : 267;
  const last = Math.max(0, layout.nets.length - 1);
  // Keep labels at native size. Only tighten single-digit bus spacing.
  const gap =
    compact && last < 9
      ? Math.min(24, Math.max(16, Math.floor((available - edge - 28) / Math.max(1, last))))
      : compact
        ? 24
        : 36;
  const x = (index: number) => edge + (compact ? 15 : 30) + gap * index;
  const width = x(last) + (compact ? 12 : 32);
  return (
    <section className="workbench-alternate-view workbench-schematic-view" aria-label="Схема">
      <div className="net-legend">
        Схема соединений · {layout.nets.length} сетей. Точка — соединение. Пересечение без точки —
        разные сети.
      </div>
      <svg
        viewBox={`0 0 ${width} ${layout.height}`}
        style={{ width: width, height: layout.height }}
        aria-label="Выводы и электрические сети"
      >
        {layout.nets.map((n) => (
          <g key={n.index}>
            <text
              x={x(n.index)}
              y="29"
              textAnchor="middle"
              fontSize={compact ? 10 : 13}
              fontWeight="bold"
              fill={n.color}
            >
              N{n.index + 1}
            </text>
            <path
              className="workbench-schematic-wire"
              d={`M${x(n.index)} 39V${n.ys[n.ys.length - 1]}`}
              style={{ stroke: n.color }}
            />
          </g>
        ))}
        {layout.rows.map(({ component: c, top, pins, height }) => {
          const entry = catalogEntry(c);
          const label = c.name ?? entry?.label ?? c.kind;
          const selected =
            controller.selection?.kind === 'component' && controller.selection.ids.includes(c.id);
          const select = () => controller.selectComponent(c.id, false);
          return (
            <g
              key={c.id}
              role="button"
              tabIndex={0}
              aria-label={label}
              onClick={select}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  select();
                }
              }}
              className="net-device"
            >
              <title>{label}</title>
              <rect
                x="10"
                y={top}
                width={edge - 10}
                height={height}
                rx="10"
                fill={selected ? '#e1f2ff' : 'white'}
                stroke={selected ? '#1685c3' : '#bccada'}
              />
              <foreignObject x="21" y={top + 6} width={compact ? 89 : 127} height={height - 10}>
                <div className="net-label">
                  {label}
                  {entry?.asset && !entry.simulationSupported && entry.blockReason ? (
                    <small className="workbench-schematic-model-warning">{entry.blockReason}</small>
                  ) : null}
                  <small>{c.value ? c.value + ' ' + (entry?.unit ?? '') : ''}</small>
                </div>
              </foreignObject>
              {pins.length === 0 ? (
                <text x={edge - 10} y={top + 29} textAnchor="end" fill="#637384">
                  Нет связей
                </text>
              ) : null}
              {pins.map(({ pin, y, net }) => (
                <g key={pin} data-terminal={pin}>
                  <title>
                    {label} · {pin} · N{net.index + 1}
                  </title>
                  <text x={edge - 9} y={y + 4} textAnchor="end" fontSize={compact ? 10 : 12}>
                    {pin}
                  </text>
                  <path d={`M${edge} ${y}H${x(net.index)}`} stroke="white" strokeWidth="6" />
                  <path d={`M${edge} ${y}H${x(net.index)}`} stroke={net.color} strokeWidth="2" />
                  <circle cx={edge} cy={y} r="3" fill={net.color} />
                  <circle cx={x(net.index)} cy={y} r="5" fill={net.color} />
                </g>
              ))}
            </g>
          );
        })}
      </svg>
    </section>
  );
}

export function BomView({ document }: { document: SchematicDocument }): JSX.Element {
  const rows = useMemo(() => {
    const grouped = new Map<string, { names: string[]; component: string; count: number }>();
    for (const component of document.components.filter((item) => item.kind !== 'wire')) {
      const entry = catalogEntry(component);
      const key = `${entry?.key ?? component.kind}:${component.variantId ?? ''}:${component.value}`;
      const row = grouped.get(key);
      const name = component.name ?? entry?.label ?? component.kind;
      if (row) {
        row.count += 1;
        row.names.push(name);
      } else {
        const value = component.value ? `${component.value} ${entry?.unit ?? ''}`.trim() : '';
        grouped.set(key, {
          names: [name],
          component: [value, entry?.label ?? component.kind].filter(Boolean).join(' '),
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
