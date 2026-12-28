import { describe, expect, it } from 'vitest';
import { PreviewChecks, previewDiagnostic } from './ai-preview-check.js';

describe('browser preview receipts', () => {
  it('binds a single receipt to the authenticated owner and thread, dropping arbitrary text', async () => {
    const p = new PreviewChecks();
    let id = '';
    const result = p.request('owner', 'thread', new AbortController().signal, (t) => {
      id = t;
    });
    expect(p.respond('other', 'thread', id, { status: 'ok' })).toBe(false);
    expect(p.respond('owner', 'wrong', id, { status: 'ok' })).toBe(false);
    expect(p.respond('owner', 'thread', id, { status: 'constructor' })).toBe(false);
    expect(p.respond('owner', 'thread', id, { status: 'syntax', line: -1 })).toBe(false);
    expect(
      p.respond('owner', 'thread', id, { status: 'initializer', line: 9, stack: 'private' }),
    ).toBe(true);
    expect(p.respond('owner', 'thread', id, { status: 'ok' })).toBe(false);
    expect(await result).toEqual({ status: 'initializer', line: 9 });
    expect(previewDiagnostic(await result)).toContain('Missing initializer');
  });
  it('fails closed on timeout and releases cancelled tickets', async () => {
    const p = new PreviewChecks(),
      a = new AbortController();
    let ticket = '';
    await expect(p.request('a', 't', a.signal, () => {}, 1)).resolves.toEqual({
      status: 'unavailable',
    });
    const result = p.request('a', 't', a.signal, (t) => {
      ticket = t;
    });
    a.abort();
    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
    expect(p.respond('a', 't', ticket, { status: 'ok' })).toBe(false);
  });
});
