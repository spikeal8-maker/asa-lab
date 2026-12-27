import sharp from 'sharp';
export async function renderTaskImagePreview(bytes: Buffer, width: 640 | 1280): Promise<Buffer> {
  return sharp(bytes, { limitInputPixels: 64_000_000, failOn: 'warning' })
    .autoOrient()
    .resize({ width, height: width, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 86, alphaQuality: 100, smartSubsample: true, effort: 2 })
    .timeout({ seconds: 5 })
    .toBuffer();
}
