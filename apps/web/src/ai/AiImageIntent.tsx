export interface ImageSizeOption {
  value: string;
  label: string;
}

export function AiImageIntent({
  options,
  value,
  disabled,
  onSize,
  close,
}: {
  options: readonly ImageSizeOption[];
  value: string;
  disabled: boolean;
  onSize: (value: string) => void;
  close: () => void;
}) {
  return (
    <div className="chat-image-intent" role="group" aria-label="Создание изображения">
      <span>Изображение</span>
      <select
        aria-label="Размер изображения"
        value={value}
        disabled={disabled || !options.length}
        onChange={(event) => onSize(event.target.value)}
      >
        {!options.length ? <option value="">Авто</option> : null}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <button
        type="button"
        aria-label="Убрать изображение из запроса"
        disabled={disabled}
        onClick={close}
      >
        <span aria-hidden="true">×</span>
      </button>
    </div>
  );
}
