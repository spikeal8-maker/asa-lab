import { useMemo, useState } from 'react';
import { assemblyCsv, assemblyItems } from './studio-assembly-list';
import type { StudioRoverPreset, StudioRoverSettings } from './studio-rover';
import './studio-assembly-list.css';

interface Props {
  model: StudioRoverPreset;
  settings: StudioRoverSettings | undefined;
  name: string;
  allowExport: boolean;
}

function AssemblyTable({ model, settings, name, allowExport }: Props) {
  const rows = useMemo(() => assemblyItems(model, settings), [model, settings]);
  const [failed, setFailed] = useState(false);

  function download() {
    setFailed(false);
    try {
      const blob = new Blob([assemblyCsv(name, rows)], { type: 'text/csv;charset=utf-8' });
      const link = document.createElement('a');
      const url = URL.createObjectURL(blob);
      try {
        link.href = url;
        link.download = model === 'round' ? 'asa-lab-n20.csv' : 'asa-lab-tt.csv';
        document.body.append(link);
        link.click();
      } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch {
      setFailed(true);
    }
  }

  if (!rows.length) return <p>В сборке пока нет деталей.</p>;
  return (
    <>
      {allowExport && (
        <button type="button" onClick={download}>
          Скачать CSV
        </button>
      )}
      {failed && <p role="alert">Не удалось скачать список. Попробуйте ещё раз.</p>}
      {rows.some(({ unit }) => unit === 'компл.') && (
        <p>Штатный крепёж указан комплектом. Добавленный вручную учтён отдельно.</p>
      )}
      <table aria-label={'Детали робота «' + name + '»'}>
        <thead>
          <tr>
            <th scope="col">Деталь и код в ASA Lab</th>
            <th scope="col">Кол-во</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ code, label, quantity, unit }) => (
            <tr key={code}>
              <th scope="row">
                {label}
                <small>{code}</small>
              </th>
              <td>
                {quantity} {unit}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

export function StudioAssemblyList(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="studio-assembly-list"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Список деталей</summary>
      {open && <AssemblyTable {...props} />}
    </details>
  );
}
