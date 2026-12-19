window.asaModules["code"]=function(){
document.getElementById("demo-code").innerHTML="\n<div class=\"ed-app\" role=\"group\" aria-label=\"Редактор учебных программ\">\n  <div class=\"ed-top\" role=\"group\" aria-label=\"Выбор проекта\">\n    <button class=\"ed-sketch\" aria-pressed=\"true\"><svg viewBox=\"0 0 20 20\" aria-hidden=\"true\"><path d=\"M3 16h14M4 13l1-4 8-8 3 3-8 8-4 1Zm7-10 3 3\"/></svg>Графика</button>\n    <button class=\"ed-game\" aria-pressed=\"false\"><svg viewBox=\"0 0 20 20\" aria-hidden=\"true\"><path d=\"m1 14 1-7q1-4 5-3l3 1 3-1q4-1 5 3l1 7q-1 3-3 1l-3-3H7l-3 3q-2 2-3-1ZM4 8h4M6 6v4M13 9h.3m2-2h.3\"/></svg>Игра</button>\n    <button data-editor=\"track-code\" title=\"Открыть программу робота TT\">Робот TT<svg viewBox=\"0 0 20 20\" aria-hidden=\"true\"><path d=\"M5 15 15 5M6 5h9v9\"/></svg></button>\n    <button data-editor=\"electro-code\" title=\"Открыть программу Arduino\">Arduino<svg viewBox=\"0 0 20 20\" aria-hidden=\"true\"><path d=\"M5 15 15 5M6 5h9v9\"/></svg></button>\n  </div>\n  <div class=\"ed-main\">\n    <div class=\"ed-left\" id=\"ed-left-pane\">\n      <div class=\"ed-file\"><svg width=\"17\" height=\"18\" viewBox=\"0 0 18 20\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.5\" aria-hidden=\"true\"><path d=\"M11 1H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V6Z M11 1v5h5M5 10h8m-8 4h5\"/></svg><span>main.py</span></div>\n  <div class=\"ed-tabs\" role=\"group\" aria-label=\"Язык программирования\">\n    <button type=\"button\" aria-pressed=\"true\">Python</button>\n    <button type=\"button\" aria-pressed=\"false\">JavaScript</button>\n    <button type=\"button\" aria-pressed=\"false\">C++</button>\n    <button type=\"button\" aria-pressed=\"false\">Блоки</button>\n  </div>\n      <div class=\"ed-edit\">\n        <pre class=\"ed-gutter\" aria-hidden=\"true\"></pre>\n        <pre class=\"ed-ink\" aria-hidden=\"true\"></pre>\n        <textarea enterkeyhint=\"enter\" aria-label=\"Код программы\" aria-describedby=\"ed-hint\" class=\"ed-source\" spellcheck=\"false\" autocomplete=\"off\" autocapitalize=\"off\" autocorrect=\"off\" maxlength=\"1600\" wrap=\"off\"></textarea>\n      </div>\n      <div class=\"ed-keys\" role=\"group\" aria-label=\"Символы для кода\">\n        <button type=\"button\" aria-label=\"Уменьшить отступ\" data-symbol=\"unindent\">←</button>\n        <button type=\"button\" aria-label=\"Добавить отступ\" data-symbol=\"indent\">→</button>\n        <button type=\"button\" aria-label=\"Скобки\" data-symbol=\"()\">()</button>\n        <button type=\"button\" data-symbol=\"=\">=</button>\n        <button type=\"button\" data-symbol=\"+\">+</button>\n        <button type=\"button\" data-symbol=\"-\">−</button>\n        <button type=\"button\" data-symbol=\":\">:</button>\n        <button type=\"button\" data-symbol=\";\">;</button>\n      </div>\n      <small id=\"ed-hint\" class=\"ed-hint\">Доступны переменные, цикл и команды рисования.</small>\n      <div class=\"ed-game-blocks\" hidden>\n        <label class=\"ed-row\">Скорость <input type=\"number\" min=\"20\" max=\"150\" value=\"56\" aria-label=\"Скорость звёзд\" inputmode=\"numeric\"> %/с</label>\n        <label class=\"ed-row ed-step\">Поймать <input type=\"number\" min=\"2\" max=\"20\" value=\"5\" aria-label=\"Число звёзд\" inputmode=\"numeric\"> звёзд</label>\n        <label class=\"ed-row ed-turn\">Ширина ракеты <input type=\"number\" min=\"28\" max=\"82\" value=\"48\" aria-label=\"Ширина ракеты\" inputmode=\"numeric\"> px</label>\n      </div>\n      <div class=\"ed-blocks\" hidden>\n        <label class=\"ed-row\">Повторить <input class=\"ed-times\" type=\"number\" inputmode=\"numeric\" min=\"1\" max=\"500\" value=\"175\" aria-label=\"Число повторов\"> раз</label>\n        <div class=\"ed-stack\">\n          <label class=\"ed-row ed-step\">Вперёд <span>i +</span> <input type=\"number\" inputmode=\"numeric\" min=\"0\" max=\"999\" value=\"6\" class=\"ed-length\" aria-label=\"Начальная длина шага\"></label>\n          <div class=\"ed-row ed-turn\"><select class=\"ed-dir\" aria-label=\"Направление\"><option value=\"right\">Вправо</option><option value=\"left\">Влево</option></select><input class=\"ed-angle\" type=\"number\" inputmode=\"numeric\" min=\"0\" max=\"360\" value=\"91\" aria-label=\"Угол поворота\">°</div>\n        </div>\n      </div>\n    </div>\n    <div class=\"ed-right\">\n      <div class=\"ed-bar\">\n        <strong class=\"ed-game-title\" hidden>Звездолов</strong><div class=\"ed-menu\">\n          <select aria-label=\"Выбрать пример\">\n            <option value=\"0\">Спираль</option><option value=\"1\">Звезда</option><option value=\"2\">Лепестки</option><option value=\"3\" hidden>Звездолов</option>\n          </select>\n\n        </div>\n        <div class=\"ed-quick\" role=\"group\" aria-label=\"Быстрая смена угла\">\n          <button class=\"ed-preset\" type=\"button\" data-angle=\"89\" aria-pressed=\"false\">89°</button>\n          <button class=\"ed-preset\" type=\"button\" data-angle=\"91\" aria-pressed=\"true\">91°</button>\n        </div>\n        <button type=\"button\" class=\"ed-compare\" aria-pressed=\"false\" title=\"Сравнить узоры при 89° и 91°\"><svg aria-hidden=\"true\" viewBox=\"0 0 18 18\"><path d=\"M9 1v16M6 3H2v12h4m6 0h4V3h-4\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/></svg>Сравнить</button>\n        <span class=\"ed-count\"></span>\n      </div>\n      <div class=\"ed-stage\"><div class=\"ed-portrait\"><div class=\"ed-legend\" hidden aria-hidden=\"true\"><span>89°</span><span>91°</span></div><canvas role=\"img\" title=\"Тяни влево или вправо, чтобы изменить угол\" aria-label=\"Рисунок по программе. Угол меняется при перетаскивании или с помощью ползунка.\"></canvas></div>\n        <label class=\"ed-angle-row\"><span>Угол</span><input class=\"ed-angle-slide\" type=\"range\" min=\"0\" max=\"360\" step=\"1\" aria-label=\"Угол рисунка в градусах\"><output>91°</output></label>\n      </div>\n    </div>\n  </div>\n  <div class=\"ed-bottom\">\n    <div class=\"ed-progress\"></div>\n    <div class=\"ed-toolbar\">\n      <button type=\"button\" class=\"ed-toggle\" aria-controls=\"ed-left-pane\" aria-expanded=\"false\"><span>Код</span></button>\n      <button class=\"ed-run\" type=\"button\"><svg width=\"16\" height=\"16\" viewBox=\"0 0 16 16\" fill=\"currentColor\" aria-hidden=\"true\"><path d=\"M3 2q0-1.8 1.5-1L14 7q1.5 1 0 2l-9.5 6Q3 16 3 14Z\"/></svg><span>Запустить</span></button>\n      <button type=\"button\" aria-label=\"Сбросить пример\" title=\"Сбросить пример\" class=\"ed-reset\"><svg width=\"20\" height=\"20\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M3 11a9 9 0 1 1 3 8M3 4v7h7\"/></svg></button>\n    </div>\n    <p class=\"ed-msg\" role=\"status\"></p>\n  </div>\n</div>\n";
 const style=document.createElement('style');style.textContent="/* The split editor collapses into a single, switchable pane on touch screens. */\n#top .dock #demo-code{height:auto}\n#demo-code{container:edbox / inline-size}\n#demo-code .ed-app{\n --ed-line:#d6e5ef;--ed-ink:#0b3558;--ed-brand:#0877b3;--ed-soft:#edf7fc;\n width:100%;height:clamp(435px,62svh,558px);min-width:0;min-height:0;max-width:100%;\n display:grid;grid-template-rows:56px minmax(0,1fr) auto;\n background:#fff;color:var(--ed-ink);font:400 15px/1.4 var(--display,Inter),system-ui,sans-serif;\n color-scheme:light;letter-spacing:0;text-align:left;isolation:isolate\n}\n.dock.maxed #demo-code .ed-app{height:clamp(372px,calc(100dvh - 92px),1100px)}\n#demo-code .ed-app [hidden]{display:none!important}\n#demo-code .ed-app :is(button,input,select){font:inherit;color:inherit;letter-spacing:inherit;cursor:pointer}\n#demo-code .ed-app :is(input,select){max-width:100%;min-width:0}\n#demo-code .ed-app button{display:inline-flex;align-items:center;justify-content:center;gap:6px;font-weight:600;white-space:nowrap;text-align:center;border-radius:9px;touch-action:manipulation}\n#demo-code .ed-app :focus-visible{outline:3px solid #f2a51a;outline-offset:-3px}\n#demo-code .ed-app button:disabled{cursor:default;opacity:.55}\n#demo-code .ed-top,#demo-code .ed-tabs,#demo-code .ed-bar,#demo-code .ed-bottom,#demo-code .ed-toolbar,#demo-code .ed-file,#demo-code .ed-row,#demo-code .ed-quick,#demo-code .ed-angle-row{display:flex;align-items:center}\n#demo-code .ed-top{gap:4px;padding:5px 10px;background:#f4f8fb;border-bottom:1px solid var(--ed-line)}\n#demo-code .ed-top button{height:44px;font-size:14px;padding-inline:12px}\n#demo-code .ed-top button svg{width:18px;height:18px;stroke:currentColor;fill:none;stroke-linejoin:round;stroke-linecap:round;stroke-width:1.65}\n#demo-code .ed-top button[aria-pressed=true]{background:var(--ed-brand);color:#fff}\n#demo-code .ed-top button[data-editor]{color:var(--ed-brand);padding-inline:8px}\n#demo-code .ed-top button[data-editor=\"track-code\"]{margin-left:auto}\n#demo-code .ed-top button[data-editor] svg{width:15px;height:15px}\n#demo-code .ed-main{display:grid;grid-template-columns:minmax(0,46fr) minmax(0,54fr);grid-template-rows:minmax(0,1fr);min-width:0;min-height:0}\n#demo-code .ed-left,#demo-code .ed-right{display:grid;min-width:0;min-height:0}\n#demo-code .ed-left{border-right:1px solid var(--ed-line);grid-template-rows:50px 34px minmax(0,1fr) auto auto}\n#demo-code .ed-left:has(.ed-edit[hidden]){grid-template-rows:50px 34px minmax(0,1fr)}\n#demo-code .ed-tabs{order:-1;gap:3px;padding-inline:11px;border-bottom:1px solid var(--ed-line)}\n#demo-code .ed-tabs button{position:relative;height:100%;flex:1;padding-inline:6px;font-size:14px;color:#3f596c}\n#demo-code .ed-tabs button[aria-pressed=true]{color:var(--ed-brand)}\n#demo-code .ed-tabs button[aria-pressed=true]::after{content:\"\";height:3px;background:currentColor;position:absolute;inset:auto 6px -1px;border-radius:3px 3px 0 0}\n#demo-code .ed-file{padding-inline:12px;gap:7px;font:13px/1 var(--mono,monospace);background:#f6fafc;color:#385870;border-bottom:1px solid var(--ed-line)}\n#demo-code .ed-file svg{color:#087fa4;width:15px}\n#demo-code .ed-edit{position:relative;min-width:0;min-height:0;overflow:hidden}\n#demo-code .ed-edit pre,#demo-code .ed-edit textarea{\n position:absolute;inset:0;width:100%;height:100%;margin:0;padding:15px 10px 15px 43px;border:0;border-radius:0;\n background:none;white-space:pre;tab-size:4;overflow:auto;word-break:normal;text-align:left;text-transform:none;\n font:400 15px/1.72 var(--mono,'Courier New'),monospace;font-variant-ligatures:none;letter-spacing:0;\n scrollbar-width:thin;scrollbar-color:#c5dfef transparent\n}\n#demo-code .ed-edit .ed-source{color:transparent;caret-color:#0b3558;resize:none;-webkit-text-fill-color:transparent}\n#demo-code .ed-edit .ed-source::selection{background:#0aa4c837;color:transparent}\n#demo-code .ed-edit .ed-ink{color:#17212d;pointer-events:none;scrollbar-width:none}\n#demo-code .ed-edit .ed-ink::-webkit-scrollbar{display:none}\n#demo-code .ed-edit .ed-gutter{width:34px;z-index:1;overflow:hidden;padding-inline:0 7px;border-right:1px solid #e6edf2;text-align:right;color:#536e82;background:#f6fafc;pointer-events:none}\n#demo-code .ed-ink i{font-style:normal;color:var(--ed-ink)}\n#demo-code .ed-ink .ed-key{color:#7435ab}\n#demo-code .ed-ink .ed-fn{color:#00747f}\n#demo-code .ed-ink .ed-num{color:#1253b8}\n#demo-code .ed-ink .ed-comment{color:#526b7a}\n#demo-code .ed-keys{display:none}\n#demo-code .ed-hint{padding:8px 14px;font-size:13px;color:#456579;background:#f6fafc;border-top:1px solid var(--ed-line)}\n#demo-code .ed-blocks,#demo-code .ed-game-blocks{display:flex;flex-direction:column;align-items:flex-start;justify-content:safe center;overflow:auto;min-width:0;padding:14px;font-size:14px;font-weight:600;background:radial-gradient(#d8e0ea .8px,transparent .8px) center/16px 16px #f6fafc}\n#demo-code .ed-row{min-height:51px;max-width:100%;position:relative;gap:7px;padding:6px 12px;background:#f2a51a;border-radius:9px 9px 9px 0}\n#demo-code .ed-row:after{content:'';position:absolute;left:25px;bottom:-6px;width:24px;height:8px;border-radius:0 0 5px 5px;background:inherit;z-index:1}\n#demo-code .ed-row input,#demo-code .ed-row select{background:#fff;border:0;color:#0b3558;border-radius:7px;min-height:36px;text-align:center;padding:4px 5px;font-size:16px}\n#demo-code .ed-row input{width:54px;appearance:textfield;cursor:text}\n#demo-code .ed-row input::-webkit-inner-spin-button{appearance:none}\n#demo-code .ed-row select,#demo-code .ed-menu select{padding-inline:6px 23px}\n#demo-code .ed-stack{max-width:100%;border-left:13px solid #f2a51a;border-bottom:13px solid #f2a51a;border-radius:0 0 10px 8px}\n#demo-code .ed-step{background:#c5dfef;border-radius:0 9px 9px 0}\n#demo-code .ed-turn{color:#fff;background:#087fa4;border-radius:0 9px 9px 0}\n#demo-code .ed-game-blocks .ed-row{border-radius:9px}\n#demo-code .ed-game-blocks .ed-row:last-child:after{display:none}\n#demo-code .ed-right{grid-template-rows:50px minmax(0,1fr)}\n#demo-code .ed-bar{background:white;border-bottom:1px solid var(--ed-line);font-size:14px;padding-inline:10px;gap:7px;justify-content:space-between}\n#demo-code .ed-menu{min-width:0}\n#demo-code .ed-bar .ed-menu select{width:100%;height:44px;border:none;background-color:#fff;color:var(--ed-ink);font-weight:600;padding-block:0}\n#demo-code .ed-bar .ed-quick{margin-left:auto}\n#demo-code .ed-quick button,#demo-code .ed-compare{height:44px;color:var(--ed-brand);padding-inline:8px}\n#demo-code .ed-bar .ed-preset{min-width:44px}\n#demo-code .ed-bar button[aria-pressed=true]{background:var(--ed-soft);color:#07699e;box-shadow:inset 0 0 0 1px #b4deef}\n#demo-code .ed-compare svg{width:16px;height:16px}\n#demo-code .ed-count{font-size:13px;font-variant-numeric:tabular-nums;white-space:nowrap}\n#demo-code .ed-stage{position:relative;display:grid;grid-template-rows:minmax(0,1fr) 52px;min-height:0;background:radial-gradient(#c5dfef .85px,transparent .85px) center/15px 15px #f7fbfe}\n#demo-code .ed-portrait{position:relative;min-width:0;min-height:0;overflow:hidden}\n#demo-code .ed-portrait canvas{position:absolute;inset:0;display:block;width:100%;height:100%;touch-action:pan-y;cursor:ew-resize}\n#demo-code .ed-legend{position:absolute;bottom:5px;left:0;width:100%;display:flex;pointer-events:none;font-size:14px;font-weight:700;color:var(--ed-brand)}\n#demo-code .ed-legend span{width:50%;text-align:center}\n#demo-code .ed-legend:before{content:'';position:absolute;left:50%;bottom:0;height:70px;width:1px;background:var(--ed-line)}\n#demo-code .ed-portrait.playing canvas{touch-action:none;cursor:crosshair!important}\n#demo-code .ed-angle-row{justify-content:space-between;gap:12px;border-top:1px solid var(--ed-line);padding-inline:14px;font-size:14px;background:#fff}\n#demo-code .ed-angle-row output{white-space:nowrap;min-width:37px;text-align:right;font-weight:700;font-variant-numeric:tabular-nums;color:var(--ed-brand)}\n#demo-code .ed-angle-row input{width:80px;min-width:0;flex:1;margin:0;accent-color:var(--ed-brand);height:44px}\n#demo-code .ed-angle-row:has([disabled]){opacity:.68}\n#demo-code .ed-angle-row>span{font-weight:600}\n#demo-code .ed-bottom{position:relative;gap:16px;justify-content:space-between;min-width:0;padding:10px 14px;border-top:1px solid var(--ed-line);background:#fff}\n#demo-code .ed-progress{position:absolute;top:-1px;left:0;width:0;height:2px;background:var(--ed-brand)}\n#demo-code .ed-toolbar{gap:8px;flex:none}\n#demo-code .ed-toolbar button{height:44px;border-radius:9px}\n#demo-code .ed-toolbar .ed-run{padding:0 16px;gap:9px;background:var(--ed-brand);color:#fff;font-weight:700}\n#demo-code .ed-toolbar .ed-toggle{display:none}\n#demo-code .ed-toolbar .ed-reset{width:44px;border:1px solid var(--ed-line)}\n#demo-code .ed-msg{font-size:14px;line-height:1.32;margin:0;color:#33546e;overflow-wrap:anywhere;text-align:right;text-wrap:pretty}\n#demo-code .ed-msg.ed-err{color:#b3261e}\n@media(hover:hover){\n #demo-code .ed-app button:not([aria-pressed=true]):not(.ed-run):not(:disabled):hover{background:var(--ed-soft);color:var(--ed-brand)}\n #demo-code .ed-toolbar .ed-run:hover{background:#0b3558}\n}\n@container edbox (max-width:745px){\n #demo-code .ed-tabs{padding-inline:6px;gap:0}\n #demo-code .ed-tabs button{font-size:13px;padding-inline:4px}\n #demo-code .ed-edit pre,#demo-code .ed-edit textarea{padding:11px 8px 11px 35px;font-size:14px}\n #demo-code .ed-edit .ed-gutter{width:28px}\n #demo-code .ed-bar{padding-inline:6px;gap:3px;font-size:13px}\n #demo-code .ed-bar button.ed-compare{padding-inline:4px}\n}\n@container edbox (max-width:619px){\n #demo-code .ed-app{height:clamp(336px,calc(100svh - 202px),523px);grid-template-rows:50px minmax(0,1fr) auto}\n .dock.maxed #demo-code .ed-app{height:clamp(340px,calc(100dvh - 72px),890px)}\n #demo-code .ed-main{grid-template-columns:minmax(0,1fr)}\n #demo-code .ed-top{gap:1px;padding:3px 5px}\n #demo-code .ed-top button{gap:3px;font-size:clamp(12px,3.7cqi,15px);flex:1 0 auto;padding-inline:3px}\n #demo-code .ed-top button[data-editor]{padding-inline:2px}\n #demo-code .ed-top button[data-editor] svg{width:12px;height:12px}\n #demo-code .ed-top button[aria-pressed] svg{display:none}\n #demo-code .ed-left,#demo-code .ed-left:has(.ed-edit[hidden]){grid-template-rows:45px minmax(0,1fr) auto auto;border-right:0}\n #demo-code .ed-app:not(.ed-open) .ed-left,#demo-code .ed-open .ed-right,#demo-code .ed-file{display:none}\n #demo-code .ed-tabs{padding-inline:5px}\n #demo-code .ed-tabs button{font-size:clamp(13px,3.8cqi,15px)}\n #demo-code .ed-right{grid-template-rows:46px minmax(0,1fr)}\n #demo-code .ed-edit pre,#demo-code .ed-edit textarea{font-size:16px;line-height:1.42;padding:8px 8px 8px 35px}\n #demo-code .ed-keys{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:3px;padding:3px;background:#e9f2f7}\n #demo-code .ed-keys button{min-width:0;background:#fff;height:40px;color:var(--ed-ink);padding:0;font-size:16px;border-radius:6px}\n #demo-code .ed-hint{font-size:12px;padding:5px 8px}\n #demo-code .ed-stage{grid-template-rows:minmax(0,1fr) 46px}\n #demo-code .ed-game-blocks,#demo-code .ed-blocks{padding:7px}\n #demo-code .ed-angle-row{padding-inline:10px;gap:6px;font-size:14px}\n #demo-code .ed-bottom{display:grid;grid-template-columns:minmax(0,1fr);gap:3px;padding:5px 8px 7px}\n #demo-code .ed-msg{font-size:13px;line-height:1.22;text-align:center}\n #demo-code .ed-toolbar{order:1;display:grid;grid-template-columns:minmax(89px,1fr) minmax(110px,1.4fr) 44px;gap:5px}\n #demo-code .ed-toolbar .ed-toggle{display:flex;color:var(--ed-brand);background:var(--ed-soft)}\n #demo-code .ed-toolbar button{font-size:14px}\n #demo-code .ed-toolbar .ed-run{padding-inline:5px;gap:5px}\n #demo-code .ed-legend{font-size:13px}\n}\n@container edbox (max-width:345px){\n #demo-code .ed-compare svg{display:none}\n #demo-code .ed-menu{max-width:100px}\n #demo-code .ed-keys{gap:2px}\n #demo-code .ed-toolbar button{font-size:13px}\n #demo-code .ed-game-blocks .ed-row{padding-inline:7px}\n #demo-code .ed-blocks .ed-row{font-size:13px;gap:5px}\n #demo-code .ed-bar .ed-menu select{padding-inline:2px 21px}\n #demo-code .ed-bar .ed-quick button{padding-inline:2px}\n}\n@media(max-height:640px) and (max-width:700px){\n #demo-code .ed-hint{display:none}\n #demo-code .ed-open:focus-within .ed-top{display:none}\n #demo-code .ed-open:focus-within{grid-template-rows:0 minmax(0,1fr) auto}\n #demo-code .ed-open:focus-within .ed-main{grid-row:2}\n #demo-code .ed-open:focus-within .ed-bottom{grid-row:3}\n}\n@media(forced-colors:active){\n #demo-code .ed-edit .ed-ink{display:none}\n #demo-code .ed-edit .ed-source{-webkit-text-fill-color:CanvasText;color:CanvasText}\n}\n";document.head.append(style);

(()=>{
'use strict';
const host=document.getElementById('demo-code'),find=s=>host.querySelector(s),tabs=[...host.querySelectorAll('.ed-tabs button')];
const source=find('.ed-source'),ink=find('.ed-ink'),gutter=find('.ed-gutter'),edit=find('.ed-edit'),blocks=find('.ed-blocks'),pick=find('.ed-menu select'),msg=find('.ed-msg'),run=find('.ed-run'),reset=find('.ed-reset'),count=find('.ed-count'),progress=find('.ed-progress');
const canvas=find('.ed-stage canvas'),ctx=canvas.getContext('2d');
const examples=[[176,91,6],[135,145,4],[215,73,32]];
const fields=['.ed-times','.ed-angle','.ed-length','.ed-dir'].map(find);
let language=0, paths=[], state='ready', fraction=1, frame=0, visible=false, near=true, first=true, size=[0,0];
const slide=find('.ed-angle-slide'),valueOut=find('.ed-angle-row output');
const angleLine=/^(\s*(?:(?:let|const|int)\s+)?angle\s*=\s*)(\d+)(?=\s*;?\s*(?:#|\/\/|$))/m;
const isGame=()=>pick.value==='3',gameBlocks=find('.ed-game-blocks'),gameFields=[...gameBlocks.querySelectorAll('input')],portrait=find('.ed-portrait');
const speedLine=/^(\s*(?:(?:let|const|int)\s+)?speed\s*=\s*)(\d+)(?=\s*;?\s*(?:#|\/\/|$))/m;
const normalLabel=canvas.getAttribute('aria-label');
const app=find('.ed-app'),toggle=find('.ed-toggle'),quick=find('.ed-quick'),compare=find('.ed-compare'),legend=find('.ed-legend');
const presets=[...host.querySelectorAll('.ed-preset')];
let comparison=null,pendingAngle=null,angleFrame=0;
function compareReset(){
 comparison=null;legend.hidden=true;compare.setAttribute('aria-pressed','false');
 if(!isGame())canvas.setAttribute('aria-label',normalLabel)
}
function codePane(showCode){
 app.classList.toggle('ed-open',showCode);
 toggle.setAttribute('aria-expanded',String(showCode));
 find('.ed-toggle span').textContent=showCode?'Результат':'Код';
 toggle.setAttribute('aria-label',showCode?'Открыть результат':'Показать код');
 if(showCode){pause();if(language!==3)sync()}else resize()
}
toggle.onclick=()=>codePane(toggle.getAttribute('aria-expanded')!=='true');

const gameDefaults=[56,5,48];
let lastDrawing='0',elapsed=0,score=0,player=.5,sparks=[],stars=[],config=gameDefaults.slice(),activePointer=null;
const timeLimit=20;
function gameProgram([speed,goal,ship]){
 const decl=['','let ','int '][language],end=language?';':'';
 return decl+'speed = '+speed+end+'\n'+decl+'goal = '+goal+end+'\n\nrocket('+ship+')'+end+'\nstars(speed, goal)'+end
}
function gameParse(){
 if(language===3)return gameFields.map(f=>{if(!f.value||!f.checkValidity())fail('Выбери число от '+f.min+' до '+f.max+'.');return +f.value});
 const vars=Object.create(null),lines=source.value.split('\n');
 if(lines.length>32)fail('Для примера доступно до 32 строк.');
 let ship=null,params=null;
 for(let i=0;i<lines.length;i++){
  const row=i+1,raw=lines[i].split(language?'//':'#')[0].trim();
  if(!raw)continue;
  if(language===2&&!raw.endsWith(';'))fail('Добавь ; в конце строки.',row);
  if(params)fail('Команда stars должна быть последней.',row);
  const line=language?raw.replace(/;$/,'').trim():raw;
  const m=line.match([/^([a-z]\w*)\s*=\s*(.+)$/, /^(?:const|let)\s+([a-z]\w*)\s*=\s*(.+)$/, /^int\s+([a-z]\w*)\s*=\s*(.+)$/][language]);
  if(m){vars[m[1]]=expression(m[2],vars,row);continue}
  const rocket=line.match(/^rocket\s*\((.+)\)$/),play=line.match(/^stars\s*\(([^,]+),([^,]+)\)$/);
  if(rocket){
   ship=expression(rocket[1],vars,row);
   if(ship<28||ship>82)fail('Ширина ракеты от 28 до 82.',row)
  }else if(play){
   if(ship===null)fail('Сначала задай размер ракеты через rocket(48).',row);
   const speed=expression(play[1],vars,row),goal=expression(play[2],vars,row);
   if(speed<20||speed>150)fail('Задай скорость от 20 до 150.',row);
   if(goal<2||goal>20||!Number.isInteger(goal))fail('Нужно от 2 до 20 звёзд.',row);
   params=[speed,goal,ship]
  }else fail('Доступны переменные, rocket и stars.',row)
 }
 if(!params)fail('Добавь stars(speed, goal).');
 return params
}
function resetGame(){
 elapsed=0;score=0;player=.5;sparks=[];
 stars=[{x:.18,y:.15},{x:.76,y:.42},{x:.5,y:-.1}];spawn=0
}
function star(x,y,r,ink){
 ctx.beginPath();
 for(let i=0;i<10;i++){
  const a=(i/5-.5)*Math.PI,rr=r*(i%2?.49:1);
  ctx.lineTo(x+rr*Math.cos(a),y+rr*Math.sin(a))
 }
 ctx.closePath();ctx.fillStyle=ink;ctx.fill()
}
function ellipse(x,y,rx,ry,fill){
 ctx.beginPath();ctx.ellipse(x,y,rx,ry,0,0,Math.PI*2);ctx.fillStyle=fill;ctx.fill()
}
function drawFlight(){
 const [w,h]=size;if(!w||!h)return;
 ctx.save();ctx.setTransform(canvas.width/w,0,0,canvas.height/h,0,0);ctx.clearRect(0,0,w,h);
 const sky=ctx.createLinearGradient(0,0,0,h);
 sky.addColorStop(0,'#B6E3FC');sky.addColorStop(.6,'#E9F7FF');sky.addColorStop(1,'#BDEBF8');
 ctx.fillStyle=sky;ctx.fillRect(0,0,w,h);
 for(let i=0;i<w/9;i++){
  const x=(i*107.31)%w,y=(i*77.46+elapsed*14)%h;
  if(i%6)ellipse(x,y,1.6,1.6,'#fff');
  else star(x,y,5,'#fff')
 }
 ctx.save();ctx.translate(w*.84,h*.22);ctx.rotate(-.32);
 const r=Math.min(h*.145,36);
 ellipse(0,0,r,r,'#83C6EB');ellipse(-r*.25,-r*.25,r*.6,r*.6,'#92D1F2');
 ctx.lineWidth=4;ctx.strokeStyle='#fffB';ctx.beginPath();ctx.ellipse(0,0,r*1.5,r*.34,0,-.9,4);ctx.stroke();ctx.restore();
 for(const m of [1,-1]){
  ctx.save();ctx.translate(m===1?0:w,h);ctx.scale(m,1);
  for(let i=0;i<4;i++)ellipse(w*.085*i,0,w*.12,h*(.25-.062*i),'#FFFFFFB0');
  ctx.restore()
 }
 const rr=Math.max(8,Math.min(14,h*.066));
 for(const obj of stars){
  const x=obj.x*w,y=obj.y*h;
  star(x,y,rr+3,'#fff');star(x,y+1,rr,'#E8840A');star(x,y-1.5,rr*.91,'#FFBD26');
  ellipse(x-2.5,y-3,2.5,1.5,'#FFF4B9')
 }
 for(const p of sparks){
  ctx.globalAlpha=Math.max(0,1-p.t*2.5);star(p.x*w+Math.cos(p.a)*p.t*100,p.y*h+Math.sin(p.a)*p.t*100,4,'#F2A51A')
 }
 ctx.globalAlpha=1;
 const ship=config[2],unit=ship/48;
 ctx.save();ctx.translate(player*w,h-8);ctx.scale(unit,unit);
 ctx.beginPath();ctx.moveTo(-6,-10);ctx.lineTo(0,5+Math.sin(elapsed*41)*3);ctx.lineTo(6,-10);ctx.fillStyle='#F2A51A';ctx.fill();
 for(const side of [-1,1]){
  ctx.save();ctx.scale(side,1);ctx.beginPath();ctx.moveTo(9,-26);ctx.quadraticCurveTo(23,-23,24,-4);ctx.lineTo(8,-11);ctx.fillStyle='#0877B3';ctx.fill();ctx.restore()
 }
 ctx.beginPath();ctx.moveTo(-9,-9);ctx.quadraticCurveTo(-17,-33,0,-50);ctx.quadraticCurveTo(17,-33,9,-9);ctx.closePath();
 ctx.fillStyle='white';ctx.fill();ctx.strokeStyle='#0B3558';ctx.lineWidth=1.6;ctx.stroke();
 ctx.beginPath();ctx.moveTo(-7,-39);ctx.lineTo(0,-49);ctx.lineTo(7,-39);ctx.fillStyle='#F2A51A';ctx.fill();
 ellipse(0,-28,7,7,'#0B3558');ellipse(0,-28,5,5,'#0AA4C8');ellipse(-1.6,-30,1.6,1.2,'white');
 ctx.fillStyle='#0B3558';ctx.fillRect(-8,-9,16,4);ctx.restore();
 ctx.restore();count.textContent=score+' / '+config[1]+' ★ · '+Math.ceil(timeLimit-elapsed)+' с';
 progress.style.width=(score/config[1]*100)+'%'
}
let spawn=0;
function flight(){
 stop();mode('playing');note('Лови звёзды пальцем, мышью или стрелками.');canvas.focus({preventScroll:true});
 let prev=0;
 function loop(t){
  if(!visible||!near||document.hidden){pause();return}
  const dt=prev?Math.min((t-prev)/1000,.08):0;prev=t;
  const [w,h]=size;
  if(!w||!h){pause();return}
  elapsed=Math.min(timeLimit,elapsed+dt);spawn+=dt;
  if(spawn>.68){stars.push({x:.075+Math.random()*.85,y:-.07});spawn=0}
  sparks=sparks.filter(p=>(p.t+=dt)<.4);
  stars=stars.filter(obj=>{
   obj.y+=config[0]/100*dt;
   const delta=Math.abs(obj.x-player)*w;
   const height=(1-obj.y)*h-8;
   if(height<config[2]+6&&height>=-5&&delta<=config[2]*(height>config[2]*.6?.25:.5)+8){
    if(score<config[1])score++;
    if(!noMotion.matches)for(let i=0;i<7;i++)sparks.push({...obj,t:0,a:i*2*Math.PI/7});
    return false
   }
   return obj.y<1.12
  });
  drawFlight();
  if(score>=config[1]||elapsed>=timeLimit){
   mode('ready');note(score===config[1]?'Готово за '+elapsed.toFixed(1).replace('.',',')+' с. '+(config[1]<20?(language===3?'Увеличь цель!':'Увеличь goal!'):'Рекордная цель!'):'Время вышло. Попробуй ракету пошире.');return
  }
  frame=requestAnimationFrame(loop)
 }
 frame=requestAnimationFrame(loop)
}
function place(pos){
 const edge=Math.min(.49,config[2]/size[0]/2);
 player=Math.min(1-edge,Math.max(edge,pos));drawFlight()
}
function drag(e){
 if(!isGame()||state!=='playing')return;
 const b=canvas.getBoundingClientRect();place((e.clientX-b.left)/b.width)
}
canvas.addEventListener('pointerdown',e=>{
 if(!isGame()||e.button!==0)return;
 if(state!=='playing')start();
 if(state==='playing'){canvas.setPointerCapture(e.pointerId);activePointer=e.pointerId;drag(e)}
});
canvas.addEventListener('pointermove',e=>{if(e.pointerType==='mouse'||activePointer===e.pointerId)drag(e)});
canvas.addEventListener('lostpointercapture',()=>activePointer=null);
canvas.addEventListener('keydown',e=>{
 if(!isGame())return;
 if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();place(player+(e.key==='ArrowRight'?.07:-.07))}
 else if(e.key===' '||e.key==='Enter'){e.preventDefault();start()}
});

function angleSync(){
 compareReset();
 quick.hidden=compare.hidden=isGame();count.hidden=!isGame();
 if(isGame()){
  const n=language===3?gameFields[0].value:source.value.match(speedLine)?.[2];
  slide.disabled=n===undefined||+n<20||+n>150;
  valueOut.value=slide.disabled?'—':n+' %/с';
  if(!slide.disabled)slide.value=n;
  slide.setAttribute('aria-valuetext',valueOut.value);
  canvas.style.cursor='pointer';canvas.title='Нажми, чтобы начать. Перемещай ракету и лови звёзды.';
  return
 }
 const n=language===3?fields[1].value:source.value.match(angleLine)?.[2];
 slide.disabled=n===undefined||n===''||+n<0||+n>360;
 compare.disabled=slide.disabled;
 for(const p of presets){
  p.disabled=slide.disabled;
  p.setAttribute('aria-pressed',String(!slide.disabled&&+p.dataset.angle===+n))
 }
 if(slide.disabled){valueOut.value='—';canvas.style.cursor='default';canvas.title='Измени угол в тексте программы';return}
 slide.value=n;valueOut.value=n+'°';canvas.style.cursor='ew-resize';canvas.title='Тяни влево или вправо, чтобы изменить угол';slide.setAttribute('aria-valuetext',n+'°')
}
function setAngle(n){
 if(slide.disabled)return;
 if(isGame()){
  if(language===3)gameFields[0].value=n;
  else source.value=source.value.replace(speedLine,(m,p)=>p+n);
  changed();
  if(compile()){resetGame();drawFlight()}
  return
 }
 if(language===3)fields[1].value=n;
 else source.value=source.value.replace(angleLine,(m,p)=>p+n);
 changed();
 if(compile()){fraction=1;draw();note('Запусти, чтобы увидеть все шаги.')}
}
slide.addEventListener('input',()=>setAngle(+slide.value));
presets.forEach(btn=>btn.onclick=()=>setAngle(+btn.dataset.angle));
compare.onclick=()=>{
 if(isGame()||slide.disabled)return;
 stop();mode('ready');fraction=1;
 if(comparison){compareReset();draw();note(hint());return}
 if(!compile())return;
 try{
  const text=language===3?program(readBlock()):source.value;
  comparison=[89,91].map(deg=>parse(text.replace(angleLine,(m,p)=>p+deg),language));
  legend.hidden=false;compare.setAttribute('aria-pressed','true');
  canvas.setAttribute('aria-label','Слева узор с поворотом на 89 градусов, справа на 91.');
  note('Слева 89°, справа 91°. Выбери угол.');draw()
 }catch(e){compareReset();draw();note(e.message,true)}
};

let touch=null;
canvas.addEventListener('pointerdown',e=>{
 if(isGame()||e.button!==0||touch||slide.disabled)return;
 touch={id:e.pointerId,x:e.clientX,n:+slide.value};canvas.setPointerCapture(e.pointerId)
});
canvas.addEventListener('pointermove',e=>{
 if(touch?.id!==e.pointerId)return;
 const n=Math.max(0,Math.min(360,touch.n+Math.round((e.clientX-touch.x)/4)));
 pendingAngle=n;
 if(!angleFrame)angleFrame=requestAnimationFrame(()=>{
  const requested=pendingAngle;angleFrame=0;pendingAngle=null;
  if(visible&&near&&!document.hidden&&!isGame()&&requested!==+slide.value)setAngle(requested)
 })
});
for(const evt of ['pointercancel','pointerup','lostpointercapture'])canvas.addEventListener(evt,e=>{if(touch?.id===e.pointerId)touch=null});
const drafts=new Map(), key=()=>pick.value+'-'+language;
const noMotion=window.matchMedia('(prefers-reduced-motion: reduce)');
const defaultDraft=()=>[...examples[+pick.value],'right'];
function program([n,angle,step,turn]){
 if(language===0)return 'n = '+n+'\nangle = '+angle+'\n\nfor i in range(n):\n    forward(i + '+step+')\n    '+turn+'(angle)';
 const type=language>=2?'int':'let';
 return type+' n = '+n+';\n'+type+' angle = '+angle+';\nfor ('+type+' i=0; i<n; i++) {\n  forward(i + '+step+');\n  '+turn+'(angle);\n}';
}
function highlight(){
 let last=0;const value=source.value,f=document.createDocumentFragment();
 for(const m of value.matchAll(/#[^\n]*|\/\/[^\n]*|\b(?:int|let|const|for|in)\b|\b(?:range|forward|backward|left|right|rocket|stars)\b|\d+(?:\.\d+)?|\b(?:angle|n)\b/g)){
   const word=m[0],span=document.createElement('i');
   if(/^[#/]/.test(word))span.className='ed-comment';
   else if(/^\d/.test(word))span.className='ed-num';
   else if(/^(int|let|const|for|in)$/.test(word))span.className='ed-key';
   else if(word!=='n'&&word!=='angle')span.className='ed-fn';
   span.textContent=word;f.append(value.slice(last,m.index),span);last=m.index+word.length;
 }
 f.append(value.slice(last)+'\n');
 ink.replaceChildren(f);
 gutter.textContent=value.split('\n').map((_,i)=>i+1).join('\n')+'\n';sync();
}
function sync(){ink.scrollTop=gutter.scrollTop=source.scrollTop;ink.scrollLeft=source.scrollLeft}
function fail(text,row){throw Error((row?'Строка '+row+'. ':'')+text)}
// Ограниченный язык графических команд. Введённый текст никогда не исполняется как JavaScript.
function expression(raw,vars,row){
 const parts=raw.match(/[A-Za-z_]\w*|\d+(?:\.\d+)?|[^\s]/g)||[];
 if(!parts.length||parts.length>45)fail('Проверь выражение.',row);
 let k=0;
 function atom(){
  let s=parts[k++];
  if(s==='-')return -atom();
  if(s==='('){const v=sum();if(parts[k++]!==')')fail('Добавь закрывающую скобку.',row);return v}
  if(/^\d/.test(s))return Number(s);
  if(Object.prototype.hasOwnProperty.call(vars,s))return vars[s];
  fail('Укажи число или переменную.',row)
 }
 function product(){
  let a=atom();
  while(parts[k]==='*'||parts[k]==='/'){let op=parts[k++],b=atom();a=op==='*'?a*b:a/b}
  return a;
 }
 function sum(){
  let a=product();
  while(parts[k]==='+'||parts[k]==='-'){let op=parts[k++],b=product();a=op==='+'?a+b:a-b}
  return a;
 }
 const value=sum();
 if(k!==parts.length||!Number.isFinite(value)||Math.abs(value)>10000)fail('Проверь вычисление.',row);
 return value;
}
function parse(text,lang){
 const python=lang===0,vars=Object.create(null),body=[];
 let times=null,closed=false;
 const lines=text.split('\n');
 if(lines.length>32)fail('Для примера доступно до 32 строк.');
 for(let index=0;index<lines.length;index++){
  const row=index+1,raw=lines[index].split(python?'#':'//')[0],line=raw.trim();
  if(!line)continue;
  if(closed)fail('Размести команды внутри цикла.',row);
  if(times===null){
   const assignment=line.match(python?/^([a-z]\w*)\s*=\s*(.+)$/:lang===1?/^(?:const|let)\s+([a-z]\w*)\s*=\s*(.*?)\s*;?$/:/^int\s+([a-z]\w*)\s*=\s*(.*?)\s*;$/);
   if(assignment){vars[assignment[1]]=expression(assignment[2],vars,row);continue}
   const loop=line.match(python?/^for\s+i\s+in\s+range\s*\((.+)\)\s*:$/ : /^for\s*\(\s*(let|int)\s+i\s*=\s*0\s*;\s*i\s*<\s*([^;]+);\s*i\+\+\s*\)\s*\{$/);
   if(!loop||(!python&&loop[1]!== (lang===1?'let':'int')))fail('Ожидается переменная или цикл for.',row);
   times=expression(loop[python?1:2],vars,row);
   if(!Number.isInteger(times)||times<1||times>500)fail('Выбери от 1 до 500 повторов.',row);
   continue;
  }
  if(!python&&line==='}'){closed=true;continue}
  if(python&&!/^\s/.test(raw))fail('Добавь отступ внутри цикла.',row);
  const cmd=line.match(/^(forward|backward|right|left)\s*\((.+)\)\s*(;?)$/);
  if(!cmd||(python&&cmd[3])||(lang===2&&!cmd[3]))fail('Доступны forward, backward, right, left.',row);
  if(body.length>=8)fail('В цикле доступно 8 команд.',row);
  body.push([cmd[1],cmd[2],row])
 }
 if(times===null||body.length===0)fail('Добавь цикл с командой forward.');
 if(!python&&!closed)fail('Закрой цикл фигурной скобкой.');
 let x=0,y=0,rot=-Math.PI/2,xmin=0,ymin=0,xmax=0,ymax=0,points=[[0,0]];
 for(let i=0;i<times;i++){
  vars.i=i;
  for(const [command,raw,row] of body){
   const v=expression(raw,vars,row);
   if(command==='left'||command==='right'){rot+=(command==='right'?v:-v)*Math.PI/180;continue}
   const length=command==='backward'?-v:v;
   x+=length*Math.cos(rot);y+=length*Math.sin(rot);
   xmin=Math.min(xmin,x);xmax=Math.max(xmax,x);ymin=Math.min(ymin,y);ymax=Math.max(ymax,y);
   points.push([x,y])
  }
 }
 const scale=Math.max(xmax-xmin,ymax-ymin);
 if(scale<.00001)fail('Добавь движение на ненулевую длину.');
 return points.map(([x,y])=>[(x-(xmin+xmax)/2)/scale,(y-(ymin+ymax)/2)/scale])
}
function draw(){
 if(isGame()){drawFlight();return}
 const [w,h]=size;
 if(!w||!h||paths.length<2)return;

 ctx.setTransform(canvas.width/w,0,0,canvas.height/h,0,0);
 ctx.clearRect(0,0,w,h);
 function stroke(points,ox,oy,scale,f){
  const limit=f*(points.length-1);
  ctx.save();ctx.translate(ox,oy);
  ctx.lineWidth=Math.max(1,Math.min(3,scale/(Math.sqrt(points.length)*10)));
  ctx.lineCap='round';ctx.lineJoin='round';
  const gradient=ctx.createLinearGradient(-scale*.5,-scale*.33,scale*.45,scale*.37);
  gradient.addColorStop(0,'#2456D6');gradient.addColorStop(.31,'#0877B3');gradient.addColorStop(.58,'#0AA4C8');gradient.addColorStop(.89,'#2456D6');gradient.addColorStop(1,'#0B3558');
  ctx.strokeStyle=gradient;ctx.globalAlpha=points.length>500?.56:.92;
  let x=points[0][0]*scale,y=points[0][1]*scale;
  ctx.beginPath();ctx.moveTo(x,y);
  for(let j=1;j<=Math.ceil(limit);j++){
   const [ax,ay]=points[j-1],[bx,by]=points[j],p=Math.min(1,limit-j+1);
   x=(ax+(bx-ax)*p)*scale;y=(ay+(by-ay)*p)*scale;ctx.lineTo(x,y)
  }
  ctx.stroke();ctx.globalAlpha=1;
  if(f<1){
   ctx.fillStyle='#F2A51A';ctx.beginPath();ctx.arc(x,y,4,0,Math.PI*2);ctx.fill();
   ctx.strokeStyle='#0B3558';ctx.lineWidth=1.2;ctx.beginPath();ctx.arc(x,y,8,0,Math.PI*2);ctx.stroke()
  }
  ctx.restore()
 }
 if(comparison){
  const scale=Math.max(0,Math.min(w*.5,h-27)*.91);
  stroke(comparison[0],w*.25,(h-24)*.5,scale,1);stroke(comparison[1],w*.75,(h-24)*.5,scale,1)
 }else stroke(paths,w*.5,h*.5,Math.min(w,h)*.88,fraction);
 progress.style.width=(fraction*100)+'%';
}
function resize(){
 const w=canvas.clientWidth,h=canvas.clientHeight;
 if(!w||!h)return;
 const dpr=Math.min(2,window.devicePixelRatio||1);
 if(size[0]===w&&size[1]===h&&canvas.width===Math.round(w*dpr)){draw();return}
 canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);size=[w,h];draw();
}
function hint(){
 if(!slide.disabled)return 'Измени угол или сравни два узора.';
 const a=[94,143,77][+pick.value];
 return language===3?'Попробуй поворот на '+a+'°.':'Попробуй angle = '+a+'.';
}
function mode(s){
 state=s;portrait.classList.toggle('playing',isGame()&&s==='playing');
 find('.ed-run span').textContent=s==='playing'?'Пауза':s==='paused'?'Продолжить':'Запустить';
 find('.ed-run path').setAttribute('d',s==='playing'?'M3 2h4v12H3zm6 0h4v12H9Z':'M3 2q0-1.8 1.5-1L14 7q1.5 1 0 2l-9.5 6Q3 16 3 14Z');
}
function note(value,error=false){msg.textContent=value;msg.classList.toggle('ed-err',error)}
function stop(){cancelAnimationFrame(frame);cancelAnimationFrame(angleFrame);frame=angleFrame=0;pendingAngle=null}
function pause(){
 stop();
 if(state==='playing'){mode('paused');note(isGame()?'Игра на паузе.':'Рисование приостановлено.')}
}
function animate(preview=false){
 stop();
 if(noMotion.matches){fraction=1;draw();mode('ready');note(hint());return}
 mode('playing');note('Каждый поворот задаёт новый отрезок.');
 let prev=0;
 const duration=preview?1450:Math.max(1100,Math.min(5400,(paths.length-1)*17));
 function loop(time){
  if(!visible||!near||document.hidden){pause();return}
  if(prev)fraction=Math.min(1,fraction+Math.min(time-prev,90)/duration);
  prev=time;
  draw();
  if(fraction<1){frame=requestAnimationFrame(loop);return}
  frame=0;mode('ready');note(hint());
 }
 frame=requestAnimationFrame(loop);
}
function readBlock(){
 const [n,a,l,dir]=fields;
 for(const field of [n,a,l])if(field.value===''||!field.checkValidity())fail('Введи целое число от '+field.min+' до '+field.max+'.');
 return [n.value,a.value,l.value,dir.value];
}
function compile(){
 try{
  if(isGame()){config=gameParse();note('Поймай '+config[1]+(config[1]<5?' звезды':' звёзд')+' за 20 секунд.');return true}
  paths=parse(language===3?program(readBlock()):source.value,language);
  note(hint());return true
 }catch(error){note(error.message,true);return false}
}
function start(){
 if(state==='playing'){pause();return}
 compareReset();
 if(isGame()){
  if(state!=='paused'){if(!compile())return;resetGame()}
  codePane(false);flight();return
 }
 if(state!=='paused'){if(!compile())return;fraction=0}
 codePane(false);
 animate();
}
function show(){
 stop();mode('ready');
 tabs.forEach((t,i)=>t.setAttribute('aria-pressed',String(i===language)));
 const game=isGame();portrait.classList.toggle('flight-stage',game);
 find('.ed-keys').hidden=language===3;
 find('.ed-hint').hidden=language===3;
 find('.ed-hint').textContent=game?'Меняй скорость, ширину ракеты и цель.':'Доступны переменные, цикл и команды рисования.';
 if(!game)lastDrawing=pick.value;
 find('.ed-game').setAttribute('aria-pressed',String(game));
 find('.ed-sketch').setAttribute('aria-pressed',String(!game));
 find('.ed-menu').hidden=game;find('.ed-game-title').hidden=!game;
 find('.ed-angle-row span').textContent=game?'Скорость':'Угол';
 slide.min=game?20:0;slide.max=game?150:360;
 slide.setAttribute('aria-label',game?'Скорость звёзд, процентов поля в секунду':'Угол рисунка в градусах');
 canvas.setAttribute('aria-label',game?'Лови звёзды ракетой. Пробел запускает игру, стрелки двигают ракету.':normalLabel);
 canvas.tabIndex=game?0:-1;
 canvas.setAttribute('role',game?'application':'img');
 find('.ed-file span').textContent=language===3?'Алгоритм':(game?'game.':'main.')+['py','js','cpp'][language];
 edit.hidden=language===3;blocks.hidden=!edit.hidden||game;gameBlocks.hidden=!edit.hidden||!game;
 const draft=drafts.get(key());
 if(language===3){
  const group=game?gameFields:fields,original=game?gameDefaults:defaultDraft();
  group.forEach((f,i)=>f.value=(draft||original)[i]);
 }else {
  source.value=draft??(game?gameProgram(gameDefaults):program(defaultDraft()));
  source.scrollTop=source.scrollLeft=0;highlight()
 }
 angleSync();if(game)resetGame();
 if(compile()){fraction=1;draw()}
 else{paths=[];ctx.clearRect(-canvas.width,-canvas.height,canvas.width*2,canvas.height*2);count.textContent='—';progress.style.width='0'}
}
function changed(){
 stop();mode('ready');first=false;
 if(language!==3)highlight();
 angleSync();drafts.set(key(),language===3?(isGame()?gameFields:fields).map(f=>f.value):source.value);
 note('Запусти, чтобы увидеть изменения.');
}
gameBlocks.addEventListener('input',changed);
find('.ed-game').onclick=()=>{if(!isGame()){first=false;pick.value='3';show();codePane(false)}};
find('.ed-sketch').onclick=()=>{if(isGame()){pick.value=lastDrawing;show();codePane(false)}};
host.querySelectorAll('[data-editor]').forEach(button=>button.onclick=()=>{
 pause();document.dispatchEvent(new CustomEvent('open-lab',{detail:button.dataset.editor}))
});
host.getDraft=()=>['ed2',language,pick.value,lastDrawing,Array.from(drafts)];
host.setDraft=v=>{
 if(!Array.isArray(v))fail('Не удалось открыть код.');
 if(v[0]!=='ed2')v=['ed2',v[0],String(v[1]),String(v[1]),[[v[1]+'-'+v[0],v[0]===3?v.slice(3):v[2]]]];
 const [,lang,id,last,entries]=v;
 if(![0,1,2,3].includes(lang)||!['0','1','2','3'].includes(id)||!['0','1','2'].includes(last)||!Array.isArray(entries)||entries.length>16)fail('Не удалось открыть код.');
 const temp=new Map();
 for(const [key,data] of entries){
  if(typeof key!=='string'||!/^([0-3])-([0-3])$/.test(key))fail('Не удалось открыть код.');
  if(key.endsWith('-3')){
   if(!Array.isArray(data)||data.length!==(key[0]==='3'?3:4)||!data.every(x=>typeof x==='string'&&x.length<32))fail('Проверь значения блоков.');
   if(data.length===4&&!['left','right'].includes(data[3]))fail('Проверь направление поворота.');
  }else if(typeof data!=='string'||data.length>1600)fail('Не удалось открыть код.');
  temp.set(key,data);
 }
 drafts.clear();temp.forEach((v,k)=>drafts.set(k,v));
 language=lang;pick.value=id;lastDrawing=last;first=false;show()
};
// Keep the native keyboard. These tactile shortcuts only insert missing tokens.
host.querySelectorAll('.ed-keys button').forEach(btn=>{
 btn.onpointerdown=e=>e.preventDefault();
 btn.onclick=()=>{
  const op=btn.dataset.symbol;if(!op)return;
  const a=source.selectionStart,b=source.selectionEnd,text=source.value;
  const line=text.lastIndexOf('\n',a-1)+1,tab=language===0?4:2;
  if(op==='unindent'){
   const n=Math.min(tab,text.slice(line).match(/^ */)[0].length);
   if(n)source.setRangeText('',line,line+n,'preserve')
  }else{
   const insertion=op==='indent'?' '.repeat(tab):op==='()'?'('+text.slice(a,b)+')':op;
   if(text.length+insertion.length-b+a>source.maxLength)return;
   source.setRangeText(insertion,a,b,'end');
   if(op==='()')source.setSelectionRange(a+1,b+1)
  }
  source.focus({preventScroll:true});changed()
 }
});
source.addEventListener('input',changed);
source.addEventListener('scroll',sync);
source.addEventListener('keydown',e=>{
 if((e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();start()}
});
blocks.addEventListener('input',changed);
tabs.forEach((tab,i)=>tab.onclick=()=>{if(i!==language){language=i;show()}});
pick.onchange=()=>{show();if(!msg.classList.contains('ed-err'))start()};
run.onclick=start;
reset.onclick=()=>{drafts.delete(key());show()};
function onShow(){
 visible=!host.hidden;
 if(!visible)return;
 resize();
 if(first&&!isGame()&&near&&!document.hidden&&size[0]&&paths.length){
  first=false;fraction=.33;animate(true)
 }
}
host.addEventListener('demo-show',onShow);
host.addEventListener('code-open-editor',()=>codePane(true));
host.addEventListener('code-preview',()=>codePane(false));
host.addEventListener('code-example',e=>{
 if(e.detail==='game'){find('.ed-game').click();return}
 if(![0,1,2].includes(e.detail))return;
 pick.value=String(e.detail);show();codePane(false)
});
host.addEventListener('demo-hide',()=>{visible=false;pause()});
document.addEventListener('visibilitychange',()=>{if(document.hidden)pause()});
new ResizeObserver(resize).observe(canvas);
if('IntersectionObserver' in window){
 near=false;
 new IntersectionObserver(entries=>{near=entries[0].isIntersecting;if(!near)pause();else onShow()}).observe(host)
}
show();onShow();
})();

};
