// Only the inner, opaque document receives lesson code. Its parent's frame
// policy also covers attempts to navigate the frame away from srcdoc.
const policy =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; media-src data:; font-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";
const head =
  '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
  policy +
  '"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1">';
export function lessonDocument(source: string, initial: string) {
  const seed = JSON.stringify(initial).replaceAll('<', '\\u003c');
  const bridge =
    '<script>(()=>{' +
    'let data=JSON.parse(' +
    seed +
    ');' +
    String.raw`
 function send(kind,value){parent.postMessage({lesson:1,kind,value},"*")}
 function save(){
 try{const json=JSON.stringify(data);if(json.length<=16384)send("state",json)}catch{}
 }
 const api=Object.freeze({
 get progress(){return data.progress},
 get result(){return data.result},
 saveProgress(value){data.progress=value;save()},
 complete(value){data.result=value;save()},
 });
 Object.defineProperty(window,"ASA",{value:api});
 function store(){
 const state=new Map(data.items||[]);
 function change(){data.items=Array.from(state);save()}
 return {get length(){return state.size},getItem(k){return state.get(String(k))??null},key(i){return Array.from(state.keys())[i]??null},setItem(k,v){state.set(String(k),String(v));change()},removeItem(k){state.delete(String(k));change()},clear(){state.clear();change()}}
 }
 try{Object.defineProperty(window,"localStorage",{value:store()})}catch{}
 addEventListener("error",()=>send("problem",true));
 addEventListener("unhandledrejection",()=>send("problem",true));
 addEventListener("DOMContentLoaded",()=>{
 let old=0;
 const measure=()=>{const h=Math.ceil(document.body.getBoundingClientRect().height+24);if(h!==old){old=h;send("height",h)}};
 new ResizeObserver(measure).observe(document.body);
 measure();
 });
 })()</script>`;
  const inner =
    head +
    '<style>body{font:16px system-ui;color:#172b3a;background:#fff;margin:10px}img,canvas,svg,video{max-width:100%}*{box-sizing:border-box}</style>' +
    bridge +
    source;
  return inner;
}
