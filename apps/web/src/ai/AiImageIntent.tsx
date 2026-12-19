export interface ImageSizeOption {
  value: string;
  label: string;
}

export function AiImageIntent({
  options,
  formats,
  ratio,
  onFormat,
  value,
  disabled,
  onSize,
  close,
}: {
  options: readonly ImageSizeOption[];
  formats: readonly ImageSizeOption[];
  ratio: string;
  onFormat: (id: string) => void;
  value: string;
  disabled: boolean;
  onSize: (value: string) => void;
  close: () => void;
}) {
  return (
    <div className="chat-image-intent" role="group" aria-label="Создание изображения">
      <span className="chat-image-caption">Изображение</span>
      <select
        aria-label="Размер изображения"
        value={value}
        disabled={disabled || options.length < 2}
        onChange={(event) => onSize(event.target.value)}
      >
        {!options.length ? <option value="">Авто</option> : null}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {formats.length ? (
        <select
          aria-label="Форма изображения"
          value={ratio}
          disabled={disabled || formats.length === 1}
          onChange={(e) => onFormat(e.target.value)}
        >
          {formats.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : null}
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
