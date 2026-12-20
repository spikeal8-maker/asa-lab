// @vitest-environment jsdom
import { Blob as NativeBlob } from 'node:buffer';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { LessonPdfPreview } from '../../components/LessonAttachmentPreview';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('opens only typed PDFs without object plugins and releases a replaced preview', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('Blob', NativeBlob);
  const create = vi.fn<(file: Blob | MediaSource) => string>(
    () => 'blob:https://asa.invalid/lesson',
  );
  const revoke = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL = create;
      static override revokeObjectURL = revoke;
    },
  );
  const host = document.createElement('div');
  const root = createRoot(host);
  const render = (body: string) =>
    act(async () => {
      root.render(createElement(LessonPdfPreview, { blob: new Blob([body]), title: 'Lab.pdf' }));
    });
  try {
    await render('%PDF-1.7');
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ type: 'application/pdf' }));
    expect(host.querySelector('object,embed')).toBeNull();
    expect(host.querySelector('iframe')?.title).toBe('Lab.pdf');
    expect(host.querySelector('iframe')?.getAttribute('src')).toBe(
      'blob:https://asa.invalid/lesson',
    );
    await render('not a PDF');
    expect(host.querySelector('iframe')).toBeNull();
    expect(revoke).toHaveBeenCalledWith('blob:https://asa.invalid/lesson');
    expect(create).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
  }
});
