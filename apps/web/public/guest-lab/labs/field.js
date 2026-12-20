window.asaModules["field"]=function(){
document.getElementById("demo-robot").innerHTML="<div class=\"tt-sub\" id=\"tt-field\">\n  <div class=\"tt-board\">\n    <div class=\"tt-row\">\n      <svg class=\"ico\" aria-hidden=\"true\"><use href=\"#i-field\"/></svg>\n      <strong>Полигон TT</strong>\n      <span class=\"tt-right\" aria-label=\"Прогноз до старта, затем пройденный путь и время\"></span>\n      <button id=\"tt-rate\" title=\"Скорость воспроизведения\" aria-label=\"Изменить скорость воспроизведения\">×1</button>\n    </div>\n    <div class=\"tt-deck\">\n      <div class=\"tt-settings\">\n        <button id=\"tt-block\" role=\"switch\" aria-checked=\"true\"><i></i>Конус</button>\n        <button id=\"tt-sensor\" role=\"switch\" aria-checked=\"true\" title=\"Тормозить перед препятствием\"><i></i>Датчик</button><select id=\"tt-limit\" aria-label=\"Торможение перед конусом\" title=\"Расстояние до конуса при торможении\"><option value=\"5\">5 см</option><option value=\"10\">10 см</option><option value=\"15\">15 см</option><option value=\"20\">20 см</option><option value=\"25\">25 см</option><option value=\"30\">30 см</option><option value=\"35\">35 см</option><option value=\"40\">40 см</option><option value=\"45\">45 см</option><option value=\"50\">50 см</option><option value=\"55\">55 см</option><option value=\"60\">60 см</option><option value=\"65\">65 см</option><option value=\"70\">70 см</option></select>\n        <button id=\"tt-size\" title=\"Изменить диаметр в 3D-редакторе\" data-launch=\"cad\" data-object=\"wheel\"><svg viewBox=\"0 0 24 24\" class=\"ico\" aria-hidden=\"true\"><circle cx=\"12\" cy=\"12\" r=\"9\"/><circle cx=\"12\" cy=\"12\" r=\"5\"/><path d=\"M12 7v3m0 4v3m-5-5h3m4 0h3\"/></svg><span>65 мм</span></button>\n      </div>\n      <div class=\"tt-viewport\">\n      <div class=\"tt-map\">\n        <svg viewBox=\"0 0 760 320\" aria-label=\"Маршрут от робота слева до клетчатого финиша справа\" role=\"group\">\n          <defs>\n            <pattern id=\"tt-fine\" patternUnits=\"userSpaceOnUse\" x=\"8\" y=\"10\" width=\"24\" height=\"19\"><path d=\"M24 0H0V19\" fill=\"none\" stroke=\"#d1e6f0\" stroke-width=\"1.2\"/></pattern>\n            <pattern id=\"tt-grid\" patternUnits=\"userSpaceOnUse\" x=\"80\" y=\"67\" width=\"120\" height=\"95\"><path d=\"M120 0H0V95\" fill=\"none\" stroke=\"#a9d2e4\" stroke-width=\"1.45\"/></pattern>\n            <pattern id=\"tt-flag\" patternUnits=\"userSpaceOnUse\" x=\"644\" y=\"57\" width=\"24\" height=\"19.33\"><path d=\"M0 0h12v9.67H0zM12 9.67h12v9.67H12z\" fill=\"#0B3558\"/></pattern>\n            <linearGradient id=\"tt-table\" x2=\".1\" y2=\"1\"><stop stop-color=\"#fff\"/><stop offset=\"1\" stop-color=\"#f5fbff\"/></linearGradient>\n            <linearGradient id=\"tt-cone\"><stop stop-color=\"#c85804\"/><stop offset=\".24\" stop-color=\"#ff9f0c\"/><stop offset=\".56\" stop-color=\"#ffbb46\"/><stop offset=\"1\" stop-color=\"#d87000\"/></linearGradient>\n            <linearGradient id=\"tt-signal\"><stop stop-color=\"#0AA4C8\" stop-opacity=\".42\"/><stop offset=\"1\" stop-color=\"#0AA4C8\" stop-opacity=\".02\"/></linearGradient>\n            <radialGradient id=\"tt-shade\"><stop stop-color=\"#0b3558\" stop-opacity=\".58\"/><stop offset=\".68\" stop-color=\"#0b3558\" stop-opacity=\".28\"/><stop offset=\"1\" stop-color=\"#0b3558\" stop-opacity=\"0\"/></radialGradient>\n            <image id=\"tt-plan\" href=\"ttplan.png\" width=\"228\" height=\"172\"/>\n            <clipPath id=\"tt-deck-clip\"><path d=\"M0 0H91V32H171V0H228V172H171V140H91V172H0Z\"/></clipPath>\n            <clipPath id=\"tt-tyre-clip\"><rect x=\"91\" y=\"0\" width=\"80\" height=\"32\"/><rect x=\"91\" y=\"140\" width=\"80\" height=\"32\"/></clipPath>\n            <clipPath id=\"tt-clip\"><rect x=\"18\" y=\"23\" width=\"724\" height=\"280\" rx=\"17\"/></clipPath>\n          </defs>\n          <rect x=\"18\" y=\"32\" width=\"724\" height=\"280\" rx=\"17\" fill=\"#82adc4\"/>\n          <rect x=\"18\" y=\"30\" width=\"724\" height=\"280\" rx=\"17\" fill=\"#c1d9e7\"/>\n          <rect x=\"18\" y=\"23\" width=\"724\" height=\"280\" rx=\"17\" fill=\"url(#tt-table)\"/>\n          <g clip-path=\"url(#tt-clip)\">\n            <rect x=\"18\" y=\"23\" width=\"724\" height=\"280\" fill=\"url(#tt-fine)\"/>\n            <rect x=\"18\" y=\"23\" width=\"724\" height=\"280\" fill=\"url(#tt-grid)\"/>\n            <path d=\"M20 65V23h46m628 0h46v42m0 196v42h-46m-628 0H20v-42\" stroke=\"#0877b3\" stroke-width=\"11\" fill=\"none\"/>\n            <path d=\"M80 27v5m120-5v5m120-5v5m120-5v5m120-5v5m120-5v5M80 298v-5m120 5v-5m120 5v-5m120 5v-5m120 5v-5m120 5v-5\" stroke=\"#72a9c8\" stroke-width=\"3\"/>\n            <ellipse cx=\"80\" cy=\"257\" rx=\"36\" ry=\"28.5\" fill=\"#dff3fd\" stroke=\"#0787b2\" stroke-width=\"2\"/>\n            <rect x=\"644\" y=\"57\" width=\"72\" height=\"58\" fill=\"white\" rx=\"5\" stroke=\"#0b3558\" stroke-width=\"2\"/>\n            <rect x=\"644\" y=\"57\" width=\"72\" height=\"58\" fill=\"url(#tt-flag)\" rx=\"5\"/>\n            <path id=\"tt-ghost\" fill=\"none\" stroke=\"#869bae\" opacity=\".66\" stroke-width=\"4\" stroke-linecap=\"round\" stroke-dasharray=\"2 9\"/>\n            <path id=\"dpath\" fill=\"none\" stroke=\"#0877b3\" stroke-width=\"4\" stroke-dasharray=\"8 10\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/>\n            <g id=\"tt-arrows\" stroke=\"#0877b3\" stroke-width=\"5\" fill=\"none\" stroke-linejoin=\"round\" stroke-linecap=\"round\"></g>\n            <path id=\"tt-trail\" fill=\"none\" stroke=\"#0aa4c8\" stroke-width=\"5\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/>\n            <g id=\"tt-beam\"><path d=\"M0 -6L105 -32Q127 0 105 32L0 6Z\" fill=\"url(#tt-signal)\"/><path d=\"M38 -14Q45 0 38 14M53 -20Q64 0 53 20\" stroke=\"#0aa4c8\" opacity=\".7\" fill=\"none\" stroke-width=\"2.5\" stroke-linecap=\"round\"/></g>\n            <g id=\"tt-obstacle\" transform=\"translate(380 171.5)\">\n              <ellipse rx=\"68\" ry=\"54\" fill=\"#f2a51a\" opacity=\".08\"/>\n              <ellipse rx=\"68\" ry=\"54\" fill=\"none\" stroke=\"#e69b20\" stroke-dasharray=\"4 6\" stroke-width=\"1.6\"/>\n              <ellipse cx=\"6\" cy=\"2\" rx=\"59\" ry=\"40\" fill=\"url(#tt-shade)\"/>\n              <ellipse rx=\"38\" ry=\"30\" fill=\"#9c4a0a\"/>\n              <ellipse cy=\"-5\" rx=\"38\" ry=\"30\" fill=\"#ef8f18\" stroke=\"#ffbd52\" stroke-width=\"2\"/>\n              <path d=\"M-32 -5a32 25.3 0 0 0 64 0l-18 -51h-28Z\" fill=\"url(#tt-cone)\"/>\n              <path d=\"M-23 -30a23 18 0 0 0 46 0l-5 -14a18 14 0 0 1 -36 0Z\" fill=\"#fff\"/>\n              <ellipse cy=\"-56\" rx=\"14\" ry=\"11\" fill=\"#ffcc72\"/>\n              <ellipse cy=\"-56\" rx=\"7\" ry=\"5.5\" fill=\"#b85501\"/>\n            </g>\n            <g id=\"tt-bot\">\n              <ellipse cx=\"1\" cy=\"2\" rx=\"53\" ry=\"36\" fill=\"url(#tt-shade)\"/>\n              <g id=\"tt-fallback\" transform=\"scale(.36842) translate(-114 -86)\">\n                <use href=\"#tt-plan\" clip-path=\"url(#tt-deck-clip)\"/>\n                <g id=\"tt-tyres\"><use href=\"#tt-plan\" clip-path=\"url(#tt-tyre-clip)\"/></g>\n              </g>\n            </g>\n          </g>\n          <rect x=\"18\" y=\"23\" width=\"724\" height=\"280\" rx=\"17\" stroke=\"#83b5d2\" stroke-width=\"1.5\" fill=\"none\"/>\n          <g id=\"bend\" role=\"slider\" aria-valuemin=\"20\" aria-valuemax=\"230\" tabindex=\"0\" aria-label=\"Точка маршрута. Перемещай стрелками\" transform=\"translate(531.2 257)\">\n            <circle r=\"2\" fill=\"transparent\" stroke=\"transparent\" stroke-width=\"44\" vector-effect=\"non-scaling-stroke\"/>\n            <circle r=\"27\" fill=\"#f2a51a\" opacity=\".22\"/>\n            <circle r=\"18\" fill=\"#f2a51a\" stroke=\"white\" stroke-width=\"3\"/>\n            <path d=\"M-9 0H9m-3 -3 3 3-3 3m-12 0-3-3 3-3M0 -9V9m-3 -3 3 3 3-3m0-12-3-3-3 3\" stroke=\"#0b3558\" stroke-width=\"2.2\" fill=\"none\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/>\n          </g>\n        </svg>\n        <canvas id=\"tt-volume\" width=\"268\" height=\"268\" aria-hidden=\"true\"></canvas>\n      </div>\n      </div>\n      <div class=\"tt-map-hint\"><span id=\"tt-guide\">Перетащи жёлтую точку</span><span id=\"tt-sonar\"></span></div>\n      <div class=\"tt-result\" hidden>\n        <output id=\"tt-compare\" aria-live=\"polite\"></output>\n        <div><button id=\"tt-save\">Сохранить маршрут</button><button data-launch=\"cad\" data-object=\"wheel\">Испытать другие колёса</button></div>\n      </div>\n    </div>\n    <div class=\"tt-run\">\n      <button class=\"start\" id=\"tt-start\">Запустить</button>\n      <button id=\"tt-reset\" aria-label=\"Вернуть робота на старт\" title=\"Вернуть на старт\"><svg class=\"ico\"><use href=\"#i-reset\"/></svg><span>Сброс</span></button>\n      <output id=\"tt-status\">Цель — финиш</output>\n      <button class=\"tt-alter\"><svg class=\"ico\"><use href=\"#i-code\"/></svg>Код</button>\n    </div>\n  </div>\n</div>\n<div class=\"tt-sub\" id=\"tt-source\" hidden>\n  <div class=\"tt-editor\">\n    <div class=\"tt-editorHead\"><button id=\"tt-codeBack\">← Поле</button><span>route.py</span><button id=\"tt-original\">Исходный код</button></div>\n    <small>Введи команды по одной на строку. drive(50) — вперёд на 50 см, left(30) и right(30) — поворот в градусах.</small>\n    <textarea id=\"tt-program\" maxlength=\"3000\" autocorrect=\"off\" spellcheck=\"false\" aria-label=\"Программа движения робота TT\"></textarea>\n    <div class=\"tt-run\"><button class=\"start\" id=\"tt-test\"><svg class=\"ico\"><use href=\"#i-play\"/></svg>На полигон</button><output id=\"tt-error\" aria-live=\"polite\">Проверь маршрут на поле.</output></div>\n  </div>\n</div>\n";
 const style=document.createElement('style');style.textContent="#demo-robot{container:robot / inline-size;background:white}\n.tt-sub{height:100%;min-height:0}\n.tt-sub .tt-board{display:grid;grid-template-rows:auto minmax(0,1fr) auto;height:100%;min-height:0}\n.tt-row,.tt-run,.tt-editorHead,.tt-settings,.tt-map-hint{display:flex;align-items:center;gap:10px}\n.tt-row,.tt-run,.tt-editor{background:white}\n.tt-row{padding:6px 16px;border-bottom:1px solid #d8e0ea;font-size:1rem}\n.tt-row .ico,.tt-run .ico,.tt-settings .ico{width:19px;height:19px;color:var(--blue)}\n.tt-row .tt-right{margin-left:auto;font:400 .94rem var(--mono);font-variant-numeric:tabular-nums;color:var(--ink)}\n.tt-run{padding:9px 16px;border-top:1px solid #d8e0ea}\n.tt-row button,.tt-run button,.tt-editorHead button{min-height:44px;min-width:44px;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:0 13px;border-radius:10px;font-size:.9rem;background:#edf7fc;font-weight:700;color:var(--blue);white-space:nowrap}\n\n.tt-row button:hover,.tt-run button:hover,.tt-editorHead button:hover{background:#c5dfef}\n.tt-run button.start{background:var(--blue);color:white;min-width:117px}.tt-run .start .ico{color:white}.tt-run button.start:hover{background:#085f94}\n#tt-rate{width:58px;font-variant-numeric:tabular-nums;padding-inline:0}\n.tt-run output{font-size:.875rem;line-height:1.34;color:var(--ink);margin-inline:auto;text-align:center}\n.tt-deck{background:linear-gradient(#fbfdff,#edf7fc);display:flex;flex-flow:column;min-height:0}\n.tt-settings,.tt-map-hint{padding:4px 16px 0;gap:16px;font-size:.875rem;line-height:1.32}\n.tt-settings button{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:44px;font-weight:600;letter-spacing:-.02em;white-space:nowrap}\n.tt-settings button:hover{color:var(--blue)}\n.tt-settings i{width:30px;height:18px;border-radius:18px;background:#9db2c0;display:block;position:relative;transition:background .2s}\n.tt-settings i:after{content:'';position:absolute;left:3px;top:3px;width:12px;height:12px;border-radius:50%;background:white;box-shadow:0 1px 3px #0b355833;transition:transform .2s}\n.tt-settings [aria-checked=true] i{background:var(--blue)}\n.tt-settings [aria-checked=true] i:after{transform:translateX(12px)}\n#tt-size{margin-left:auto;color:var(--blue);font-variant-numeric:tabular-nums}\n#tt-size:hover span{text-decoration:underline}\n.tt-viewport{flex:1;display:flex;justify-content:center;align-items:center;container-type:size;min-height:0;padding:0 4px}\n.tt-board .tt-map{position:relative;aspect-ratio:760/320;width:min(100%,237.5cqh);padding:0;margin:0}\n.tt-board .tt-map>svg{display:block;width:100%;height:auto;overflow:visible}\n.tt-map:not(.tt-manual)>svg{cursor:crosshair}\n#bend{cursor:grab;touch-action:none;outline-offset:1px}\n#bend:hover circle:nth-child(3),#bend:focus-visible circle:nth-child(3){stroke:var(--blue)}\n#bend:active{cursor:grabbing}\n#tt-volume{pointer-events:none;position:absolute;width:17.631579%;aspect-ratio:1;transform:translate(-50%,-50%)}\n.tt-map-hint{justify-content:space-between;gap:6px;color:#38617e;font-size:.86rem;padding:5px 18px 11px}\n#tt-sonar{font-variant-numeric:tabular-nums;white-space:nowrap;text-align:right}\n#tt-guide[data-alert=true],#tt-status[data-alert=true],#tt-error[data-alert=true]{color:#a83b12}\n.tt-editor{display:flex;flex-flow:column;padding:18px;gap:12px;height:100%}\n.tt-editorHead{justify-content:space-between;font:400 .95rem var(--mono)}\n.tt-editorHead button{font-family:var(--display)}\n.tt-editor small{font-size:.92rem;line-height:1.45}\n.tt-editor textarea{flex:1;min-height:80px;padding:14px 19px;color:#2456d6;border-radius:12px;border:1px solid #d8e0ea;background:#f4f6fa;font:400 1rem/1.5 var(--mono);resize:none;tab-size:2;outline-offset:-2px}\n.tt-editor .tt-run{padding:0;border:none}\n.tt-editor .tt-run output{text-align:left;margin-right:0}\n@supports not (width:1cqh){.tt-board .tt-map{width:100%}}\n#top .dock:not(.maxed) #demo-robot{height:clamp(426px,36vw,536px)}\n@media(max-width:700px){#top.editing .dock:not(.maxed) #demo-robot{height:clamp(382px,95vw,456px)}}\n@container robot (max-width:610px){\n .tt-row,.tt-run{padding:5px 12px;gap:8px}\n .tt-row .tt-right{font-size:.83rem}\n .tt-settings,.tt-map-hint{padding-inline:12px;font-size:.81rem;gap:12px}\n .tt-run output{font-size:.81rem}\n .tt-run button{padding-inline:11px}\n .tt-editor{padding:12px}\n .tt-map-hint{gap:5px}\n #tt-reset span{display:none}\n #bend circle:nth-child(2){r:33px}\n #bend circle:nth-child(3){r:24px}\n #bend path{transform:scale(1.35)}\n}\n@container robot (max-width:465px){\n .tt-row{font-size:.89rem}\n .tt-row .ico{display:none}\n .tt-settings{gap:9px;padding:3px 9px 0}\n .tt-settings button{gap:5px}\n .tt-map-hint{padding:3px 11px 9px;gap:2px}\n .tt-map-hint #tt-guide{max-width:56%}\n .tt-run{flex-wrap:wrap;justify-content:center;gap:5px;padding:6px 10px}\n .tt-run output{order:-1;flex-basis:100%;min-height:18px}\n .tt-run button.start{flex:1}\n #tt-reset span{display:inline}\n .tt-editor .tt-run output{margin:0;min-height:35px}\n .tt-editor .tt-run button{height:44px}\n .tt-editor{gap:9px}\n .tt-editor small{font-size:.85rem}\n .tt-editorHead{gap:4px;font-size:.81rem}\n .tt-editorHead button{padding-inline:8px;font-size:.8rem}\n .tt-viewport{padding-inline:0}\n #bend circle:nth-child(2){r:38px}\n #bend circle:nth-child(3){r:28px;stroke-width:4}\n #bend path{transform:scale(1.6)}\n}\n@container robot (max-width:355px){\n .tt-settings,.tt-row,.tt-run,.tt-editor,.tt-map-hint{padding-inline:8px}\n .tt-row,.tt-run,.tt-settings{gap:5px}\n .tt-row strong,.tt-map-hint{font-size:.78rem}\n .tt-row .tt-right{font-size:.78rem}\n .tt-settings button{font-size:.76rem;gap:4px}\n .tt-settings i{width:25px;height:16px}\n .tt-settings i:after{width:10px;height:10px}\n .tt-settings [aria-checked=true] i:after{transform:translateX(9px)}\n .tt-run button{font-size:.85rem;padding-inline:9px}\n #tt-rate{width:46px;font-size:.82rem}\n #tt-size svg{display:none}\n .tt-editorHead span{display:none}\n}\n@container robot (max-width:292px){\n #tt-reset span{display:none}\n .tt-settings button{font-size:.7rem}\n .tt-row strong{font-size:.72rem}\n .tt-row .tt-right{font-size:.71rem}\n}\n#tt-limit{min-height:44px;min-width:44px;font:600 14px/1 var(--display);color:var(--blue);background-color:white;border:1px solid #c5dfef;border-radius:9px;padding:7px 5px;cursor:pointer}\n#tt-limit:disabled{opacity:.5;cursor:default}\n@container robot (max-width:485px){\n.tt-settings{gap:6px;display:grid;grid-template-columns:auto auto auto auto;justify-content:space-between}\n.tt-settings button{font-size:12px;letter-spacing:-.04em}\n#tt-limit{font-size:12px;padding-left:4px;padding-right:19px!important;background-position:calc(100% - 11px) 52%,calc(100% - 6px) 52%!important}\n#tt-size .ico{display:none}\n}\n@container robot (max-width:357px){\n .tt-settings{gap:4px;padding-inline:6px}\n .tt-settings i{width:21px;height:14px}\n .tt-settings i:after{top:2px;left:2px}\n .tt-settings [aria-checked=true] i:after{transform:translateX(7px)}\n #tt-size{min-width:44px}\n #tt-reset span{display:none}\n}\n.tt-result{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 10px;background:white;border-top:1px solid #cddfe9;padding:6px 15px}\n.tt-result output{font:650 .92rem/1.3 var(--display);color:#0b3558;font-variant-numeric:tabular-nums}\n.tt-result>div{display:flex;gap:6px}\n.tt-result button{min-height:44px;line-height:1.2;font-size:.86rem;font-weight:700;letter-spacing:-.016em;padding:4px 11px;border-radius:10px;background:#edf7fc;color:#0877b3}\n.tt-result button:hover{background:#d5edf9}\n#tt-save{color:#fff;background:var(--blue)}\n#tt-save:hover{background:#085f94}\n@container robot (max-width:690px){\n .tt-result{gap:4px;padding:6px 10px;justify-content:center}\n .tt-result output{font-size:.83rem}\n .tt-result>div{justify-content:center;flex:1 1 100%}\n .tt-result button{font-size:.83rem;flex:1;padding:3px 8px}\n}\n@container robot (max-width:465px){\n .tt-result>div{display:grid;grid-template-columns:1fr 1.12fr}\n .tt-result button{padding-inline:6px}\n .tt-result{padding:5px 8px}\n .tt-map-hint #tt-guide{max-width:53%}\n .tt-run:has(#tt-start){padding-block:5px}\n .tt-run:has(#tt-start) output{line-height:1.2}\n}\n@media(max-height:680px){\n #top.editing .dock:not(.maxed) #demo-robot{height:clamp(370px,63dvh,422px)}\n .dock.maxed #demo-robot{min-height:385px}\n}\n";document.head.append(style);
 (()=>{
'use strict';
const host=document.querySelector('#demo-robot'),q=s=>host.querySelector(s),bend=q('#bend'),play=q('#tt-start'),status=q('#tt-status'),program=q('#tt-program'),error=q('#tt-error'),guide=q('#tt-guide'),sonar=q('#tt-sonar');
const RAD=Math.PI/180,clamp=(v,l,h)=>Math.max(l,Math.min(h,v)),round=v=>Math.round(v*1000)/1000,point=(x,y)=>[80+2.4*x,257-1.9*y];
const travel=(d,t)=>Math.round(d)+' см · '+t.toFixed(1).replace('.',',')+' с',goal={x:250,y:90};
const wheelSize=()=>clamp(Number(window.asaWheel)||65,45,90);
const threshold=()=>clamp(Math.round((Number(window.asaBrake)||25)/5)*5,5,70);
let brakeDistance=threshold();
let wheel=wheelSize(),waypoint=[188,0],block=true,sensor=true,speed=1,manual=false,custom='',plan,elapsed=0,state='idle',raf=0,last=0;
let travelled='',previous='',dragId=null,pose={x:0,y:0,a:0,d:0},renderKey='',paintModel;
const vehicle=q('#tt-volume'),result=q('.tt-result'),hint=q('.tt-map-hint'),map=q('.tt-map');
const bot=q('#tt-bot'),beam=q('#tt-beam'),trail=q('#tt-trail'),progress=q('.tt-right');
let lastFinish=null,frameReadout=-1,lookedForModel=false,dirty=false;
let inView=true,resumeOnReturn=false;
function showFinish(){
 // Compare only consecutive finishes with the same geometry and obstacle settings.
 // Wheel diameter is the experiment variable. Playback speed never changes simulation time.
 const key=JSON.stringify([plan.parts.map(p=>[p.len,p.rot]),block,sensor,brakeDistance]);
 let text='Ø '+wheel+' мм · '+travel(plan.d,elapsed);
 if(lastFinish?.key===key){
  const diff=Math.round(elapsed*10)-Math.round(lastFinish.time*10);
  const delta=diff===0?'время совпало':'на '+(Math.abs(diff)/10).toFixed(1).replace('.',',')+' с '+(diff<0?'быстрее':'медленнее');
  text='Ø '+lastFinish.wheel+' → '+wheel+' мм · '+delta
 }
 lastFinish={key,time:elapsed,wheel,block,sensor,brakeDistance};
 q('#tt-compare').textContent=text;hint.hidden=true;result.hidden=false
}
q('#tt-save').onclick=()=>document.querySelector('#save').click();

// Orthographic scene shared with the floor grid. The local x axis points towards the sensor.
function makeVehicle(parts){
 const gl=vehicle.getContext('webgl',{alpha:true,depth:true,antialias:true,preserveDrawingBuffer:true});
 if(!gl)throw Error('WebGL');
 const p=gl.createProgram();
 function attach(type,source){
  const sh=gl.createShader(type);gl.shaderSource(sh,source);gl.compileShader(sh);
  if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(sh));
  gl.attachShader(p,sh)
 }
 attach(gl.VERTEX_SHADER,`
 attribute vec3 pos,n,col;
 uniform mat3 camera;
 uniform vec4 wheel;
 varying vec3 color;
 void main(){
   vec3 v=pos;vec3 normal=n;
   if(wheel.z>0.){
     mat2 spin=mat2(wheel.x,-wheel.y,wheel.y,wheel.x);
     v.xz=spin*((v.xz-vec2(14.5,32.5))*wheel.z)+vec2(14.5,32.5);
     normal.xz=spin*normal.xz;
   }
   v.z+=wheel.w;
   vec3 view=camera*v;
   gl_Position=vec4(view.x*.00615,(view.y-29.)*.00615,-view.z*.005,1.);
   vec3 nn=camera*normal;
   float lum=clamp(dot(nn,vec3(-.51,.60,.54)),0.,1.);
   color=(col*(.73+.38*lum+.04*normal.z)+vec3(6.,10.,13.)*pow(1.-max(0.,nn.z),3.))/255.;
  }`);
 attach(gl.FRAGMENT_SHADER,'precision mediump float; varying vec3 color; void main(){gl_FragColor=vec4(color,1.);}');
 gl.linkProgram(p);
 if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p));
 const upload=(data,type=gl.ARRAY_BUFFER)=>{let b=gl.createBuffer();gl.bindBuffer(type,b);gl.bufferData(type,data,gl.STATIC_DRAW);return b};
 const meshes=parts.map(m=>({buffers:[upload(m.ps),upload(m.ns),upload(m.c)],index:upload(m.idx,gl.ELEMENT_ARRAY_BUFFER),count:m.cnt,wheel:/^wheel(Left|Right)$/.test(m.name)}));
 const at=['pos','n','col'].map(k=>gl.getAttribLocation(p,k)),orient=gl.getUniformLocation(p,'camera'),tyre=gl.getUniformLocation(p,'wheel');
 gl.viewport(0,0,vehicle.width,vehicle.height);gl.clearColor(0,0,0,0);gl.enable(gl.DEPTH_TEST);gl.useProgram(p);
 const sy=1.9/2.4,cy=Math.sqrt(1-sy*sy);
 return (angle,roll,size)=>{
  const s=Math.sin(angle),c=Math.cos(angle);
  gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
  gl.uniformMatrix3fv(orient,false,[c,s*sy,-s*cy,-s,c*sy,-c*cy,0,cy,sy]);
  for(const m of meshes){
   at.forEach((loc,i)=>{gl.bindBuffer(gl.ARRAY_BUFFER,m.buffers[i]);gl.enableVertexAttribArray(loc);gl.vertexAttribPointer(loc,3,gl.FLOAT,false,0,0)});
   gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,m.index);
   gl.uniform4f(tyre,Math.cos(roll),Math.sin(roll),m.wheel?size/65:0,(size-65)/2);
   gl.drawElements(gl.TRIANGLES,m.count,gl.UNSIGNED_SHORT,0)
  }
 }
}
// The packaged overhead view needs no extra GLB, WebGL context or CPU rasterizer.
function paintCar(){
 if(host.hidden)return;
 const {x,y,a,d}=pose,[px,py]=point(x,y);
 const transform='translate('+px+' '+py+') scale(1 .79167) rotate('+(-a)+')';
 bot.setAttribute('transform',transform);
 beam.setAttribute('transform',transform+' translate(36 0)');
 if(paintModel===false||(!paintModel&&lookedForModel))return;
 try{
  if(!paintModel){
   lookedForModel=true;
   if(document.hidden||host.clientWidth<610||window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return;
   const parts=window.asaTTParts?.();
   if(!parts?.length){window.loadTT?.('track');return}
   paintModel=makeVehicle(parts)
  }
  vehicle.style.left=px/7.6+'%';vehicle.style.top=(py-12)/3.2+'%';
  const key=[a,Math.round(d*.5),wheel].join('/');
  if(key===renderKey)return;
  paintModel(a*RAD,d*20/wheel,wheel);q('#tt-fallback').setAttribute('visibility','hidden');renderKey=key
 }catch{paintModel=false;vehicle.hidden=true;q('#tt-fallback').removeAttribute('visibility')}
}
vehicle.addEventListener('webglcontextlost',()=>{paintModel=false;vehicle.hidden=true;q('#tt-fallback').removeAttribute('visibility')});
document.addEventListener('tt-model-ready',()=>{lookedForModel=false;if(!host.hidden&&state!=='playing')paintCar()});
function generated(){
 const [x,y]=waypoint,ang=Math.atan2(y,x)/RAD,ang2=Math.atan2(90-y,250-x)/RAD;
 const turn=v=>Math.abs(v)<.0005?'':(v>0?'left':'right')+'('+round(Math.abs(v))+')';
 return [turn(ang),'drive('+round(Math.hypot(x,y))+')',turn(ang2-ang),'drive('+round(Math.hypot(250-x,90-y))+')'].filter(Boolean).join('\n')
}
// Intersect a swept robot disc with the cone and board boundary, independent of playback frame rate.
function intercept(x,y,a){
 const dx=125-x,dy=45-y,ux=Math.cos(a*RAD),uy=Math.sin(a*RAD),along=dx*ux+dy*uy,side=dx*uy-dy*ux;
 let wall=Math.min(ux>0?(264-x)/ux:ux<0?(-14-x)/ux:Infinity,uy>0?(109-y)/uy:uy<0?(-14-y)/uy:Infinity);
 const touch=28;
 if(block&&along>0&&Math.abs(side)<touch){
  const dist=Math.max(0,along-Math.sqrt(touch*touch-side*side));
  if(dist<wall)return {type:'cone',dist}
 }
 return {type:'edge',dist:Math.max(0,wall)}
}
function compile(){
 let x=0,y=0,a=0,d=0,time=0,path='M80 257',parts=[],hazard=null;
 const lines=program.value.split('\n');
 for(let i=0;i<lines.length;i++){
  const source=lines[i].split('#')[0].trim();if(!source)continue;
  const match=/^(drive|left|right)\s*\(\s*(\d{1,3}(?:\.\d{1,3})?)\s*\)$/.exec(source);
  if(!match||+match[2]<=0||+match[2]>360||parts.length>=30)return {error:'Строка '+(i+1)+'. До 30 команд, аргумент больше 0 и не больше 360.'};
  const amount=+match[2],len=match[1]==='drive'?amount:0,rot=len?0:(match[1]==='left'?amount:-amount),dt=len?len/(48*wheel/65):Math.max(.035,amount/170);
  const dx=len*Math.cos(a*RAD),dy=len*Math.sin(a*RAD);
  if(!hazard&&len){
   const hit=intercept(x,y,a),stopAt=Math.max(0,hit.dist-(sensor?(hit.type==='cone'?brakeDistance:5):0));
   if(stopAt<len)hazard={time:time+dt*stopAt/len,type:hit.type}
  }
  parts.push({x,y,a,d,time,dt,len,rot,dx,dy,path});
  x+=dx;y+=dy;a+=rot;d+=len;time+=dt;
  if(len)path+='L'+point(x,y).join(' ')
 }
 if(!parts.length)return {error:'Введи хотя бы одну команду.'};
 return {parts,x,y,a,d,time,path,hazard,remaining:Math.hypot(goal.x-x,goal.y-y)}
}
function stop(){
 resumeOnReturn=false;cancelAnimationFrame(raf);raf=0;
 if(state==='playing'){state='paused';play.textContent='Продолжить';status.textContent='Пауза'}
}
function alert(el,text,warn=false){el.textContent=text;el.dataset.alert=String(warn)}
function draw(t){
 let part=plan.parts[0];
 for(const item of plan.parts){if(item.time>t)break;part=item}
 const f=clamp((t-part.time)/part.dt,0,1);
 pose={x:part.x+part.dx*f,y:part.y+part.dy*f,a:part.a+part.rot*f,d:part.d+part.len*f};
 travelled=part.path+(part.len?'L'+point(pose.x,pose.y).join(' '):'');
 trail.setAttribute('d',travelled);paintCar();
 const tenth=Math.round(t*10);
 if(frameReadout===tenth&&t<(plan.hazard?.time??plan.time))return;
 frameReadout=tenth;
 const hit=intercept(pose.x,pose.y,pose.a);
 sonar.textContent=sensor?(hit.type==='cone'?'До конуса ':'До края ')+Math.round(hit.dist)+' см':'Датчик выключен';
 if(t>0||state==='playing')progress.textContent=travel(pose.d,t)
}
function plot(){
 dirty=false;stop();elapsed=0;frameReadout=-1;state='idle';result.hidden=true;hint.hidden=false;play.textContent='Запустить';plan=compile();
 const [x,y]=point(...waypoint);
 bend.setAttribute('transform','translate('+x+' '+y+')');
 bend.setAttribute('aria-valuenow',waypoint[0]);bend.setAttribute('aria-valuetext',waypoint[0]+' на '+waypoint[1]+' см');q('.tt-map').classList.toggle('tt-manual',manual);
 bend.style.display=manual?'none':'';
 q('#tt-obstacle').style.display=block?'':'none';q('#tt-beam').style.display=sensor?'':'none';
 q('#tt-block').setAttribute('aria-checked',block);q('#tt-sensor').setAttribute('aria-checked',sensor);
 q('#tt-size span').textContent=wheel+' мм';
 q('#tt-tyres').setAttribute('transform','translate(131 0) scale('+wheel/65+' 1) translate(-131 0)');
 q('#tt-sensor').title='Тормозить за '+brakeDistance+' см до конуса';
 q('#tt-limit').value=String(brakeDistance);
 q('#tt-limit').disabled=!sensor;

 const sameField=lastFinish?.block===block&&lastFinish.sensor===sensor&&lastFinish.brakeDistance===brakeDistance;
 q('#tt-ghost').setAttribute('d',sameField&&previous!==plan.path?previous:'');
 q('#dpath').setAttribute('d',plan.path||'');q('#tt-trail').setAttribute('d','');q('#tt-arrows').replaceChildren();
 play.disabled=!!plan.error;
 if(plan.error){
  alert(error,plan.error,true);alert(status,'Проверь код',true);alert(guide,plan.error,true);
  progress.textContent='—';pose={x:0,y:0,a:0,d:0};paintCar();sonar.textContent='';return
 }
 alert(error,'Проверь маршрут на поле.');
 const unsafe=!!plan.hazard,color=unsafe?'#C75123':'#0877B3';
 for(const item of plan.parts){
  if(item.len<45)continue;
  const center=point(item.x+item.dx*.54,item.y+item.dy*.54),arrow=document.createElementNS('http://www.w3.org/2000/svg','path');
  arrow.setAttribute('transform','translate('+center.join(' ')+') rotate('+(Math.atan2(-item.dy*1.9,item.dx*2.4)/RAD)+')');
  arrow.setAttribute('d','M-5 -8 4 0-5 8');q('#tt-arrows').append(arrow)
 }
 q('#tt-arrows').setAttribute('stroke',color);q('#dpath').setAttribute('stroke',color);
 progress.textContent=travel(plan.d,plan.time);
 alert(status,unsafe?(sensor?'Сработает тормоз':'Возможно столкновение'):plan.remaining<13?'До финиша':'Мимо цели на '+Math.round(plan.remaining)+' см',unsafe);
 alert(guide,unsafe?(plan.hazard.type==='cone'?'Объедь конус':'Поворот за краем поля'):manual?'Маршрут из твоего кода':'Перетащи жёлтую точку',unsafe);
 draw(0)
}
function mode(field){stop();q('#tt-field').hidden=!field;q('#tt-source').hidden=field;if(field)paintCar()}
function suggest(){
 if(plan.d>310)return 'Попробуй сократить путь. Меняй точку поворота на поле или угол поворота в коде.';
 if(block&&plan.d>277)return 'Попробуй провести робота ближе к конусу. Красная линия предупреждает о препятствии.';
 if(block)return 'Теперь выключи препятствие и сравни результат на прямой трассе.';
 if(plan.d>268)return 'На свободном поле можно ехать по прямой. Попробуй left(20) и drive(266).';
 return 'Путь почти прямой. Проверь, как изменится время с другим диаметром колёс.'
}
function frame(now){
 if(state!=='playing')return;
 elapsed=Math.min(plan.hazard?.time??plan.time,elapsed+Math.max(0,now-last)*.001*speed);last=now;draw(elapsed);
 if(elapsed<(plan.hazard?.time??plan.time)){raf=requestAnimationFrame(frame);return}
 state='done';play.textContent='Ещё раз';raf=0;
 if(plan.hazard){
  alert(status,sensor?'Автоторможение':plan.hazard.type==='cone'?'Касание конуса':'Край поля',true);
  alert(guide,manual?'Измени команды в коде':'Перетащи точку');return
 }
 if(plan.remaining>=13){alert(status,'До цели '+Math.round(plan.remaining)+' см');return}
 alert(status,'Финиш!');previous=travelled;showFinish();
 document.dispatchEvent(new CustomEvent('arrived',{detail:{time:elapsed,dist:Math.round(plan.d),wheel,barrier:block,sensor,tip:suggest()}}))
}
function launch(force){
 if(force||state!=='paused'){plot();if(plan.error){mode(false);return}}
 mode(true);state='playing';play.textContent='Пауза';alert(status,'В движении');
 if(!inView||document.hidden){syncVisibility();return}
 last=performance.now();raf=requestAnimationFrame(frame)
}
function setPoint(x,y){
 if(manual)return;
 waypoint=[clamp(Math.round(x),20,230),clamp(Math.round(y),-6,99)];
 program.value=generated();plot()
}
bend.onpointerdown=e=>{if(e.button!==0)return;dragId=e.pointerId;bend.setPointerCapture(dragId);stop();e.preventDefault()};
function setPointer(e){
 const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(bend.ownerSVGElement.getScreenCTM().inverse());setPoint((p.x-80)/2.4,(257-p.y)/1.9)
}
let pendingPoint,dragFrame=0;
function applyPoint(){
 dragFrame=0;if(pendingPoint&&dragId!==null)setPointer(pendingPoint);pendingPoint=null
}
bend.onpointermove=e=>{
 if(e.pointerId!==dragId)return;
 pendingPoint=e;if(!dragFrame)dragFrame=requestAnimationFrame(applyPoint)
};
bend.ownerSVGElement.onclick=e=>{if(!manual&&!bend.contains(e.target))setPointer(e)};
bend.onpointercancel=bend.onpointerup=bend.onlostpointercapture=e=>{
 if(e.pointerId!==dragId)return;
 if(dragFrame){cancelAnimationFrame(dragFrame);applyPoint()}dragId=null
};
bend.onkeydown=e=>{
 if(e.key==='Home'||e.key==='End'){e.preventDefault();setPoint(e.key==='Home'?20:230,waypoint[1]);return}
 const delta={ArrowUp:[0,1],ArrowDown:[0,-1],ArrowLeft:[-1,0],ArrowRight:[1,0]}[e.key];
 if(!delta)return;e.preventDefault();setPoint(...waypoint.map((v,i)=>v+delta[i]*(e.shiftKey?10:2)))
};
function manualFlag(){
 q('#tt-original').textContent=manual?'По точке':custom?'Мой код':'Исходный код';
 q('#tt-original').title=manual?'Вернуться к точке, сохранив свой код':custom?'Восстановить последние ручные изменения':'Исходная траектория'
}
program.oninput=()=>{
 stop();manual=true;custom=program.value;state='idle';manualFlag();alert(error,'Проверь маршрут на поле.')
};
q('#tt-original').onclick=()=>{
 if(manual){custom=program.value;manual=false;program.value=generated()}
 else if(custom){program.value=custom;manual=true}
 else setPoint(188,0);
 manualFlag();plot();alert(error,manual?'Твой код восстановлен.':custom?'Код сохранён. Нажми «Мой код», чтобы вернуть его.':'Исходный маршрут восстановлен.')
};
q('.tt-alter').onclick=()=>mode(false);q('#tt-codeBack').onclick=()=>{plot();if(!plan.error)mode(true)};
q('#tt-test').onclick=()=>launch(true);play.onclick=()=>state==='playing'?stop():launch(false);
q('#tt-reset').onclick=plot;
q('#tt-rate').onclick=e=>{speed=speed===1?2:speed===2?.5:1;e.currentTarget.textContent='×'+String(speed).replace('.',',')};
q('#tt-block').onclick=()=>{block=!block;plot()};q('#tt-sensor').onclick=()=>{sensor=!sensor;plot()};
q('#tt-limit').onchange=e=>{window.asaBrake=brakeDistance=Number(e.target.value);document.dispatchEvent(new Event('brake-updated'));plot()};
function replan(){if(host.hidden)dirty=true;else plot()}
document.addEventListener('brake-updated',event=>{
 const cm=threshold();
 if(cm!==brakeDistance||(!sensor&&event.detail?.enable)){brakeDistance=cm;sensor=true;replan()}
});
function syncWheel(){const diameter=wheelSize();if(wheel!==diameter){wheel=diameter;replan()}}
host.addEventListener('demo-show',()=>{lookedForModel=false;syncWheel();if(dirty)plot();else paintCar()});
host.addEventListener('demo-hide',stop);
function syncVisibility(){
 if(!inView||document.hidden){
  if(state==='playing'){stop();resumeOnReturn=true}
 }else if(resumeOnReturn&&state==='paused'&&!host.hidden&&!q('#tt-field').hidden)launch(false)
}
if('IntersectionObserver' in window)new IntersectionObserver(([entry])=>{
 inView=entry.isIntersecting;syncVisibility()
}).observe(map);
document.addEventListener('wheel-updated',syncWheel);
// A field opened in a background tab or a narrow window may become eligible later.
function retryVisibleField(){
 if(document.hidden||host.hidden||paintModel!==undefined)return;
 lookedForModel=false;paintCar()
}
if('ResizeObserver' in window)new ResizeObserver(retryVisibleField).observe(host);
document.addEventListener('visibilitychange',()=>{syncVisibility();retryVisibleField()});
host.addEventListener('run-code',()=>mode(false));host.addEventListener('run-field',()=>{if(!q('#tt-source').hidden)plot();mode(true)});
host.getDraft=()=>[program.value,waypoint[0],waypoint[1],+block,+sensor,+manual,custom,wheel,brakeDistance];
host.setDraft=values=>{
 const [source,x,y,cone=1,brake=1,edit=1,backup='',diameter,margin=5]=values;
 if(typeof source!=='string'||source.length>3000||!Number.isFinite(Number(x))||(y!==undefined&&!Number.isFinite(Number(y))))throw Error('Некорректная программа');
 window.asaBrake=brakeDistance=clamp(Math.round(Number(margin)/5||1)*5,5,70);document.dispatchEvent(new Event('brake-updated'));
 waypoint=[clamp(Number(x),20,230),clamp(Number(y)||0,-6,99)];block=!!cone;sensor=!!brake;manual=!!edit;custom=typeof backup==='string'?backup:'';
 if(Number.isFinite(diameter)){window.asaWheel=wheel=clamp(diameter,45,90);document.dispatchEvent(new Event('wheel-updated'))}
 program.value=manual?source:generated();previous='';lastFinish=null;manualFlag();plot();mode(!plan.error)
};
host.addEventListener('restore-route',e=>host.setDraft(e.detail));
program.value=generated();manualFlag();plot()
})();

};
