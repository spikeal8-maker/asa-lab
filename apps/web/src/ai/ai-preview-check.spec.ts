import { expect, it, vi } from 'vitest';
import { codePreviewDocument } from './ai-code-preview';
import { answerPreview, checkCandidate } from './ai-preview-check';
import { fetchWithSessionRefresh } from '../session-fetch';
vi.mock('../session-fetch', () => ({ fetchWithSessionRefresh: vi.fn() }));

it('isolates the opt-in startup monitor from the normal preview and preserves the network sandbox', () => {
  const ticket = crypto.randomUUID();
  const markup = codePreviewDocument(
    '<script>const broken[]</script>',
    true,
    false,
    new Map(),
    '',
    ticket,
  )!;
  expect(markup).toContain(ticket);
  expect(markup).toContain('sandbox="allow-scripts"');
  expect(markup).toContain("connect-src 'none'");
  expect(markup).not.toContain('allow-same-origin');
  expect(codePreviewDocument('ok', true)).not.toContain('parent.parent');
  expect(codePreviewDocument('ok', true, false, new Map(), '', 'not-a-uuid')).toBeNull();
});
it('reports missing dependencies only to the scoped thread and never echoes file data', async () => {
  const fetch = vi.mocked(fetchWithSessionRefresh);
  fetch
    .mockResolvedValueOnce(Response.json({ items: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const headers = { 'x-asa-ai-seat': 's' };
  const signal = new AbortController().signal;
  const ticket = crypto.randomUUID();
  await answerPreview(
    { ticket, name: 'demo.html', content: '<script src="bad.js"></script>' },
    't',
    headers,
    signal,
  );
  expect(fetch).toHaveBeenLastCalledWith(
    '/api/ai/threads/t/preview-checks/' + ticket,
    expect.objectContaining({
      signal,
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'dependency' }),
    }),
  );
  fetch.mockResolvedValueOnce(Response.json({ items: [] }));
  await expect(
    checkCandidate(
      { name: 'unlinked.js', content: 'x', ticket },
      '/api/ai/threads/t',
      headers,
      signal,
    ),
  ).resolves.toEqual({ status: 'skipped' });
});
