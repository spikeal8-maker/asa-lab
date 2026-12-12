import { parse, serialize, type DefaultTreeAdapterMap } from 'parse5';

export type HtmlAssets = ReadonlyMap<string, string>;
const fileName = /^(?:\.\/)?([a-z0-9][a-z0-9._-]{0,95})$/i;
const threePath =
  /^(?:(?:https?:)?\/\/[^?#\s]+\/|\.\/)?three(?:\.module)?(?:\.min)?\.js(?:[?#].*)?$/i;
const sourceImport =
  /\bimport\s+(\*\s+as\s+[$\w]+|\{[^{};'"]{1,1000}\})\s+from\s*(['"])([^'"\r\n]+)\2\s*;?/g;
const isThree = (path: string) => path === 'three' || threePath.test(path);
export interface HtmlProject {
  html: string;
  needsThree: boolean;
  names: string[];
  problems: string[];
}
// Inline classic scripts ignore defer. A parser-inserted inline module runs
// in the deferred queue, in order with other modules and before DOMContentLoaded.
// Create a classic script there so globals, top-level this and non-strict code
// retain their original semantics. Keep the payload out of HTML tokenization.
function deferredClassicScript(source: string) {
  const text = JSON.stringify(source).replace(/</g, '\\u003c');
  return `const el=document.createElement('script');el.textContent=${text};document.head.appendChild(el);el.remove();`;
}

export function htmlProject(code: string, files?: HtmlAssets): HtmlProject {
  const names = new Set<string>(),
    problems = new Set<string>();
  let needsThree = false,
    changed = false,
    bytes = code.length,
    nodes = 0;

  function visit(node: DefaultTreeAdapterMap['node'], depth: number) {
    if (depth > 64 || ++nodes > 10000 || bytes > 200000) throw Error('preview_limit');
    if ('tagName' in node) {
      const attr = (name: string) => node.attrs.find((a) => !a.namespace && a.name === name)?.value;
      const script = node.tagName === 'script',
        css = node.tagName === 'link' && attr('rel')?.toLowerCase() === 'stylesheet';
      if (script || css) {
        const src = attr(css ? 'href' : 'src');
        const moduleScript = attr('type')?.trim().toLowerCase() === 'module';
        const deferred =
          script &&
          src &&
          !moduleScript &&
          attr('defer') !== undefined &&
          attr('async') === undefined;
        let body = node.childNodes
          .map((n) =>
            n.nodeName === '#text' ? (n as DefaultTreeAdapterMap['textNode']).value : '',
          )
          .join('');
        if (src) {
          const name = fileName.exec(src)?.[1];
          if (script && isThree(src)) {
            needsThree = true;
            body = '';
          } else if (name && !name.includes('..') && (script ? /\.js$/i : /\.css$/i).test(name)) {
            names.add(name);
            const content = files?.get(name);
            if (content === undefined) {
              problems.add('Не найден файл ' + name);
              return;
            }
            if ((bytes += content.length) > 200000) throw Error('preview_limit');
            body = content;
          } else {
            problems.add('Внешние скрипты и стили недоступны без сети.');
            return;
          }
          changed = true;
          node.attrs =
            script && (moduleScript || deferred) ? [{ name: 'type', value: 'module' }] : [];
          if (css) node.nodeName = node.tagName = 'style';
        }
        if (script) {
          body = body.replace(
            sourceImport,
            (match: string, binding: string, _quote: string, path: string) => {
              if (!isThree(path)) {
                problems.add('Модуль недоступен в автономном режиме.');
                return match;
              }
              needsThree = true;
              changed = true;
              const lhs = binding.startsWith('*')
                ? binding.replace(/^\*\s+as\s+/, '')
                : binding.replace(/\s+as\s+/g, ':');
              return 'const ' + lhs + ' = window.THREE;';
            },
          );
          if (/\bTHREE\s*[.[]/.test(body)) needsThree = true;
          if (/\bimport\s*(?:\(|['"])/.test(body))
            problems.add('Динамические и внешние модули могут быть недоступны.');
        }
        if (deferred && body) body = deferredClassicScript(body);
        if (src || changed) {
          const value = script
            ? body.replace(/<\/script/gi, '<\\/script')
            : body.replace(/<\/style/gi, '<\\/style');
          node.childNodes = [{ nodeName: '#text', value, parentNode: node }];
        }
        return;
      }
    }
    if ('childNodes' in node) for (const child of node.childNodes) visit(child, depth + 1);
  }
  try {
    if (code.length > 200000) throw Error('preview_limit');
    const doc = parse(code);
    visit(doc, 0);
    const html = changed ? serialize(doc) : code;
    if (html.length > 200000) throw Error('preview_limit');
    return { html, names: [...names], needsThree, problems: [...problems] };
  } catch {
    return {
      html: code,
      names: [],
      needsThree: false,
      problems: ['Слишком большой или сложный проект для сборки в один HTML.'],
    };
  }
}

// Vite embeds local npm files as text in a lazy chunk. No code from a script URL
// is fetched or run by ASA. Only the sandbox and an explicit export receive it.
let library: Promise<string> | undefined;
export function threeScript() {
  if (!library)
    library = Promise.all([
      import('../../node_modules/three/build/three.cjs?raw'),
      import('../../node_modules/three/LICENSE?raw'),
    ])
      .then(([source, license]) => {
        const text =
          '/*\n' +
          license.default +
          '\n*/\n(function(exports){\n' +
          source.default +
          '\n})(window.THREE={});';
        return '<script>' + text.replace(/<\/script/gi, '<\\/script') + '</script>';
      })
      .catch((error: unknown) => {
        library = undefined;
        throw error;
      });
  return library;
}
export function offlineDownload(html: string, script: string) {
  if (!script) return html;
  // Place the library before user scripts, preserving the doctype / standards mode.
  const doc = parse(html, { sourceCodeLocationInfo: true });
  let offset = 0;
  for (const n of doc.childNodes) {
    if (n.nodeName === '#documentType') offset = n.sourceCodeLocation?.endOffset ?? 0;
    if ('tagName' in n && n.tagName === 'html') {
      const head = n.childNodes.find((c) => 'tagName' in c && c.tagName === 'head');
      if (head && 'tagName' in head)
        offset =
          head.sourceCodeLocation?.startTag?.endOffset ??
          n.sourceCodeLocation?.startTag?.endOffset ??
          offset;
    }
  }
  return html.slice(0, offset) + script + html.slice(offset);
}
