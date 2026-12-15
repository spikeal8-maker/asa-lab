import { describe, expect, it, vi } from 'vitest';
import {
  mediaCall,
  mediaRequest,
  mediaProfile,
  mediaResult,
  type MediaKind,
} from './ai-polza-media';
import { parsePolzaModels } from './ai-polza-catalog';
function fixture(
  kind: MediaKind,
  parameters: Record<string, unknown> = { prompt: { required: true, max_length: 1024 } },
) {
  const model = parsePolzaModels({
    data: [
      {
        id: 'example/' + kind,
        type: kind,
        architecture: { input_modalities: ['text', 'image'], output_modalities: [kind] },
        parameters,
        endpoints: ['/api/v1/media'],
      },
    ],
  })[0]!;
  return { ...model, selected: true };
}
describe('Polza media', () => {
  it.each(['video', 'image', '3d'] as const)(
    'uses the admitted %s model, asynchronous media route and only GET to poll',
    async (kind) => {
      const body = mediaRequest(fixture(kind), 'Кот у окна');
      expect(body).toEqual({
        model: 'example/' + kind,
        async: true,
        input: { prompt: 'Кот у окна' },
      });
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ id: 'job-71', status: 'pending' }))
        .mockResolvedValueOnce(
          Response.json({
            id: 'job-71',
            status: 'completed',
            data: { url: 'https://cdn.example.org/asset' },
          }),
        );
      const initial = await mediaCall(fetcher, 'example', kind, body);
      expect(initial.remoteId).toBe('job-71');
      expect(await mediaCall(fetcher, 'example', kind, initial.remoteId!)).toMatchObject({
        status: 'completed',
        url: 'https://cdn.example.org/asset',
      });
      expect(fetcher.mock.calls.map(([url, init]) => [url, init?.method, init?.redirect])).toEqual([
        ['https://polza.ai/api/v1/media', 'POST', 'error'],
        ['https://polza.ai/api/v1/media/job-71', 'GET', 'error'],
      ]);
    },
  );
  it('only uses required defaults supported by the endpoint', () => {
    const video = fixture('video', {
      prompt: {},
      duration: { required: true, default: '4' },
      aspect_ratio: { default: '16:9' },
      callback_url: { default: 'https://evil.example.org' },
    });
    expect(mediaRequest(video, 'Океан').input).toEqual({ prompt: 'Океан', duration: '4' });
    expect(
      mediaProfile('video', { prompt: {}, video: { required: true } }, ['text'], ['/api/v1/media']),
    ).toBeUndefined();
    expect(mediaProfile('video', { prompt: {} }, ['text'], ['/other'])).toBeUndefined();
  });
  it.each(['input_image_url', 'image_url'])(
    'requires the selected image on a %s model',
    (source) => {
      const mesh = fixture('3d', { [source]: { required: true } });
      expect(mediaRequest(mesh, '', 'https://cdn.example.org/image.png').input).toEqual({
        [source]: 'https://cdn.example.org/image.png',
      });
      expect(() => mediaRequest(mesh, 'увеличь')).toThrow();
      expect(() => mediaRequest(mesh, '', 'http://localhost/')).toThrow();
    },
  );
  it('handles a model file without choosing the preview as mesh', () => {
    expect(
      mediaResult(
        {
          status: 'completed',
          data: {
            model_file: { url: 'https://cdn.example.org/x.glb' },
            preview_url: 'https://cdn.example.org/x.jpg',
          },
        },
        '3d',
      ),
    ).toMatchObject({
      url: 'https://cdn.example.org/x.glb',
      preview: 'https://cdn.example.org/x.jpg',
    });
  });
  it('rejects invalid URLs, mismatched deliveries and unsafe identifiers', async () => {
    for (const url of [
      'http://127.0.0.1/p',
      'javascript:alert(1)',
      'data:text/html,test',
      'https://user:pass@example.org',
    ])
      expect(() => mediaResult({ status: 'completed', data: { url } }, 'video')).toThrow();
    expect(() => mediaResult({ id: 'x', status: 'processing' }, 'image', 'y')).toThrow();
    const transport = vi.fn<typeof fetch>();
    await expect(mediaCall(transport, 'key', 'image', '../bad')).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
    expect(() => mediaRequest({ ...fixture('image'), selected: false }, 'a')).toThrow();
    expect(() => mediaRequest(fixture('3d'), 'x'.repeat(1025))).toThrow();
  });
  it('does not retry POST or echo a raw provider message', async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(Error('timeout'))
      .mockResolvedValueOnce(new Response('secret', { status: 402 }));
    const order = mediaRequest(fixture('video'), 'Волна');
    await expect(mediaCall(transport, 'key', 'video', order)).rejects.toThrow();
    expect(transport).toHaveBeenCalledOnce();
    const result = await mediaCall(transport, 'key', 'video', order);
    expect(result.status).toBe('failed');
    expect(result.reason).not.toContain('secret');
  });
});
