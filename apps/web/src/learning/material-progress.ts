import { trackedUploads } from '../session-fetch';
// Track only a file explicitly registered by the authoring view. A retry
// still goes through the normal session epoch, credentials and abort checks.
const observers = new WeakMap<File, (percent: number) => void>();
export function observeMaterial(file: File, listener: (percent: number) => void) {
  observers.set(file, listener);
  trackedUploads.set(file, transferMaterial);
  return () => {
    observers.delete(file);
    trackedUploads.delete(file);
  };
}
export function transferMaterial(path: string, init: RequestInit) {
  const file = init.body;
  if (
    typeof File === 'undefined' ||
    !(file instanceof File) ||
    !observers.has(file) ||
    !/^\/api\/learning\/activities\/[^/]+\/draft-task-(attachment|pdf)\/\d+$/u.test(path)
  )
    return;
  return new Promise<Response>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', path);
    new Headers(init.headers).forEach((value, key) => xhr.setRequestHeader(key, value));
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable)
        observers.get(file)?.(Math.floor((100 * event.loaded) / event.total));
    };
    const abort = () => xhr.abort();
    if (init.signal?.aborted) return reject(init.signal.reason);
    init.signal?.addEventListener('abort', abort, { once: true });
    xhr.onloadend = () => init.signal?.removeEventListener('abort', abort);
    xhr.onerror = () => reject(new TypeError('Не удалось передать файл.'));
    xhr.onabort = () => reject(new DOMException('Отменено', 'AbortError'));
    xhr.timeout = 120000;
    xhr.ontimeout = () => reject(new DOMException('Время загрузки истекло', 'TimeoutError'));
    xhr.onload = () => {
      const headers = new Headers();
      for (const line of xhr.getAllResponseHeaders().trim().split(/\r?\n/u)) {
        const at = line.indexOf(':');
        if (at > 0) headers.append(line.slice(0, at), line.slice(at + 1).trim());
      }
      resolve(
        new Response(xhr.status === 204 ? null : xhr.responseText, { headers, status: xhr.status }),
      );
    };
    xhr.send(file);
  });
}
