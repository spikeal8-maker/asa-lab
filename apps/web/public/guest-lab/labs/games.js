window.asaModules["games"]=function(){
document.getElementById("demo-games").innerHTML="<div class=\"gm-shell\">\n  <div class=\"gm-wrap\">\n    <div class=\"gm-nav\" role=\"group\" aria-label=\"Игры и тренажёры\">\n      <button type=\"button\" aria-pressed=\"true\"><span class=\"gm-knight\" aria-hidden=\"true\">♞</span>Шахматы</button>\n      <button type=\"button\" aria-pressed=\"false\"><svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><ellipse cx=\"12\" cy=\"8\" rx=\"9\" ry=\"5\"/><ellipse cx=\"12\" cy=\"8\" rx=\"4\" ry=\"2\"/><path d=\"M3 8v7a9 5 0 0 0 18 0V8M3 11.5a9 5 0 0 0 18 0\"/></svg>Шашки</button>\n      <button type=\"button\" aria-pressed=\"false\"><svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><rect x=\"3\" y=\"3\" width=\"7\" height=\"7\" rx=\"1.6\"/><rect x=\"14\" y=\"3\" width=\"7\" height=\"7\" rx=\"1.6\"/><rect x=\"3\" y=\"14\" width=\"7\" height=\"7\" rx=\"1.6\"/><rect x=\"14\" y=\"14\" width=\"7\" height=\"7\" rx=\"1.6\"/></svg>Тренажёры</button>\n    </div>\n    <div class=\"gm-body\">\n      <div class=\"gm-context\">\n        <div class=\"gm-variants\" role=\"group\" aria-label=\"Режим игры\"></div>\n        <h3 class=\"gm-heading\" aria-live=\"polite\" aria-atomic=\"true\"></h3>\n        <p class=\"gm-prompt\" role=\"status\"></p>\n      </div>\n      <div class=\"gm-stage\"></div>\n      <div class=\"gm-panel\"></div>\n      <div class=\"gm-actions\"></div>\n    </div>\n  </div>\n</div>\n";
 const style=document.createElement('style');style.textContent="\n.gm-shell{width:100%;height:100%;container:gm / size;background:#fff;color:#0B3558;font:400 16px/1.4 var(--display,Inter),Arial,sans-serif;--gm-brand:#0877B3;--gm-action:#087FA4;--gm-muted:#2A363E;font-variant-numeric:tabular-nums;isolation:isolate}\n.gm-shell *{box-sizing:border-box}\n.gm-shell button,.gm-shell input{font:inherit;color:inherit;min-width:0;touch-action:manipulation}\n.gm-shell button{cursor:pointer;border:0;padding:0;background:none;position:relative}\n.gm-shell button:focus-visible,.gm-shell input:focus-visible{outline:3px solid #F2A51A;outline-offset:-3px;z-index:2}\n.gm-shell button:active{transform:scale(.97)}\n.gm-stat{display:flex;gap:8px;justify-content:space-between;align-items:center;white-space:nowrap}\n.gm-stat strong{font-weight:700;color:#0B3558;font-size:16px}\n.gm-stat:first-child strong{color:var(--gm-brand)}\n.gm-actions button,.gm-shell .gm-confirm{border-radius:10px;min-height:42px;font:700 14px/1.25 var(--display,Inter),sans-serif;display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:8px 12px;color:white;background:#0877B3}\n.gm-stage{width:100%;aspect-ratio:1;min-height:0;display:grid;place-items:stretch;container:gmstage / inline-size}\n.gm-table{display:grid;grid-template:repeat(5,minmax(0,1fr))/repeat(5,minmax(0,1fr));gap:6px;user-select:none;-webkit-user-select:none}\n.gm-table button{background:#F3F6F8;border:1px solid #DCE3E8;font:700 6.4cqi/1 var(--display,Inter),sans-serif;border-radius:14%;display:grid;place-items:center;transition:background .14s,color .14s,transform .14s,box-shadow .14s}\n.gm-table button.gm-taken{background:#0877B3;border-color:#0877B3;color:#fff}\n.gm-table button.gm-error{background:#B3261E;border-color:#B3261E;color:#fff}\n.gm-shell .gm-win .gm-taken{background:var(--gm-brand);color:#fff}\n.gm-shell .gm-pad,.gm-memory{border-radius:18px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;background:#EDF7FC;text-align:center;padding:16px;overflow:hidden}\n.gm-shell .gm-pad{background:var(--gm-action);color:#fff}\n.gm-pad[data-state=ready],.gm-shell .gm-confirm{background:var(--gm-brand);color:#fff}\n.gm-shell .gm-pad[data-state=wait]{background:#F2A51A;color:#0B3558}.gm-shell .gm-pad[data-state=ready]{background:#2456D6;color:#fff}.gm-shell .gm-pad[data-state=idle],.gm-shell .gm-pad[data-state=done]{background:#EDF7FC;color:#0877B3}\n.gm-pad b,.gm-memory b{font:700 9cqi/1.08 var(--display,Inter),sans-serif;letter-spacing:-.04em}\n.gm-pad small,.gm-memory small{font-size:16px}\n.gm-pad svg{width:22cqi;height:22cqi}\n.gm-memory form{width:96%;display:grid;gap:16px}\n.gm-memory input{background:#fff;border:1px solid #087FA4;border-radius:10px;text-align:center;line-height:1.5;padding:8px;width:100%}\n.gm-memory .gm-reveal{letter-spacing:.05em;color:var(--gm-action)}\n.gm-meter{height:5px;background:#C5DFEF;width:84%;border-radius:8px;overflow:hidden}\n.gm-meter i{display:block;height:100%;background:var(--gm-brand);transform-origin:left}\n.gm-shell .gm-confirm{min-width:134px;font-size:16px;padding:12px 22px}\n.gm-memory small{overflow-wrap:anywhere;max-width:100%}\n.gm-memory input{color:#0B3558;font-variant-numeric:tabular-nums}\n.gm-shell .gm-stat strong{font-variant-numeric:tabular-nums}\n.gm-pad[data-state=wait],.gm-pad[data-state=ready]{cursor:pointer}\n.gm-shell .gm-pad[data-state=idle]:hover,.gm-shell .gm-pad[data-state=done]:hover{background:#C5DFEF}\n@media(hover:hover) and (prefers-reduced-motion:no-preference){.gm-shell .gm-table button:not(.gm-taken):not(.gm-error):hover{transform:translateY(-2px);box-shadow:0 3px 5px #0b35581a}}\n/* ASA Lab main: apps/web/src/chess/chess.css, apps/web/src/checkers/checkers.css.\n   Noto Sans Symbols 2, v25 from apps/web/public/assets/chess/fonts, subset U+2654–265F. */\n@font-face{font-family:'ASA Chess Symbols';font-weight:400;font-display:swap;src:url('asa-pieces.woff') format('woff')}\n.gm-shell .gm-board{display:grid;gap:0;user-select:none;-webkit-user-select:none;--chess-light-square:#e6f5fa;--chess-dark-square:#8aafc3;--chess-last:rgba(10,145,182,.24);--chess-select:#0877b3;touch-action:pan-y;position:relative}\n.asa-chess-board {\n  width: min(100%, 760px);\n  aspect-ratio: 1;\n  display: grid;\n  grid-template-columns: repeat(8, minmax(0, 1fr));\n  grid-template-rows: repeat(8, minmax(0, 1fr));\n  box-sizing: border-box;\n  contain: layout paint;\n  container-type: inline-size;\n  isolation: isolate;\n  border-radius: 7px;\n  overflow: hidden;\n  border: 4px solid #294d5f;\n  box-shadow: 0 12px 32px rgba(16, 42, 67, 0.25);\n  user-select: none;\n  touch-action: manipulation;\n}\n\n.asa-chess-board > button.asa-chess-square {\n  position: relative;\n  min-width: 0;\n  min-height: 0;\n  aspect-ratio: 1;\n  overflow: hidden;\n  border: 0;\n  padding: 0;\n  display: grid;\n  grid-template-columns: minmax(0, 1fr);\n  grid-template-rows: minmax(0, 1fr);\n  place-items: center;\n  cursor: pointer;\n  color: #203340;\n}\n\n.asa-chess-square.light {\n  background: var(--chess-light-square);\n}\n\n.asa-chess-square.dark {\n  background: var(--chess-dark-square);\n}\n\n.asa-chess-square.last-move {\n  box-shadow: inset 0 0 0 999px var(--chess-last);\n}\n\n.asa-chess-square.selected {\n  box-shadow: inset 0 0 0 5px var(--chess-select);\n}\n\n.asa-chess-square.king-in-check {\n  background-image: radial-gradient(circle, rgba(216, 56, 51, 0.86), rgba(216, 56, 51, 0.15) 67%);\n}\n\n.asa-chess-square:disabled {\n  cursor: default;\n  opacity: 1;\n}\n\n.asa-chess-piece {\n  position: absolute;\n  inset: 0;\n  z-index: 3;\n  min-width: 0;\n  min-height: 0;\n  display: grid;\n  place-items: center;\n  pointer-events: none;\n}\n\n.asa-chess-piece-glyph {\n  display: block;\n  width: 100%;\n  height: 0;\n  font-family: 'ASA Chess Symbols';\n  font-size: clamp(24px, 6.8vw, 73px);\n  font-size: 9.5cqi;\n  line-height: 0;\n  text-align: center;\n  font-synthesis: none;\n  text-rendering: geometricPrecision;\n  /* Noto Symbols 2 v25: font ascent/descent = 1.069/.630em.\n     Center the ink, rather than the font's asymmetric line box:\n     offset = (ink ascent - ink descent - 1.069 + .630) / 2. */\n  /* Whole-pixel raster correction balances Windows/Linux baseline rounding. */\n  --chess-ink-offset: calc(0.139875em + 1px);\n  transform: translateY(var(--chess-ink-offset));\n  transform-origin: center;\n  transition: transform 100ms ease;\n  filter: drop-shadow(0 2px 1px rgba(15, 30, 39, 0.26));\n}\n\n.asa-chess-piece[data-piece-type='bishop'] .asa-chess-piece-glyph {\n  --chess-ink-offset: calc(0.12425em + 1px);\n}\n\n.asa-chess-piece[data-piece-type='knight'] .asa-chess-piece-glyph,\n.asa-chess-piece[data-piece-type='pawn'] .asa-chess-piece-glyph {\n  --chess-ink-offset: 0.1633125em;\n}\n\n.asa-chess-piece.white .asa-chess-piece-glyph::before {\n  content: attr(data-fill);\n  position: absolute;\n  inset: 0;\n  color: #fffef6;\n  -webkit-text-stroke: 0.24cqi #fffef6;\n  z-index: -1;\n}\n.asa-chess-piece.white {\n  color: #203541;\n  -webkit-text-stroke: 0.04cqi #203541;\n}\n\n.asa-chess-piece.black {\n  color: #203541;\n  -webkit-text-stroke: 0.45px #0b1d27;\n}\n\n.asa-chess-square:not(:disabled):hover .asa-chess-piece-glyph,\n.asa-chess-square:not(:disabled):focus-visible .asa-chess-piece-glyph {\n  transform: translateY(var(--chess-ink-offset)) scale(1.04);\n}\n\n.asa-chess-coordinate {\n  position: absolute;\n  z-index: 5;\n  font-size: clamp(8px, 1.2vw, 12px);\n  font-weight: 850;\n  opacity: 1;\n}\n\n.rank-coordinate {\n  top: 3px;\n  left: 4px;\n}\n\n.file-coordinate {\n  right: 4px;\n  bottom: 2px;\n}\n\n.asa-chess-square.light .asa-chess-coordinate {\n  color: #0b3558;\n}\n\n.asa-chess-square.dark .asa-chess-coordinate {\n  color: #0b3558;\n}\n\n.asa-chess-move-dot {\n  position: absolute;\n  width: 24%;\n  aspect-ratio: 1;\n  border-radius: 50%;\n  background: rgba(12, 59, 73, 0.36);\n  z-index: 2;\n}\n\n.asa-chess-capture-ring {\n  position: absolute;\n  inset: 8%;\n  border-radius: 50%;\n  border: clamp(4px, 0.7vw, 8px) solid rgba(7, 65, 78, 0.45);\n  z-index: 2;\n}\n.checkers-board-v2 {\n  --board-frame: #40362d;\n  --board-light: #eadfc9;\n  --board-dark: #80624a;\n  --board-accent: #d6a642;\n  --board-last: rgb(247 205 101 / 30%);\n  --piece-light: #f1dfbd;\n  --piece-light-border: #a67d45;\n  --piece-dark: #4a261c;\n  --piece-dark-border: #24110c;\n  position: relative;\n  isolation: isolate;\n  width: 100%;\n  aspect-ratio: 1;\n  overflow: hidden;\n  box-sizing: border-box;\n  border: clamp(4px, 0.7vw, 7px) solid var(--board-frame);\n  border-radius: 11px;\n  background: var(--board-frame);\n  box-shadow: 0 16px 34px rgb(23 35 42 / 15%);\n}\n.checkers-v2-piece {\n  --piece-edge: #6f5334;\n  position: relative;\n  display: grid;\n  place-items: center;\n  width: 78%;\n  aspect-ratio: 1;\n  border: 1px solid;\n  border-radius: 50%;\n  transform: translateY(-3%);\n  box-shadow:\n    0 5px 0 var(--piece-edge),\n    0 8px 11px rgb(18 27 32 / 28%);\n  transition:\n    transform 140ms ease,\n    box-shadow 140ms ease,\n    outline-color 140ms ease;\n}\n\n.checkers-v2-piece::before,\n.checkers-v2-piece::after {\n  position: absolute;\n  border-radius: 50%;\n  content: '';\n}\n\n.checkers-v2-piece::before {\n  inset: 8%;\n  border: 2px solid rgb(255 255 255 / 28%);\n  box-shadow:\n    inset 0 0 0 2px rgb(61 39 24 / 18%),\n    inset 0 3px 5px rgb(255 255 255 / 18%);\n}\n\n.checkers-v2-piece::after {\n  inset: 23%;\n  border: 1px solid currentColor;\n  opacity: 0.34;\n  box-shadow: 0 0 0 3px rgb(255 255 255 / 8%);\n}\n\n.checkers-v2-piece.light {\n  --piece-edge: #8f6939;\n  border-color: var(--piece-light-border);\n  background:\n    radial-gradient(circle at 35% 28%, #fff8e8 0 12%, transparent 35%),\n    linear-gradient(145deg, #f7e9ca 0%, var(--piece-light) 58%, #d6b77d 100%);\n  color: #76562e;\n}\n\n.checkers-v2-piece.dark {\n  --piece-edge: #170b08;\n  border-color: var(--piece-dark-border);\n  background:\n    radial-gradient(circle at 35% 28%, rgb(255 210 165 / 18%) 0 10%, transparent 34%),\n    linear-gradient(145deg, #663528 0%, var(--piece-dark) 58%, #2b140f 100%);\n  color: #efc66f;\n}\n\n.checkers-v2-piece-slot.movable .checkers-v2-piece {\n  box-shadow:\n    inset 0 0 0 3px rgb(255 255 255 / 13%),\n    0 0 0 2px rgb(255 255 255 / 22%),\n    0 3px 7px rgb(18 27 32 / 24%);\n}\n\n.checkers-v2-piece-slot.selected .checkers-v2-piece {\n  transform: translateY(-3%) scale(1.07);\n  box-shadow:\n    0 0 0 4px var(--board-accent),\n    0 5px 10px rgb(18 27 32 / 28%);\n}\n.checkers-board-v2{grid-template:repeat(8,minmax(0,1fr))/repeat(8,minmax(0,1fr));gap:0}\n.checkers-board-v2 button{position:relative;display:grid;place-items:center}\n.checkers-v2-piece-slot.light{background:var(--board-light)}\n.checkers-v2-piece-slot.dark{background:var(--board-dark)}\n.checkers-v2-piece-slot.last-move{box-shadow:inset 0 0 0 999px var(--board-last)}\n.checkers-v2-piece-slot.selected{box-shadow:inset 0 0 0 3px var(--board-accent)}\n.checkers-board-v2 .rank-coordinate{top:50%;left:1px;transform:translateY(-50%);color:#43362a}\n.checkers-board-v2 .file-coordinate{right:50%;bottom:1px;transform:translateX(50%);color:#43362a}\n.checkers-board-v2 .dark .asa-chess-coordinate{color:#fff2df}\n.checkers-v2-piece.king:after{content:\"★\";display:grid;place-items:center;font-size:4.1cqi;opacity:1}\n.checkers-v2-piece-slot .asa-chess-move-dot{background:#d6a642;border:2px solid white;box-shadow:0 2px 4px #0005}\n.gm-board .asa-chess-coordinate{font-size:clamp(8px,2.2cqi,12px);line-height:1}\n.gm-board .asa-chess-square .file-coordinate{bottom:1px;right:1px}\n.gm-board .asa-chess-square .rank-coordinate{top:1px;left:1px}\n.gm-board .asa-chess-square.selected{box-shadow:inset 0 0 0 min(4px,1cqi) var(--chess-select)}\n.gm-board button[data-moveable]{cursor:grab;touch-action:none}\n.gm-board button>*{pointer-events:none}\n.gm-board button:active{transform:none}\n.gm-shell .gm-board .gm-moving{z-index:10;overflow:visible;cursor:grabbing}\n.gm-board .gm-moving .gm-piece{transform:translate(var(--dx),var(--dy)) scale(1.1);transition:none;filter:drop-shadow(0 4px 3px #0b355855)}\n.gm-shell .gm-board .gm-over,.gm-shell .gm-board .gm-suggest{box-shadow:inset 0 0 0 4px #f2a51a}\n.gm-shell .gm-board .gm-suggest .asa-chess-move-dot{background:#f2a51a}\n.gm-promote{position:absolute;inset:0;background:#10314780;display:flex;align-items:center;justify-content:center;z-index:20}\n.gm-promote button{background:#fff;font:16cqi/1.2 'ASA Chess Symbols';padding:0 2cqi}\n.gm-promote button:hover{background:#e6f5fa}\n/* Compact ASA play area, also usable without a height on the surrounding panel. */\n#demo-games{container:gmhost / inline-size}\n.gm-shell{min-height:clamp(475px,70cqi,560px);--gm-hairline:#d6e5ef}\n.gm-shell [hidden]{display:none!important}\n.gm-shell svg{width:19px;height:19px;flex:none;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}\n.gm-shell .gm-pad svg{width:22cqi;height:22cqi}\n.gm-wrap{height:100%;display:grid;grid-template-rows:auto minmax(0,1fr);text-align:left}\n.gm-nav{display:flex;gap:clamp(12px,3cqw,36px);padding:0 clamp(14px,3cqw,28px);background:#fff;border-bottom:1px solid var(--gm-hairline)}\n.gm-nav button{padding:0 7px;min-height:56px;color:#3f596c;display:inline-flex;align-items:center;justify-content:center;gap:8px;font-weight:700;font-size:clamp(14px,2.1cqw,17px);line-height:1.25}\n.gm-nav button[aria-pressed=true]{color:var(--gm-brand)}\n.gm-nav button[aria-pressed=true]:after{content:'';position:absolute;bottom:-1px;left:0;right:0;height:3px;border-radius:3px 3px 0 0;background:var(--gm-brand)}\n.gm-knight{font:400 23px/1 'ASA Chess Symbols';transform:translateY(11%);width:19px}\n.gm-nav button:last-child{margin-left:auto}\n.gm-body{display:grid;grid-template-columns:min(calc(100cqh - 98px),59cqw,750px) minmax(0,330px);grid-template-rows:1fr auto 1fr;gap:16px clamp(15px,3cqw,35px);justify-content:center;align-items:center;padding:16px clamp(14px,2.7cqw,30px);background:linear-gradient(108deg,#edf4f8,#fff 79%);min-height:0}\n.gm-stage{grid-area:1/1/4/2;align-self:center}\n.gm-context{grid-area:1/2;align-self:end;display:grid;gap:13px;min-width:0}\n.gm-variants{display:flex;gap:2px;background:#f0f5f9;border:1px solid #e0ebf3;border-radius:11px;padding:3px;margin-bottom:7px}\n.gm-variants button{border-radius:8px;padding:7px 4px;min-height:34px;font-size:clamp(13px,1.9cqw,16px);font-weight:700;color:#526979;white-space:nowrap;flex:1}\n.gm-variants button[aria-pressed=true]{background:#fff;color:#0877b3;box-shadow:0 2px 5px #1c5b8220,0 0 0 1px #135b8810}\n.gm-heading{margin:0;font:700 clamp(21px,3.25cqw,30px)/1.15 var(--display,Inter),sans-serif;letter-spacing:-.04em;color:#0b3558}\n.gm-prompt{margin:0;font-size:clamp(14px,2.15cqw,17px);line-height:1.4;color:#294d68;min-height:4.2em;text-wrap:pretty}\n.gm-shell[data-won=true] .gm-heading,.gm-shell[data-won=true] .gm-prompt{color:#0a7356}\n.gm-panel{grid-area:2/2;display:grid;gap:8px;border-block:1px solid var(--gm-hairline);font-size:14px;padding-block:14px;color:#486276}\n.gm-actions{grid-area:3/2;align-self:start;display:grid;grid-template-columns:1fr auto;gap:8px}\n.gm-actions button{border:1px solid #c9dfea;color:#0b3558;background:#fff;min-height:42px;font-size:clamp(13px,1.92cqw,15px);padding:8px}\n.gm-actions button.gm-hint{background:#0877b3;border-color:#0877b3;color:#fff;grid-column:1/-1}\n.gm-actions button.gm-new:has(+[hidden]),.gm-actions button.gm-reset{grid-column:1/-1}\n.gm-actions button.gm-undo{width:44px}\n.gm-actions button:disabled{opacity:.48;cursor:default}\n@media(hover:hover){\n .gm-actions button:not(:disabled):hover,.gm-variants button:not([aria-pressed=true]):hover{background:#e7f6fd;color:#0877b3}\n .gm-nav button:hover{color:#0877b3}\n .gm-actions .gm-hint:not(:disabled):hover,.gm-shell .gm-confirm:hover{background:#075d8e;color:#fff}\n .gm-table button:not(.gm-taken):not(.gm-error):hover{background:#c5dfef}\n}\n@container gmhost (max-width:599px){\n .gm-shell{min-height:clamp(450px,calc(100cqi + 161px),560px)}\n}\n@container gm (min-width:600px) and (max-width:675px){\n .gm-body{grid-template-columns:min(calc(100cqh - 92px),56cqw) minmax(0,1fr);gap:12px 16px}\n .gm-panel{padding-block:11px;gap:6px}\n .gm-context{gap:9px}.gm-variants{margin-bottom:4px}\n .gm-prompt{min-height:4.2em}\n .gm-variants button{font-size:12.5px;letter-spacing:-.02em}\n}\n@container gm (max-width:599px){\n .gm-nav{display:grid;grid-template-columns:1fr .85fr 1.25fr;gap:2px;padding-inline:5px}\n .gm-nav button{min-height:43px;padding:0;gap:5px;font-size:clamp(12px,3.58cqw,15px);letter-spacing:-.018em}\n .gm-nav button:last-child{margin-left:0}\n .gm-nav svg{width:16px;height:16px}\n .gm-nav .gm-knight{font-size:20px;width:16px}\n .gm-body{display:flex;flex-direction:column;justify-content:center;align-items:center;gap:8px;padding:7px 9px 9px;background:#f6fafc}\n .gm-context{display:contents}\n .gm-variants{width:min(100%,460px);padding:2px;order:0;flex:none;margin:0}\n .gm-variants button{min-height:30px;font-size:13px;padding:4px}\n .gm-heading{display:none}\n .gm-prompt{order:1;min-height:2.5em;font-size:clamp(12.5px,3.76cqw,15px);line-height:1.25;display:grid;place-items:center;text-align:center;max-width:32em}\n .gm-stage{order:2;flex:none;width:min(100%,calc(100cqh - 198px),505px)}\n .gm-shell[data-mode=\"1\"] .gm-stage{width:min(100%,calc(100cqh - 156px),505px)}\n .gm-panel{display:none}\n .gm-shell:not([data-mode=\"0\"]):not([data-mode=\"1\"]) .gm-panel{display:flex;order:3;justify-content:space-around;width:min(100%,495px);padding:0;border:0;gap:3px}\n .gm-shell:not([data-mode=\"0\"]):not([data-mode=\"1\"]) .gm-stage{width:min(100%,calc(100cqh - 238px),485px)}\n .gm-stat{font-size:11px;gap:2px;flex-direction:column;line-height:1.16}\n .gm-stat strong{font-size:14px}\n .gm-actions{display:flex;gap:6px;order:4;width:min(100%,502px);align-self:center}\n .gm-actions button{font-size:clamp(12px,3.75cqw,15px);letter-spacing:-.018em;min-height:40px;gap:5px;padding:5px;flex:1 0 auto}\n .gm-actions button.gm-undo{flex:0 0 39px}\n .gm-actions svg{width:16px;height:16px}\n .gm-shell .gm-memory,.gm-shell .gm-pad{gap:10px;border-radius:12px}\n .gm-table{gap:4px}\n}\n@container gm (max-width:319px){\n .gm-nav svg,.gm-nav .gm-knight,.gm-actions .gm-hint svg{display:none}\n .gm-variants button{font-size:12px}\n .gm-prompt{font-size:12px}\n .gm-actions button{font-size:11px}\n}\n.dock.maxed .gm-shell{min-height:0}\n@container gm (max-height:449px) and (min-width:450px){\n .gm-nav button{min-height:37px;font-size:14px}\n .gm-body{display:grid;grid-template-columns:min(53cqw,calc(100cqh - 58px)) minmax(0,305px);gap:8px 16px;padding:8px 12px}\n .gm-context{display:grid;gap:5px}\n .gm-variants{margin:0;padding:1px}\n .gm-variants button{min-height:28px;font-size:12px;padding:4px}\n .gm-heading{display:none}.gm-prompt{font-size:13px;min-height:2.7em}\n .gm-panel,.gm-shell:not([data-mode=\"0\"]):not([data-mode=\"1\"]) .gm-panel{display:flex;gap:4px;justify-content:space-evenly;padding:4px 0;border:0}\n .gm-stat{font-size:12px;flex-direction:column;gap:2px}\n .gm-stat strong{font-size:13px}\n .gm-actions{display:flex;flex-wrap:wrap;gap:5px}\n .gm-actions button{flex:1 0 auto;min-height:32px;font-size:12px;padding:5px}\n .gm-actions .gm-hint svg{display:none}\n .gm-actions button.gm-undo{flex:0 0 34px}\n .gm-shell[data-mode] .gm-stage,.gm-shell:not([data-mode=\"0\"]):not([data-mode=\"1\"]) .gm-stage{width:100%}\n}\n.gm-shell .gm-board .gm-glide{overflow:visible;z-index:9}\n/* Each board owns its current state. The same status remains visible in narrow play. */\n.gm-shell .gm-pad[data-state=arming]{background:#f9db98;color:#0b3558}\n.gm-shell .gm-pad:active{transform:none}\n.gm-shell .gm-heading,.gm-shell .gm-prompt{overflow-wrap:anywhere}\n.gm-shell .gm-actions button{min-height:44px}\n.gm-shell .gm-undo{min-width:44px}\n.gm-shell .gm-variants button{min-height:38px}\n.gm-shell .gm-nav button{min-height:46px}\n.gm-shell .gm-board .asa-chess-square:focus-visible,\n.gm-shell .gm-board .checkers-v2-piece-slot:focus-visible{outline:3px solid #f2a51a;outline-offset:-3px}\n@container gm (max-width:599px) and (min-height:450px){\n .gm-body{gap:7px;padding:6px 8px 8px}\n .gm-context{display:grid;align-self:center;align-items:center;order:0;width:min(100%,505px);grid-template-columns:minmax(0,1fr) auto;gap:5px 8px}\n .gm-context .gm-heading{display:block;grid-column:2;font-size:clamp(13px,3.8cqi,16px);white-space:nowrap;letter-spacing:-.025em}\n .gm-shell[data-mode=\"1\"] .gm-heading{grid-column:1/-1;text-align:center}\n .gm-shell:not([data-mode=\"0\"]):not([data-mode=\"1\"]) .gm-heading{display:none}\n .gm-shell:not([data-mode=\"0\"]):not([data-mode=\"1\"]) .gm-variants{grid-column:1/-1;width:100%}\n .gm-context .gm-prompt{grid-column:1/-1;order:1;min-height:2.5em;justify-self:center;font-size:clamp(13px,3.74cqi,15px)}\n .gm-context .gm-variants button{min-height:40px;font-size:clamp(12px,3.7cqi,14px);letter-spacing:-.02em}\n .gm-context .gm-variants button:first-child{flex:1.25}\n .gm-stage{width:min(100%,calc(100cqh - 213px),505px)}\n .gm-shell[data-mode=\"1\"] .gm-stage{width:min(100%,calc(100cqh - 185px),505px)}\n .gm-shell:not([data-mode=\"0\"]):not([data-mode=\"1\"]) .gm-stage{width:min(100%,calc(100cqh - 247px),485px)}\n .gm-actions button.gm-undo{flex-basis:44px}\n .gm-shell .gm-stat strong{font-size:14px}\n}\n@container gm (max-width:340px){\n .gm-context .gm-variants{gap:0;padding:1px}\n .gm-context .gm-variants button{padding-inline:2px}\n .gm-actions .gm-hint svg,.gm-nav button svg,.gm-nav button .gm-knight{display:none}\n .gm-actions button{font-size:12px}\n .gm-stage .gm-table{gap:3px}\n}\n@container gm (max-height:449px) and (min-width:450px){\n .gm-context .gm-heading{display:block;font-size:15px}\n .gm-shell .gm-variants button{min-height:30px}\n .gm-shell .gm-actions button{min-height:36px}\n}\n";document.head.append(style);

(()=>{
'use strict';
const root=document.querySelector('#demo-games .gm-shell'), host=root.closest('#demo-games'), $=s=>root.querySelector('.gm-'+s);
const tabs=[...$('nav').children],stage=$('stage'),prompt=$('prompt'),panel=$('panel'),actions=$('actions');
let mode=0,stop=()=>{},pause=()=>{},resume=()=>{},asleep=false;
const say=s=>prompt.textContent=s;
const stat=(...rows)=>panel.innerHTML=rows.map(([label,value])=>'<div class="gm-stat"><span>'+label+'</span><strong>'+value+'</strong></div>').join('');
const read=key=>{try{if(window.frameElement?.hasAttribute('data-asa-compare'))return 0;const v=Number(localStorage.getItem('asa.play.'+key));return Number.isFinite(v)&&v>0?v:0}catch{return 0}};
const save=(key,value)=>{if(window.frameElement?.hasAttribute('data-asa-compare'))return;try{localStorage.setItem('asa.play.'+key,String(value))}catch{}};
const sec=ms=>(ms/1000).toFixed(1).replace('.',',')+' с';
const resetIcon='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5v6h6M3 11a9 9 0 1 1 3 8"/></svg>';
function schulte(){
 let next=1,elapsed=0,start=null,record=read('schulte'),clock;
 const seq=Array.from({length:25},(_,i)=>i+1);
 for(let i=24;i>0;i--){let j=Math.floor(Math.random()*(i+1));[seq[i],seq[j]]=[seq[j],seq[i]]}
 stage.innerHTML='<div class="gm-table">'+seq.map(n=>'<button type="button">'+n+'</button>').join('')+'</div>';
 stat(['Найди','1 / 25'],['Время','0,0 с'],['Рекорд',record?sec(record):'—']);
 const [target,watch,best]=panel.querySelectorAll('strong');
 const current=()=>elapsed+(start===null?0:performance.now()-start);
 const tick=()=>watch.textContent=sec(current());
 const go=()=>{if(start!==null||next>25)return;start=performance.now();clock=setInterval(tick,100)};
 stop=pause=()=>{elapsed=current();start=null;clearInterval(clock);tick()};
 resume=()=>{if(next>1)go()};
 say('Нажимай числа по порядку от 1 до 25.');
 const table=$('table');
 table.onclick=e=>{
   const b=e.target.closest('button');
   if(!b||next>25||asleep||b.classList.contains('gm-taken'))return;
   if(Number(b.textContent)!==next){
    say('Найди число '+next+'. Продолжай по порядку.');
    b.classList.add('gm-error');setTimeout(()=>b.classList.remove('gm-error'),260);return
   }
   if(next===1)go();
   b.className='gm-taken';b.setAttribute('aria-disabled','true');next++;
   if(next>25){
    stop();table.classList.add('gm-win');target.textContent='25 / 25';
    const fresh=!record||elapsed<record;
    if(fresh){record=elapsed;save('schulte',elapsed);best.textContent=sec(elapsed)}
    say((fresh?'Новый рекорд! ':'Готово! ')+sec(elapsed)+' за всю таблицу.');return
   }
   target.textContent=next+' / 25';say('Следующее число — '+next+'.');
 };
}
function reaction(){
 let phase='idle',at,delay,frame,best=read('react'),count=0;
 const update=v=>stat(['Результат',v],['Рекорд',best?best+' мс':'—'],['Попыток',count]);
 update('—');
 stage.innerHTML='<button type="button" class="gm-pad"><svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M36 4 11 37h19l-2 23 25-35H34z"/></svg><b></b><small></small></button>';
 const pad=$('pad');
 const set=(state,title,description)=>{phase=state;pad.dataset.state=state;pad.querySelector('b').textContent=title;pad.querySelector('small').textContent=description};
 set('idle','Начать','Тест на реакцию');
 say('Когда поле станет синим, нажми на него как можно быстрее.');
 // Measure the initial press, not the release. Arm the signal only after
 // the first press ends, so holding a pointer cannot produce a score.
 let pending=null;
 stop=()=>{clearTimeout(delay);cancelAnimationFrame(frame);pending=null};
 pause=()=>{stop();if(phase==='wait'||phase==='ready'||phase==='arming'){
   say('Тест на паузе. Начни новую попытку.');
   set('idle','Продолжить','Новая попытка')
 }};
 function arm(){
  if(asleep||phase!=='arming')return;
  pending=null;set('wait','Подожди','Жди синего сигнала');
  delay=setTimeout(()=>{
   if(asleep||phase!=='wait')return;
   frame=requestAnimationFrame(()=>{
    if(asleep||phase!=='wait')return;
    set('ready','Жми!','Синий сигнал');at=performance.now()
   })
  },1450+Math.random()*3000)
 }
 function press(id,stamp){
  if(asleep||phase==='arming')return;
  const now=performance.now();
  const when=stamp>0&&stamp<=now?stamp:now;
  if(phase==='wait'||(phase==='ready'&&when<at)){
   stop();say('Фальстарт. Дождись синего сигнала.');
   set('done','Рано!','Попробовать снова');return
  }
  if(phase==='ready'){
   const n=Math.max(1,Math.round(when-at));count++;
   const top=!best||n<best;
   if(top){best=n;save('react',n)}
   update(n+' мс');say(top?'Новый личный рекорд!':'Попробуй улучшить результат.');
   set('done',n+' мс','Играть ещё');return
  }
  pending=id;say('Нажми, как только поле станет синим.');
  set('arming','Отпусти','Затем дождись синего сигнала')
 }
 pad.onpointerdown=e=>{
  if(e.button!==0||!e.isPrimary||asleep)return;
  pad.focus({preventScroll:true});pad.setPointerCapture(e.pointerId);
  press(e.pointerId,e.timeStamp)
 };
 pad.onpointerup=e=>{if(e.pointerId===pending)arm()};
 pad.onpointercancel=pad.onlostpointercapture=e=>{if(e.pointerId===pending)pause()};
 pad.onkeydown=e=>{
  if(e.key!==' '&&e.key!=='Enter')return;
  e.preventDefault();if(!e.repeat)press(e.key,e.timeStamp)
 };
 pad.onkeyup=e=>{if(e.key===pending){e.preventDefault();arm()}};
 pad.onblur=()=>{if(typeof pending==='string')pause()};
 // Support assistive technologies that emit a click without a physical press.
 pad.onclick=e=>{if(e.detail===0&&!e.pointerType){press('virtual',e.timeStamp);if(pending==='virtual')arm()}};

}
function memory(){
 let n=3,num='',best=read('memory'),frame,begin,remaining,total,revealing=false,metric='—';
 stage.innerHTML='<div class="gm-memory"></div>';
 const area=$('memory');
 function ready(title,cta,sub=''){
  stat(['Уровень',n-2],['Рекорд',best?best+(best<5?' цифры':' цифр'):'—'],['Ответ',metric]);
  area.innerHTML='<b>'+title+'</b><small>'+sub+'</small><button type="button" class="gm-confirm">'+cta+'</button>';
  area.querySelector('button').onclick=show;
  if(metric!=='—')area.querySelector('button').focus({preventScroll:true})
 }
 function input(){
  revealing=false;say('Введи число, которое было на экране.');
  area.innerHTML='<form><label for="gm-answer">Твоё число</label><input id="gm-answer" required pattern="[0-9]+" type="text" inputmode="numeric" autocomplete="off" maxlength="'+n+'"><button type="submit" class="gm-confirm">Проверить</button></form>';
  const box=area.querySelector('input');box.style.fontSize=Math.min(10,127/n)+'cqi';
  box.oninput=()=>box.value=box.value.replace(/[^0-9]/g,'');
  box.focus({preventScroll:true});
  area.querySelector('form').onsubmit=e=>{
   e.preventDefault();if(!box.value||asleep)return;
   if(box.value===num){
    metric='Верно';
    if(n>best){best=n;save('memory',n)}
    if(n===14){n=3;say('Ты прошёл все уровни!');ready('14 из 14','Сыграть ещё','Все цифры на месте.');return}
    n++;say('Теперь запомни на одну цифру больше.');ready('Верно!','Продолжить','Длина следующего числа — '+n+'.')
   }else{
    n=3;metric='Ошибка';say('В этот раз не совпало. Начни заново с трёх цифр.');ready('Сравни числа','Сыграть ещё','Было '+num+'<br>Твой ответ '+box.value.replace(/[^0-9]/g,''))
   }
  }
 }
 function progress(){
  const left=remaining-(performance.now()-begin);
  if(left<=0){input();return}
  area.querySelector('i').style.transform='scaleX('+left/total+')';
  frame=requestAnimationFrame(progress)
 }
 function show(){
  if(asleep)return;
  num=String(1+Math.floor(Math.random()*9));
  while(num.length<n)num+=Math.floor(Math.random()*10);
  say('Запомни число, пока полоска не исчезла.');
  area.innerHTML='<b class="gm-reveal" style="font-size:'+Math.min(17,116/n)+'cqi">'+num+'</b><div class="gm-meter"><i></i></div>';
  total=remaining=1350+300*n;begin=performance.now();revealing=true;progress()
 }
 stop=()=>cancelAnimationFrame(frame);
 pause=()=>{if(revealing){stop();remaining=Math.max(0,remaining-performance.now()+begin);area.querySelector('b').style.visibility='hidden'}};
 resume=()=>{if(revealing){area.querySelector('b').style.visibility='';begin=performance.now();progress()}};
 say('Запомни число. На каждом уровне добавится цифра.');
 ready('Запомни число','Начать','От 3 до 14 цифр')
}
// Position: index 0 is a8, positive pieces belong to white.
const sign=Math.sign,abs=Math.abs,row=i=>i>>3,col=i=>i&7,sq=(x,y)=>x<0||x>7||y<0||y>7?-1:y*8+x;
const name=i=>'abcdefgh'[col(i)]+(8-row(i)),black=' ♟♞♝♜♛♚',white=' ♙♘♗♖♕♔';
const pieces=['','pawn','knight','bishop','rook','queen','king'],names=['','пешка','конь','слон','ладья','ферзь','король'];
const diag=[[1,1],[1,-1],[-1,1],[-1,-1]],axes=[[0,1],[0,-1],[-1,0],[1,0]],dirs=diag.concat(axes),horse=diag.flatMap(([x,y])=>[[x,y*2],[2*x,y]]);
function initial(d){
 const b=Array(64).fill(0);
 if(d)b.forEach((_,i)=>{if((col(i)+row(i))%2)b[i]=row(i)<3?-1:row(i)>4?1:0});
 else [4,2,3,5,6,3,2,4].forEach((p,i)=>{b[i]=-p;b[i+8]=-1;b[48+i]=1;b[56+i]=p});
 return {b,d,s:1,ep:-1,rights:[0,7,56,63],chain:-1,taken:[],last:[],ply:0,quiet:0}
}
function attacked(b,k,s){
 for(let [x,y] of horse)if(b[sq(col(k)+x,row(k)+y)]===-2*s)return true;
 for(let [x,y] of dirs)for(let n=1;n<=7;n++){
   let j=sq(col(k)+x*n,row(k)+y*n);if(j<0)break;
   let p=-s*b[j];if(!p)continue;
   if(p===5||p===(x*y?3:4)||n===1&&(p===6||p===1&&x&&y===-s))return true;
   break
 }
 return false
}
function chess(b,s,ep,rights){
 let moves=[];
 for(let i=0;i<64;i++){
  let t=s*b[i];if(t<=0)continue;
  let x=col(i),y=row(i);
  function offer(j,c=j,r=-1){
   if(j<0||s*b[j]>0)return false;
   let p=b.slice();p[i]=p[c]=0;p[j]=s*t;
   if(r>=0){p[r]=0;p[(i+j)/2]=4*s}
   if(!attacked(p,t===6?j:p.indexOf(6*s),s)){
    const a={i,j,c,r};
    if(t===1&&[0,7].includes(row(j))){for(let promotion of [5,4,3,2])moves.push({...a,promotion})}
    else moves.push(a)
   }
   return !b[j]
  }
  if(t===1){
   const next=i-8*s;
   if(b[next]===0){offer(next);if(y===(s===1?6:1)&&b[i-16*s]===0)offer(i-16*s)}
   for(let dx of [-1,1]){let j=sq(x+dx,y-s);if(j>=0&&b[j]*s<0)offer(j);else if(j>=0&&j===ep)offer(j,j+8*s)}
  }else if(t===2)for(let [a,z] of horse)offer(sq(x+a,y+z));
  else {
   for(let [a,z] of (t===3?diag:t===4?axes:dirs))for(let n=1;n<=(t===6?1:7);n++)if(!offer(sq(x+a*n,y+z*n)))break;
   if(t===6&&x===4&&y===(s===1?7:0)&&!attacked(b,i,s))
    for(let dx of [-1,1]){
     let r=i+(dx>0?3:-4);
     if(!rights.includes(r)||b[r]!==4*s||b[i+dx]||b[i+dx*2]||dx<0&&b[i-3]||attacked(b,i+dx,s))continue;
     offer(i+2*dx,i+2*dx,r)
    }
  }
 }
 return moves
}
function draughts({b,s,chain,taken}){
 const captures=[],quiet=[];
 b.forEach((v,i)=>{
   if(v*s<=0||chain>=0&&chain!==i)return;
   for(let [x,y] of diag){
    let c=-1;
    for(let n=1;n<=7;n++){
     let j=sq(col(i)+x*n,row(i)+y*n);
     if(j<0||b[j]*s>0)break;
     if(b[j]){
      if(c!==-1||taken.includes(j))break;
      c=j;continue
     }
     if(c!==-1)captures.push({i,j,c});
     else if(abs(v)>1||y===-s)quiet.push({i,j,c:-1});
     if(abs(v)===1)break
    }
   }
 });
 return captures.length||chain>=0?captures:quiet
}
const moves=p=>p.d?draughts(p):chess(p.b,p.s,p.ep,p.rights);
function apply(p,{i,j,c,r,promotion}){
 const a={...p,b:p.b.slice(),last:[i,j],chain:-1,ep:-1},b=a.b,s=a.s,v=b[i];b[i]=0;
 if(p.d){
   b[j]=row(j)===(s===1?0:7)?s*2:v;
   if(c>=0){
    a.taken=[...p.taken,c];a.chain=j;
    if(draughts(a).length)return a;
    for(let k of a.taken)b[k]=0;
    a.chain=-1;a.taken=[]
   }
 }else{
   b[c]=0;b[j]=promotion?s*promotion:v;
   if(abs(v)===1&&abs(j-i)===16)a.ep=(i+j)/2;
   if(r>=0){b[r]=0;b[(i+j)/2]=4*s}
   a.rights=p.rights.filter(k=>k!==i&&k!==j&&!(abs(v)===6&&row(k)===row(i)))
 }
 a.quiet=abs(v)===1||p.taken.length||(p.d?c>=0:p.b[c])?0:p.quiet+1;
 a.s=-s;a.ply++;return a
}
function score(p){
 let sc=0;
 p.b.forEach((n,i)=>{
  if(!n||p.taken.includes(i))return;
  const center=7-abs(col(i)-3.5)-abs(row(i)-3.5),v=abs(n);
  sc+=sign(n)*((p.d?[0,100,310]:[0,100,325,330,500,925,0])[v]+(v===6?-3:v===2?7:2)*center+(v===1?(n>0?7-row(i):row(i))*4:0))
 });
 return sc
}
function recommendation(p,options){
 let best=-Infinity,choice;
 for(let move of options){
  let child=apply(p,move),replies=moves(child),value=p.s*score(child);
  if(!replies.length)value=p.d||attacked(child.b,child.b.indexOf(child.s*6),child.s)?1e6:0;
  else if(child.s===p.s)value+=150;
  else value=0.1*value+Math.min(...replies.map(m=>score(apply(child,m))*p.s));
  if(value>best){best=value;choice=move}
 }
 return choice
}
function insufficient(p){
 if(p.d)return false;
 const nonKings=p.b.map((v,i)=>[abs(v),i]).filter(([v])=>v>0&&v<6);
 if(nonKings.length<2)return nonKings.every(([v])=>v===2||v===3);
 return nonKings.every(([v])=>v===3)&&new Set(nonKings.map(([,i])=>(col(i)+row(i))%2)).size===1
}
const signature=p=>[p.b.join(','),p.rights.join(','),p.s,p.ep].join('/');
// Short tactics and real games share the same move generator. A draft contains
// a sequence of moves, never arbitrary markup or an unvalidated board.
const tasks=[
 {rows:['r.bqkb.r','pppp.ppp','..n..n..','....p..Q','..B.P...','........','PPPP.PPP','RNB.K.NR'],intro:'Ход белых. Поставь мат чёрному королю за один ход.',solved:'Мат! На f7 ферзя защищает слон с c4.'},
 {rows:['......k.','.....ppp','........','........','........','........','.....PPP','.R....K.'],intro:'Ход белых. Найди мат по последней горизонтали.',solved:'Мат! Ладья атакует короля, а его пешки закрывают выход.'},
 {rows:['.......k','........','.....K..','........','......Q.','........','........','........'],intro:'Ход белых. Поставь мат ферзём под защитой короля.',solved:'Мат! Король на f6 защищает ферзя на g7.'}
];
function position(d,puzzle,task){
 const p=initial(d);
 if(puzzle){p.b=[...tasks[task].rows.join('')].map(c=>6-'KQRBNP.pnbrqk'.indexOf(c));p.rights=task?[]:[0,7,56,63]}
 return p
}
const token=m=>((m.i*64+m.j)*8+(m.promotion||0)).toString(36).padStart(3,'0');
const complete=(pos,options,history)=>pos.chain<0&&options.length>0&&(insufficient(pos)||pos.quiet>=(pos.d?30:100)||(pos.s===1&&history.filter(t=>signature(t)===signature(pos)).length>=2));
const mate=(p,options)=>!options.length&&attacked(p.b,p.b.indexOf(6*p.s),p.s);
const fail=()=>{throw Error('Повреждённая запись партии')};
function unpack(values){
 if(!Array.isArray(values)||values.length!==6)fail();
 const [id,type,record,task,errors,hints]=values,puzzle=type==='puzzle';
 if((id!==0&&id!==1)||(!puzzle&&type!=='match')||(id===1&&puzzle)||typeof record!=='string'||record.length>4998||record.length%3||
   ![task,errors,hints].every(x=>Number.isSafeInteger(x)&&x>=0)||task>=tasks.length||(!puzzle&&task!==0))fail();
 const history=[];
 let pos=position(id===1,puzzle,task),options=moves(pos),drawn=false;
 for(let i=0;i<record.length;i+=3){
   if(drawn)fail();
   const m=options.find(m=>token(m)===record.slice(i,i+3));
   if(!m)fail();
   if(pos.s===1&&pos.chain<0)history.push({...pos,offset:i});
   pos=apply(pos,m);options=moves(pos);
   if(puzzle&&!mate(pos,options))fail();
   drawn=complete(pos,options,history)
 }
 return {pos,options,history,record,drawn,task,errors,hints,puzzle}
}
const hintIcon='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 17c0-4-4-4-4-9a7 7 0 1 1 14 0c0 5-4 5-4 9zM9 20h6m-5 2h4"/></svg>';
let guide=()=>{},snapshot=()=>[],puzzleMode=true,trainer=2;
let solvedMask=read('puzzles')&((1<<tasks.length)-1);
const retained=new Map(),cacheKey=(id,puzzle)=>puzzle?'puzzle':String(id);
function board(d,draft){
 let {pos,options,history,record,drawn,task,errors,hints,puzzle}=draft;
 let selected=pos.chain>=0&&pos.s===1?pos.chain:-1,suggest=-1,ended=drawn||!options.length,timer,grab,promoting=false;
 snapshot=()=>[d?1:0,puzzle?'puzzle':'match',record,task,errors,hints];
 stage.innerHTML='<div class="gm-board '+(d?'checkers-board-v2':'asa-chess-board')+'" role="group" aria-label="'+(d?'Доска для шашек':'Шахматная доска')+'">'+Array.from({length:64},(_,i)=>'<button type="button" data-cell="'+name(i)+'" tabindex="'+(i===(d?42:puzzle?([31,57,38][task]):52)?0:-1)+'"></button>').join('')+'</div>';
 const grid=$('board'),cells=Array.from(grid.children);
 actions.innerHTML='<button type="button" class="gm-hint">'+hintIcon+'<span>Подсказка</span></button><button type="button" class="gm-new">Новая партия</button><button type="button" class="gm-undo" aria-label="Отменить ход" title="Отменить ход">'+resetIcon+'</button>';
 const undo=$('undo'),hint=$('hint');
 const focusBoard=()=>stage.querySelector('[data-cell][tabindex="0"]')?.focus({preventScroll:true});
 $('new').onclick=()=>{select(d?1:0,false,'');focusBoard()};
 hint.onclick=()=>{
  if(ended&&puzzle){select(0,true,'',(task+1)%tasks.length);focusBoard();return}
  guide()
 };
 function draw(){
  let {b,s,last,taken}=pos;
  const king=d?-1:b.indexOf(6*s),checked=!d&&attacked(b,king,s);
  cells.forEach((btn,i)=>{
   let n=b[i],v=abs(n),a=d?'checkers-v2-piece-slot':'asa-chess-square',target=options.some(m=>m.i===selected&&m.j===i);
   btn.className=[a,(row(i)+col(i))%2?'dark':'light',selected===i?'selected':'',i===suggest?'gm-suggest':'',last.includes(i)?'last-move':'',checked&&i===king?'king-in-check':''].join(' ');
   btn.setAttribute('aria-label',name(i)+(n?' '+(n>0?'белые, ':'чёрные, ')+(d?(v===2?'дамка':'шашка'):names[v]):'')+(target?', доступный ход':''));
   btn.setAttribute('aria-pressed',String(selected===i));
   btn.toggleAttribute('data-moveable',s===1&&!ended&&options.some(m=>m.i===i));
   let html=(col(i)?'':'<span class="asa-chess-coordinate rank-coordinate">'+(8-row(i))+'</span>')+(row(i)!==7?'':'<span class="asa-chess-coordinate file-coordinate">'+name(i)[0]+'</span>');
   if(target)html+='<span class="asa-chess-'+(n?'capture-ring':'move-dot')+'"></span>';
   if(n)html+=d?'<span class="gm-piece checkers-v2-piece '+(n>0?'light':'dark')+(v===2?' king':'')+'" style="opacity:'+(taken.includes(i)?.3:1)+'"></span>':'<span class="gm-piece asa-chess-piece '+(n>0?'white':'black')+'" data-piece-type="'+pieces[v]+'"><span class="asa-chess-piece-glyph" data-fill="'+black[v]+'">'+(n>0?white[v]:black[v])+'</span></span>';
   btn.innerHTML=html
  });
  undo.disabled=!history.length;
  undo.hidden=puzzle;
  hint.disabled=promoting||(!puzzle&&ended)||(!ended&&s===-1);
  hint.querySelector('span').textContent=ended&&puzzle?'Ещё задача':'Подсказка';
  root.dataset.won=String(ended&&!drawn&&(puzzle||s===-1&&(d||checked)));
  if(puzzle){
   $('heading').textContent=ended?'Задача решена':'Задача '+(task+1)+' из '+tasks.length;
   stat(['Решено',tasks.filter((_,i)=>solvedMask&(1<<i)).length+' из '+tasks.length],['Ошибок',errors],['Подсказок',hints]);
   say(ended?tasks[task].solved:selected>=0?'Куда пойдёт '+names[abs(b[selected])]+' с '+name(selected)+'?':tasks[task].intro);
   return
  }
  const end=drawn?'Ничья':d||checked?(s===1?'Победа чёрных':'Ты победил!'):'Пат';
  $('heading').textContent=ended?end:s===1?(checked?'Шах!':'Твой ход'):'Ход чёрных';
  stat(['Ты','Белые'],['Ход',1+Math.floor(pos.ply/2)],['Последний',last.length?last.map(name).join('–'):'—']);
  if(ended)say('Сыграй ещё раз или отмени ход.');
  else if(s<0)say(d&&pos.chain>=0?'Компьютер продолжает взятие.':'Компьютер выбирает ответ…');
  else if(pos.chain>=0)say('Продолжи взятие той же шашкой.');
  else if(d&&options[0].c>=0)say('Взятие обязательно. Перепрыгни через шашку соперника.');
  else if(selected>=0)say('Выбери отмеченное поле для хода с '+name(selected)+'.');
  else say(d?'Выбери светлую шашку и ходи по диагонали.':checked?'Защити белого короля.':pos.ply?'Выбери фигуру. Точки покажут доступные ходы.':'Нажми на пешку или коня. Точки покажут доступные ходы.')
 }
 function schedule(){
  clearTimeout(timer);
  if(!asleep&&!ended&&!puzzle&&pos.s===-1)timer=setTimeout(()=>play(recommendation(pos,options)),560)
 }
 function play(m){
  const replying=pos.s<0,next=apply(pos,m),legal=moves(next);
  if(puzzle&&!mate(next,legal)){
   errors++;selected=suggest=-1;draw();focus(m.i);
   const defend=legal.find(reply=>reply.j===m.j)||legal[0];
   say(defend?'После '+name(m.i)+'–'+name(m.j)+' чёрные ответят '+name(defend.i)+'–'+name(defend.j)+'. Попробуй ещё.':'Это пат. Для мата нужен шах. Попробуй ещё.');
   return
  }
  if(pos.s===1&&pos.chain<0)history.push({...pos,offset:record.length});
  pos=next;options=legal;record+=token(m);
  drawn=complete(pos,options,history);
  ended=drawn||!options.length;
  if(ended)document.dispatchEvent(new Event('game-result'));
  if(puzzle&&ended){solvedMask|=1<<task;save('puzzles',solvedMask)}
  selected=pos.s===1?pos.chain:-1;suggest=-1;draw();schedule();
  if(!replying)focus(m.j);
  if(ended&&puzzle&&grid.contains(document.activeElement))hint.focus({preventScroll:true});
  if(ended&&!puzzle&&grid.contains(document.activeElement))$('new').focus({preventScroll:true});
  // Make the computer's reply traceable, including a forced sequence of captures.
  if(replying)animateReply(m)
 }
 function animateReply({i,j}){
   const from=cells[i],to=cells[j],piece=to.querySelector('.gm-piece');
   if(!piece?.animate||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
   const x=from.offsetLeft-to.offsetLeft,y=from.offsetTop-to.offsetTop;
   to.classList.add('gm-glide');
   const motion=piece.animate([{translate:x+'px '+y+'px'},{translate:'0px 0px'}],{duration:230,easing:'cubic-bezier(.22,.72,.18,1)'});
   motion.onfinish=motion.oncancel=()=>to.classList.remove('gm-glide')
 }
 function cancel(){promoting=false;stage.querySelector('.gm-promote')?.remove()}
 undo.onclick=()=>{
  if(promoting){cancel();draw();return}
  if(!history.length)return;
  cancel();clearTimeout(timer);const from=pos.last[0];pos=history.pop();record=record.slice(0,pos.offset);options=moves(pos);ended=drawn=false;selected=suggest=-1;draw();focus(options.find(m=>m.i===from)?.i??options[0]?.i??0)
 };
 guide=()=>{
  if(ended||pos.s===-1||promoting)return;
  let m=recommendation(pos,options);hints++;
  selected=m.i;suggest=m.j;draw();focus(m.j);say(name(m.i)+' → '+name(m.j)+'. Нажми на выделенную клетку.')
 };
 function choose(i){
  if(asleep||ended||pos.s<0||i<0||promoting)return;
  let found=options.filter(m=>m.i===selected&&m.j===i);
  if(found.length===1)return play(found[0]);
  if(found.length>1){
   promoting=true;hint.disabled=true;undo.disabled=false;
   const box=document.createElement('div');box.className='gm-promote';stage.append(box);
   for(const m of found){
    const bt=document.createElement('button');bt.textContent=white[m.promotion];bt.setAttribute('aria-label',names[m.promotion]);bt.onclick=()=>{cancel();play(m)};box.append(bt)
   }
   box.onkeydown=e=>{if(e.key==='Escape'){e.stopPropagation();cancel();draw();focus(selected)}};
   say('Выбери фигуру для превращения пешки.');box.firstChild.focus({preventScroll:true});return
  }
  suggest=-1;selected=options.some(m=>m.i===i)&&selected!==i?i:pos.chain;draw();
  if(selected<0&&!pos.d&&pos.b[i]>0&&!options.some(m=>m.i===i))say('Эта фигура пока не может ходить. Попробуй другую.')
 }
 function focus(i){if(i<0)return;cells.forEach((b,j)=>b.tabIndex=i===j?0:-1);cells[i].focus({preventScroll:true})}
 grid.onkeydown=e=>{
  let i=cells.indexOf(e.target),v={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
  if(v&&i>=0){e.preventDefault();focus(sq(col(i)+v[0],row(i)+v[1]))}
 };
 grid.onpointerdown=e=>{
   if(asleep||e.button!==0||!e.isPrimary)return;
   const b=e.target.closest('[data-moveable]');if(!b)return;
   grab={b,x:e.clientX,y:e.clientY,id:e.pointerId};b.setPointerCapture(e.pointerId)
 };
 const over=e=>cells.indexOf(document.elementFromPoint(e.clientX,e.clientY)?.closest('button'));
 grid.onpointermove=e=>{
   if(!grab||e.pointerId!==grab.id)return;
   const x=e.clientX-grab.x,y=e.clientY-grab.y,b=grab.b;
   if(!grab.active){
    if(Math.hypot(x,y)<6)return;
    grab.active=true;selected=cells.indexOf(b);suggest=-1;draw();b.classList.add('gm-moving')
   }
   b.style.setProperty('--dx',x+'px');b.style.setProperty('--dy',y+'px');
   const j=over(e);cells.forEach((el,i)=>el.classList.toggle('gm-over',i===j))
 };
 let suppress=false;
 grid.onpointerup=grid.onpointercancel=grid.onlostpointercapture=e=>{
   if(!grab||e.pointerId!==grab.id)return;
   const active=grab.active;grab=null;
   if(!active)return;
   suppress=true;setTimeout(()=>suppress=false,100);draw();
   const j=over(e);if(e.type==='pointerup'&&j!==selected)choose(j)
 };
 grid.onclick=e=>{
   if(suppress&&e.detail)return;
   let i=cells.indexOf(e.target.closest('button'));focus(i);choose(i)
 };
 pause=stop=()=>clearTimeout(timer);resume=schedule;
 draw();schedule()
}
function select(i,puzzle=i===0&&puzzleMode,record,task=0,restored){
 if(i<0||i>4||!Number.isInteger(i))return;
 const prev=snapshot();
 if(prev.length)retained.set(cacheKey(prev[0],prev[1]==='puzzle'),prev);
 const key=cacheKey(i,puzzle);
 const draft=i<2?(restored||(record===undefined&&retained.has(key)?unpack(retained.get(key)):unpack([i,puzzle?'puzzle':'match','',task,0,0]))):null;
 stop();stop=pause=resume=guide=()=>{};snapshot=()=>[];
 mode=i;root.dataset.mode=String(mode);root.dataset.won='false';
 if(i===0)puzzleMode=puzzle;
 if(i>1)trainer=i;
 tabs.forEach((t,j)=>t.setAttribute('aria-pressed',String(Math.min(i,2)===j)));
 const variants=$('variants');
 variants.hidden=i===1;
 variants.innerHTML='';
 const kinds=i===0?['Мат в 1 ход','Партия']:i===1?[]:['Шульте','Реакция','Память'];
 kinds.forEach((label,n)=>{
   const el=document.createElement('button');el.type='button';el.textContent=label;
   if(i>1)el.setAttribute('aria-label',['Таблица Шульте','Реакция','Запомни число'][n]);
   const current=i===0?(puzzle?0:1)===n:n+2===i;
   el.setAttribute('aria-pressed',String(current));
   el.onclick=()=>{if(current)return;i===0?select(0,n===0):select(n+2);variants.children[n].focus({preventScroll:true})};
   variants.append(el)
 });
 const title=['Шахматы','Русские шашки','Таблица Шульте','Скорость реакции','Запомни число'][i];
 const pitch=[puzzle?'Найди решающий ход за белых или сыграй партию с компьютером.':'Сыграй белыми против компьютера. Выбери фигуру и нажми на подсвеченную клетку.','Сыграй в русские шашки против компьютера. Взятие обязательно, бить можно и назад.','Найди числа от 1 до 25 по порядку. Секундомер запустится с первого верного нажатия.','Дождись смены цвета и нажми на поле. Попробуй улучшить своё время.','Сможешь запомнить длинное число? После каждого верного ответа добавится одна цифра.'][i];
 $('heading').textContent=title;
 actions.innerHTML='<button type="button" class="gm-reset" aria-label="Начать заново">'+resetIcon+'<span>Заново</span></button>';
 $('reset').onclick=()=>{select(mode);$('reset').focus({preventScroll:true})};
 if(i<2)board(i===1,draft);
 else{
  [schulte,reaction,memory][i-2]();
  if(i===2){
   const tip=document.createElement('button');
   tip.className='gm-hint';tip.type='button';tip.textContent='Подсказка';
   tip.onclick=()=>host.dispatchEvent(new Event('game-hint'));actions.prepend(tip)
  }
 }
 host.dispatchEvent(new CustomEvent('game-change',{bubbles:true,detail:{mode:i,title,pitch,action:['Подсказка','Подсказка','Подсветить число','Начать тест','Запомнить число'][i],extra:i<2?'Новая партия':'Начать заново'}}))
}
tabs.forEach((button,i)=>button.onclick=()=>{if(Math.min(mode,2)!==i)select(i===2?trainer:i)});
host.getDraft=()=>snapshot();
host.setDraft=values=>{
 const safe=unpack(values);
 select(values[0],safe.puzzle,undefined,safe.task,safe)
};
let off=host.hidden,inView=true;
function sync(){
 const next=off||!inView||document.hidden;
 if(next===asleep)return;
 asleep=next;if(asleep)pause();else resume()
}
host.addEventListener('game-hint',()=>{
 if(mode<=1)guide();
 else if(mode===2){
   const next=[...$('table').children].filter(x=>!x.classList.contains('gm-taken')).sort((a,b)=>+a.textContent-b.textContent)[0];
   if(next&&!matchMedia('(prefers-reduced-motion: reduce)').matches)next.animate([{background:'#f2a51a'},{background:'#f2a51a'},{background:'#f3f6f8'}],{duration:1000});else if(next)next.focus({preventScroll:true});else select(2)
 }
 else if(mode===3)$('pad').click();
 else if(!stage.querySelector('form'))$('confirm')?.click();else stage.querySelector('input')?.focus({preventScroll:true})
});
host.addEventListener('game-select',e=>select(e.detail));
host.addEventListener('game-reset',()=>select(mode,false,''));
host.addEventListener('demo-hide',()=>{off=true;sync()});
host.addEventListener('demo-show',()=>{off=false;sync()});
document.addEventListener('visibilitychange',sync);
if('IntersectionObserver' in window){
 new IntersectionObserver(([entry])=>{inView=entry.isIntersecting;sync()}).observe(stage)
}
select(0);sync()
})();

};
