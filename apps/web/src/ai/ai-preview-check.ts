import type { AiPreviewResult } from '@asa-lab/contracts';
import { fetchWithSessionRefresh } from '../session-fetch';
import { codePreviewDocument } from './ai-code-preview';
import { htmlProject, threeScript } from './ai-html-project';

interface Candidate {
  ticket: string;
  name: string;
  content: string;
}
interface Head {
  name: string;
  id: string;
  version: number;
}

export async function checkHtml(
  code: string,
  assets: ReadonlyMap<string, string>,
  signal: AbortSignal,
): Promise<AiPreviewResult> {
  const project = htmlProject(code, assets);
  if (project.problems.length) return { status: 'dependency' };
  const nonce = crypto.randomUUID();
  const doc = codePreviewDocument(
    project.html,
    true,
    false,
    new Map(),
    project.needsThree ? await threeScript() : '',
    nonce,
  );
  if (!doc || signal.aborted) return { status: 'unavailable' };
  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.inert = true;
    frame.referrerPolicy = 'no-referrer';
    frame.style.cssText =
      'position:fixed;left:-2000px;top:0;width:850px;height:620px;border:none;pointer-events:none;opacity:0';
    function finish(result: AiPreviewResult) {
      window.clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      signal.removeEventListener('abort', cancel);
      frame.remove();
      resolve(result);
    }
    function cancel() {
      finish({ status: 'unavailable' });
    }
    function onMessage(e: MessageEvent) {
      if (e.origin !== 'null' || e.source !== frame.contentWindow?.[0] || e.data?.probe !== nonce)
        return;
      // Never forward arbitrary messages, stacks, code or URLs from untrusted HTML.
      const { status, line } = e.data;
      if (
        ![
          'ok',
          'initializer',
          'syntax',
          'reference',
          'type',
          'null',
          'runtime',
          'rejected',
        ].includes(status)
      )
        return;
      finish({
        status,
        ...(Number.isSafeInteger(line) && line > 0 && line <= 500000 ? { line } : {}),
      });
    }
    const timer = window.setTimeout(cancel, 12000);
    signal.addEventListener('abort', cancel, { once: true });
    window.addEventListener('message', onMessage);
    frame.srcdoc = doc;
    document.body.appendChild(frame);
  });
}

// Use the same pinned, authenticated thread assets as the visible preview. A
// JS/CSS edit must also start the HTML entry points that reference that file.
export async function checkCandidate(
  candidate: Candidate,
  base: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<AiPreviewResult> {
  const { name, content } = candidate;
  const html = /\.html$/i.test(name);
  const get = async (path: string) => {
    const response = await fetchWithSessionRefresh(base + '/working-files' + path, {
      signal,
      headers,
    });
    if (!response.ok) throw Error('preview_read');
    return response.json();
  };
  const assets = new Map<string, string>([[name, content]]);
  if (html && !htmlProject(content).names.length) return checkHtml(content, assets, signal);
  const heads: Head[] = (await get('')).items;
  const read = async (h: Head) => {
    if (assets.has(h.name)) return assets.get(h.name)!;
    const file = await get('/' + encodeURIComponent(h.name) + '?version=' + h.version);
    if (
      file.id !== h.id ||
      file.version !== h.version ||
      file.name !== h.name ||
      typeof file.content !== 'string'
    )
      throw Error('preview_version');
    assets.set(h.name, file.content);
    return file.content as string;
  };
  const pages = html
    ? [content]
    : await Promise.all(heads.filter((h) => /\.html$/i.test(h.name)).map(read));
  let checked = false;
  for (const page of pages) {
    const { names } = htmlProject(page);
    if (!html && !names.includes(name)) continue;
    if (names.length > 12) return { status: 'dependency' };
    await Promise.all(heads.filter((h) => names.includes(h.name)).map(read));
    const result = await checkHtml(page, assets, signal);
    if (result.status !== 'ok') return result;
    checked = true;
  }
  return { status: checked ? 'ok' : 'skipped' };
}

export async function answerPreview(
  raw: unknown,
  thread: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  notify?: (s: string) => void,
) {
  const candidate = raw as Candidate;
  if (
    !candidate ||
    typeof candidate.ticket !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(candidate.ticket) ||
    typeof candidate.content !== 'string' ||
    candidate.content.length > 96000 ||
    typeof candidate.name !== 'string'
  )
    return;
  const base = '/api/ai/threads/' + encodeURIComponent(thread);
  notify?.('Проверяю запуск…');
  let result: AiPreviewResult;
  try {
    result = await checkCandidate(candidate, base, headers, signal);
  } catch {
    result = { status: 'unavailable' };
  }
  if (signal.aborted) return;
  notify?.(
    result.status === 'ok'
      ? 'Предпросмотр запустился'
      : result.status === 'skipped'
        ? ''
        : 'Не удалось запустить предпросмотр',
  );
  await fetchWithSessionRefresh(base + '/preview-checks/' + candidate.ticket, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(result),
    signal,
  });
}
