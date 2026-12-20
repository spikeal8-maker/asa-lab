import { rubles } from './AiBilling';

export type Price = { unit: string; rub: number; conditions: string[] };
const units: Record<string, string> = {
  prompt_per_million: 'Вход / 1 млн токенов',
  completion_per_million: 'Выход / 1 млн токенов',
  image_input_per_million: 'Вход изображений / 1 млн токенов',
  image_output_per_million: 'Выход изображений / 1 млн токенов',
  audio_per_million: 'Аудио / 1 млн токенов',
  internal_reasoning_per_million: 'Рассуждение / 1 млн токенов',
  input_cache_read_per_million: 'Чтение кеша / 1 млн токенов',
  input_cache_write_per_million: 'Запись кеша / 1 млн токенов',
  input_cache_write_12h_per_million: 'Запись кеша на 12 ч / 1 млн токенов',
  input_audio_cache_per_million: 'Кеш аудио / 1 млн токенов',
  web_search_per_thousand: 'Поиск / 1 тыс. запросов',
  video_per_second: 'Видео / с',
  combined_second: 'Вход и выход / с',
  input_second: 'Вход / с',
  output_second: 'Выход / с',
  input_unit: 'Вход / ед.',
  stt_per_minute: 'Распознавание / мин',
  tts_per_million_characters: 'Синтез / 1 млн знаков',
  per_request: 'За запрос',
  per_image: 'За изображение',
};
const conditions: Record<string, string> = {
  resolution: 'Разрешение',
  image_resolution: 'Разрешение',
  duration: 'Длительность, с',
  quality: 'Качество',
  aspect_ratio: 'Формат',
  generate_audio: 'Звук',
  sound: 'Звук',
  mode: 'Режим',
  has_video: 'Исходное видео',
  input_images_count: 'Исходных фото',
  min_prompt_tokens: 'Входных токенов от',
  n: 'Количество',
  series_amount: 'Размер серии',
  texture: 'Текстуры',
  should_texture: 'Текстуры',
  textured_mesh: 'Сетка с текстурами',
  texture_quality: 'Качество текстур',
  enable_pbr: 'PBR',
  pbr: 'PBR',
  enable_animation: 'Анимация',
  enable_rigging: 'Скелет',
  has_style: 'Стиль',
  geometry_quality: 'Качество сетки',
  has_custom_face_count: 'Задано число граней',
  has_multiview_images: 'Несколько ракурсов',
  quad: 'Четырёхугольники',
  generate_type: 'Тип генерации',
  enable_geometry: 'Геометрия',
};
function condition(value: string) {
  const [key, ...tail] = value.split('=');
  const v = tail.join('=');
  return v
    ? (conditions[key!] ?? key) + ' ' + (v === 'true' ? 'да' : v === 'false' ? 'нет' : v)
    : value;
}
export function ModelPrices({ prices }: { prices?: Price[] | null }) {
  if (!prices?.length) return <small className="ai-price-empty">Тариф не указан</small>;
  const head = prices.filter((p) => !p.conditions.length).slice(0, 2);
  const values = prices.map((p) => p.rub);
  const range = prices.length > 1 && prices.every((p) => p.unit === prices[0]?.unit);
  const summary = range
    ? units[prices[0]!.unit] +
      ' · ' +
      (Math.min(...values) === Math.max(...values)
        ? rubles(values[0])
        : rubles(Math.min(...values)) + ' – ' + rubles(Math.max(...values)))
    : head.length
      ? head.map((p) => units[p.unit] + ' · ' + rubles(p.rub)).join('  /  ')
      : 'Тарифы по условиям';
  if (head.length === prices.length) return <span className="ai-price-flat">{summary}</span>;
  return (
    <details className="ai-price-list">
      <summary>
        {summary} <span>Все ставки ({prices.length})</span>
      </summary>
      <dl>
        {prices.map((p, i) => (
          <div key={i}>
            <dt>
              {units[p.unit]}
              {p.conditions.length ? ' · ' + p.conditions.map(condition).join(', ') : ''}
            </dt>
            <dd>{rubles(p.rub)}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
