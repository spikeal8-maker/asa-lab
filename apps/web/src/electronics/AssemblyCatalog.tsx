import { memo, useState } from 'react';
import { assemblies, buildAssembly } from './assemblies';
import type { SchematicDocument } from '../api';
import { catalogEntry, renderedSize, visualAsset } from './component-catalog';
import { sceneBounds, terminalPositionInDocument } from './workbench-document';
import type { Assembly } from './assemblies';

const Preview = memo(function Preview({ recipe }: { recipe: Assembly }) {
  const doc = buildAssembly(
    {
      schemaVersion: 4,
      components: [],
      connections: [],
      simulation: { running: false, maxIterations: 24 },
      viewport: { x: 0, y: 0, zoom: 1 },
    },
    recipe,
  );
  const parts = doc.components.map((part) => {
    const entry = catalogEntry(part)!;
    const size = renderedSize(entry, part.rotation);
    return { part, entry, ...part.position, ...size };
  });
  const endpoint = (e: { componentId: string; terminal: string }) =>
    terminalPositionInDocument(
      doc,
      doc.components.find((c) => c.id === e.componentId)!,
      e.terminal,
    )!;
  const bounds = sceneBounds(doc, true)!;
  const left = bounds.minX - 14,
    top = bounds.minY - 14;
  const width = bounds.maxX - left + 14,
    height = bounds.maxY - top + 14;
  return (
    <svg
      className="assembly-preview"
      aria-label={recipe.title}
      viewBox={[left, top, width, height].join(' ')}
      role="img"
    >
      {parts.map(({ part, entry, x, y, width, height }) => (
        <image
          key={part.id}
          href={visualAsset(entry, part)}
          x={x}
          y={y}
          width={width}
          height={height}
          transform={`rotate(${part.rotation ?? 0} ${x + width / 2} ${y + height / 2})`}
        />
      ))}
      {doc.connections.map((w) => (
        <polyline
          key={w.id}
          points={[endpoint(w.from), ...(w.vertices ?? []), endpoint(w.to)]
            .map((p) => p.x + ',' + p.y)
            .join(' ')}
          stroke={w.color}
          strokeWidth="1.35"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
          fill="none"
        />
      ))}
    </svg>
  );
});

export type InstallAssembly = (
  build: (base: SchematicDocument) => SchematicDocument,
  title: string,
) => void;
export function AssemblyCatalog({
  install,
  empty,
  running,
  busy,
  query,
}: {
  install: InstallAssembly;
  empty: boolean;
  running: boolean;
  busy: boolean;
  query: string;
}) {
  const [error, setError] = useState('');
  const matches = assemblies
    .filter((a) => a.id === 'four-digits' || a.id === 'reverse-pair')
    .filter((a) =>
      [a.title, a.guide, ...a.parts.map((p) => catalogEntry(p[1])?.label)]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    );
  return (
    <section className="assembly-list" aria-label="Готовые сборки">
      <p role="status">
        {error ||
          (running
            ? 'Остановите моделирование перед добавлением.'
            : !empty
              ? 'Для сборки нужен пустой проект. Ваша цепь останется без изменений.'
              : matches.length
                ? ''
                : 'Сборок по этому запросу нет.')}
      </p>
      {matches.map((recipe) => (
        <article key={recipe.id}>
          <strong>{recipe.title}</strong>
          <Preview recipe={recipe} />
          <details>
            <summary>Как запустить · {recipe.parts.length} деталей</summary>
            <p>{recipe.guide}</p>
            <ul>
              {recipe.parts.map(([id, type, , , props]) => (
                <li key={id}>
                  {catalogEntry(type)?.label}
                  {props?.value && type === 'resistor-axial' ? ' · ' + props.value + ' Ом' : ''}
                </li>
              ))}
            </ul>
          </details>
          <button
            type="button"
            disabled={!empty || running || busy}
            data-assembly={recipe.id}
            onClick={() => {
              try {
                setError('');
                install((base) => buildAssembly(base, recipe), recipe.title);
              } catch {
                setError('Не удалось собрать цепь. Проверьте доступность компонентов.');
              }
            }}
          >
            Собрать на поле
          </button>
        </article>
      ))}
    </section>
  );
}
