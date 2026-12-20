import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

const rounded = (value: number) => Math.round(value * 10000) / 10000;

/** Incomplete input stays local; only a complete valid value reaches project history. */
export function RoboticsNumberField({
  label,
  value,
  min,
  max,
  step = 0.01,
  unit,
  disabled,
  integer = false,
  onCommit,
  onValidationReset,
  onValidityChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  disabled?: boolean;
  integer?: boolean;
  onCommit: (value: number) => boolean;
  onValidationReset?: () => void;
  onValidityChange?: (valid: boolean) => void;
}) {
  const [draft, setDraft] = useState(String(rounded(value)));
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  const errorRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [error]);
  useEffect(() => {
    setDraft(String(rounded(value)));
    setError(null);
  }, [value]);
  const scrub = useRef<{
    id: number;
    x: number;
    start: number;
    last: number;
    drag: boolean;
  } | null>(null);
  function commit(draftValue = draft) {
    if (disabled) return;
    const parsed = draftValue.trim() === '' ? NaN : Number(draftValue);
    if (
      !Number.isFinite(parsed) ||
      parsed < min ||
      parsed > max ||
      (integer && !Number.isInteger(parsed))
    ) {
      onValidityChange?.(false);
      setError(
        (integer ? 'Введите целое число' : 'Допустимо') +
          ' от ' +
          rounded(min) +
          ' до ' +
          rounded(max) +
          (unit ? ' ' + unit : '') +
          '.',
      );
      return;
    }
    // Tabbing through a rounded display must not overwrite precise CAD dimensions.
    if (parsed === rounded(value) || Math.abs(parsed - value) < 1e-9) {
      setError(null);
      onValidityChange?.(true);
      return;
    }
    if (!onCommit(parsed)) {
      setError('Изменение не принято. Проверьте положение и размеры.');
      onValidityChange?.(false);
      return;
    }
    setError(null);
    onValidityChange?.(true);
  }
  return (
    <label
      className="robotics-number-field"
      onPointerDown={(e) => {
        if (disabled || e.button !== 0 || !e.isPrimary) return;
        if (
          e.target instanceof HTMLInputElement &&
          (e.clientX > e.target.getBoundingClientRect().right - 18 ||
            e.target === document.activeElement)
        )
          return;
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        scrub.current = { id: e.pointerId, x: e.clientX, start: value, last: value, drag: false };
      }}
      onPointerMove={(e) => {
        const gesture = scrub.current;
        if (!gesture || gesture.id !== e.pointerId || disabled) return;
        const delta = e.clientX - gesture.x;
        if (!gesture.drag && Math.abs(delta) < 4) return;
        gesture.drag = true;
        gesture.last = rounded(
          Math.min(
            max,
            Math.max(min, gesture.start + Math.round(delta / (e.shiftKey ? 16 : 5)) * step),
          ),
        );
        setDraft(String(gesture.last));
        setError(null);
      }}
      onPointerUp={(e) => {
        const gesture = scrub.current;
        if (gesture?.id !== e.pointerId) return;
        scrub.current = null;
        if (gesture.drag) {
          e.preventDefault();
          commit(String(gesture.last));
        }
      }}
      onLostPointerCapture={(e) => {
        if (scrub.current?.id === e.pointerId) {
          scrub.current = null;
          setDraft(String(rounded(value)));
        }
      }}
    >
      <span className="studio-scrub" title="Потяните по горизонтали, чтобы изменить значение">
        {label}
        {unit ? <small>{unit}</small> : null}
      </span>
      <input
        type="number"
        aria-label={label}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? errorId : undefined}
        value={draft}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          setError(null);
          const number = next.trim() === '' ? NaN : Number(next);
          onValidityChange?.(
            Number.isFinite(number) &&
              number >= min &&
              number <= max &&
              (!integer || Number.isInteger(number)),
          );
          onValidationReset?.();
        }}
        onBlur={() => commit()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            event.currentTarget.blur();
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            setDraft(String(rounded(value)));
            setError(null);
            onValidationReset?.();
            onValidityChange?.(true);
          }
        }}
      />
      {error ? (
        <small id={errorId} ref={errorRef} className="robotics-field-error" role="alert">
          {error}
        </small>
      ) : null}
    </label>
  );
}
