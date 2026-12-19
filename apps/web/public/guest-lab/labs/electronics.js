window.asaModules["electronics"]=function(){
document.getElementById("demo-electro").innerHTML="<!-- ASA Lab Electronics · spikeal8-maker/asa-lab · apps/web\n  SVG originals from public/assets/electronics/component-database/components/\n  arduino-uno/arduino-uno/component.svg and led/{red,yellow,green}/led_*_i{000,100}.svg.\n  Component art reserved to its rights holders per public/assets/electronics/ASSETS_NOTICE.md.\n  Resistor geometry and bands from src/electronics/ProductionComponentVisual.tsx and\n  production-asset-contracts.ts. Blink wiring follows src/electronics/assemblies.ts.\n  Adapted for this ASA Lab guest preview. -->\n<div class=\"elab\" aria-label=\"Схемы с Arduino Uno\">\n <div class=\"elab-head\">\n <div class=\"elab-picker\"><select autocomplete=\"off\" class=\"elab-board\" aria-label=\"Выбрать схему\"><option value=\"traffic\">Светофор</option><option value=\"blink\">Мигалка</option></select><svg width=\"12\" height=\"8\" viewBox=\"0 0 12 8\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" aria-hidden=\"true\"><path d=\"M1 1.5l5 5 5-5\"/></svg></div>\n <span class=\"elab-uno-label\">Arduino Uno</span>\n <button type=\"button\" class=\"elab-code\" aria-pressed=\"false\"><svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"m7 6-6 6 6 6m10-12 6 6-6 6m-4-15-2 18\"/></svg><span>Код</span></button>\n <button type=\"button\" class=\"elab-run\" disabled><svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M8 5v14M16 5v14\" stroke-width=\"4\"/></svg><span>Пуск</span></button>\n </div>\n <div class=\"elab-guide\">\n  <span class=\"elab-message\" role=\"status\">Соедини точки 1 и 2</span>\n  <button class=\"elab-reset\" type=\"button\" title=\"Отсоединить провод D8\" aria-label=\"Отсоединить провод D8\" hidden><svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M3 5v6h6M4 10a8.5 8.5 0 1 1 1.6 8\"/></svg></button>\n  <button class=\"elab-ask\" type=\"button\"><svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path d=\"M10 4c1.3 6.3 2.4 7.5 8 9-5.6 1.5-6.7 2.7-8 9-1.3-6.3-2.4-7.5-8-9 5.6-1.5 6.7-2.7 8-9Z\" fill=\"currentColor\"/><path d=\"M19 2v6m-3-3h6\"/></svg><span>Подсказка ИИ</span></button>\n </div>\n <div class=\"elab-stage\">\n <svg class=\"elab-diagram\" viewBox=\"0 0 720 408\" xmlns=\"http://www.w3.org/2000/svg\" role=\"group\" aria-label=\"Arduino Uno. Соедини два контакта, чтобы запустить схему.\">\n <defs><g id=\"asa-resistor\"><line x1=\"0\" y1=\"-20\" x2=\"0\" y2=\"20\" stroke=\"#8c8c8c\" stroke-width=\"2\" stroke-linecap=\"round\"/><path d=\"M3.69-3.66c0-2.16,1.11-2.67,1.11-5.53s-3.35-3.81-3.58-4.55c-0.17-0.53-0.19-0.95-0.19-0.95s0.05-0.25-0.56-0.28-1.49,0.28-1.49,0.28-0.02,0.41-0.19,0.95C-1.45-13.01-4.8-12.06-4.8-9.2s1.11,3.37,1.11,5.53c0,0.99,0,6.05,0,7.04,0,2.16-1.11,2.67-1.11,5.53s3.35,3.81,3.58,4.55c0.17,0.53,0.19,0.95,0.19,0.95s-0.01,0.42,0.5,0.42,1.55-0.42,1.55-0.42,0.02-0.41,0.19-0.95c0.23-0.74,3.58-1.69,3.58-4.55S3.69,5.53,3.69,3.38C3.69,2.39,3.69-2.68,3.69-3.66z\" fill=\"#d9b477\"/><path d=\"M-4.8,8.91c0-0.7,0.07-1.25,0.17-1.73h9.26c0.1,0.48,0.17,1.03,0.17,1.73,0,0.3-0.04,0.57-0.11,0.82h-9.38c-0.06-0.25-0.11-0.53-0.11-0.82z\" fill=\"var(--band1, #f3d328)\"/><path d=\"M3.69,3.38c0-0.24,0-0.71,0-1.31h-7.38c0,0.6,0,1.07,0,1.31,0,0.49-0.06,0.89-0.15,1.25h7.68c-0.09-0.37-0.15-0.77-0.15-1.25z\" fill=\"var(--band2, #7c3f98)\"/><path d=\"M3.69-3.06h-7.38c0,0.63,0,1.58,0,2.56h7.38C3.69-1.48,3.69-2.43,3.69-3.06z\" fill=\"#8b4513\"/><path d=\"M-4.8-9.2c0,0.22,0.02,0.41,0.03,0.6h9.53c0.01-0.2,0.03-0.38,0.03-0.6,0-0.13-0.01-0.25-0.03-0.37h-9.53C-4.78-9.45-4.8-9.33-4.8-9.2z\" fill=\"#c8a43b\"/><rect x=\"-.16\" y=\"-9.57\" width=\"4.63\" height=\".97\" opacity=\".4\"/><rect x=\"-4.65\" y=\"-9.57\" width=\"2.38\" height=\".97\" fill=\"#ffff33\" opacity=\".5\"/></g></defs>\n <g class=\"elab-drag\" role=\"group\" tabindex=\"0\" aria-label=\"Плата Arduino Uno. Для перемещения используй стрелки, для возврата — Home.\"><image href=\"asa-uno.svg\" width=\"393.7\" height=\"294.084375\"/></g>\n <g fill=\"none\" stroke-linejoin=\"round\" stroke-linecap=\"round\" stroke-width=\"3.9\"><path class=\"elab-ground\" stroke=\"#283648\"/>\n<g class=\"elab-channel\" data-pin=\"10\">\n <path class=\"elab-supply\" stroke=\"#008562\"/>\n <path class=\"elab-to-led\" stroke=\"#dc3038\"/>\n <path class=\"elab-to-ground\" stroke=\"#283648\"/>\n <use href=\"#asa-resistor\" class=\"elab-res\"/>\n <g class=\"elab-lamp\" role=\"button\" tabindex=\"0\" aria-label=\"Красный светодиод, D10\">\n  <title>Красный светодиод · D10</title>\n  <rect x=\"-19\" y=\"-12\" width=\"70\" height=\"76\" rx=\"8\" fill=\"transparent\"/>\n  <image href=\"asa-red-000.svg\" transform=\"translate(35.318 0) scale(-1 1)\" width=\"29.0286\" height=\"48.381\"/>\n  <image href=\"asa-red-100.svg\" transform=\"translate(35.318 0) scale(-1 1)\" width=\"29.0286\" height=\"48.381\"/>\n </g>\n</g>\n<g class=\"elab-channel\" data-pin=\"9\">\n <path class=\"elab-supply\" stroke=\"#008562\"/>\n <path class=\"elab-to-led\" stroke=\"#dc3038\"/>\n <path class=\"elab-to-ground\" stroke=\"#283648\"/>\n <use href=\"#asa-resistor\" class=\"elab-res\"/>\n <g class=\"elab-lamp\" role=\"button\" tabindex=\"0\" aria-label=\"Жёлтый светодиод, D9\">\n  <title>Жёлтый светодиод · D9</title>\n  <rect x=\"-19\" y=\"-12\" width=\"70\" height=\"76\" rx=\"8\" fill=\"transparent\"/>\n  <image href=\"asa-yellow-000.svg\" transform=\"translate(35.318 0) scale(-1 1)\" width=\"29.0286\" height=\"48.381\"/>\n  <image href=\"asa-yellow-100.svg\" transform=\"translate(35.318 0) scale(-1 1)\" width=\"29.0286\" height=\"48.381\"/>\n </g>\n</g>\n<g class=\"elab-channel\" data-pin=\"8\">\n <path class=\"elab-supply\" stroke=\"#008562\"/>\n <path class=\"elab-to-led\" stroke=\"#dc3038\"/>\n <path class=\"elab-to-ground\" stroke=\"#283648\"/>\n <use href=\"#asa-resistor\" class=\"elab-res\"/>\n <g class=\"elab-lamp\" role=\"button\" tabindex=\"0\" aria-label=\"Зелёный светодиод, D8\">\n  <title>Зелёный светодиод · D8</title>\n  <rect x=\"-19\" y=\"-12\" width=\"70\" height=\"76\" rx=\"8\" fill=\"transparent\"/>\n  <image href=\"asa-green-000.svg\" transform=\"translate(35.318 0) scale(-1 1)\" width=\"29.0286\" height=\"48.381\"/>\n  <image href=\"asa-green-100.svg\" transform=\"translate(35.318 0) scale(-1 1)\" width=\"29.0286\" height=\"48.381\"/>\n </g>\n</g></g>\n <g class=\"elab-link\">\n  <path class=\"elab-preview\" fill=\"none\" pointer-events=\"none\"/>\n  <g class=\"elab-terminal\" role=\"button\" aria-label=\"Контакт 1, вывод D8 на Arduino Uno\" aria-pressed=\"false\" tabindex=\"0\">\n   <circle class=\"elab-target\" fill=\"transparent\" r=\"34\"/>\n   <circle class=\"elab-ring\" r=\"20\"/>\n   <circle class=\"elab-marker\" r=\"15\"/>\n   <text x=\"0\" y=\"0\" text-anchor=\"middle\" dy=\".35em\">1</text>\n  </g>\n  <g class=\"elab-terminal\" role=\"button\" aria-label=\"Контакт 2, свободный вывод резистора\" aria-pressed=\"false\" tabindex=\"0\">\n   <circle class=\"elab-target\" fill=\"transparent\" r=\"34\"/>\n   <circle class=\"elab-ring\" r=\"20\"/>\n   <circle class=\"elab-marker\" r=\"15\"/>\n   <text x=\"0\" y=\"0\" text-anchor=\"middle\" dy=\".35em\">2</text>\n  </g>\n </g>\n </svg>\n <div class=\"elab-tools\">\n <button type=\"button\" aria-label=\"Вместить схему\" title=\"Вместить схему\"><svg viewBox=\"0 0 24 24\"><path d=\"M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6\"/></svg></button>\n <button type=\"button\" aria-label=\"Приблизить схему\" title=\"Приблизить схему\"><svg viewBox=\"0 0 24 24\"><circle cx=\"10\" cy=\"10\" r=\"7\"/><path d=\"M10 7v6m-3-3h6m2 5 6 6\"/></svg></button>\n <button type=\"button\" aria-label=\"Отдалить схему\" title=\"Отдалить схему\"><svg viewBox=\"0 0 24 24\"><circle cx=\"10\" cy=\"10\" r=\"7\"/><path d=\"M7 10h6m2 5 6 6\"/></svg></button>\n </div>\n <div class=\"elab-source\" hidden>\n <div class=\"elab-sourcehead\"><strong>traffic.ino</strong><button type=\"button\" class=\"copySrc\" aria-label=\"Копировать код\">Копировать</button><button type=\"button\" class=\"elab-save\"><span>Скачать .ino</span></button></div>\n <pre tabindex=\"0\" aria-label=\"Скетч для Arduino Uno\"></pre>\n </div>\n </div>\n <div class=\"elab-read\">\n  <div role=\"group\" aria-label=\"Выбрать светодиод для настройки\" class=\"elab-choose\">\n   <button type=\"button\" aria-label=\"Красный D10\" aria-pressed=\"false\"><i></i>D10</button>\n   <button type=\"button\" aria-label=\"Жёлтый D9\" aria-pressed=\"false\"><i></i>D9</button>\n   <button type=\"button\" aria-label=\"Зелёный D8\" aria-pressed=\"true\"><i></i>D8</button>\n  </div>\n  <span class=\"elab-amp\" title=\"Расчётный ток выбранного светодиода при включении\"></span>\n </div>\n <div class=\"elab-controls\">\n  <div class=\"elab-row\"><label for=\"elab-seconds\">Зелёный</label><input autocomplete=\"off\" id=\"elab-seconds\" type=\"range\" min=\"0.5\" max=\"10\" step=\"0.5\" value=\"3\"><output for=\"elab-seconds\">3 с</output></div>\n  <div class=\"elab-row\"><span>Резистор</span><div role=\"group\" aria-label=\"Сопротивление резистора\" class=\"elab-ohms\"><button type=\"button\" aria-pressed=\"false\" data-ohm=\"220\">220 Ом</button><button type=\"button\" aria-pressed=\"false\" data-ohm=\"330\">330 Ом</button><button type=\"button\" aria-pressed=\"true\" data-ohm=\"470\">470 Ом</button></div></div>\n </div>\n</div>\n";
 const style=document.createElement('style');style.textContent="/* ASA Lab electronics. Keep the board area independent of the editor toolbar. */\n#demo-electro{container-type:inline-size}\n#top .dock:not(.maxed) #demo-electro{height:clamp(460px,65dvh,560px)}\n@media(max-width:700px){\n #top.editing .dock:not(.maxed) #demo-electro{height:clamp(450px,64dvh,545px)}\n}\n@media(max-height:680px){\n #top.editing .dock:not(.maxed) #demo-electro{height:436px}\n .dock.maxed #demo-electro{min-height:436px}\n}\n.elab {\n --elab-accent:#0877b3;--elab-line:#d8e0ea;--elab-panel:#f4f5f7;--elab-muted:#385567;\n isolation:isolate;display:flex;flex-direction:column;text-align:left;overflow:hidden;\n width:100%;height:100%;min-height:416px;color-scheme:light;\n background:#fff;color:#0b3558;font:14px/1.35 var(--display,system-ui)\n}\n.elab [hidden]{display:none!important}\n.elab button,.elab select{display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap;cursor:pointer;min-height:44px;min-width:44px;font-size:14px;line-height:1.1;font-weight:600;border:1px solid transparent;border-radius:7px;color:inherit}\n.elab button:hover:not(:disabled){background:#edf7fc;color:var(--elab-accent)}\n.elab button:disabled{opacity:.55;cursor:default}\n.elab :is(button,input,select,pre):focus-visible{outline:2px solid var(--elab-accent);outline-offset:2px}\n.elab button>svg{display:block;flex:none;width:17px;height:17px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}\n.elab-head,.elab-guide,.elab-tools,.elab-row,.elab-read,.elab-sourcehead,.elab-ohms,.elab-choose{display:flex;align-items:center}\n.elab-head,.elab-guide,.elab-read,.elab-controls{flex:none}\n.elab-head{padding:5px 13px;gap:9px;border-bottom:1px solid var(--elab-line);background:#f5f6f7}\n.elab-picker{position:relative;min-width:0}\n.elab .elab-picker select{width:100%;background:#fff!important;border-color:#c9d0d6;appearance:none;padding:6px 30px 6px 10px!important}\n.elab-picker svg{position:absolute;right:10px;top:50%;transform:translateY(-50%);pointer-events:none}\n.elab-uno-label{color:var(--elab-muted);font-size:13px;font-weight:600;padding-left:5px}\n.elab-head button,.elab-sourcehead button{padding:0 12px;background:white;border-color:#c9d0d6}\n.elab-head .elab-code{margin-left:auto}\n.elab-head .elab-run{min-width:88px}\n.elab-head .elab-code[aria-pressed=true],.elab-head .elab-run:not(:disabled){background:#eaf5fc;color:#216b9d;border-color:#4d91c7}\n.elab-head .elab-run:disabled{background:transparent}\n.elab-guide{position:relative;justify-content:space-between;gap:8px;padding:3px 13px;min-height:44px;border-bottom:1px solid var(--elab-line)}\n.elab-message{font-weight:600;font-variant-numeric:tabular-nums}\n.elab-guide .elab-reset{min-width:44px;margin-right:auto;color:var(--elab-muted)}\n.elab-guide .elab-ask{color:var(--elab-accent);font-weight:600;padding:0 9px;background:#edf7fc}\n.elab-guide .elab-ask:hover:not(:disabled){background:#d6ecfa}\n.elab.is-wired .elab-guide::after{content:'';position:absolute;bottom:-1px;left:0;right:0;height:2px;background:var(--elab-hue);transform-origin:0 50%;transform:scaleX(var(--elab-progress,1))}\n.elab-stage{position:relative;min-height:0;flex:1 1 337px;display:flex;background:var(--elab-panel);overflow:hidden}\n.elab-diagram{position:absolute;inset:0 auto 0 0;display:block;width:100%;height:100%;min-height:0;user-select:none;-webkit-user-select:none;overflow:hidden}\n.elab .elab-tools{position:absolute;top:9px;left:9px;flex-direction:column;border:1px solid var(--elab-line);border-radius:6px;background:white;box-shadow:0 1px 6px #162b3620}\n.elab-tools button{width:44px;height:44px;border-radius:4px}\n.elab-tools button+button{border-top:1px solid #e2e6e8}\n.elab-stage.is-code .elab-tools{display:none}\n.elab-diagram:not(.zoomed),.elab-drag{touch-action:pan-y pinch-zoom}\n.elab-drag,.elab-diagram.zoomed{cursor:grab;outline:none}\n.elab-diagram.zoomed{touch-action:none}\n.elab-stage:not(.is-code) .elab-diagram{left:50px;width:calc(100% - 50px)}\n.elab-drag:hover,.elab-drag:focus-visible,.elab-drag.dragging{filter:drop-shadow(0 4px 4px #0b355830)}\n.elab-drag.dragging,.elab-diagram.zoomed:active{cursor:grabbing}\n.elab-drag:focus-visible image{outline:2px solid var(--elab-accent)}\n.elab-lamp{cursor:pointer;outline:none;touch-action:manipulation}\n.elab-lamp image{pointer-events:none}\n.elab-lamp.is-lit image:first-of-type,.elab-lamp:not(.is-lit) image:last-of-type{opacity:0}\n.elab-lamp:focus-visible rect,.elab-lamp:hover rect,.elab-lamp[aria-pressed=true] rect{stroke:#3b8ed7;stroke-width:2;stroke-dasharray:5 4;fill:#0877b30a}\n.elab-lamp:focus-visible rect,.elab-lamp:hover rect{stroke-dasharray:none}\n.elab:not(.is-wired) [data-pin=\"8\"] .elab-supply,.elab.is-wired .elab-link{display:none}\n.elab-terminal{cursor:crosshair;touch-action:none;outline:none}\n.elab-terminal .elab-target{pointer-events:all}\n.elab-terminal text{fill:white;font-weight:700;pointer-events:none}\n.elab-marker{fill:var(--elab-accent);stroke:white;stroke-width:2;vector-effect:non-scaling-stroke}\n.elab-ring{fill:#0877b31c;stroke:#0877b36b;stroke-width:1;vector-effect:non-scaling-stroke}\n.elab-terminal[aria-pressed=true] .elab-marker,.elab-terminal.is-near .elab-marker{fill:#008562}\n.elab-terminal:focus-visible .elab-ring,.elab-terminal:hover .elab-ring,.elab-terminal.is-near .elab-ring{fill:#ffa90036;stroke:#ec9b07;stroke-width:2}\n.elab-preview{stroke:#0877b3;stroke-width:2.2;stroke-dasharray:4 6;stroke-linecap:round;vector-effect:non-scaling-stroke;opacity:.68}\n.elab-link.is-patching .elab-preview{stroke:#008562;stroke-width:3;stroke-dasharray:none;opacity:1}\n.elab-read{gap:8px;justify-content:space-between;border-top:1px solid var(--elab-line);padding:9px 14px 0}\n.elab-choose,.elab-ohms{gap:5px}\n.elab-choose button,.elab-ohms button{padding:0 10px;font-size:13px;border-color:var(--elab-line);border-radius:6px;font-weight:500}\n.elab-choose button i{width:10px;height:10px;flex:none;border-radius:50%;background:var(--lamp-color);box-shadow:inset 0 0 0 1px #0b355821}\n.elab-choose button[aria-pressed=true],.elab-ohms button[aria-pressed=true]{background:#edf7fc;border-color:var(--elab-accent);font-weight:700}\n.elab-amp{font-size:13px;color:var(--elab-muted);font-variant-numeric:tabular-nums}\n.elab-controls{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:18px;padding:8px 14px 13px}\n.elab-row{justify-content:space-between;gap:12px;min-height:34px}\n.elab-row>label,.elab-row>span{white-space:nowrap}\n.elab-row output{min-width:43px;color:var(--elab-accent);font-weight:600;text-align:right;white-space:nowrap}\n.elab input[type=range]{min-width:35px;width:100%;margin:0;flex:1;cursor:pointer;accent-color:var(--elab-accent);height:44px;appearance:none;background:transparent}\n.elab input[type=range]::-webkit-slider-runnable-track{background:linear-gradient(to right,var(--elab-accent) var(--elab-level),var(--elab-line) var(--elab-level));height:5px;border-radius:4px}\n.elab input[type=range]::-webkit-slider-thumb{appearance:none;width:17px;height:17px;border-radius:50%;background:var(--elab-accent);margin-top:-6px;box-shadow:0 0 0 4px #edf7fc}\n.elab-source{display:flex;flex-direction:column;min-height:0;min-width:0;position:absolute;inset:0;background:white;padding:8px 14px 0;overflow:hidden}\n.elab-sourcehead{justify-content:space-between;flex:none;gap:6px;color:var(--elab-accent);padding-bottom:8px;border-bottom:1px solid var(--elab-line);flex-wrap:wrap}\n.elab-sourcehead strong{margin-right:auto}\n.elab-sourcehead button{font-size:13px;padding:0 8px}\n.elab-source pre{flex:1;min-height:0;white-space:pre-wrap;overflow-wrap:anywhere;overflow:auto;padding:6px 0;margin:0 0 8px;font:14px/1.55 var(--mono,monospace);color:#17212d;tab-size:2;scrollbar-color:#c5dfef transparent}\n.elab-source pre span{color:#087fa4}.elab-source pre b{color:#2456d6;font-weight:500}.elab-source pre i{color:#2a363e;font-style:normal;opacity:.82}\n@container(min-width:710px){\n .elab-stage.is-code .elab-source{inset:0 0 0 51%;border-left:1px solid var(--elab-line);padding-inline:13px}\n .elab-stage.is-code .elab-diagram{width:51%}\n}\n@container(max-width:709px){\n .elab-stage.is-code .elab-diagram{visibility:hidden}\n}\n@container(max-width:600px){\n .elab{font-size:13px}\n .elab-controls{grid-template-columns:1fr;gap:4px;padding:3px 11px 6px}\n .elab-row{gap:9px}\n .elab-uno-label{display:none}\n .elab-stage{flex-basis:272px}\n .elab-head,.elab-guide{gap:6px;padding-inline:9px}\n .elab-read{padding:5px 11px 0}\n .elab:not(.is-wired) :is(.elab-read,.elab-controls){display:none}\n .elab-head,.elab-guide{padding-block:3px}\n .elab .elab-tools{top:50%;transform:translateY(-50%)}\n .elab .elab-board{font-size:16px}\n .elab button,.elab select{font-size:13px;gap:5px}\n .elab button{padding-inline:8px}\n .elab-head .elab-run{min-width:76px}\n .elab .elab-tools{left:4px}\n .elab-tools button{width:44px;height:44px}\n .elab-tools button>svg{width:16px;height:16px}\n .elab-source{padding:8px 10px 0}\n .elab-amp{font-size:12px;max-width:118px;text-align:right;line-height:1.25}\n .elab .elab-read button{padding-inline:7px}\n .elab .elab-reset{padding:0;min-width:44px}\n .elab .elab-ask{font-size:12px;padding-inline:5px}\n}\n@container(max-width:374px){\n .elab .elab-head .elab-code svg,.elab .elab-head .elab-run svg,.elab .elab-ask svg{display:none}\n .elab-head .elab-run{min-width:60px}\n .elab .elab-picker select{padding:5px 23px 5px 7px!important}\n .elab .elab-ohms button,.elab .elab-choose button{padding-inline:5px;gap:4px;font-size:12px}\n .elab .elab-ohms,.elab .elab-choose{gap:4px}\n .elab-read{padding-inline:8px}\n .elab .elab-sourcehead button{font-size:12px;padding:0 4px}\n .elab .elab-message{font-size:12px}\n .elab .elab-guide{gap:4px;padding-inline:7px}\n}\n@container(max-width:310px){\n .elab .elab-read button{padding-inline:3px;font-size:11px;min-height:44px}\n .elab .elab-row{gap:5px}\n .elab .elab-amp{font-size:11px}\n .elab .elab-tools{left:2px}\n .elab .elab-amp{max-width:90px}\n .elab .elab-head button{padding-inline:5px}\n .elab .elab-controls{padding-inline:7px}\n .elab .elab-sourcehead strong{display:none}\n}\n@media(max-height:680px){\n .elab .elab-controls{gap:0;padding-block:0 4px}\n .elab .elab-read{padding-top:4px}\n .elab:not(.is-wired) :is(.elab-read,.elab-controls){display:none}\n}\n";document.head.append(style);

(()=>{
 const host=document.getElementById("demo-electro");
 const root=host.querySelector(".elab"), q=s=>root.querySelector(s);
 const lights=[
  {name:"Красный",color:"#ff454e",pin:10,volts:2,duration:3},
  {name:"Жёлтый",color:"#ffbd29",pin:9,volts:2.1,duration:1},
  {name:"Зелёный",color:"#42f69a",pin:8,volts:2.2,duration:3}
 ];
 // Geometry from ASA Lab component-database/catalog.json. Coordinates use 5 world units/mm.
 const diagram=q('.elab-diagram'),board=q('.elab-drag'),tools=[...root.querySelectorAll('.elab-tools button')];
 const channels=[...root.querySelectorAll('.elab-channel')];
 const range=q('#elab-seconds'),resistors=[...root.querySelectorAll('[data-ohm]')];
 let blink=false,cycle=[2,1,0],cursor=0,elapsed=0,prev=0,timer=0,demoShown=!host.hidden,inView=true,source="",zoom=1,portrait=false;
 let playing=false,connected=false,selected=2,armed=-1,wire=null;
 const terminals=[...root.querySelectorAll('.elab-terminal')],ends=[],preview=q('.elab-preview');
 const choices=[...root.querySelectorAll('.elab-choose button')],picker=q('.elab-board');
 const ohms=resistors.map(b=>Number(b.dataset.ohm)),label=q('.elab-row label'),run=q('.elab-run');
 const message=q('.elab-message'),ask=q('.elab-ask'),reset=q('.elab-reset'),stage=q('.elab-stage');
 const number=value=>String(value).replace('.',',');
 const amp=l=>number(((5-l.volts)*1000/l.ohm).toFixed(1));
 const millis=l=>Math.round(1000*l.duration);
 const lamp=()=>lights[selected];
 let boardX=0,boardY=0,pointer=null,offsetX=0,offsetY=0,lastScale=0;
 function path(el,points){
   let d='M'+points[0];
   for(let i=1;i<points.length-1;i++){
    const [x,y]=points[i],[a,b]=points[i-1],[c,g]=points[i+1];
    const r=Math.min(9,Math.hypot(x-a,y-b)/2,Math.hypot(x-c,y-g)/2);
    d+=' L'+(x+Math.sign(a-x)*r)+' '+(y+Math.sign(b-y)*r)+' Q'+x+' '+y+' '+(x+Math.sign(c-x)*r)+' '+(y+Math.sign(g-y)*r);
   }
   el.setAttribute('d',d+' L'+points.at(-1))
 }
 const clamp=(x,min,max)=>Math.max(min,Math.min(x,max));
 function position(x,y){
   boardX=clamp(x,portrait?-22:-49,portrait?39:50);boardY=clamp(y,portrait?-47:-22,portrait?24:27);
   const bx=(portrait?46:66)+boardX,by=(portrait?244:79)+boardY;
   board.setAttribute('transform','translate('+bx+' '+by+')');
   const ground=[bx+48.5775*5,by+53.2606*5];
   if(portrait)path(q('.elab-ground'),[ground,[ground[0],564],[18,564],[18,19],[blink?188:335,19]]);
   else path(q('.elab-ground'),[ground,[ground[0],391],[692,391],[692,blink?232:120]]);
   channels.forEach((g,i)=>{
     g.style.display=blink&&i!==2?'none':'';
     const d=bx+5*(44.5294+i*2.54),start=[d,by+25.4];
     const k=blink?1:i;
     const lx=portrait?73+147*k:606,ly=portrait?39:55+112*k,ay=ly+7.499*6,ax=lx+4.2132*6,cx=lx+1.6732*6;
     const rx=portrait?ax:575,ry=portrait?132:ly-13;
     g.querySelector('.elab-res').setAttribute('transform','translate('+rx+' '+ry+') rotate('+(portrait?0:-90)+') scale(1.27)');
     g.querySelector('.elab-lamp').setAttribute('transform','translate('+lx+' '+ly+')');
     const supply=g.querySelector('.elab-supply'),toLed=g.querySelector('.elab-to-led'),toGround=g.querySelector('.elab-to-ground');
     if(i===2){
       ends[0]=start;ends[1]=portrait?[rx,ry+25.4]:[rx-25.4,ry];
       terminals.forEach((t,n)=>t.setAttribute('transform','translate('+ends[n]+')'));
     }
     if(portrait){
       const turn=188-(k===1?16:0);
       path(supply,[start,[d,turn],[rx,turn],[rx,ry+25.4]]);
       path(toLed,[[rx,ry-25.4],[ax,ay]]);
       path(toGround,[[cx,ay],[cx,ay+10],[lx-32,ay+10],[lx-32,19]]);
     }else{
       const turn=18+17*k,side=542-14*k;
       path(supply,[start,[d,turn],[side,turn],[side,ry],[rx-25.4,ry]]);
       path(toLed,[[rx+25.4,ry],[654,ry],[654,ay],[ax,ay]]);
       path(toGround,[[cx,ay],[cx,ly+65],[692,ly+65]]);
     }
   });
   redrawWire()
 }
 function redrawWire(){
   if(!wire)preview.setAttribute('d',channels[2].querySelector('.elab-supply').getAttribute('d'))
 }
 function fitTargets(){
   const scale=diagram.getScreenCTM()?.a||1;
   if(scale===lastScale)return;
   lastScale=scale;
   // Preserve a 44 CSS px hit area as the workbench changes size.
   const span=Math.max(70,44/scale);
   channels.forEach(g=>{
     const target=g.querySelector('.elab-lamp rect');
     target.setAttribute('width',span);target.setAttribute('height',span);
     target.setAttribute('x',15-span/2);target.setAttribute('y',24-span/2)
   });
   terminals.forEach(t=>{
     const radius=clamp(13/scale,12,25);
     t.querySelector('.elab-target').setAttribute('r',Math.max(25,23/scale));
     t.querySelector('.elab-ring').setAttribute('r',radius*1.37);
     t.querySelector('.elab-marker').setAttribute('r',radius);
     t.querySelector('text').setAttribute('font-size',radius*1.1)
   })
 }
 function viewport(){
   const w=portrait?486:720,h=portrait?582:408;
   const X=w-w/zoom,Y=h-h/zoom;
   offsetX=clamp(offsetX,-Math.max(0,X/2),Math.max(0,X/2));
   offsetY=clamp(offsetY,-Math.max(0,Y/2),Math.max(0,Y/2));
   diagram.setAttribute('viewBox',[X/2+offsetX,Y/2+offsetY,w/zoom,h/zoom].join(' '));
   tools[1].disabled=zoom>=2.4;tools[2].disabled=zoom<=.8;diagram.classList.toggle('zoomed',zoom>1);fitTargets()
 }
 function fit(){cancelWire();zoom=1;offsetX=offsetY=0;viewport();position(0,0)}
 new ResizeObserver(([size])=>{const {width,height}=size.contentRect;if(!width||!height)return;const narrow=height>width*.79||width<288;if(narrow!==portrait){portrait=narrow;zoom=1;offsetX=offsetY=0;viewport();position(boardX,boardY)}else fitTargets()}).observe(diagram);
 tools[0].onclick=fit;
 tools[1].onclick=()=>{zoom=Math.min(2.4,zoom*1.33);viewport();redrawWire()};
 tools[2].onclick=()=>{zoom=Math.max(.8,zoom/1.33);viewport();redrawWire()};
 function toField(e){return new DOMPoint(e.clientX,e.clientY).matrixTransform(diagram.getScreenCTM().inverse())}
 diagram.addEventListener('pointerdown',e=>{
   if(e.button!==0||wire||pointer||e.target.closest('.elab-lamp,.elab-terminal'))return;
   const drag=zoom<=1&&!!e.target.closest('.elab-drag');
   if(!drag&&zoom<=1)return;
   const p=toField(e);pointer={id:e.pointerId,x:p.x,y:p.y,bx:boardX,by:boardY,drag,watchTouch:drag&&e.pointerType==='touch',x0:e.clientX,y0:e.clientY};
   diagram.setPointerCapture(e.pointerId);
   if(drag)board.classList.add('dragging')
 });
 diagram.addEventListener('pointermove',e=>{
   if(pointer?.id!==e.pointerId)return;
   if(pointer.watchTouch){
     const dx=Math.abs(e.clientX-pointer.x0),dy=Math.abs(e.clientY-pointer.y0);
     if(dx<6||dx<dy)return;
     pointer.watchTouch=false
   }
   const p=toField(e);
   if(pointer.drag)position(pointer.bx+p.x-pointer.x,pointer.by+p.y-pointer.y);
   else{offsetX+=pointer.x-p.x;offsetY+=pointer.y-p.y;viewport()}
 });
 function drop(e){if(pointer?.id===e.pointerId){pointer=null;board.classList.remove('dragging')}}
 for(const event of ['pointerup','pointercancel','lostpointercapture'])diagram.addEventListener(event,drop);
 board.addEventListener('keydown',e=>{
   if(e.key==='Home'){e.preventDefault();fit();return}
   const d={ArrowLeft:[-6,0],ArrowRight:[6,0],ArrowUp:[0,-6],ArrowDown:[0,6]}[e.key];
   if(d){e.preventDefault();position(boardX+d[0],boardY+d[1])}
 });
 // D8 is disconnected until both end contacts have been picked or dragged together.
 function setArmed(n){
   armed=n;
   terminals.forEach((t,i)=>t.setAttribute('aria-pressed',String(i===armed)));
   if(!connected)message.textContent=(!q('.elab-source').hidden&&root.clientWidth<710)?'Закрой код для сборки':n<0?'Соедини точки 1 и 2':'Нажми на точку '+(2-n)
 }
 function cancelWire(){
   wire=null;
   q('.elab-link').classList.remove('is-patching');
   terminals.forEach(t=>t.classList.remove('is-near'));
   setArmed(-1);
   if(ends.length)redrawWire()
 }
 function connect(value,announce=false){
   connected=value;playing=value;
   message.setAttribute('aria-live',value?'off':'polite');
   cancelWire();
   root.classList.toggle('is-wired',value);
   run.disabled=!value;reset.hidden=!value;
   ask.querySelector('span').textContent=value?'Разбор ИИ':'Подсказка ИИ';
   if(value){cursor=0;elapsed=0}
   else{message.textContent='Соедини точки 1 и 2';fit()}
   paint();sync();
   if(announce)document.dispatchEvent(new CustomEvent('circuit-done',{detail:{circuit:picker.value}}))
 }
 function selectTerminal(n){
   if(connected)return;
   if(armed>=0&&armed!==n)connect(true,true);
   else setArmed(armed===n?-1:n)
 }
 function nearby(p,i){
   const [a,b]=ends[i],scale=diagram.getScreenCTM()?.a||1;
   const dist=Math.hypot(ends[0][0]-ends[1][0],ends[0][1]-ends[1][1]);
   return Math.hypot(p.x-a,p.y-b)<=Math.min(dist*.43,29/scale)
 }
 terminals.forEach((t,n)=>{
   t.addEventListener('keydown',e=>{
     if(e.key==='Escape'){cancelWire();return}
     if(e.key!=='Enter'&&e.key!==' ')return;
     e.preventDefault();
     if(e.repeat)return;
     selectTerminal(n);
     if(connected)run.focus({preventScroll:true});
     else if(armed===n)terminals[1-n].focus({preventScroll:true})
   });
   t.addEventListener('click',e=>{if(e.detail===0)selectTerminal(n)});
   t.addEventListener('pointerdown',e=>{
     if(e.button!==0||pointer||wire||connected)return;
     e.preventDefault();e.stopPropagation();
     wire={id:e.pointerId,x:e.clientX,y:e.clientY,n,drag:false};
     t.setPointerCapture(e.pointerId)
   });
   t.addEventListener('pointermove',e=>{
     if(wire?.id!==e.pointerId)return;
     if(!wire.drag&&Math.hypot(e.clientX-wire.x,e.clientY-wire.y)<5)return;
     wire.drag=true;
     const p=toField(e),near=nearby(p,1-n);
     q('.elab-link').classList.add('is-patching');
     terminals[1-n].classList.toggle('is-near',near);
     message.textContent=near?'Отпусти провод':'Веди к точке '+(2-n);
     const [sx,sy]=ends[n],[tx,ty]=near?ends[1-n]:[p.x,p.y];
     preview.setAttribute('d','M'+sx+','+sy+' C'+sx+','+(sy+ty)/2+' '+tx+','+(sy+ty)/2+' '+tx+','+ty)
   });
   t.addEventListener('pointerup',e=>{
     if(wire?.id!==e.pointerId)return;
     const p=toField(e),drag=wire.drag||Math.hypot(e.clientX-wire.x,e.clientY-wire.y)>=5;
     wire=null;
     if(nearby(p,1-n)){connect(true,true);return}
     if(!drag||nearby(p,n)){redrawWire();q('.elab-link').classList.remove('is-patching');terminals[1-n].classList.remove('is-near');selectTerminal(n);return}
     cancelWire();message.textContent='Попробуй нажать 1, затем 2'
   });
   for(const event of ['lostpointercapture','pointercancel'])t.addEventListener(event,e=>{if(wire?.id===e.pointerId)cancelWire()})
 });
 reset.onclick=()=>{
   if(!q('.elab-source').hidden)q('.elab-code').click();
   connect(false);terminals[0].focus({preventScroll:true})
 };
 const off={name:'Пауза',color:'#8395a4',duration:.5};
 function activeLamp(){return lights[cycle[cursor]]||off}
 function selectLamp(i){
   if(blink&&i!==2)return;
   selected=i;
   if(connected){cursor=cycle.indexOf(i);elapsed=0;prev=performance.now()}
   configure()
 }
 lights.forEach((l,i)=>{
   l.node=channels[i].querySelector('.elab-lamp');
   choices[i].style.setProperty('--lamp-color',l.color);
   choices[i].onclick=()=>selectLamp(i);
   l.node.addEventListener('click',()=>selectLamp(i));
   l.node.addEventListener('keydown',e=>{
     if(e.key==='Enter'||e.key===' '){e.preventDefault();selectLamp(i)}
   })
 });
 function paint(){
   const active=connected?activeLamp():off;
   lights.forEach(l=>l.node.classList.toggle('is-lit',l===active));
   if(!connected)return;
   const left=Math.max(0,active.duration-elapsed);
   const state=active.pin?active.name+' D'+active.pin:'Свет выключен';
   const text=state+' · '+(playing?number(left.toFixed(1))+' с':'пауза');
   if(message.textContent!==text)message.textContent=text;
   root.style.setProperty('--elab-hue',active.color);
   root.style.setProperty('--elab-progress',left/active.duration)
 }
 function tick(){
   const now=performance.now();
   elapsed+=(now-prev)/1000;prev=now;

   if(elapsed>30){elapsed%=cycle.reduce((s,i)=>s+(lights[i]||off).duration,0);}
   while(elapsed>=activeLamp().duration){
     elapsed-=activeLamp().duration;
     cursor=(cursor+1)%cycle.length;
   }
   paint();
 }
 function sync(){
   clearInterval(timer);timer=0;
   if(connected&&playing&&demoShown&&inView&&!document.hidden&&!host.hidden){prev=performance.now();timer=setInterval(tick,100)}
   diagram.dataset.flow=timer?'running':'paused';const b=run;
   b.querySelector('span').textContent=playing?'Пауза':'Пуск';
   b.querySelector('svg').innerHTML=playing?'<path d="M8 5v14M16 5v14" stroke-width="4"/>':'<path d="M6 4v16l13-8Z" fill="currentColor"/>';
 }
 function updateCode(){
   const lines=['// ASA Lab · Arduino Uno R3',...lights.filter(l=>!blink||l.pin===8).map(l=>'// D'+l.pin+' → '+l.ohm+' Ом → '+l.name.toLowerCase()+' → GND'),'void setup() {'];
   lights.filter(l=>!blink||l.pin===8).forEach(l=>lines.push('  pinMode('+l.pin+', OUTPUT);'));
   lines.push('}', '', 'void loop() {');
   cycle.forEach(i=>{
     const l=lights[i];
     if(!l){lines.push('  delay('+Math.round(1000*off.duration)+');');return}
     lines.push('  digitalWrite('+l.pin+', HIGH);','  delay('+Math.round(1000*l.duration)+');','  digitalWrite('+l.pin+', LOW);')
   });
   lines.push('}','');
   source=lines.join('\n');
   q('pre').innerHTML=source.replace(/\/\/[^\n]*|\b(?:HIGH|LOW|OUTPUT|void|setup|loop|pinMode|digitalWrite|delay)\b|\d+/g,x=>x.startsWith('//')?'<i>'+x+'</i>':/^\d|^[A-Z]/.test(x)?'<b>'+x+'</b>':'<span>'+x+'</span>');
 }
 function configure(){
   const l=lamp();
   label.textContent=blink?'Интервал':l.name;
   range.min=blink?'0.1':'0.5';range.max=blink?'3':'10';range.step=blink?'0.1':'0.5';
   range.value=String(l.duration);off.duration=lights[2].duration;
   if(elapsed>=activeLamp().duration)elapsed=0;
   const time=number(l.duration)+' с';
   range.style.setProperty('--elab-level',100*(l.duration-Number(range.min))/(Number(range.max)-Number(range.min))+'%');
   range.setAttribute('aria-label',blink?'Длительность включения и паузы':l.name+' свет, длительность');
   range.setAttribute('aria-valuetext',time);q('output').textContent=time;
   lights.forEach((item,i)=>{
     const colors=item.ohm===220?['#e41f26','#e41f26']:item.ohm===330?['#f28c18','#f28c18']:['#f3d328','#7c3f98'];
     channels[i].style.setProperty('--band1',colors[0]);channels[i].style.setProperty('--band2',colors[1]);
     choices[i].hidden=blink&&i!==2;
     choices[i].setAttribute('aria-pressed',String(i===selected));item.node.setAttribute('aria-pressed',String(i===selected));
   });
   q('.elab-amp').textContent='При включении ≈ '+amp(l)+' мА';
   resistors.forEach(b=>b.setAttribute('aria-pressed',String(+b.dataset.ohm===l.ohm)));
   updateCode();paint()
 }
 resistors.forEach(b=>b.addEventListener('click',()=>{lamp().ohm=+b.dataset.ohm;configure()}));
 range.addEventListener('input',()=>{lamp().duration=Number(range.value);configure()});
 run.addEventListener('click',()=>{if(connected){playing=!playing;sync();paint()}});
 ask.onclick=()=>{
   const l=lamp(),desc=l.name.toLowerCase()+' светодиод на D'+l.pin;
   const prompt=connected?'Объясни, как работает '+desc+'. Время '+number(l.duration)+' с, резистор '+l.ohm+' Ом.':'Как подключить зелёный светодиод к Arduino Uno? На схеме не хватает провода D8.';
   const answer=connected
    ?'Arduino подаёт 5 В на D'+l.pin+'. Ток идёт через резистор '+l.ohm+' Ом и светодиод к GND. При падении напряжения '+number(l.volts)+' В на светодиоде получаем 1000 × (5 − '+number(l.volts)+') / '+l.ohm+' ≈ '+amp(l)+' мА. Команда delay('+millis(l)+') удерживает сигнал '+number(l.duration)+' с. '+(blink?'После выключения программа ждёт столько же.':'Затем включается '+lights[(selected+2)%3].name.toLowerCase()+' светодиод.')+' Попробуй изменить время и сравни код.'
    :'Точка 1 — выход D8 на плате. Точка 2 — свободный вывод резистора на '+lights[2].ohm+' Ом. Нажми на 1, затем на 2 или протяни между ними провод. Второй вывод резистора уже идёт к аноду, а катод соединён с GND. Когда цепь замкнётся, загорится зелёный светодиод.';
   document.dispatchEvent(new CustomEvent('ask-asa',{detail:{prompt,answer}}))
 };
 q('.elab-code').addEventListener('click',()=>{
   const code=q('.elab-source'),button=q('.elab-code');
   cancelWire();
   code.hidden=!code.hidden;
   stage.classList.toggle('is-code',!code.hidden);
   if(!connected)setArmed(-1);
   button.setAttribute('aria-pressed',String(!code.hidden));
   button.querySelector('span').textContent=code.hidden?'Код':'Закрыть';
 });
 let copyTimer;
 q('.copySrc').onclick=async e=>{
   const btn=e.currentTarget;clearTimeout(copyTimer);
   try{await navigator.clipboard.writeText(source);btn.textContent='Скопировано'}
   catch{const sel=window.getSelection(),range=document.createRange();range.selectNodeContents(q('pre'));sel.removeAllRanges();sel.addRange(range);
    let ok=false;try{ok=document.execCommand('copy')}catch{}btn.textContent=ok?'Скопировано':'Выделено'}
   copyTimer=setTimeout(()=>btn.textContent='Копировать',2000)
 };
 q('.elab-save').addEventListener('click',()=>{
   const a=document.createElement('a'), url=URL.createObjectURL(new Blob([source],{type:'text/plain;charset=utf-8'}));
   a.href=url;a.download=blink?'blink.ino':'traffic.ino';root.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
 });
 host.addEventListener('demo-show',()=>{demoShown=true;sync()});
 host.addEventListener('demo-hide',()=>{demoShown=false;cancelWire();sync()});
 document.addEventListener('visibilitychange',sync);
 if('IntersectionObserver' in window)new IntersectionObserver(([item])=>{inView=item.isIntersecting;sync()}).observe(root);
 function setup(isBlink){
   blink=isBlink;picker.selectedIndex=blink?1:0;
   cycle=blink?[2,-1]:[2,1,0];cursor=0;elapsed=0;selected=2;
   lights.forEach((l,i)=>{l.ohm=470;l.duration=[3,1,blink?0.5:3][i]});
   q('.elab-sourcehead strong').textContent=blink?'blink.ino':'traffic.ino';
   if(!q('.elab-source').hidden)q('.elab-code').click();
   q('pre').scrollTop=0;
   connect(false);configure()
 }
 const drafts=[];
 host.getDraft=()=>[Number(blink),String(lamp().duration),ohms.indexOf(lamp().ohm),Number(connected),selected,...lights.flatMap(l=>[l.duration,l.ohm]),boardX,boardY,Number(playing)];
 host.setDraft=values=>{
   if(!Array.isArray(values)||values.length<3)return;
   const mode=Number(values[0])===1;
   if(mode!==blink)drafts[Number(blink)]=host.getDraft();
   setup(mode);
   const bounded=(value,low,high,step,fallback)=>Number.isFinite(+value)?clamp(Math.round(+value/step)*step,low,high):fallback;
   lights.forEach((l,i)=>{
     const duration=values.length>=11?values[5+i*2]:i===2?values[1]:l.duration;
     const ohm=Number(values.length>=11?values[6+i*2]:ohms[values[2]]);
     if(ohms.includes(ohm))l.ohm=ohm;
     l.duration=blink&&i===2?+bounded(duration,.1,3,.1,.5).toFixed(1):bounded(duration,.5,10,.5,l.duration);
   });
   if(!blink&&[0,1,2].includes(+values[4]))selected=+values[4];
   connect(values.length===3||Number(values[3])===1);
   if(connected&&Number(values[13])===0){playing=false;sync()}
   position(bounded(values[11],-60,60,.1,0),bounded(values[12],-50,35,.1,0));
   cursor=cycle.indexOf(selected);configure()
 };
 picker.onchange=()=>{
   drafts[Number(blink)]=host.getDraft();
   const target=picker.selectedIndex;
   if(drafts[target])host.setDraft(drafts[target]);else setup(target===1)
 };
 setup(false);
})();

};
