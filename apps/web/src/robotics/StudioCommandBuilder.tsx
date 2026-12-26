import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  generateStudioSimple,
  isStudioStep,
  parseStudioBlockWorkspace,
  studioFieldOptions,
  studioSteps,
  STUDIO_DRIVE_MAX_SOURCE_LENGTH,
  type StudioBlockWorkspace,
} from '@asa-lab/robotics/document';
import {
  availableCommands,
  blockTemplate,
  choices,
  isValue,
  slotLabels,
  type Hardware,
  type Command,
  type Category,
} from './studio-actions';
import './studio-actions.css';

type Block = StudioBlockWorkspace['blocks']['blocks'][number];
type Place = { parent: Block; key: string; label: string };
type Pad = { node: Block; key: string; text: boolean; value: string };
const names: Record<string, string> = {
  ANALOG: 'аналоговый',
  DIGITAL: 'цифровой',
  INPUT: 'вход',
  OUTPUT: 'выход',
  INPUT_PULLUP: 'вход с подтяжкой',
  FORWARD: 'вперёд',
  BACKWARD: 'назад',
  LEFT: 'левый',
  RIGHT: 'правый',
  ALL: 'оба',
  ADD: '+',
  SUB: '−',
  MUL: '×',
  DIV: '÷',
  LT: '<',
  GT: '>',
  LE: '≤',
  GE: '≥',
  EQ: '=',
  ON: 'вкл',
  OFF: 'выкл',
  LINE: 'с новой строки',
  NONE: 'в той же строке',
  TRUE: 'да',
  FALSE: 'нет',
  UP: 'вверх',
  DOWN: 'вниз',
  SECONDS: 'с',
  MILLISECONDS: 'мс',
  MICROSECONDS: 'мкс',
  pen: 'перо',
  gripper: 'захват',
  suction: 'присоска',
  SPEED: 'скорость',
  POWER: 'мощность',
  TIME: 'время',
  COUNT: 'счётчик',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Space: 'пробел',
};
const labels: Record<string, string> = {
  DIRECTION: 'Направление',
  UNIT: 'Единица',
  NAME: 'Переменная',
  OP: 'Операция',
  PORT: 'Дальномер',
  INDEX: 'Датчик',
  JOINT: 'Ось',
  MOTOR: 'Мотор',
  ACTIVE: 'Состояние',
  TOOL: 'Инструмент',
  ENDING: 'Перенос строки',
  KEY: 'Клавиша',
  CHANNEL: 'Канал',
  MODE: 'Режим',
  VALUE: 'Значение',
};
const title = (type: string) => choices.find(([id]) => id === type)?.[1] ?? type;
const split = ['lesson_if_else', 'studio_if_distance', 'studio_if_mark'];
const loop = ['lesson_for', 'lesson_stride', 'lesson_forever', 'lesson_while', 'asa_repeat'];
const branch = (type: string) =>
  loop.includes(type) || split.includes(type) || type === 'lesson_if';
function options(node: Block, key: string, h: Hardware) {
  return studioFieldOptions(node.type)[key]?.filter((v) => {
    if (key === 'DIRECTION' && v === 'RANGE') return false;
    if (key === 'JOINT') return Number(v) <= h.axes;
    if (key === 'INDEX')
      return Number(v) < h.lineCount || (Number(v) >= 3 && Number(v) < 3 + h.rear);
    return true;
  });
}
function editGraph(graph: StudioBlockWorkspace, transform: (copy: (n: Block) => Block) => void) {
  const next = structuredClone(graph);
  const nodes = new Map<Block, Block>();
  function visit(old: Block, copy: Block) {
    nodes.set(old, copy);
    if (old.next?.block) visit(old.next.block, copy.next!.block!);
    for (const [name, input] of Object.entries(old.inputs ?? {})) {
      const twin = copy.inputs![name]!;
      if (input.block) visit(input.block, twin.block!);
      if (input.shadow) visit(input.shadow, twin.shadow!);
    }
  }
  graph.blocks.blocks.forEach((b, i) => visit(b, next.blocks.blocks[i]!));
  transform((n) => nodes.get(n)!);
  return parseStudioBlockWorkspace(next);
}
function connect(parent: Block, key: string, b: Block | undefined) {
  if (key === 'next') {
    if (b) parent.next = { block: b };
    else delete parent.next;
  } else if (b) (parent.inputs ??= {})[key] = { block: b };
  else delete parent.inputs?.[key];
}

function ValuePad({
  pad,
  onCancel,
  onSet,
}: {
  pad: Pad;
  onCancel: () => void;
  onSet: (s: string) => void;
}) {
  const [value, setValue] = useState(pad.value);
  const [fresh, setFresh] = useState(true);
  const [letters, setLetters] = useState('АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ');
  function choose(s: string) {
    setValue(s);
    setFresh(false);
  }
  const digits = '1234567890';
  const valid = pad.text
    ? value.length <= 512
    : /^-?\d+(\.\d+)?$/.test(value) && value.length <= 24 && Number.isFinite(Number(value));
  return (
    <div className="sa-pad">
      <div>
        <button type="button" onClick={onCancel}>
          Отмена
        </button>
        <output aria-label="Новое значение" data-fresh={fresh}>
          {value || '…'}
        </output>
        <button type="button" className="sa-primary" disabled={!valid} onClick={() => onSet(value)}>
          Готово
        </button>
      </div>
      {pad.text ? (
        <div>
          {['Старт', 'Стоп', 'Готово', 'Да', 'Нет', 'Привет!'].map((s) => (
            <button
              type="button"
              key={s}
              aria-label={'Вставить «' + s + '»'}
              onClick={() => choose(s)}
            >
              {s}
            </button>
          ))}
        </div>
      ) : (
        <div>
          {[0, 0.5, 1, 2, 5, 10, 20, 45, 50, 90, 100, 180].map((n) => (
            <button
              type="button"
              key={n}
              aria-label={'Значение ' + n}
              onClick={() => choose(String(n))}
            >
              {n}
            </button>
          ))}
        </div>
      )}
      <div className={pad.text ? 'sa-alpha' : 'sa-digits'}>
        {Array.from(pad.text ? letters : digits + '.').map((s) => (
          <button
            type="button"
            key={s}
            onClick={() => {
              const prior = fresh ? '' : value;
              if (s === '.' && prior.includes('.')) return;
              choose(prior + (s === '.' && (!prior || prior === '-') ? '0.' : s));
            }}
          >
            {s}
          </button>
        ))}
        <button
          type="button"
          aria-label="Стереть символ"
          onClick={() => choose(value.slice(0, -1))}
        >
          ⌫
        </button>
      </div>
      <div>
        {pad.text ? (
          <>
            {[
              'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ',
              'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
              digits + '.,!?+-',
            ].map((k) => (
              <button type="button" key={k} onClick={() => setLetters(k)}>
                {k.slice(0, 3)}
              </button>
            ))}
            <button
              type="button"
              onClick={() =>
                setLetters(
                  letters.toLowerCase() === letters ? letters.toUpperCase() : letters.toLowerCase(),
                )
              }
            >
              Аа
            </button>
            <button type="button" onClick={() => choose(value + ' ')}>
              Пробел
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => choose(value.startsWith('-') ? value.slice(1) : '-' + value)}
            >
              ±
            </button>
            {[-10, -1, 1, 10].map((n) => (
              <button
                type="button"
                key={n}
                onClick={() => choose(String(Number((Number(value || 0) + n).toFixed(8))))}
              >
                {n > 0 ? '+' : ''}
                {n}
              </button>
            ))}
          </>
        )}
        <button type="button" onClick={() => choose('')}>
          Очистить
        </button>
      </div>
    </div>
  );
}

interface Props {
  initial: StudioBlockWorkspace;
  fromBlocks?: StudioBlockWorkspace | undefined;
  manual: boolean;
  mode: 'blocks' | 'python' | 'cpp';
  hardware: Hardware;
  onApply: (ws: StudioBlockWorkspace, source: string) => void;
  onCancel: () => void;
}
export function StudioCommandBuilder({
  initial,
  fromBlocks,
  manual,
  mode,
  hardware,
  onApply,
  onCancel,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [graph, setGraph] = useState(initial);
  const [undo, setUndo] = useState<StudioBlockWorkspace[]>([]);
  const [place, setPlace] = useState<Place>();
  const [category, setCategory] = useState<Category>('Движение');
  const [pad, setPad] = useState<Pad & { session: number }>();
  function openPad(next: Pad) {
    // Fields can share both the key and the value. Shadow blocks need not have an id.
    setPad((current) =>
      current?.node === next.node && current.key === next.key
        ? current
        : { ...next, session: (current?.session ?? 0) + 1 },
    );
  }
  const [problem, setProblem] = useState('');
  const [code, setCode] = useState(false);
  const [picker, setPicker] = useState(false);
  const available = availableCommands(hardware);
  const first = graph.blocks.blocks.find((b) => b.type === 'robot_start')!;
  const target = place ?? { parent: first, key: 'DO', label: 'При запуске' };
  const expression = !['DO', 'ELSE', 'next'].includes(target.key);
  function insideLoop(node: Block, inside = false): boolean {
    if (node === target.parent) return inside || (loop.includes(node.type) && target.key === 'DO');
    for (const k of ['DO', 'ELSE']) {
      const child = node.inputs?.[k]?.block;
      if (child && insideLoop(child, inside || loop.includes(node.type))) return true;
    }
    return !!node.next?.block && insideLoop(node.next.block, inside);
  }
  const inLoop = graph.blocks.blocks.some((b) => insideLoop(b));
  const entries = available.filter(
    ([id]) =>
      id !== 'asa_text' &&
      (inLoop || !['lesson_break', 'lesson_continue'].includes(id)) &&
      isValue(id) === expression &&
      (!['studio_set', 'studio_change'].includes(id) || target.parent.type === 'robot_start') &&
      (id !== 'asa_number' || expression),
  );
  const categories = [...new Set(entries.map((e) => e[2]))];
  const active = categories.includes(category) ? category : categories[0];
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  function change(transform: (copy: (n: Block) => Block) => void) {
    try {
      const next = editGraph(graph, transform);
      setUndo([...undo.slice(-29), graph]);
      setGraph(next);
      setPad(undefined);
      setPlace(undefined);
      setPicker(false);
      setProblem('');
      setCode(false);
    } catch {
      setProblem('Не удалось добавить команду. Проверьте вложенность и размер программы.');
    }
  }
  function pick(parent: Block, key: string, label: string) {
    setPlace({ parent, key, label });
    setPicker(true);
    setPad(undefined);
    setProblem('');
    if (!['DO', 'ELSE', 'next'].includes(key))
      setCategory(key === 'CONDITION' ? 'Операторы' : 'Датчики');
    else setCategory('Движение');
  }
  function insert(type: Command) {
    change((copy) => {
      const node = blockTemplate(type, hardware.ping) as Block;
      node.id = 'step-' + crypto.getRandomValues(new Uint32Array(4)).join('-');
      if (node.fields?.INDEX === '0' && !hardware.lineCount) node.fields.INDEX = '3';
      if (type === 'asa_number' && expression) {
        const old = target.parent.inputs?.[target.key];
        const literal = old?.block ?? old?.shadow;
        if (literal?.type === 'asa_number') node.fields = { ...literal.fields };
      }
      let parent = copy(target.parent);
      const key = target.key;
      if (key === 'next') {
        if (parent.next) node.next = parent.next;
      } else if (!expression && parent.inputs?.[key]?.block) {
        parent = parent.inputs[key]!.block!;
        while (parent.next?.block) parent = parent.next.block;
        connect(parent, 'next', node);
        return;
      }
      connect(parent, key, node);
    });
  }
  function renderValue(b: Block, key: string): ReactNode {
    const input = b.inputs?.[key];
    const child = input?.block ?? input?.shadow;
    const label = slotLabels[key] ?? key;
    const text = ['lesson_write', 'asa_serial_print'].includes(b.type);
    const unit =
      b.type === 'lesson_pulse' && key === 'TIME'
        ? 'мкс'
        : isStudioStep(b.type)
          ? studioSteps[b.type].unit
          : key === 'ANGLE'
            ? '°'
            : key === 'CM'
              ? 'см'
              : key === 'SPEED' || key === 'GRIPPER'
                ? '%'
                : '';
    const numeric = child?.type === 'asa_number' || child?.type === 'asa_text';
    return (
      <span className="sa-input" key={key}>
        <small>{label}</small>
        {child && numeric && (
          <button
            type="button"
            className="sa-value"
            aria-label={title(b.type) + ' · ' + label}
            onClick={() =>
              openPad({ node: child, key: 'VALUE', value: String(child.fields?.VALUE ?? ''), text })
            }
          >
            {String(child.fields?.VALUE ?? '') || 'Текст'} {unit}
          </button>
        )}
        {child && !numeric && (
          <span className="sa-expression">
            {title(child.type)} {params(child)}
          </span>
        )}
        {!text && (
          <button
            type="button"
            className="sa-fx"
            aria-label={'Выбрать выражение · ' + label}
            onClick={() => pick(b, key, title(b.type) + ' · ' + label)}
          >
            ƒx
          </button>
        )}
      </span>
    );
  }
  function params(b: Block): ReactNode {
    const fields = { ...studioFieldOptions(b.type), ...b.fields };
    return (
      <>
        {Object.keys(fields).map((k) => {
          const list = options(b, k, hardware);
          const current = String(b.fields?.[k] ?? list?.[0] ?? '');
          if (!list)
            return (
              <button
                type="button"
                key={k}
                onClick={() => openPad({ node: b, key: k, value: current, text: true })}
              >
                {current || 'Текст'}
              </button>
            );
          return (
            <select
              key={k}
              aria-label={labels[k] ?? k}
              value={current}
              onChange={(e) =>
                change((copy) => {
                  (copy(b).fields ??= {})[k] = e.target.value;
                })
              }
            >
              {[...new Set([current, ...list])].map((v) => (
                <option key={v} value={v}>
                  {k === 'INDEX'
                    ? '№ ' + (Number(v) + 1)
                    : k === 'MODE' && v === 'ANALOG' && b.type === 'lesson_pin_write'
                      ? 'ШИМ'
                      : (names[v] ?? v)}
                </option>
              ))}
            </select>
          );
        })}
        {Object.keys(b.inputs ?? {})
          .filter((k) => !['DO', 'ELSE'].includes(k))
          .map((k) => renderValue(b, k))}
      </>
    );
  }
  function stack(parent: Block, key: string, label: string): ReactNode {
    const rows: ReactNode[] = [];
    let previous = parent;
    for (let current = parent.inputs?.[key]?.block; current; current = current.next?.block) {
      const b = current,
        prev = previous,
        edge = prev === parent ? key : 'next';
      const item = title(b.type);
      rows.push(
        <div className="sa-row" key={rows.length} data-action={b.type}>
          <div>
            <strong>{item}</strong>
            {params(b)}
            <span className="sa-controls">
              <button
                type="button"
                aria-label={'Добавить после · ' + item}
                onClick={() => pick(b, 'next', 'После «' + item + '»')}
              >
                ＋
              </button>
              <button
                type="button"
                aria-label={'Переместить ниже · ' + item}
                disabled={!b.next?.block}
                onClick={() =>
                  change((copy) => {
                    const moved = copy(b),
                      after = moved.next!.block!;
                    connect(moved, 'next', after.next?.block);
                    connect(after, 'next', moved);
                    connect(copy(prev), edge, after);
                  })
                }
              >
                ↓
              </button>
              <button
                type="button"
                aria-label={'Удалить · ' + item}
                onClick={() => change((copy) => connect(copy(prev), edge, copy(b).next?.block))}
              >
                ×
              </button>
            </span>
          </div>
          {branch(b.type) && stack(b, 'DO', loop.includes(b.type) ? 'В цикл' : 'Тогда')}
          {split.includes(b.type) && stack(b, 'ELSE', 'Иначе')}
        </div>,
      );
      previous = b;
    }
    return (
      <section className="sa-stack">
        <header>
          <b>{label}</b>
          <button
            type="button"
            aria-label={'Добавить · ' + label}
            onClick={() => pick(parent, key, label)}
          >
            ＋ Добавить
          </button>
        </header>
        {rows}
      </section>
    );
  }
  let source = '',
    error = '';
  try {
    source = generateStudioSimple(graph, mode !== 'python');
    if (source.length > STUDIO_DRIVE_MAX_SOURCE_LENGTH) error = 'Сократите программу.';
  } catch (e) {
    error = e instanceof Error ? e.message : 'Проверьте программу.';
  }
  const output = mode === 'blocks' ? 'Блоки' : mode === 'cpp' ? 'C++' : 'Python';
  return createPortal(
    <dialog
      className="studio-actions"
      aria-label="Сборка программы"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (pad) setPad(undefined);
        else if (picker) {
          setPicker(false);
          setPlace(undefined);
        } else onCancel();
      }}
    >
      <header>
        <strong>Собрать · {output}</strong>
        <button
          type="button"
          disabled={!undo.length}
          aria-label="Отменить действие"
          onClick={() => {
            setGraph(undo.at(-1)!);
            setUndo(undo.slice(0, -1));
            setPlace(undefined);
            setPad(undefined);
            setPicker(false);
            setProblem('');
          }}
        >
          ↶
        </button>
        <button type="button" aria-pressed={code} onClick={() => setCode(!code)}>
          {code ? 'Сборка' : 'Код'}
        </button>
        <button type="button" aria-label="Закрыть без применения" onClick={onCancel}>
          ×
        </button>
      </header>
      <div className="sa-content" data-picking={picker} data-pad={!!pad}>
        <main>
          {manual && (
            <p>
              В редакторе свой текст. Перед заменой мы спросим подтверждение.{' '}
              {fromBlocks && graph === initial && (
                <button
                  type="button"
                  onClick={() => {
                    setUndo([graph]);
                    setGraph(fromBlocks);
                    setPlace(undefined);
                    setCode(false);
                  }}
                >
                  Взять блоки
                </button>
              )}
            </p>
          )}
          {code ? (
            <pre>{source}</pre>
          ) : (
            graph.blocks.blocks
              .filter((b) => ['robot_start', 'robot_forever'].includes(b.type))
              .map((b) => (
                <div key={b.type}>
                  {stack(b, 'DO', b.type === 'robot_start' ? 'При запуске' : 'Повторять всегда')}
                </div>
              ))
          )}
        </main>
        <aside>
          {pad ? (
            <ValuePad
              key={pad.session}
              pad={pad}
              onCancel={() => setPad(undefined)}
              onSet={(v) =>
                change((copy) => {
                  (copy(pad.node).fields ??= {})[pad.key] = pad.text ? v : Number(v);
                })
              }
            />
          ) : (
            <>
              <header>
                <strong>
                  {expression ? 'Заменить · ' : ''}
                  {target.label}
                </strong>
                {picker && (
                  <button
                    type="button"
                    aria-label="Закрыть выбор команды"
                    onClick={() => {
                      setPlace(undefined);
                      setPicker(false);
                    }}
                  >
                    ×
                  </button>
                )}
              </header>
              <nav>
                {categories.map((c) => (
                  <button
                    type="button"
                    key={c}
                    aria-pressed={active === c}
                    onClick={() => setCategory(c)}
                  >
                    {c}
                  </button>
                ))}
              </nav>
              <div className="sa-catalog">
                {entries
                  .filter((e) => e[2] === active)
                  .map(([id, label]) => (
                    <button type="button" key={id} data-command={id} onClick={() => insert(id)}>
                      {label}
                    </button>
                  ))}
              </div>
            </>
          )}
        </aside>
      </div>
      <footer>
        {problem || error ? (
          <span role="alert">{problem || error}</span>
        ) : (
          <span>Выберите число или нажмите ƒx для датчика и формулы</span>
        )}
        <button
          type="button"
          className="sa-primary"
          disabled={!!error || !!pad || !undo.length}
          onClick={() => onApply(graph, source)}
        >
          Применить
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}
