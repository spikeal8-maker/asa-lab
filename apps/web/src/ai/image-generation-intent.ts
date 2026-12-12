import type {
  AiImageGenerationStatus,
  AiImagePublishedProfile,
  AiImageRecipe,
} from '@asa-lab/contracts';
import { imageModelLabel } from './image-model-label';

export type ImageGenerationMode = 'off' | 'auto' | AiImageRecipe;

/** This only narrows UI data. The server remains the authority for admission. */
export function isImageRecipe(value: unknown): value is AiImageRecipe {
  return (
    value === 'flux2-klein-4b-v1' ||
    value === 'flux2-klein-4b-fp8-izo-v1' ||
    (typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}@[1-9][0-9]{0,5}$/u.test(value))
  );
}

/** An older API advertises only its default; it never implies a model catalogue. */
export function publishedImageProfiles(
  status: AiImageGenerationStatus | null,
): readonly AiImagePublishedProfile[] {
  if (!status) return [];
  if (status.profiles !== undefined) return status.profiles;
  const recipe = status.recipe ?? 'flux2-klein-4b-v1';
  return [
    {
      recipe,
      name: imageModelLabel(recipe, status.profileName),
      architecture: '',
      sizes: status.sizes,
      ready: status.ready,
      reason: status.reason,
    },
  ];
}

/** A missing explicit choice stays unavailable; never substitute another version. */
export function selectedImageProfile(
  status: AiImageGenerationStatus | null,
  recipe?: AiImageRecipe,
): AiImagePublishedProfile | null {
  const profiles = publishedImageProfiles(status);
  const key = recipe ?? status?.recipe ?? profiles[0]?.recipe;
  return profiles.find((profile) => profile.recipe === key) ?? null;
}

/** Used only when the user explicitly enters image mode without a prior selection. */
export function initialImageRecipe(status: AiImageGenerationStatus | null): AiImageRecipe | null {
  const current = selectedImageProfile(status);
  return current?.ready
    ? current.recipe
    : (publishedImageProfiles(status).find((profile) => profile.ready && profile.sizes.length)
        ?.recipe ?? null);
}

/** Only an explicit creation request may consume a GPU operation in Auto mode. */
export function requestsImageCreation(text: string): boolean {
  return (
    /^\s*(?:я\s+)?(?:хочу|мне\s+нужн[ао])\s+(?:изображение|картинку|картинка|иллюстрацию|иллюстрация|фото|рисунок)(?=\s|[,.!?]|$)/iu.test(
      text,
    ) ||
    /^\s*(?:пожалуйста[,\s]+)?(?:нарисуй(?:те)?\s+\S|(?:создай(?:те)?|сгенерируй(?:те)?|сделай(?:те)?)\s+(?:(?:мне|нам|пожалуйста)\s+){0,3}(?:изображение|картинку|иллюстрацию|фото|рисунок)(?=\s|[,.!?]|$))/iu.test(
      text,
    ) ||
    /^\s*(?:please\s+)?(?:draw\s+\S|(?:create|generate|make)\s+(?:an?\s+)?(?:image|picture|illustration|photo)(?=\s|[,.!?]|$))/iu.test(
      text,
    )
  );
}
