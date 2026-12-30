import { useState } from 'react';

type Reading = 'load' | 'pull' | 'force1' | 'force2' | 'depth1' | 'depth2';
type Draft = Partial<Record<Reading, string>>;
type Result = { grip?: number; radialNPerMm?: number };

function estimate(draft: Draft): Result | string {
  const reading = (id: Reading) => {
    const raw = draft[id]?.trim().replace(',', '.') ?? '';
    return /^(?:\d+|\d*\.\d+)$/.test(raw) ? Number(raw) : NaN;
  };
  const result: Result = {};
  if (draft.load || draft.pull) {
    const load = reading('load'),
      pull = reading('pull');
    if (!Number.isFinite(load) || load <= 0 || !Number.isFinite(pull))
      return 'Укажите прижим больше нуля и тягу от нуля в ньютонах.';
    const grip = pull / load;
    if (grip > 2) return 'Расчётное сцепление выше 2. Проверьте силы и единицы.';
    result.grip = grip;
  }
  if (draft.force1 || draft.force2 || draft.depth1 || draft.depth2) {
    const force1 = reading('force1'),
      force2 = reading('force2');
    const depth1 = reading('depth1'),
      depth2 = reading('depth2');
    if (![force1, force2, depth1, depth2].every(Number.isFinite))
      return 'Заполните обе пары измерений неотрицательными числами.';
    if (force2 <= force1 || depth2 <= depth1)
      return 'Во втором замере нагрузка и сжатие должны быть больше, чем в первом.';
    // Subtract the baseline before dividing. Round floating-point noise at the range limits.
    const stiffness = Number(((force2 - force1) / (depth2 - depth1)).toPrecision(12));
    if (stiffness < 2 || stiffness > 100)
      return 'Расчётная жёсткость вне диапазона 2–100 Н/мм. Проверьте замеры.';
    result.radialNPerMm = stiffness;
  }
  return result;
}

const format = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 4 });

export function StudioTyreTest({
  saved,
  onApply,
}: {
  saved: Result | undefined;
  onApply: (value: Result) => boolean;
}) {
  const [draft, setDraft] = useState<Draft>({});
  const [rejected, setRejected] = useState(false);
  const result = estimate(draft);
  const ready = typeof result !== 'string' && Object.keys(result).length > 0;
  const applied =
    ready &&
    (result.grip === undefined || result.grip === saved?.grip) &&
    (result.radialNPerMm === undefined || result.radialNPerMm === saved?.radialNPerMm);

  function input(id: Reading, label: string) {
    return (
      <label>
        {label}
        <input
          inputMode="decimal"
          aria-label={label}
          value={draft[id] ?? ''}
          onChange={(event) => {
            setDraft({ ...draft, [id]: event.currentTarget.value });
            setRejected(false);
          }}
        />
      </label>
    );
  }

  return (
    <details className="studio-tyre-test">
      <summary>Расчёт по замерам</summary>
      <small>
        Заполните один или оба раздела на выбранном покрытии. В проекте сохраняются рассчитанные
        значения.
      </small>
      <strong>Сцепление при буксовании</strong>
      <small>
        На ровном поле измерьте тягу динамометром при пробуксовке. Прижим — суммарная нагрузка на те
        же ведущие колёса. Сцепление равно тяге, делённой на прижим.
      </small>
      <div>
        {input('load', 'Прижим, Н')}
        {input('pull', 'Тяга, Н')}
      </div>
      <strong>Жёсткость в 3D</strong>
      <small>
        Для одного колеса измерьте снижение оси при двух нагрузках. Разность нагрузок делится на
        разность сжатий шины и покрытия.
      </small>
      <div>
        {input('force1', 'Нагрузка 1, Н')}
        {input('depth1', 'Сжатие 1, мм')}
        {input('force2', 'Нагрузка 2, Н')}
        {input('depth2', 'Сжатие 2, мм')}
      </div>
      {typeof result === 'string' ? (
        <small role="status">{result}</small>
      ) : (
        ready && (
          <output>
            {[
              result.grip !== undefined && 'Сцепление ' + format(result.grip),
              result.radialNPerMm !== undefined &&
                'Жёсткость ' + format(result.radialNPerMm) + ' Н/мм',
            ]
              .filter(Boolean)
              .join(' · ')}
          </output>
        )
      )}
      {rejected && <small role="alert">Не удалось сохранить замеры.</small>}
      <button
        type="button"
        disabled={!ready || applied}
        onClick={() => {
          if (ready && !applied) setRejected(!onApply(result));
        }}
      >
        {applied ? 'Замеры применены' : 'Применить замеры'}
      </button>
    </details>
  );
}
