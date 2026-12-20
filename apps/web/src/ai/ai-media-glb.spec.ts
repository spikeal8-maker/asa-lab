import { afterEach, expect, it, vi } from 'vitest';
import { readGlb } from './AiMediaModelViewer';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('loads a self-contained GLB larger than 32 MiB', async () => {
  const size = 48_860_340;
  const header = 256;
  const bin = size - header - 28;
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  [0x46546c67, 2, size, header, 0x4e4f534a].forEach((n, i) => view.setUint32(i * 4, n, true));
  const json = JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Robot' }],
    buffers: [{ byteLength: bin }],
  });
  bytes.set(new TextEncoder().encode(json.padEnd(header)), 20);
  view.setUint32(20 + header, bin, true);
  view.setUint32(24 + header, 0x004e4942, true);
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(bytes.subarray(0, 32));
            c.enqueue(bytes.subarray(32));
            c.close();
          },
        }),
        { headers: { 'content-length': String(size) } },
      ),
  );
  const scene = await readGlb('/test.glb', new AbortController().signal);
  expect(scene.getObjectByName('Robot')).toBeDefined();
});

it('stops an oversized download before allocation', async () => {
  vi.stubGlobal(
    'fetch',
    async () => new Response('x', { headers: { 'content-length': String(96 * 1024 * 1024 + 1) } }),
  );
  await expect(readGlb('/large.glb', new AbortController().signal)).rejects.toThrow('GLB_SIZE');
});
