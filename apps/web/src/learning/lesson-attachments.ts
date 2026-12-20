export function checkTaskImage(file: File): string | null {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
    return 'Подойдёт PNG, JPEG или WebP.';
  if (file.size < 1 || file.size > 20_000_000) return 'Изображение должно быть до 20 МБ.';
  return null;
}

export function checkTaskFile(file: File): string | null {
  const extension = file.name.split('.').at(-1)?.toLowerCase();
  if (
    !extension ||
    !/\.(pdf|docx|pptx|xlsx|txt|csv|sb3|stl|ino|zip|mp4|mp3|wav)$/iu.test(file.name)
  )
    return 'Выберите MP4 (H.264), MP3, WAV (PCM), PDF, DOCX, PPTX, XLSX, TXT, CSV, SB3, STL, INO или ZIP.';
  const limit = extension === 'pdf' ? 25 : 50;
  if (file.size < 1 || file.size > limit * 1_000_000) return `Файл должен быть до ${limit} МБ.`;
  if (file.name.length > 160 || /[/\\\p{Cc}\p{Cf}]/u.test(file.name)) return 'Проверьте имя файла.';
  return null;
}
