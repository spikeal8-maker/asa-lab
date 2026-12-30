import { createPortal } from 'react-dom';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  type StudioAssemblyDocument,
  generateStudioSimple,
  type StudioBlockWorkspace,
  type StudioDriveProgram,
} from '@asa-lab/robotics/document';
import { StudioProgramMonitor } from './StudioDriveBlocks';
import { StudioIcon } from './StudioIcon';
import './studio-examples.css';

import { studioExamples, exampleWorkspace, type StudioExample } from './studio-lessons';

interface Props {
  readonly assembly?: StudioAssemblyDocument | undefined;
  readonly model?: StudioAssemblyDocument['selected'] | undefined;
  readonly running: boolean;
  readonly mode: NonNullable<StudioDriveProgram['mode']>;
  readonly onApply: (workspace: StudioBlockWorkspace, source: string) => boolean;
}

/** Program-only opening preserves the project field, assembly and inactive text/blocks. */
export function StudioExampleLibrary({ running, mode, onApply, assembly, model = 'user' }: Props) {
  const first = ['drive-ramp', 'encoder-one-turn', 'distance-stop', 'keyboard-drive'];
  const examples = studioExamples
    .filter((e) => e.family === (model.startsWith('arm-') ? 'arm' : 'mobile'))
    .map((example) => {
      const algorithm = example.algorithm.split(' В Arduino')[0]!;
      return {
        ...example,
        algorithm,
        sensors: example.id === 'line' ? 'Два датчика линии' : example.sensors,
        folder: first.includes(example.id) ? ['Первые шаги', 'Моторы и датчики'] : example.folder,
      };
    })
    .sort((a, b) => Number(first.includes(b.id)) - Number(first.includes(a.id)));
  const folders = [...new Set(examples.map((e) => e.folder[0]))];
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<StudioExample | null>(null);
  const [view, setView] = useState<Props['mode']>(mode);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const library = useRef<HTMLDivElement>(null);
  const lastChoice = useRef('');
  const title = useId();
  const graph = useMemo(
    () => selected && exampleWorkspace(selected, model, assembly),
    [selected, model, assembly],
  );
  const source = useMemo(() => (graph ? generateStudioSimple(graph, false) : ''), [graph]);
  const cpp = useMemo(() => (graph ? generateStudioSimple(graph, true) : ''), [graph]);
  function close() {
    dialog.current?.close();
    setOpen(false);
    setSelected(null);
    const triggerElement = trigger.current;
    if (triggerElement?.offsetWidth) triggerElement.focus();
    else
      triggerElement?.closest('.sa-extra')?.querySelector<HTMLButtonElement>('.sa-more')?.focus();
  }
  useEffect(() => {
    if (!open) return;
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, [open]);
  useEffect(() => {
    if (running) {
      setOpen(false);
      setSelected(null);
    }
  }, [running]);
  useEffect(() => {
    if (!open) return;
    if (selected) dialog.current?.querySelector<HTMLButtonElement>('header button')?.focus();
    else {
      const buttons = Array.from(
        library.current?.querySelectorAll<HTMLButtonElement>('[data-example]') ?? [],
      );
      (
        buttons.find((button) => button.dataset.example === lastChoice.current) ?? buttons[0]
      )?.focus();
    }
  }, [open, selected]);
  function choose(example: StudioExample) {
    lastChoice.current = example.id;
    setView(mode);
    setSelected(example);
  }
  const button = (
    <button
      ref={trigger}
      type="button"
      className="studio-examples-trigger"
      disabled={running}
      title="Примеры программ"
      aria-label="Примеры программ"
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={() => {
        setSelected(null);
        setOpen(true);
      }}
    >
      <StudioIcon name="examples" />
      <span>Примеры</span>
    </button>
  );
  return (
    <>
      {button}
      {open &&
        createPortal(
          <dialog
            ref={dialog}
            className={
              'studio-example-dialog ' +
              (selected ? 'studio-example-detail' : 'studio-example-list')
            }
            aria-labelledby={title}
            onCancel={(event) => {
              event.preventDefault();
              close();
            }}
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                const box = event.currentTarget.getBoundingClientRect();
                if (
                  event.clientX < box.left ||
                  event.clientX > box.right ||
                  event.clientY < box.top ||
                  event.clientY > box.bottom
                )
                  close();
              }
            }}
          >
            <header>
              <strong id={title}>{selected?.title ?? 'Примеры программ'}</strong>
              <button type="button" aria-label="Закрыть" title="Закрыть" onClick={close}>
                ×
              </button>
            </header>
            {selected && graph ? (
              <>
                <div className="studio-example-content">
                  <dl>
                    {[
                      ['Цель', selected.goal],
                      ['Сложность', selected.difficulty],
                      ['Старт и подготовка', selected.preparation],
                      [
                        'Совместимые поля',
                        selected.compatibleFields.map((f) => f.label).join(', '),
                      ],
                      ['Сборка', selected.assembly],
                      ['Датчики и ввод', selected.sensors],
                      ['Алгоритм', selected.algorithm],
                      ['Результат', selected.result],
                      ['Остановка', selected.stopping],
                    ].map(([label, value]) => (
                      <div key={label}>
                        <dt>{label}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                  </dl>
                  <div
                    className="studio-example-tabs"
                    role="group"
                    aria-label="Предпросмотр программы"
                  >
                    <button
                      type="button"
                      aria-pressed={view === 'blocks'}
                      onClick={() => setView('blocks')}
                    >
                      Блоки
                    </button>
                    <button
                      type="button"
                      aria-pressed={view === 'cpp'}
                      onClick={() => setView('cpp')}
                    >
                      C++
                    </button>
                    <button
                      type="button"
                      aria-pressed={view === 'python'}
                      onClick={() => setView('python')}
                    >
                      Python
                    </button>
                  </div>
                  {view === 'blocks' ? (
                    <div className="studio-example-graph">
                      <StudioProgramMonitor workspace={graph} arduinoWorkspace="" source={source} />
                    </div>
                  ) : (
                    <pre
                      className="studio-example-source"
                      aria-label={view === 'cpp' ? 'C++ примера' : 'Python примера'}
                    >
                      {view === 'cpp' ? cpp : source}
                    </pre>
                  )}
                </div>
                <footer>
                  <button type="button" onClick={() => setSelected(null)}>
                    К примерам
                  </button>
                  <button
                    type="button"
                    className="studio-example-apply"
                    disabled={running}
                    onClick={() => {
                      if (onApply(graph, mode === 'cpp' ? cpp : source)) close();
                    }}
                  >
                    Открыть программу
                  </button>
                </footer>
              </>
            ) : (
              <div ref={library} className="studio-example-content">
                <div className="studio-example-library-actions">
                  <span>{examples.length} примеров</span>
                  <button
                    type="button"
                    aria-label="Раскрыть все папки"
                    title="Раскрыть все папки"
                    onClick={() =>
                      library.current?.querySelectorAll('details').forEach((folder) => {
                        folder.open = true;
                      })
                    }
                  >
                    ＋
                  </button>
                  <button
                    type="button"
                    aria-label="Свернуть все папки"
                    title="Свернуть все папки"
                    onClick={() =>
                      library.current?.querySelectorAll('details').forEach((folder) => {
                        folder.open = false;
                      })
                    }
                  >
                    −
                  </button>
                </div>
                {folders.map((folder) => {
                  const group = examples.filter((e) => e.folder[0] === folder);
                  return (
                    <details key={folder} open>
                      <summary>{folder}</summary>
                      {[...new Set(group.map((e) => e.folder[1]))].map((category) => (
                        <details key={category} open>
                          <summary>{category}</summary>
                          {group
                            .filter((e) => e.folder[1] === category)
                            .map((example) => (
                              <button
                                type="button"
                                key={example.id}
                                data-example={example.id}
                                title={example.goal}
                                onClick={() => choose(example)}
                              >
                                {example.title}
                              </button>
                            ))}
                        </details>
                      ))}
                    </details>
                  );
                })}
              </div>
            )}
          </dialog>,
          trigger.current?.closest('.studio-v29') ?? document.body,
        )}
    </>
  );
}
