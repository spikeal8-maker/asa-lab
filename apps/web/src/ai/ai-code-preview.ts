import { scriptImageLiterals } from './ai-script-images';
import { parse, type DefaultTreeAdapterMap } from 'parse5';
import type { PreviewImages } from './ai-preview-images';

// Parse as data, never through a live DOM. Only this reconstructed static
// subset enters an opaque-origin iframe, with an additional restrictive CSP.
const TAGS = new Set(
  'html head body title style main section article header footer nav aside div span p h1 h2 h3 h4 h5 h6 br hr a strong em b i u s small sub sup pre code blockquote ul ol li dl dt dd table caption thead tbody tfoot tr th td colgroup col figure figcaption details summary button label input textarea select option form fieldset legend svg g path rect circle ellipse line polyline polygon text tspan defs lineargradient radialgradient stop clippath mask pattern symbol use'.split(
    ' ',
  ),
);
const VOID = new Set(['br', 'hr', 'input', 'col']);
const ATTRS = new Set(
  'class id style title lang dir role width height viewbox preserveaspectratio x y x1 x2 y1 y2 cx cy r rx ry d points fill fill-opacity fill-rule stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-opacity opacity transform gradientunits gradienttransform offset stop-color stop-opacity clip-path clip-rule mask patternunits patterntransform font-size font-family font-weight text-anchor dominant-baseline dx dy colspan rowspan scope type value min max step minlength maxlength required multiple placeholder disabled readonly checked selected open start reversed'.split(
    ' ',
  ),
);
const CASED: Record<string, string> = {
  lineargradient: 'linearGradient',
  radialgradient: 'radialGradient',
  clippath: 'clipPath',
  viewbox: 'viewBox',
  preserveaspectratio: 'preserveAspectRatio',
  gradientunits: 'gradientUnits',
  gradienttransform: 'gradientTransform',
  patternunits: 'patternUnits',
  patterntransform: 'patternTransform',
};
function escape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Games commonly save a high score. Opaque origins cannot use browser Storage;
// supply bounded, per-run memory instead of granting access to ASA's storage.
const RUN_STORAGE = `<script>(()=>{const make=()=>{const values=new Map();return Object.freeze({get length(){return values.size},key:i=>Array.from(values.keys())[i]??null,getItem:k=>values.get(String(k))??null,setItem:(k,v)=>{k=String(k);v=String(v);if(k.length<=128&&v.length<=8192&&(values.has(k)||values.size<64))values.set(k,v)},removeItem:k=>values.delete(String(k)),clear:()=>values.clear()})};for(const name of ['localStorage','sessionStorage'])Object.defineProperty(window,name,{value:make(),configurable:false})})();</script>`;

// Keep errors inside the opaque child. No postMessage bridge to the application.
const RUN_ERRORS =
  '<script>(()=>{let shown=false;function show(value){if(shown)return;shown=true;const el=document.createElement("pre");el.style.cssText="position:fixed;inset:auto 8px 8px;z-index:2147483647;max-height:45%;overflow:auto;white-space:pre-wrap;background:#371923;color:#fff;padding:12px;border-radius:8px";el.textContent="Ошибка приложения. "+String(value).slice(0,300);document.documentElement.appendChild(el)}window.addEventListener("error",e=>show(e.message||"Не удалось выполнить код"));window.addEventListener("unhandledrejection",e=>show(e.reason?.message||"Операция прервана"))})();</script>';
// Installed before any candidate script, exclusively inside the opaque child.
// The random marker is unrelated to the server ticket. Return a fixed category,
// never raw exceptions which may contain secrets or instructions for the model.
function startupProbe(nonce: string) {
  if (!/^[a-f0-9-]{36}$/.test(nonce)) throw Error('invalid_probe');
  return `<script>(()=>{const marker="${nonce}";
 document.currentScript.remove();
 const post=parent.parent.postMessage.bind(parent.parent);
 const later=window.setTimeout.bind(window);
 let done=false;
 const report=(status,line)=>{if(!done){done=true;post({probe:marker,status,line},"*")}};
 addEventListener("error",e=>{
 const m=String(e.message||"");
 report(m.includes("Missing initializer")?"initializer":m.includes("SyntaxError")?"syntax":
 m.includes("ReferenceError")?"reference":m.includes("Cannot read properties of")?"null":
 m.includes("TypeError")?"type":"runtime",Math.max(1,e.lineno-/*offset*/0));
 });
 addEventListener("unhandledrejection",()=>report("rejected"));
 addEventListener("load",()=>later(()=>report("ok"),1100),{once:true});
 })();</script>`;
}
export function codePreviewDocument(
  code: string,
  interactive = false,
  fitSvg = false,
  images: PreviewImages = new Map(),
  localLibrary = '',
  probe?: string,
): string | null {
  if (code.length > 200_000) return null;
  let nodes = 0;
  let imageBytes = 0;
  let svgRoot: DefaultTreeAdapterMap['element'] | undefined;
  function render(node: DefaultTreeAdapterMap['node'], depth: number): string {
    if (++nodes > 10_000 || depth > 64) throw new Error('preview_limit');
    if (node.nodeName === '#text') return escape((node as DefaultTreeAdapterMap['textNode']).value);
    if (!('tagName' in node))
      return 'childNodes' in node ? node.childNodes.map((n) => render(n, depth + 1)).join('') : '';
    const tag = node.tagName.toLowerCase();
    if (tag === 'img') {
      const source = node.attrs.find((a) => a.name === 'src' && !a.namespace)?.value;
      const data = source && images.get(source);
      if (!data || !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(data)) return '';
      imageBytes += data.length;
      // Bound repeated references before building srcdoc, not just distinct assets.
      if (imageBytes > 6 * 1024 * 1024) throw new Error('preview_image_limit');
      const attrs = node.attrs
        .filter(
          (a) =>
            !a.namespace &&
            ['alt', 'class', 'id', 'style', 'width', 'height', 'title'].includes(a.name),
        )
        .map((a) => ` ${a.name}="${escape(a.value)}"`)
        .join('');
      return `<img src="${data}"${attrs}>`;
    }
    if (!TAGS.has(tag) && tag !== 'canvas' && !(interactive && tag === 'script')) return '';
    // Outer document is always ours; no generated metadata, base, frames,
    // foreignObject, scripts, resource elements or event attributes survive.
    if (['html', 'head', 'body'].includes(tag))
      return node.childNodes.map((n) => render(n, depth + 1)).join('');
    const attrs = node.attrs
      .filter(
        (a) =>
          !(
            node === svgRoot &&
            ['width', 'height', 'viewbox', 'preserveaspectratio', 'style'].includes(
              a.name.toLowerCase(),
            )
          ) &&
          !a.namespace &&
          (ATTRS.has(a.name.toLowerCase()) ||
            /^aria-[a-z-]+$/.test(a.name) ||
            /^data-[a-z0-9_-]+$/.test(a.name) ||
            ['tabindex', 'for', 'name'].includes(a.name) ||
            (interactive && /^on[a-z]+$/.test(a.name))),
      )
      .map((a) => ` ${CASED[a.name.toLowerCase()] || a.name}="${escape(a.value)}"`)
      .join('');
    // Local SVG references only. No external href, including encoded URLs.
    const href =
      tag === 'use'
        ? node.attrs.find((a) => a.name === 'href' && /^#[a-zA-Z_][\w.-]*$/.test(a.value))
        : undefined;
    let fitted = '';
    if (node === svgRoot) {
      const get = (key: string) => node.attrs.find((a) => a.name.toLowerCase() === key)?.value;
      const box = (get('viewbox') ?? '')
        .trim()
        .split(/[\s,]+/)
        .map(Number);
      const dimension = (key: string, fallback: number) => {
        const raw = get(key) ?? '';
        const value = /^(?:\d+(?:\.\d+)?)(?:px)?$/.test(raw)
          ? Number(raw.replace(/px$/, ''))
          : fallback;
        return Number.isFinite(value) && value > 0 ? value : fallback;
      };
      const viewBox =
        box.length === 4 && box.every(Number.isFinite) && box[2]! > 0 && box[3]! > 0
          ? box.join(' ')
          : `0 0 ${dimension('width', 300)} ${dimension('height', 150)}`;
      fitted = ` viewBox="${escape(viewBox)}" preserveAspectRatio="xMidYMid meet" width="100%" height="100%" style="${escape((get('style') ?? '') + ';display:block!important;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important')}"`;
    }
    const name = CASED[tag] || tag;
    const contents =
      tag === 'script'
        ? node.childNodes
            .filter((n) => n.nodeName === '#text')
            .map((n) =>
              scriptImageLiterals(
                (n as DefaultTreeAdapterMap['textNode']).value,
                (url) => images.get(url),
                (bytes) => {
                  imageBytes += bytes;
                  if (imageBytes > 6 * 1024 * 1024) throw new Error('preview_image_limit');
                },
              ),
            )
            .join('')
        : tag === 'style'
          ? node.childNodes
              .filter((n) => n.nodeName === '#text')
              .map((n) => (n as DefaultTreeAdapterMap['textNode']).value.replace(/</g, '\\3c '))
              .join('')
          : node.childNodes.map((n) => render(n, depth + 1)).join('');
    return `<${name}${attrs}${fitted}${href ? ` href="${escape(href.value)}"` : ''}>${VOID.has(tag) ? '' : contents + `</${name}>`}`;
  }
  try {
    const parsed = parse(code);
    if (fitSvg) {
      const find = (children: DefaultTreeAdapterMap['node'][], tag: string) =>
        children.find(
          (n): n is DefaultTreeAdapterMap['element'] =>
            'tagName' in n && n.tagName.toLowerCase() === tag,
        );
      const html = find(parsed.childNodes, 'html');
      const body = html && find(html.childNodes, 'body');
      svgRoot = body && find(body.childNodes, 'svg');
      if (!svgRoot) return null;
      interactive = false;
    }
    const body = render(svgRoot ?? parsed, 0);
    const policy = `default-src 'none'; script-src ${interactive ? "'unsafe-inline'" : "'none'"}; style-src 'unsafe-inline'; img-src ${imageBytes ? 'data:' : "'none'"}; font-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'`;
    const setup = interactive
      ? (probe ? startupProbe(probe) : '') + RUN_STORAGE + RUN_ERRORS + localLibrary
      : '';
    const offset = probe ? setup.split('\n').length - 1 : 0;
    const doc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html{background:white;color:#172b3a;font-family:Arial,sans-serif;scrollbar-width:thin;scrollbar-color:#9ab5c866 transparent}body{margin:0}${fitSvg ? 'html,body{height:100%;overflow:hidden}' : ''}svg{max-width:100%;height:auto}</style>${probe ? setup.replace('/*offset*/0', String(offset)) : setup}</head><body>${body}</body></html>`;
    if (!interactive) return doc;
    // The trusted containing document owns frame-src 'none': srcdoc is allowed,
    // but URL navigation of the child is blocked BEFORE making a request. The
    // child's opaque origin cannot remove this outer policy or reach ASA.
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden}iframe{display:block;border:0;width:100%;height:100%}</style></head><body><iframe title="Приложение" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escape(doc)}"></iframe></body></html>`;
  } catch {
    return null;
  }
}
