import { AI_IMAGE_PRESETS, type AiImageSize } from '@asa-lab/contracts';
import { localImageSizes, type MediaOption, type MediaSettingsMap } from './ai-media-size';

type Model = {
  preferred?: boolean;
  id: string;
  kind: 'image' | '3d' | 'video' | 'audio';
  label: string;
  source: string;
  images?: boolean;
  options?: MediaOption[];
};
type Previous = {
  requestId?: string;
  kind?: string;
  url?: string;
  model: string;
  settings?: MediaSettingsMap;
  status: string;
};
const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/нано[- ]?банана/gu, 'nano banana')
    .replace(/флакс|флюкс/gu, 'flux')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
export function generationIntent(text: string) {
  // Only commands addressed to the composer. Never interpret a model reply, web content, a question or a coding request as an order.
  const s = text.trim().toLowerCase();
  if (
    /[?？]|(?:сайт|файл|код|страниц|игр[уыа]|скрипт|html|инструкци|пример запроса|промпт|не (?:созда|генерир|надо))/iu.test(
      s,
    )
  )
    return;
  const m =
    /^(?:пожалуйста[, ]+)?(?:создай|сделай|сгенерируй|нарисуй|построй|запиши|generate|create)\s+(?:мне\s+)?(?:пожалуйста[, ]+)?(?:(?:вертикальн|горизонтальн|коротк|квадратн|слегка широк|широк|нов|реалистичн)\p{L}*\s+)?(3[дd][ -]?модель|3d model|изображение|картинку|иллюстрацию|фото|рисунок|видео(?:ролик)?|ролик|звук|музыку|аудио|image|video|audio)(?=$|[\s:,.!])/iu.exec(
      s,
    );
  if (!m) return;
  const subject = m[1]!;
  if (/^3/u.test(subject)) return '3d';
  if (/видео|ролик|video/u.test(subject)) return 'video';
  if (/звук|музык|аудио|audio/u.test(subject)) return 'audio';
  return 'image';
}
export function namedModel(text: string, label: string) {
  const prompt = ' ' + normalize(text) + ' ';
  const model = normalize(label);
  return (
    !!model &&
    (prompt.includes(' ' + model + ' ') ||
      [
        'flux',
        'nano banana',
        'seedream',
        'veo',
        'sora',
        'tripo',
        'meshy',
        'gpt image',
        'gemini omni',
      ].some((name) => model.includes(name) && prompt.includes(' ' + name + ' ')))
  );
}
function requestedSize(text: string) {
  const dimensions = text
    .match(/(?:^|\s)(\d+(?:\.\d+)?[kк]|\d{3,4}p|\d{3,4}\s*[x×х]\s*\d{3,4})(?=$|[\s.,!])/iu)?.[1]
    ?.toLowerCase()
    .replace(/\s+/g, '')
    .replace('к', 'k')
    .replace(/[х×]/u, 'x');
  const ratio =
    text.match(/\d{1,2}:\d{1,2}/)?.[0] ??
    (/квадратн/iu.test(text)
      ? '1:1'
      : /вертикальн|высокое/iu.test(text)
        ? '9:16'
        : /слегка широк/iu.test(text)
          ? '4:3'
          : /широк|горизонтальн/iu.test(text)
            ? '16:9'
            : undefined);
  return { dimensions, ratio };
}
export function localOrderSize(text: string, sizes: readonly AiImageSize[], previous: AiImageSize) {
  const { dimensions, ratio } = requestedSize(text);
  if (!dimensions && !ratio) return sizes.includes(previous) ? previous : sizes[0];
  if (dimensions)
    return AI_IMAGE_PRESETS.find(
      (p) =>
        sizes.includes(p.id) &&
        p.width + 'x' + p.height === dimensions &&
        (!ratio || ratio === p.aspect),
    )?.id;
  if (!ratio || !AI_IMAGE_PRESETS.some((p) => sizes.includes(p.id) && p.aspect === ratio)) return;
  return localImageSizes(sizes, previous).reshape(ratio);
}
export function mediaOrder(
  text: string,
  models: readonly Model[],
  history: readonly Previous[],
  localImages: boolean,
) {
  const edit =
    /^(?:пожалуйста[, ]+)?(?:измени|переделай|исправь|отредактируй|поменяй)\s+(?:(?:эту|это|последнюю|последнее)\s+)?(?:картинку|фото|изображение|иллюстрацию|рисунок)(?=$|[\s:,.!])/iu.test(
      text.trim(),
    ) && !/[?？]|сайт|код|файл|страниц|игр[уыа]|скрипт|html|инструкци|промпт/iu.test(text);
  const previous = edit
    ? history
        .filter((i) => i.kind === 'image' && i.status === 'completed' && i.url && i.requestId)
        .at(-1)
    : undefined;
  const kind = previous ? 'image' : generationIntent(text);
  if (!kind) return;
  const suitable = models.filter(
    (m) => m.kind === kind && m.source === 'prompt' && (!edit || m.images),
  );
  const explicit =
    suitable.find((m) => (' ' + normalize(text) + ' ').includes(' ' + normalize(m.label) + ' ')) ??
    suitable.find((m) => namedModel(text, m.label));
  if (
    !explicit &&
    /(?:\bflux|\bveo|sora|tripo|meshy|banana|банана|флюкс|флакс|seedream|(?:в|на|через) модел[ьи]|с помощью модели)/iu.test(
      text,
    )
  )
    return;
  const recent = history
    .filter((i) => i.status === 'completed' && suitable.some((m) => m.id === i.model))
    .at(-1);
  const pick =
    explicit ??
    suitable.find((m) => m.id === recent?.model) ??
    suitable.find((m) => m.preferred) ??
    (kind === 'image' && localImages && !edit ? undefined : suitable[0]);
  if (!pick) return;
  const saved =
    history.filter((i) => i.model === pick.id && i.status === 'completed').at(-1)?.settings ?? {};
  const settings: MediaSettingsMap = {};
  const { dimensions, ratio } = requestedSize(text);
  let unresolved = !!dimensions,
    unresolvedRatio = !!ratio;
  for (const option of pick.options ?? []) {
    const stored = saved[option.key];
    if (stored !== undefined && option.values.includes(stored)) settings[option.key] = stored;
    const key = option.key;
    const target =
      key === 'aspect_ratio'
        ? ratio
        : ['image_resolution', 'resolution', 'size'].includes(key)
          ? dimensions
          : key === 'duration'
            ? text.match(/(\d{1,2})\s*(?:сек|с\b)/iu)?.[1]
            : undefined;
    const match = option.values.find((v) => String(v).toLowerCase() === target);
    if (match !== undefined) {
      settings[key] = match;
      if (key === 'aspect_ratio') unresolvedRatio = false;
      else if (key !== 'duration') unresolved = false;
    }
    if ((key === 'sound' || key === 'generate_audio') && /без звука|со звуком/iu.test(text)) {
      const enable = !/без звука/iu.test(text);
      const flag = option.values.find((v) => v === enable || v === (enable ? 'on' : 'off'));
      if (flag !== undefined) settings[key] = flag;
    }
  }
  if (unresolved || unresolvedRatio) return;
  return {
    model: pick.id,
    settings,
    fresh: true,
    ...(previous?.requestId ? { editId: previous.requestId } : {}),
  };
}
