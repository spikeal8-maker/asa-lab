import { expect, it, vi, beforeEach } from 'vitest';
import type pg from 'pg';
import { AI_TOOL_IDS, type AiWebSearchEvidence } from '@asa-lab/contracts';
import { aiAttachmentImageFixture } from './ai-attachments/validation.fixture';
import { AiWebSearchService } from './ai-web-search';
import { readPublicPage, readPublicImage } from './ai-web-page-reader';
vi.mock('./ai-web-page-reader.js', () => ({ readPublicPage: vi.fn(), readPublicImage: vi.fn() }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(readPublicPage).mockResolvedValue('Статья');
  vi.mocked(readPublicImage).mockResolvedValue(aiAttachmentImageFixture('png'));
});
function fixture(enabled = true, vision = 2, read = true) {
  const query = vi.fn(async (sql: string) => {
    const row = sql.includes('to_regprocedure')
      ? { ready: true }
      : sql.includes('snapshot')
        ? {
            value: {
              revision: 1,
              tools: AI_TOOL_IDS.map((id) => ({
                id,
                enabled: id !== 'read_page' || enabled,
                instructions: '',
              })),
            },
          }
        : sql.includes('permit')
          ? { value: true }
          : sql.includes('claim')
            ? { status: 'ready' }
            : {
                enabled: true,
                vision_results: vision,
                read_search_pages: read,
                operations_per_hour: 10,
                pages_limit: 2,
                blocked_domains: ['blocked.example'],
              };
    return { rows: [row] };
  });
  const service = new AiWebSearchService({ query } as unknown as pg.Pool, async () =>
    Response.json({
      results: [1, 2, 3].map((id) => ({
        title: 'Источник ' + id,
        content: 'Кратко',
        url: 'https://example.org/' + id,
      })),
    }),
  );
  return service;
}
it.each([
  [true, true, 2],
  [true, false, 0],
  [false, true, 0],
] as const)(
  'opens selected public results only when allowed %s %s',
  async (enabled, read, count) => {
    const result = await fixture(enabled, 2, read).prepare(
      'o',
      't',
      'r',
      'новости',
      'web',
      new AbortController().signal,
    );
    expect(readPublicPage).toHaveBeenCalledTimes(count);
    expect(result?.sources.filter((s) => s.pageRead === 'read')).toHaveLength(count);
    expect(result?.sources.at(-1)?.pageText).toBeUndefined();
  },
);
it('sends validated image pixels with the source index and obeys domain, admin and byte limits', async () => {
  const evidence: AiWebSearchEvidence = {
    mode: 'images',
    provider: 'searxng',
    schemaVersion: 1,
    sources: [],
    query: 'кошки',
    retrievedAt: 'now',
    status: 'ready',
    retrievalOptions: { visionResults: 2, pagesLimit: 0, resultsLimit: 3, pageCharLimit: 500 },
    images: ['blocked.example', 'example.org'].map((host, i) => ({
      id: i + 1,
      sourceUrl: 'https://example.org/',
      thumbnailUrl: 'https://' + host + '/cat.png',
      title: 'Кот',
    })),
  };
  const signal = new AbortController().signal;
  const image = await fixture().pageImageInput(evidence, signal, 2, 1024);
  expect(readPublicImage).toHaveBeenCalledTimes(1);
  expect(image.raw).toEqual([aiAttachmentImageFixture('png').toString('base64')]);
  expect(image.context).toContain('№2');
  expect((await fixture(true, 0).pageImageInput(evidence, signal, 2, 1024)).raw).toEqual([]);
  expect(readPublicImage).toHaveBeenCalledTimes(1);
  expect((await fixture().pageImageInput(evidence, signal, 2, 10)).raw).toEqual([]);
  vi.mocked(readPublicImage).mockResolvedValue(Buffer.from('invalid'));
  expect((await fixture().pageImageInput(evidence, signal, 2, 1024)).raw).toEqual([]);
});

it.each([true, false])(
  'prepares a native search before the follow-up with automatic reading %s',
  async (read) => {
    const result = await fixture(true, 2, read).prepare(
      'o',
      't',
      'r',
      'новости',
      'web',
      new AbortController().signal,
      undefined,
      true,
    );
    expect(readPublicPage).toHaveBeenCalledTimes(read ? 2 : 0);
    expect(result?.retrievalOptions?.pagesLimit).toBe(2);
    expect(result?.sources[0]?.pageText).toBe(read ? 'Статья' : undefined);
  },
);

it('honors the shared image switch for pages and the four-picture ceiling', async () => {
  const evidence: AiWebSearchEvidence = {
    mode: 'web',
    provider: 'searxng',
    schemaVersion: 1,
    query: 'Показания',
    retrievedAt: 'now',
    status: 'ready',
    images: [],
    sources: [
      {
        id: 1,
        title: 'Источник',
        hostname: 'example.org',
        url: 'https://example.org/',
        snippet: 'Кратко',
        pageRead: 'read',
        pageImages: [1, 2, 3, 4, 5].map((n) => ({
          url: 'https://example.org/' + n + '.png',
          alt: 'График ' + n,
        })),
      },
    ],
  };
  const signal = new AbortController().signal;
  expect((await fixture(true, 0).pageImageInput(evidence, signal, 4, 10240)).urls).toHaveLength(0);
  expect(readPublicImage).not.toHaveBeenCalled();
  expect((await fixture(true, 4).pageImageInput(evidence, signal, 4, 10240)).urls).toHaveLength(4);
  expect(readPublicImage).toHaveBeenCalledTimes(4);
});
