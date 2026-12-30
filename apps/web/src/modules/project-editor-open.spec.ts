// @vitest-environment jsdom
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ProjectSaveEvidence,
  useConfirmedProjectRevision,
  useReportEditorOpen,
  useReportProjectSaveEvidence,
} from './project-save-evidence';

const send = vi.hoisted(() => vi.fn());
vi.mock('../session-fetch', () => ({ fetchWithSessionRefresh: send }));

const projectId = 'c0d8c733-7856-4b9d-9f4f-4d70ce4a5918';
const reactGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  reactGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  root = createRoot(host);
  send
    .mockReset()
    .mockImplementation(async () => Response.json({ accepted: true }, { status: 202 }));
});
afterEach(async () => {
  await act(async () => root.unmount());
  reactGlobal.IS_REACT_ACT_ENVIRONMENT = false;
});

function Editor({ revision, saved }: { revision: number | null; saved: boolean }) {
  useReportProjectSaveEvidence(revision, saved);
  return String(useConfirmedProjectRevision());
}
function Blocks({ ready }: { ready: boolean }) {
  useReportEditorOpen(ready);
  return null;
}
async function render(
  child: React.ReactElement,
  key = 'visit',
  onReadyChange?: (ready: boolean) => void,
) {
  await act(async () =>
    root.render(
      createElement(
        StrictMode,
        null,
        createElement(ProjectSaveEvidence, {
          key,
          projectId,
          children: child,
          ...(onReadyChange ? { onReadyChange } : {}),
        }),
      ),
    ),
  );
}

describe('successful editor visits', () => {
  it('counts a restored document once, independently of saved revision and idle input', async () => {
    await render(createElement(Editor, { revision: null, saved: true }));
    expect(send).not.toHaveBeenCalled();
    await render(createElement(Editor, { revision: 0, saved: false }));
    expect(host.textContent).toBe('null');
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      '/api/projects/' + projectId + '/editor-opened',
      expect.objectContaining({ method: 'POST', priority: 'low' }),
    );
    const first = JSON.parse(send.mock.calls[0]![1].body);
    expect(first).toEqual({ openId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    await render(createElement(Editor, { revision: 1, saved: true }));
    expect(host.textContent).toBe('1');
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('pointerdown'));
    await render(createElement(Editor, { revision: 2, saved: true }));
    expect(send).toHaveBeenCalledTimes(1);
    await render(createElement(Editor, { revision: 2, saved: true }), 'new-visit');
    expect(send).toHaveBeenCalledTimes(2);
    expect(JSON.parse(send.mock.calls[1]![1].body).openId).not.toBe(first.openId);
  });

  it('runs the activity listener only with an open document, independently of saves and reloads', async () => {
    const ready = vi.fn();
    const document = (revision: number | null) =>
      render(createElement(Editor, { revision, saved: false }), 'opened', ready);
    await document(null);
    expect(ready).not.toHaveBeenCalled();
    await document(0);
    expect(ready).toHaveBeenLastCalledWith(true);
    ready.mockClear();
    await document(1);
    expect(ready).not.toHaveBeenCalled();
    await document(null);
    expect(ready).toHaveBeenLastCalledWith(false);
    await document(1);
    expect(ready).toHaveBeenLastCalledWith(true);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('waits for the Scratch ready signal and does not count a runtime reconnect', async () => {
    await render(createElement(Blocks, { ready: false }));
    expect(send).not.toHaveBeenCalled();
    await render(createElement(Blocks, { ready: true }));
    await render(createElement(Blocks, { ready: false }));
    await render(createElement(Blocks, { ready: true }));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not send receipts outside the project editor host', async () => {
    await act(async () => root.render(createElement(Editor, { revision: 1, saved: true })));
    await act(async () =>
      root.render(
        createElement(ProjectSaveEvidence, {
          children: createElement(Blocks, { ready: true }),
        }),
      ),
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('consumes the opening receipt once without tying it to a save', async () => {
    const receipt = Response.json({ accepted: true }, { status: 202 });
    send.mockResolvedValueOnce(receipt);
    await render(createElement(Editor, { revision: 1, saved: false }));
    expect(receipt.bodyUsed).toBe(true);
    expect(host.textContent).toBe('null');
    await render(createElement(Editor, { revision: 2, saved: true }));
    expect(host.textContent).toBe('2');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not block a save or retry if the receipt stream breaks after headers', async () => {
    let fail!: (reason: Error) => void;
    const arrayBuffer = vi.fn(
      () =>
        new Promise<ArrayBuffer>((_, reject) => {
          fail = reject;
        }),
    );
    send.mockResolvedValueOnce({ arrayBuffer });
    await render(createElement(Editor, { revision: 1, saved: false }));
    expect(arrayBuffer).toHaveBeenCalledTimes(1);
    await render(createElement(Editor, { revision: 2, saved: true }));
    expect(host.textContent).toBe('2');
    fail(new Error('interrupted response'));
    await render(createElement(Editor, { revision: 3, saved: true }));
    expect(host.textContent).toBe('3');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('accepts an empty response without parsing JSON or repeating the request', async () => {
    const receipt = new Response(null, { status: 204 });
    const read = vi.spyOn(receipt, 'arrayBuffer');
    send.mockResolvedValueOnce(receipt);
    await render(createElement(Blocks, { ready: true }));
    await render(createElement(Blocks, { ready: true }));
    expect(read).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('never retries or affects the draft when the optional receipt fails', async () => {
    send.mockRejectedValueOnce(new Error('offline'));
    await render(createElement(Editor, { revision: 1, saved: true }));
    await render(createElement(Editor, { revision: 2, saved: true }));
    expect(host.textContent).toBe('2');
    expect(send).toHaveBeenCalledTimes(1);
  });
});
